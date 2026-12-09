const { pool } = require('../config/database');
const AppError = require('../utils/appError');
const { logAudit } = require('./auditService');

function calculateCouponDiscount(coupon, subtotal) {
  const numericSubtotal = Number(subtotal) || 0;
  if (!coupon) {
    throw new AppError('Cupon no encontrado', 404);
  }
  if (!coupon.activo) {
    throw new AppError('Este cupon se encuentra inactivo', 400);
  }
  if (coupon.fecha_expiracion && new Date(coupon.fecha_expiracion).getTime() < Date.now()) {
    throw new AppError('Este cupon ha expirado', 400);
  }
  if (coupon.usos_maximos !== null && coupon.usos_maximos !== undefined && Number(coupon.usos_actuales) >= Number(coupon.usos_maximos)) {
    throw new AppError('Este cupon alcanzo su limite maximo de usos', 400);
  }
  if (numericSubtotal < Number(coupon.monto_minimo || 0)) {
    throw new AppError(`El monto minimo para usar este cupon es ${Number(coupon.monto_minimo).toLocaleString('es-CO')} COP`, 400);
  }

  let descuento = 0;
  if (coupon.tipo === 'PORCENTAJE') {
    descuento = Math.round((numericSubtotal * Number(coupon.valor)) / 100);
  } else {
    descuento = Math.round(Number(coupon.valor));
  }

  descuento = Math.min(Math.max(descuento, 0), numericSubtotal);
  return {
    descuento,
    total_con_descuento: Math.max(numericSubtotal - descuento, 0)
  };
}

async function listCoupons() {
  const [rows] = await pool.query('SELECT * FROM cupones ORDER BY creado_en DESC');
  return rows;
}

async function validateCouponCode(codigo, subtotal, usuarioId = null) {
  if (!codigo || !String(codigo).trim()) {
    throw new AppError('Ingresa un codigo de cupon', 400);
  }
  const numericSubtotal = Number(subtotal);
  if (Number.isNaN(numericSubtotal) || numericSubtotal < 0) {
    throw new AppError('Subtotal invalido para validar cupon', 400);
  }
  const cleanCode = String(codigo).trim().toUpperCase();
  const [rows] = await pool.query('SELECT * FROM cupones WHERE codigo = ?', [cleanCode]);
  if (rows.length === 0) {
    throw new AppError('El codigo de cupon ingresado no existe', 404);
  }

  const coupon = rows[0];
  if (usuarioId && coupon.usos_por_usuario !== null && coupon.usos_por_usuario !== undefined) {
    const [usageRows] = await pool.query(
      `SELECT COUNT(*) AS total
       FROM cupon_usos cu
       INNER JOIN pedidos p ON cu.pedido_id = p.id
       WHERE cu.cupon_id = ? AND cu.usuario_id = ? AND p.estado != 'CANCELADO'`,
      [coupon.id, usuarioId]
    );
    if (Number(usageRows[0].total) >= Number(coupon.usos_por_usuario)) {
      throw new AppError('Ya alcanzaste el limite de usos permitidos para este cupon', 400);
    }
  }

  const calc = calculateCouponDiscount(coupon, numericSubtotal);
  return {
    id: coupon.id,
    codigo: coupon.codigo,
    descripcion: coupon.descripcion,
    tipo: coupon.tipo,
    valor: Number(coupon.valor),
    ...calc
  };
}

