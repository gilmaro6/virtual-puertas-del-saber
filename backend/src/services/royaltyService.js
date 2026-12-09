const { v4: uuidv4 } = require('uuid');
const { pool } = require('../config/database');
const AppError = require('../utils/appError');
const { logAudit } = require('./auditService');

function maskAccountNumber(accountNumber) {
  const clean = String(accountNumber || '').trim();
  if (!clean) return '';
  if (clean.length <= 4) return '*'.repeat(clean.length);
  return `${'*'.repeat(Math.max(clean.length - 4, 4))}${clean.slice(-4)}`;
}

function roundMoney(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function calculateRoyaltySplit(valorBruto, porcentajeProveedor = 80) {
  const gross = Number(valorBruto);
  const pct = Number(porcentajeProveedor ?? 80);
  if (Number.isNaN(gross) || gross < 0) {
    throw new AppError('El valor bruto para calculo de regalias no puede ser negativo', 400);
  }
  if (Number.isNaN(pct) || pct < 0 || pct > 100) {
    throw new AppError('El porcentaje de participacion del proveedor debe estar entre 0% y 100%', 400);
  }

  const roundedGross = roundMoney(gross);
  const montoProveedor = roundMoney(roundedGross * (pct / 100));
  const comisionLibreria = roundMoney(roundedGross - montoProveedor);
  return {
    valor_bruto: roundedGross,
    porcentaje_proveedor: roundMoney(pct),
    monto_proveedor: montoProveedor,
    comision_libreria: comisionLibreria
  };
}

function calculateOrderRoyaltyAllocations(order, details = []) {
  const subtotalNum = roundMoney(order?.subtotal || 0);
  const totalNum = roundMoney(order?.total || 0);
  const effectiveTotal = Math.min(Math.max(totalNum, 0), subtotalNum || totalNum);
  const supplierItems = details.filter((item) => item.proveedor_id && Number(item.subtotal) > 0);
  if (supplierItems.length === 0 || effectiveTotal <= 0) {
    return [];
  }

  const prorateFactor = subtotalNum > 0 ? Math.min(Math.max(effectiveTotal / subtotalNum, 0), 1) : 1;
  const totalSupplierGrossTarget = roundMoney(
    supplierItems.reduce((acc, it) => acc + (Number(it.subtotal) || 0), 0) * prorateFactor
  );

  let allocatedSoFar = 0;
  return supplierItems.map((item, idx) => {
    const rawSubtotal = Number(item.subtotal) || 0;
    const netBruto = idx === supplierItems.length - 1
      ? Math.max(roundMoney(totalSupplierGrossTarget - allocatedSoFar), 0)
      : roundMoney(rawSubtotal * prorateFactor);
    allocatedSoFar = roundMoney(allocatedSoFar + netBruto);
    const split = calculateRoyaltySplit(netBruto, item.porcentaje_participacion ?? 80);
    return {
      item,
      split
    };
  }).filter((entry) => entry.split.valor_bruto > 0);
}

async function resolveOrCreateUserSupplier(usuarioId) {
  const [existing] = await pool.query('SELECT * FROM proveedores WHERE usuario_id = ? LIMIT 1', [usuarioId]);
  if (existing.length > 0) {
    return existing[0];
  }

  const [users] = await pool.query(
    'SELECT id, nombre, apellido, email, telefono, documento_identidad FROM usuarios WHERE id = ?',
    [usuarioId]
  );
  if (users.length === 0) {
    throw new AppError('Usuario no encontrado', 404);
  }
  const u = users[0];
  const nombreRazon = `${u.nombre} ${u.apellido}`.trim();
  const nitDoc = (u.documento_identidad && String(u.documento_identidad).trim()) || `PROV-${usuarioId.slice(0, 8).toUpperCase()}`;

  const [res] = await pool.query(
    `INSERT INTO proveedores (tipo_proveedor, usuario_id, nombre_razon_social, nit_documento, contacto_nombre, email, telefono, activo, creado_por)
     VALUES ('USUARIO_PROVEEDOR', ?, ?, ?, ?, ?, ?, 1, ?)`,
    [usuarioId, nombreRazon, nitDoc, nombreRazon, u.email, u.telefono || null, usuarioId]
  );
  const [created] = await pool.query('SELECT * FROM proveedores WHERE id = ?', [res.insertId]);
  return created[0];
}

async function recordRoyaltiesForOrder(connection, orderId) {
  const [orders] = await connection.query(
    'SELECT id, subtotal, total, estado FROM pedidos WHERE id = ?',
    [orderId]
  );
  if (orders.length === 0) return;

  const order = orders[0];
  if (order.estado === 'PENDIENTE' || order.estado === 'CANCELADO') {
    return;
  }

  const [details] = await connection.query(
    `SELECT dp.id AS detalle_id, dp.libro_id, dp.tipo_operacion, dp.cantidad, dp.subtotal,
            l.proveedor_id, pr.porcentaje_participacion
     FROM detalle_pedidos dp
     INNER JOIN libros l ON dp.libro_id = l.id
     LEFT JOIN proveedores pr ON l.proveedor_id = pr.id
     WHERE dp.pedido_id = ?`,
    [orderId]
  );

  const allocations = calculateOrderRoyaltyAllocations(order, details);

  for (const { item, split } of allocations) {
    await connection.query(
      `INSERT IGNORE INTO regalias_proveedor (
        id, proveedor_id, libro_id, pedido_id, detalle_pedido_id,
        tipo_operacion, cantidad, valor_bruto, porcentaje_proveedor,
        monto_proveedor, comision_libreria, estado
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDIENTE')`,
      [
        uuidv4(),
        item.proveedor_id,
        item.libro_id,
        orderId,
        item.detalle_id,
        item.tipo_operacion,
        item.cantidad,
        split.valor_bruto,
        split.porcentaje_proveedor,
        split.monto_proveedor,
        split.comision_libreria
      ]
    );
  }
}

async function cancelOrderRoyalties(connection, orderId) {
  const [liquidated] = await connection.query(
    `SELECT id FROM regalias_proveedor WHERE pedido_id = ? AND estado = 'LIQUIDADA' LIMIT 1`,
    [orderId]
  );
  if (liquidated.length > 0) {
    throw new AppError(
      'No se puede cancelar este pedido porque sus regalias ya fueron liquidadas al proveedor',
      409
    );
  }

  await connection.query(
    `UPDATE regalias_proveedor
     SET estado = 'ANULADA'
     WHERE pedido_id = ? AND estado = 'PENDIENTE'`,
    [orderId]
  );
}

async function getMySupplierDashboard(usuarioId) {
  const supplier = await resolveOrCreateUserSupplier(usuarioId);

  const [summaryRows] = await pool.query(
    `SELECT
        COALESCE(SUM(CASE WHEN estado != 'ANULADA' THEN monto_proveedor ELSE 0 END), 0) AS total_ganado,
        COALESCE(SUM(CASE WHEN estado = 'PENDIENTE' THEN monto_proveedor ELSE 0 END), 0) AS saldo_pendiente,
        COALESCE(SUM(CASE WHEN estado = 'LIQUIDADA' THEN monto_proveedor ELSE 0 END), 0) AS saldo_liquidado,
        COALESCE(SUM(CASE WHEN estado != 'ANULADA' THEN comision_libreria ELSE 0 END), 0) AS total_comision_libreria,
        COALESCE(SUM(CASE WHEN estado != 'ANULADA' AND tipo_operacion = 'COMPRA' THEN cantidad ELSE 0 END), 0) AS total_ventas,
        COALESCE(SUM(CASE WHEN estado != 'ANULADA' AND tipo_operacion = 'ALQUILER' THEN cantidad ELSE 0 END), 0) AS total_alquileres
     FROM regalias_proveedor
     WHERE proveedor_id = ?`,
    [supplier.id]
  );

  const [regalias] = await pool.query(
    `SELECT rp.*, l.titulo AS libro_titulo, p.numero_orden, p.estado AS pedido_estado,
            liq.numero_comprobante
     FROM regalias_proveedor rp
     INNER JOIN libros l ON rp.libro_id = l.id
     INNER JOIN pedidos p ON rp.pedido_id = p.id
     LEFT JOIN liquidaciones_proveedores liq ON rp.liquidacion_id = liq.id
     WHERE rp.proveedor_id = ?
     ORDER BY rp.creado_en DESC
     LIMIT 60`,
    [supplier.id]
  );

  const [liquidaciones] = await pool.query(
    `SELECT lp.*, CONCAT(u.nombre, ' ', u.apellido) AS pagado_por_nombre
     FROM liquidaciones_proveedores lp
     LEFT JOIN usuarios u ON lp.pagado_por = u.id
     WHERE lp.proveedor_id = ?
     ORDER BY lp.fecha_pago DESC
     LIMIT 30`,
    [supplier.id]
  );

  const s = summaryRows[0] || {};
  return {
    proveedor: {
      id: supplier.id,
      nombre_razon_social: supplier.nombre_razon_social,
      nit_documento: supplier.nit_documento,
      tipo_proveedor: supplier.tipo_proveedor,
      porcentaje_participacion: Number(supplier.porcentaje_participacion) || 80,
      banco_billetera: supplier.banco_billetera || '',
      tipo_cuenta: supplier.tipo_cuenta || '',
      numero_cuenta: supplier.numero_cuenta || '',
      numero_cuenta_enmascarada: maskAccountNumber(supplier.numero_cuenta),
      activo: Boolean(supplier.activo)
    },
    resumen: {
      total_ganado: Number(s.total_ganado) || 0,
      saldo_pendiente: Number(s.saldo_pendiente) || 0,
      saldo_liquidado: Number(s.saldo_liquidado) || 0,
      total_comision_libreria: Number(s.total_comision_libreria) || 0,
      total_ventas: Number(s.total_ventas) || 0,
      total_alquileres: Number(s.total_alquileres) || 0
    },
    regalias,
    liquidaciones
  };
}

async function updateMyPayoutAccount(usuarioId, { banco_billetera, tipo_cuenta, numero_cuenta }, ipOrigen) {
  if (!banco_billetera || !String(banco_billetera).trim() || !numero_cuenta || !String(numero_cuenta).trim()) {
    throw new AppError('El banco/billetera y numero de cuenta o celular son obligatorios', 400);
  }

  const supplier = await resolveOrCreateUserSupplier(usuarioId);
  await pool.query(
    `UPDATE proveedores
     SET banco_billetera = ?, tipo_cuenta = ?, numero_cuenta = ?
     WHERE id = ?`,
    [
      String(banco_billetera).trim(),
      tipo_cuenta ? String(tipo_cuenta).trim() : 'AHORROS',
      String(numero_cuenta).trim(),
      supplier.id
    ]
  );

  await logAudit({
    usuarioId,
    accion: 'ACTUALIZAR_CUENTA_PROVEEDOR',
    entidad: 'proveedores',
    entidadId: String(supplier.id),
    detalle: { banco_billetera: String(banco_billetera).trim(), tipo_cuenta: tipo_cuenta || 'AHORROS' },
    ipOrigen
  });

  const [updated] = await pool.query('SELECT * FROM proveedores WHERE id = ?', [supplier.id]);
  return updated[0];
}

async function getMyPublicationTraceability(bookId, usuarioId, userPerms = []) {
  const [books] = await pool.query('SELECT * FROM vw_catalogo_libros WHERE id = ?', [bookId]);
  if (books.length === 0) {
    throw new AppError('Libro no encontrado', 404);
  }
  const book = books[0];
  const isStaff = userPerms.some((p) => ['CATALOGO_EDITAR', 'CATALOGO_APROBAR'].includes(p));
  if (book.publicado_por !== usuarioId && !isStaff) {
    throw new AppError('No tienes permiso para consultar la trazabilidad de este libro', 403);
  }

  const [operations] = await pool.query(
    `SELECT dp.id, dp.tipo_operacion, dp.cantidad, dp.subtotal,
            p.numero_orden, p.estado AS pedido_estado, p.creado_en AS fecha_operacion,
            CONCAT(LEFT(u.nombre, 2), '*** ', LEFT(u.apellido, 1), '.') AS cliente_referencia,
            pa.fecha_vencimiento, pa.estado AS estado_alquiler,
            rp.monto_proveedor, rp.comision_libreria, rp.estado AS estado_regalia
     FROM detalle_pedidos dp
     INNER JOIN pedidos p ON dp.pedido_id = p.id
     INNER JOIN usuarios u ON p.usuario_id = u.id
     LEFT JOIN prestamos_alquileres pa ON pa.pedido_id = p.id AND pa.libro_id = dp.libro_id
     LEFT JOIN regalias_proveedor rp ON rp.detalle_pedido_id = dp.id
     WHERE dp.libro_id = ?
     ORDER BY p.creado_en DESC
     LIMIT 40`,
    [bookId]
  );

  const [inventory] = await pool.query(
    `SELECT m.tipo_movimiento, m.cantidad, m.stock_anterior, m.stock_nuevo,
            m.documento_referencia, m.motivo, m.creado_en,
            CONCAT(u.nombre, ' ', u.apellido) AS responsable
     FROM movimientos_inventario m
     LEFT JOIN usuarios u ON m.usuario_id = u.id
     WHERE m.libro_id = ?
     ORDER BY m.creado_en DESC
     LIMIT 30`,
    [bookId]
  );

  const [securityEvents] = await pool.query(
    `SELECT a.accion, a.detalle, a.creado_en,
            ${isStaff
              ? "CONCAT(u.nombre, ' ', u.apellido)"
              : "CONCAT(LEFT(u.nombre, 2), '*** ', LEFT(u.apellido, 1), '.')"} AS usuario_nombre
     FROM auditoria_acciones a
     LEFT JOIN usuarios u ON a.usuario_id = u.id
     WHERE a.entidad = 'libros' AND a.entidad_id = ?
     ORDER BY a.creado_en DESC
     LIMIT 40`,
    [bookId]
  );

  const sanitizedEvents = securityEvents.map((ev) => {
    let parsedDetail = ev.detalle;
    if (!isStaff && ev.detalle) {
      try {
        const obj = typeof ev.detalle === 'string' ? JSON.parse(ev.detalle) : ev.detalle;
        parsedDetail = {
          tipo_acceso: obj.tipo_acceso || undefined,
          modo_documento: obj.modo_documento || undefined,
          evento: obj.evento || undefined,
          estado_nuevo: obj.estado_nuevo || undefined
        };
      } catch {
        parsedDetail = null;
      }
    }
    return {
      ...ev,
      detalle: parsedDetail
    };
  });

  return {
    libro: book,
    operaciones: operations,
    inventario: inventory,
    eventos_auditoria: sanitizedEvents
  };
}

async function listSupplierSettlementSummary() {
  const [rows] = await pool.query(
    `SELECT pr.id, pr.nombre_razon_social, pr.nit_documento, pr.tipo_proveedor,
            pr.porcentaje_participacion, pr.banco_billetera, pr.tipo_cuenta, pr.numero_cuenta, pr.activo,
            u.email AS usuario_email,
            COALESCE(SUM(CASE WHEN rp.estado = 'PENDIENTE' THEN rp.monto_proveedor ELSE 0 END), 0) AS saldo_pendiente,
            COALESCE(SUM(CASE WHEN rp.estado = 'PENDIENTE' THEN 1 ELSE 0 END), 0) AS movimientos_pendientes,
            COALESCE(SUM(CASE WHEN rp.estado = 'LIQUIDADA' THEN rp.monto_proveedor ELSE 0 END), 0) AS saldo_liquidado,
            COALESCE(SUM(CASE WHEN rp.estado != 'ANULADA' THEN rp.comision_libreria ELSE 0 END), 0) AS comision_libreria_total
     FROM proveedores pr
     LEFT JOIN usuarios u ON pr.usuario_id = u.id
     LEFT JOIN regalias_proveedor rp ON rp.proveedor_id = pr.id
     GROUP BY pr.id, pr.nombre_razon_social, pr.nit_documento, pr.tipo_proveedor,
              pr.porcentaje_participacion, pr.banco_billetera, pr.tipo_cuenta, pr.numero_cuenta, pr.activo, u.email
     ORDER BY saldo_pendiente DESC, pr.nombre_razon_social ASC`
  );
  return rows.map((row) => ({
    ...row,
    numero_cuenta_enmascarada: maskAccountNumber(row.numero_cuenta)
  }));
}

async function listSettlements() {
  const [rows] = await pool.query(
    `SELECT lp.*, pr.nombre_razon_social AS proveedor_nombre, pr.nit_documento,
            CONCAT(u.nombre, ' ', u.apellido) AS pagado_por_nombre
     FROM liquidaciones_proveedores lp
     INNER JOIN proveedores pr ON lp.proveedor_id = pr.id
     LEFT JOIN usuarios u ON lp.pagado_por = u.id
     ORDER BY lp.fecha_pago DESC
     LIMIT 60`
  );
  return rows;
}

async function createSupplierSettlement(
  { proveedor_id, metodo_desembolso = 'TRANSFERENCIA', referencia_pago = null, observacion = null },
  adminId,
  ipOrigen
) {
  const supplierId = Number(proveedor_id);
  if (!supplierId) {
    throw new AppError('Debes seleccionar un proveedor valido', 400);
  }
  const allowedMethods = ['TRANSFERENCIA', 'NEQUI', 'DAVIPLATA', 'CONSIGNACION', 'OTRO'];
  const safeMethod = allowedMethods.includes(String(metodo_desembolso).toUpperCase())
    ? String(metodo_desembolso).toUpperCase()
    : 'TRANSFERENCIA';

  const connection = await pool.getConnection();
  let createdId;
  let comprobante;
  let montoTotal = 0;

  try {
    await connection.beginTransaction();

    const [supRows] = await connection.query('SELECT * FROM proveedores WHERE id = ?', [supplierId]);
    if (supRows.length === 0) {
      throw new AppError('Proveedor no encontrado', 404);
    }
    const supplier = supRows[0];

    const [pendingRows] = await connection.query(
      `SELECT id, monto_proveedor
       FROM regalias_proveedor
       WHERE proveedor_id = ? AND estado = 'PENDIENTE'
       FOR UPDATE`,
      [supplierId]
    );

    if (pendingRows.length === 0) {
      throw new AppError('Este proveedor no tiene regalias pendientes por liquidar', 400);
    }

    montoTotal = Math.round(
      pendingRows.reduce((acc, r) => acc + (Number(r.monto_proveedor) || 0), 0) * 100
    ) / 100;

    if (montoTotal <= 0) {
      throw new AppError('El saldo pendiente debe ser mayor a $0 para emitir liquidacion', 400);
    }

    const [maxRows] = await connection.query(
      'SELECT COALESCE(MAX(consecutivo), 0) AS max_num FROM liquidaciones_proveedores FOR UPDATE'
    );
    const nextConsecutivo = Number(maxRows[0].max_num) + 1;
    comprobante = `LQ-${String(nextConsecutivo).padStart(4, '0')}`;
    createdId = uuidv4();

    const cuentaDestino = supplier.banco_billetera && supplier.numero_cuenta
      ? `${supplier.banco_billetera} (${supplier.tipo_cuenta || 'Cuenta'} ${supplier.numero_cuenta})`
      : 'Cuenta por confirmar con proveedor';

    await connection.query(
      `INSERT INTO liquidaciones_proveedores (
        id, consecutivo, numero_comprobante, proveedor_id, monto_total,
        metodo_desembolso, referencia_pago, cuenta_destino, observacion, pagado_por
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        createdId,
        nextConsecutivo,
        comprobante,
        supplierId,
        montoTotal,
        safeMethod,
        referencia_pago ? String(referencia_pago).trim() : null,
        cuentaDestino,
        observacion ? String(observacion).trim() : null,
        adminId
      ]
    );

    await connection.query(
      `UPDATE regalias_proveedor
       SET estado = 'LIQUIDADA', liquidacion_id = ?
       WHERE proveedor_id = ? AND estado = 'PENDIENTE'`,
      [createdId, supplierId]
    );

    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }

  await logAudit({
    usuarioId: adminId,
    accion: 'LIQUIDAR_PROVEEDOR',
    entidad: 'liquidaciones_proveedores',
    entidadId: createdId,
    detalle: { numero_comprobante: comprobante, proveedor_id: supplierId, monto_total: montoTotal },
    ipOrigen
  });

  const [created] = await pool.query('SELECT * FROM liquidaciones_proveedores WHERE id = ?', [createdId]);
  return created[0];
}

module.exports = {
  calculateRoyaltySplit,
  calculateOrderRoyaltyAllocations,
  resolveOrCreateUserSupplier,
  recordRoyaltiesForOrder,
  cancelOrderRoyalties,
  getMySupplierDashboard,
  updateMyPayoutAccount,
  getMyPublicationTraceability,
  listSupplierSettlementSummary,
  listSettlements,
  createSupplierSettlement
};