async function createCoupon(data, adminId, ipOrigen) {
  const {
    codigo,
    descripcion = null,
    tipo = 'PORCENTAJE',
    valor,
    monto_minimo = 0,
    usos_maximos = null,
    usos_por_usuario = 1,
    fecha_expiracion = null,
    activo = 1
  } = data;

  if (!codigo || !String(codigo).trim()) {
    throw new AppError('El codigo del cupon es obligatorio', 400);
  }
  if (!['PORCENTAJE', 'MONTO_FIJO'].includes(tipo)) {
    throw new AppError('Tipo de cupon invalido', 400);
  }

  const numValor = Number(valor);
  if (Number.isNaN(numValor) || numValor <= 0) {
    throw new AppError('El valor del cupon debe ser mayor a 0', 400);
  }
  if (tipo === 'PORCENTAJE' && numValor > 100) {
    throw new AppError('Un cupon porcentual no puede superar el 100%', 400);
  }

  const minNum = Number(monto_minimo || 0);
  if (Number.isNaN(minNum) || minNum < 0) {
    throw new AppError('El monto minimo no puede ser negativo', 400);
  }

  const parsedMaxUses = usos_maximos !== null && usos_maximos !== undefined && usos_maximos !== ''
    ? Number(usos_maximos)
    : null;
  if (parsedMaxUses !== null && (!Number.isInteger(parsedMaxUses) || parsedMaxUses < 1)) {
    throw new AppError('Los usos maximos deben ser un entero mayor o igual a 1', 400);
  }

  const parsedPerUser = usos_por_usuario !== null && usos_por_usuario !== undefined && usos_por_usuario !== ''
    ? Number(usos_por_usuario)
    : null;
  if (parsedPerUser !== null && (!Number.isInteger(parsedPerUser) || parsedPerUser < 1)) {
    throw new AppError('Los usos por usuario deben ser un entero mayor o igual a 1', 400);
  }

  const cleanCode = String(codigo).trim().toUpperCase().replace(/\s+/g, '');
  const [existing] = await pool.query('SELECT id FROM cupones WHERE codigo = ?', [cleanCode]);
  if (existing.length > 0) {
    throw new AppError('Ya existe un cupon con ese codigo', 409);
  }

  const [res] = await pool.query(
    `INSERT INTO cupones (codigo, descripcion, tipo, valor, monto_minimo, usos_maximos, usos_por_usuario, fecha_expiracion, activo)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      cleanCode,
      descripcion ? String(descripcion).trim() : null,
      tipo,
      numValor,
      minNum,
      parsedMaxUses,
      parsedPerUser,
      fecha_expiracion || null,
      activo ? 1 : 0
    ]
  );

  await logAudit({
    usuarioId: adminId,
    accion: 'CREAR_CUPON',
    entidad: 'cupones',
    entidadId: res.insertId,
    detalle: { codigo: cleanCode, tipo, valor: numValor, usos_por_usuario: parsedPerUser },
    ipOrigen
  });

  const [rows] = await pool.query('SELECT * FROM cupones WHERE id = ?', [res.insertId]);
  return rows[0];
}

async function updateCoupon(id, data, adminId, ipOrigen) {
  const numericId = Number(id);
  const [rows] = await pool.query('SELECT * FROM cupones WHERE id = ?', [numericId]);
  if (rows.length === 0) {
    throw new AppError('Cupon no encontrado', 404);
  }

  const current = rows[0];
  const nextTipo = data.tipo !== undefined ? data.tipo : current.tipo;
  if (!['PORCENTAJE', 'MONTO_FIJO'].includes(nextTipo)) {
    throw new AppError('Tipo de cupon invalido', 400);
  }

  const nextValor = data.valor !== undefined ? Number(data.valor) : Number(current.valor);
  if (Number.isNaN(nextValor) || nextValor <= 0) {
    throw new AppError('El valor del cupon debe ser mayor a 0', 400);
  }
  if (nextTipo === 'PORCENTAJE' && nextValor > 100) {
    throw new AppError('Un cupon porcentual no puede superar el 100%', 400);
  }

  const nextMin = data.monto_minimo !== undefined ? Number(data.monto_minimo) : Number(current.monto_minimo);
  if (Number.isNaN(nextMin) || nextMin < 0) {
    throw new AppError('El monto minimo no puede ser negativo', 400);
  }

  const nextMaxUses = data.usos_maximos !== undefined
    ? (data.usos_maximos !== null && data.usos_maximos !== '' ? Number(data.usos_maximos) : null)
    : current.usos_maximos;
  if (nextMaxUses !== null && (!Number.isInteger(nextMaxUses) || nextMaxUses < 1)) {
    throw new AppError('Los usos maximos deben ser un entero mayor o igual a 1', 400);
  }

  const nextPerUser = data.usos_por_usuario !== undefined
    ? (data.usos_por_usuario !== null && data.usos_por_usuario !== '' ? Number(data.usos_por_usuario) : null)
    : current.usos_por_usuario;
  if (nextPerUser !== null && (!Number.isInteger(nextPerUser) || nextPerUser < 1)) {
    throw new AppError('Los usos por usuario deben ser un entero mayor o igual a 1', 400);
  }

  const nextActivo = data.activo !== undefined ? (data.activo ? 1 : 0) : current.activo;
  const nextDesc = data.descripcion !== undefined ? data.descripcion : current.descripcion;
  const nextExp = data.fecha_expiracion !== undefined ? (data.fecha_expiracion || null) : current.fecha_expiracion;

  await pool.query(
    `UPDATE cupones
     SET descripcion = ?, tipo = ?, valor = ?, monto_minimo = ?, usos_maximos = ?, usos_por_usuario = ?, fecha_expiracion = ?, activo = ?
     WHERE id = ?`,
    [nextDesc, nextTipo, nextValor, nextMin, nextMaxUses, nextPerUser, nextExp, nextActivo, numericId]
  );

  await logAudit({
    usuarioId: adminId,
    accion: 'ACTUALIZAR_CUPON',
    entidad: 'cupones',
    entidadId: numericId,
    detalle: { codigo: current.codigo, tipo: nextTipo, valor: nextValor, activo: nextActivo },
    ipOrigen
  });

  const [updated] = await pool.query('SELECT * FROM cupones WHERE id = ?', [numericId]);
  return updated[0];
}

async function deleteCoupon(id, adminId, ipOrigen) {
  const numericId = Number(id);
  const [rows] = await pool.query('SELECT * FROM cupones WHERE id = ?', [numericId]);
  if (rows.length === 0) {
    throw new AppError('Cupon no encontrado', 404);
  }

  await pool.query('DELETE FROM cupones WHERE id = ?', [numericId]);
  await logAudit({
    usuarioId: adminId,
    accion: 'ELIMINAR_CUPON',
    entidad: 'cupones',
    entidadId: numericId,
    detalle: { codigo: rows[0].codigo },
    ipOrigen
  });
}

module.exports = {
  calculateCouponDiscount,
  listCoupons,
  validateCouponCode,
  createCoupon,
  updateCoupon,
  deleteCoupon
};
