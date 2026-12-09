const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const { pool } = require('../config/database');
const AppError = require('../utils/appError');
const { logAudit } = require('./auditService');
const couponService = require('./couponService');
const { resolveRentalDays, calculateRentalTotal } = require('./cartService');
const { recordRoyaltiesForOrder, cancelOrderRoyalties } = require('./royaltyService');
const paymentGatewayService = require('./paymentGatewayService');

const DAILY_LATE_FEE = 2000;

function generateOrderNumber() {
  const now = new Date();
  const datePart = now.toISOString().slice(0, 10).replace(/-/g, '');
  const randomPart = Math.floor(1000 + Math.random() * 9000);
  return `PDS-${datePart}-${randomPart}`;
}

function validatePaymentDetails(metodoPago, paymentData = {}) {
  if (metodoPago === 'TARJETA') {
    const rawNum = String(paymentData.numero_tarjeta || '').replace(/\s+/g, '');
    if (!/^\d{13,19}$/.test(rawNum)) {
      throw new AppError('Numero de tarjeta invalido (debe tener entre 13 y 19 digitos)', 400);
    }
    if (!paymentData.titular || !paymentData.titular.trim()) {
      throw new AppError('El nombre del titular de la tarjeta es obligatorio', 400);
    }
    if (!/^(0[1-9]|1[0-2])\/\d{2}$/.test(String(paymentData.expiracion || '').trim())) {
      throw new AppError('Fecha de expiracion invalida (usa formato MM/AA)', 400);
    }
    if (!/^\d{3,4}$/.test(String(paymentData.cvv || '').trim())) {
      throw new AppError('Codigo CVV invalido (3 o 4 digitos)', 400);
    }

    const franquicia = rawNum.startsWith('4')
      ? 'VISA'
      : rawNum.startsWith('5')
        ? 'MASTERCARD'
        : 'OTRA';

    return {
      franquicia,
      ultimos_4: rawNum.slice(-4),
      titular: paymentData.titular.trim().toUpperCase(),
      cuotas: Math.min(Math.max(Number(paymentData.cuotas) || 1, 1), 36)
    };
  }

  if (metodoPago === 'PSE') {
    if (!paymentData.banco || !paymentData.tipo_persona || !paymentData.numero_documento || !paymentData.email_pse) {
      throw new AppError('Completa todos los campos requeridos para el pago por PSE', 400);
    }
    return {
      banco: paymentData.banco,
      tipo_persona: paymentData.tipo_persona,
      tipo_documento: paymentData.tipo_documento || 'CC',
      numero_documento: String(paymentData.numero_documento).trim(),
      email_pse: String(paymentData.email_pse).trim().toLowerCase(),
      cus_simulado: `CUS-${Math.floor(10000000 + Math.random() * 90000000)}`
    };
  }

  if (metodoPago === 'TRANSFERENCIA') {
    if (!paymentData.banco_origen || !paymentData.numero_comprobante) {
      throw new AppError('Ingresa el banco de origen y el numero de comprobante', 400);
    }
    return {
      banco_origen: paymentData.banco_origen.trim(),
      numero_comprobante: paymentData.numero_comprobante.trim()
    };
  }

  return { modalidad: 'Pago contraentrega en domicilio' };
}

async function prepareCartAndCouponInTx(connection, usuarioId, codigoCupon) {
  const [cartRows] = await connection.query(
    `SELECT ci.libro_id, ci.tipo_operacion, ci.formato_elegido, ci.dias_alquiler_elegidos, ci.cantidad,
            l.titulo, f.codigo AS formato, f.requiere_stock, l.precio_venta, l.precio_alquiler,
            l.stock_fisico, l.dias_alquiler, l.estado, l.modalidad_oferta, l.estado_aprobacion, l.proveedor_id
     FROM carrito_items ci
     INNER JOIN libros l ON ci.libro_id = l.id
     INNER JOIN formatos f ON l.formato_id = f.id
     WHERE ci.usuario_id = ?
     FOR UPDATE`,
    [usuarioId]
  );

  if (cartRows.length === 0) {
    throw new AppError('Tu carrito esta vacio', 400);
  }

  let subtotalPedido = 0;
  const preparedItems = [];

  for (const item of cartRows) {
    if (item.estado_aprobacion && item.estado_aprobacion !== 'APROBADO') {
      throw new AppError(`El libro "${item.titulo}" aun no esta aprobado en catalogo`, 400);
    }
    if (item.estado === 'DESCONTINUADO') {
      throw new AppError(`El libro "${item.titulo}" ya no esta disponible`, 400);
    }
    if (item.modalidad_oferta === 'COMPARTIDO') {
      throw new AppError(`El libro "${item.titulo}" es gratuito y se lee directamente sin pasar por caja`, 400);
    }
    if (item.tipo_operacion === 'COMPRA' && item.modalidad_oferta === 'ALQUILER') {
      throw new AppError(`El libro "${item.titulo}" solo se ofrece en alquiler`, 400);
    }
    if (item.tipo_operacion === 'ALQUILER' && item.modalidad_oferta === 'VENTA') {
      throw new AppError(`El libro "${item.titulo}" solo se ofrece para venta`, 400);
    }

    const formatoElegido = item.formato_elegido || (item.formato === 'FISICO' ? 'FISICO' : 'DIGITAL');
    const requiereEnvioFisico = formatoElegido === 'FISICO';
    const diasElegidos = item.tipo_operacion === 'ALQUILER'
      ? resolveRentalDays(item.dias_alquiler_elegidos, item.dias_alquiler)
      : null;

    if (requiereEnvioFisico && item.stock_fisico < item.cantidad) {
      throw new AppError(`Stock fisico insuficiente para "${item.titulo}". Disponible: ${item.stock_fisico}`, 400);
    }

    const precioUnitario =
      item.tipo_operacion === 'ALQUILER'
        ? calculateRentalTotal(item.precio_alquiler, diasElegidos)
        : Number(item.precio_venta);
    const itemSubtotal = precioUnitario * item.cantidad;
    subtotalPedido += itemSubtotal;

    preparedItems.push({
      ...item,
      formato_elegido: formatoElegido,
      dias_alquiler_elegidos: diasElegidos,
      requiere_envio_fisico: requiereEnvioFisico,
      precio_unitario: precioUnitario,
      subtotal: itemSubtotal
    });
  }

  const impuestos = 0;
  let descuento = 0;
  let cuponId = null;
  let cuponAplicado = null;

  if (codigoCupon && String(codigoCupon).trim()) {
    const cleanCode = String(codigoCupon).trim().toUpperCase();
    const [couponRows] = await connection.query('SELECT * FROM cupones WHERE codigo = ? FOR UPDATE', [cleanCode]);
    if (couponRows.length === 0) {
      throw new AppError('El codigo de cupon ingresado no existe', 404);
    }
    const coupon = couponRows[0];
    if (coupon.usos_por_usuario !== null && coupon.usos_por_usuario !== undefined) {
      const [userCouponUsage] = await connection.query(
        `SELECT COUNT(*) AS total
         FROM cupon_usos cu
         INNER JOIN pedidos p ON cu.pedido_id = p.id
         WHERE cu.cupon_id = ? AND cu.usuario_id = ? AND p.estado != 'CANCELADO'`,
        [coupon.id, usuarioId]
      );
      if (Number(userCouponUsage[0].total) >= Number(coupon.usos_por_usuario)) {
        throw new AppError('Ya alcanzaste el limite de usos permitidos para este cupon', 400);
      }
    }

    const eligibleSubtotal = coupon.proveedor_id !== null && coupon.proveedor_id !== undefined
      ? preparedItems
          .filter((it) => Number(it.proveedor_id) === Number(coupon.proveedor_id))
          .reduce((acc, it) => acc + (Number(it.subtotal) || 0), 0)
      : subtotalPedido;

    const calc = couponService.calculateScopedCouponDiscount(coupon, subtotalPedido, eligibleSubtotal);
    descuento = calc.descuento;
    cuponId = coupon.id;
    cuponAplicado = coupon.codigo;

    const [updCoupon] = await connection.query(
      `UPDATE cupones
       SET usos_actuales = usos_actuales + 1
       WHERE id = ? AND (usos_maximos IS NULL OR usos_actuales < usos_maximos)`,
      [coupon.id]
    );
    if (updCoupon.affectedRows === 0) {
      throw new AppError('Este cupon alcanzo su limite maximo de usos', 400);
    }
  }

  const total = Math.max(subtotalPedido - descuento + impuestos, 0);
  return {
    preparedItems,
    subtotalPedido,
    descuento,
    impuestos,
    total,
    cuponId,
    cuponAplicado
  };
}

async function releaseOrderCouponInTx(connection, orderId, cuponId) {
  if (!cuponId) return;
  const [delRes] = await connection.query('DELETE FROM cupon_usos WHERE pedido_id = ?', [orderId]);
  if (delRes.affectedRows > 0) {
    await connection.query(
      'UPDATE cupones SET usos_actuales = GREATEST(usos_actuales - 1, 0) WHERE id = ?',
      [cuponId]
    );
  }
}

async function fulfillOrderAssetsInTx(connection, { orderId, numeroOrden, usuarioId, subtotalPedido, total, preparedItems, recordRoyalties }) {
  let hasPhysicalItems = false;

  for (const item of preparedItems) {
    const chosenFormat = item.formato_elegido || (item.formato === 'FISICO' ? 'FISICO' : 'DIGITAL');
    const isPhysical = chosenFormat === 'FISICO';
    if (isPhysical) {
      hasPhysicalItems = true;
      if (item.stock_fisico < item.cantidad) {
        throw new AppError(`Stock fisico insuficiente para "${item.titulo}". Disponible: ${item.stock_fisico}`, 400);
      }
      const nuevoStock = item.stock_fisico - item.cantidad;
      const nuevoEstadoLibro = nuevoStock === 0 ? 'AGOTADO' : 'DISPONIBLE';
      await connection.query(
        'UPDATE libros SET stock_fisico = ?, estado = ? WHERE id = ?',
        [nuevoStock, nuevoEstadoLibro, item.libro_id]
      );

      await connection.query(
        `INSERT INTO movimientos_inventario (id, libro_id, proveedor_id, usuario_id, tipo_movimiento, cantidad, stock_anterior, stock_nuevo, documento_referencia, motivo)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          uuidv4(),
          item.libro_id,
          item.proveedor_id || null,
          usuarioId,
          item.tipo_operacion === 'ALQUILER' ? 'SALIDA_ALQUILER' : 'SALIDA_VENTA',
          item.cantidad,
          item.stock_fisico,
          nuevoStock,
          numeroOrden,
          `Pedido fisico ${numeroOrden}`
        ]
      );
    }

    if (item.tipo_operacion === 'ALQUILER') {
      const dias = Math.max(Number(item.dias_alquiler_elegidos) || Number(item.dias_alquiler) || 7, 1);
      const vencimiento = new Date();
      vencimiento.setDate(vencimiento.getDate() + dias);
      await connection.query(
        `INSERT INTO prestamos_alquileres (id, usuario_id, libro_id, pedido_id, formato_elegido, fecha_vencimiento, estado)
         VALUES (?, ?, ?, ?, ?, ?, 'ACTIVO')`,
        [uuidv4(), usuarioId, item.libro_id, orderId, chosenFormat, vencimiento]
      );
    }
  }

  if (!hasPhysicalItems) {
    await connection.query("UPDATE pedidos SET estado = 'ENTREGADO' WHERE id = ? AND estado = 'PAGADO'", [orderId]);
    await connection.query(
      `INSERT INTO historial_estados_pedido (id, pedido_id, estado_anterior, estado_nuevo, cambiado_por, comentario)
       VALUES (?, ?, 'PAGADO', 'ENTREGADO', ?, 'Entrega digital inmediata habilitada en Mi Biblioteca Digital')`,
      [uuidv4(), orderId, usuarioId]
    );
  }

  const [existingInvoice] = await connection.query('SELECT id FROM facturas WHERE pedido_id = ? LIMIT 1', [orderId]);
  if (existingInvoice.length === 0) {
    const [maxRows] = await connection.query(
      'SELECT COALESCE(MAX(consecutivo), 0) AS max_num FROM facturas FOR UPDATE'
    );
    const nextConsecutivo = maxRows[0].max_num + 1;
    const numeroFactura = `FV-${String(nextConsecutivo).padStart(4, '0')}`;

    await connection.query(
      `INSERT INTO facturas (id, consecutivo, numero_factura, pedido_id, subtotal_exento, subtotal_gravado, iva_porcentaje, iva_valor, total)
       VALUES (?, ?, ?, ?, ?, 0.00, 0.00, 0.00, ?)`,
      [uuidv4(), nextConsecutivo, numeroFactura, orderId, subtotalPedido, total]
    );
  }

  await connection.query('DELETE FROM carrito_items WHERE usuario_id = ?', [usuarioId]);

  if (recordRoyalties) {
    await recordRoyaltiesForOrder(connection, orderId);
  }
}

async function createOrder(usuarioId, { metodo_pago = 'MERCADOPAGO', direccion_envio = null, ciudad = null, notas = null, codigo_cupon = null }, ipOrigen) {
  if (metodo_pago !== 'MERCADOPAGO') {
    throw new AppError(
      'Los pagos simulados estan deshabilitados. Usa exclusivamente la pasarela oficial Mercado Pago (/api/orders/checkout/mercadopago).',
      400
    );
  }

  const connection = await pool.getConnection();
  let orderId;
  let numeroOrden;
  let total = 0;

  try {
    await connection.beginTransaction();

    const prepared = await prepareCartAndCouponInTx(connection, usuarioId, codigo_cupon);
    const { preparedItems, subtotalPedido, descuento, impuestos, cuponId, cuponAplicado } = prepared;
    total = prepared.total;

    if (total > 0) {
      throw new AppError(
        'Todo pedido con valor superior a $0 debe procesarse obligatoriamente a traves de Mercado Pago (/api/orders/checkout/mercadopago).',
        400
      );
    }

    const needsPhysical = preparedItems.some((item) => item.requiere_envio_fisico);
    if (needsPhysical && (!direccion_envio || !String(direccion_envio).trim() || !ciudad || !String(ciudad).trim())) {
      throw new AppError('Ingresa la direccion y ciudad de envio para los libros fisicos', 400);
    }

    orderId = uuidv4();
    numeroOrden = generateOrderNumber();

    const estadoInicial = 'PAGADO';
    const estadoPago = 'APROBADO';

    await connection.query(
      `INSERT INTO pedidos (id, numero_orden, usuario_id, cupon_id, cupon_codigo, subtotal, descuento, impuestos, total, estado, direccion_envio, ciudad, notas)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [orderId, numeroOrden, usuarioId, cuponId, cuponAplicado, subtotalPedido, descuento, impuestos, total, estadoInicial, direccion_envio, ciudad, notas]
    );

    if (cuponId) {
      await connection.query(
        `INSERT INTO cupon_usos (id, cupon_id, usuario_id, pedido_id, descuento_aplicado)
         VALUES (?, ?, ?, ?, ?)`,
        [uuidv4(), cuponId, usuarioId, orderId, descuento]
      );
    }

    for (const item of preparedItems) {
      await connection.query(
        `INSERT INTO detalle_pedidos (id, pedido_id, libro_id, tipo_operacion, formato_elegido, dias_alquiler_elegidos, cantidad, precio_unitario, subtotal)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [uuidv4(), orderId, item.libro_id, item.tipo_operacion, item.formato_elegido, item.dias_alquiler_elegidos || null, item.cantidad, item.precio_unitario, item.subtotal]
      );
    }

    await connection.query(
      `INSERT INTO pagos (id, pedido_id, metodo_pago, referencia_transaccion, monto, estado, detalle_pago)
       VALUES (?, ?, 'MERCADOPAGO', ?, ?, ?, ?)`,
      [
        uuidv4(),
        orderId,
        `CUPON-100-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        total,
        estadoPago,
        JSON.stringify({ provider: 'CUPON_100', cupon: cuponAplicado })
      ]
    );

    await connection.query(
      `INSERT INTO historial_estados_pedido (id, pedido_id, estado_anterior, estado_nuevo, cambiado_por, comentario)
       VALUES (?, ?, NULL, ?, ?, 'Pedido confirmado con cupon de descuento total')`,
      [uuidv4(), orderId, estadoInicial, usuarioId]
    );

    await fulfillOrderAssetsInTx(connection, {
      orderId,
      numeroOrden,
      usuarioId,
      subtotalPedido,
      total,
      preparedItems,
      recordRoyalties: false
    });

    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }

  await logAudit({
    usuarioId,
    accion: 'CREAR_PEDIDO_CUPON_TOTAL',
    entidad: 'pedidos',
    entidadId: orderId,
    detalle: { numero_orden: numeroOrden, total, metodo_pago },
    ipOrigen
  });

  return getOrderById(orderId, { id: usuarioId, permisos: [] });
}

function resolveAllowedReturnUrl(requestedUrl) {
  const fallback = `${String(process.env.FRONTEND_BASE_URL || 'http://localhost:3000').replace(/\/+$/, '')}/index.html`;
  if (!requestedUrl || typeof requestedUrl !== 'string') return fallback;
  try {
    const parsed = new URL(requestedUrl);
    const allowedHosts = ['localhost', '127.0.0.1'];
    const isAllowed =
      allowedHosts.includes(parsed.hostname) ||
      parsed.hostname.endsWith('.vercel.app') ||
      parsed.hostname.endsWith('.app.github.dev') ||
      parsed.hostname.endsWith('.onrender.com');
    if (!isAllowed) return fallback;
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return fallback;
  }
}

async function createMercadoPagoCheckout(
  usuarioId,
  { direccion_envio = null, ciudad = null, notas = null, codigo_cupon = null, return_page_url = null },
  ipOrigen,
  fetchImpl = global.fetch
) {
  const connection = await pool.getConnection();
  let orderId;
  let numeroOrden;
  let prepared;
  let payerEmail = null;

  try {
    await connection.beginTransaction();

    prepared = await prepareCartAndCouponInTx(connection, usuarioId, codigo_cupon);
    if (prepared.total <= 0) {
      throw new AppError('Un pedido con total $0 no requiere pago en pasarela externa', 400);
    }

    const needsPhysical = prepared.preparedItems.some((item) => item.requiere_envio_fisico);
    if (needsPhysical && (!direccion_envio || !String(direccion_envio).trim() || !ciudad || !String(ciudad).trim())) {
      throw new AppError('Ingresa la direccion y ciudad de envio para los libros fisicos', 400);
    }

    const [userRows] = await connection.query('SELECT email FROM usuarios WHERE id = ?', [usuarioId]);
    payerEmail = userRows[0]?.email || null;

    orderId = uuidv4();
    numeroOrden = generateOrderNumber();

    await connection.query(
      `INSERT INTO pedidos (id, numero_orden, usuario_id, cupon_id, cupon_codigo, subtotal, descuento, impuestos, total, estado, direccion_envio, ciudad, notas)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDIENTE', ?, ?, ?)`,
      [
        orderId,
        numeroOrden,
        usuarioId,
        prepared.cuponId,
        prepared.cuponAplicado,
        prepared.subtotalPedido,
        prepared.descuento,
        prepared.impuestos,
        prepared.total,
        direccion_envio,
        ciudad,
        notas
      ]
    );

    if (prepared.cuponId) {
      await connection.query(
        `INSERT INTO cupon_usos (id, cupon_id, usuario_id, pedido_id, descuento_aplicado)
         VALUES (?, ?, ?, ?, ?)`,
        [uuidv4(), prepared.cuponId, usuarioId, orderId, prepared.descuento]
      );
    }

    for (const item of prepared.preparedItems) {
      await connection.query(
        `INSERT INTO detalle_pedidos (id, pedido_id, libro_id, tipo_operacion, formato_elegido, dias_alquiler_elegidos, cantidad, precio_unitario, subtotal)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [uuidv4(), orderId, item.libro_id, item.tipo_operacion, item.formato_elegido, item.dias_alquiler_elegidos || null, item.cantidad, item.precio_unitario, item.subtotal]
      );
    }

    await connection.query(
      `INSERT INTO pagos (id, pedido_id, metodo_pago, referencia_transaccion, monto, estado, detalle_pago)
       VALUES (?, ?, 'MERCADOPAGO', ?, ?, 'PENDIENTE', ?)`,
      [
        uuidv4(),
        orderId,
        `MP-INIT-${orderId.slice(0, 12)}`,
        prepared.total,
        JSON.stringify({ provider: 'MERCADOPAGO', status: 'initiated' })
      ]
    );

    await connection.query(
      `INSERT INTO historial_estados_pedido (id, pedido_id, estado_anterior, estado_nuevo, cambiado_por, comentario)
       VALUES (?, ?, NULL, 'PENDIENTE', ?, 'Inicio de pago en Mercado Pago')`,
      [uuidv4(), orderId, usuarioId]
    );

    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }

  let preference;
  try {
    preference = await paymentGatewayService.createMercadoPagoPreference(
      {
        order: {
          id: orderId,
          numero_orden: numeroOrden,
          total: prepared.total,
          descuento: prepared.descuento,
          cupon_codigo: prepared.cuponAplicado
        },
        items: prepared.preparedItems,
        payerEmail,
        returnPageUrl: resolveAllowedReturnUrl(return_page_url)
      },
      fetchImpl
    );
  } catch (gatewayError) {
    const cancelConn = await pool.getConnection();
    try {
      await cancelConn.beginTransaction();
      await cancelConn.query("UPDATE pedidos SET estado = 'CANCELADO' WHERE id = ? AND estado = 'PENDIENTE'", [orderId]);
      await cancelConn.query("UPDATE pagos SET estado = 'RECHAZADO' WHERE pedido_id = ?", [orderId]);
      await releaseOrderCouponInTx(cancelConn, orderId, prepared.cuponId);
      await cancelConn.commit();
    } catch {
      await cancelConn.rollback();
    } finally {
      cancelConn.release();
    }
    throw gatewayError;
  }

  await pool.query(
    `UPDATE pagos SET detalle_pago = ? WHERE pedido_id = ?`,
    [
      JSON.stringify({
        provider: 'MERCADOPAGO',
        preference_id: preference.preference_id,
        sandbox_init_point: preference.sandbox_init_point,
        status: 'pending_checkout'
      }),
      orderId
    ]
  );

  await logAudit({
    usuarioId,
    accion: 'CREAR_CHECKOUT_MERCADOPAGO',
    entidad: 'pedidos',
    entidadId: orderId,
    detalle: { numero_orden: numeroOrden, total: prepared.total, preference_id: preference.preference_id },
    ipOrigen
  });

  return {
    order_id: orderId,
    numero_orden: numeroOrden,
    total: prepared.total,
    ...preference
  };
}

async function verifyMercadoPagoOrder(
  { orderId = null, paymentId = null, outcome = null },
  actorUserOrNull = null,
  ipOrigen = null,
  fetchImpl = global.fetch
) {
  let effectiveOrderId = orderId || null;
  let preloadedOrderRef = null;

  if (!effectiveOrderId && (!paymentId || String(paymentId).trim() === 'null') && actorUserOrNull?.id) {
    const [pendingRows] = await pool.query(
      `SELECT p.id, p.numero_orden
       FROM pedidos p
       INNER JOIN pagos pg ON p.id = pg.pedido_id
       WHERE p.usuario_id = ? AND p.estado = 'PENDIENTE' AND pg.metodo_pago = 'MERCADOPAGO'
       ORDER BY p.creado_en DESC
       LIMIT 1`,
      [actorUserOrNull.id]
    );
    if (pendingRows.length === 0) {
      return { verified: false, gateway_status: 'none', status_detail: null, order: null };
    }
    effectiveOrderId = pendingRows[0].id;
    preloadedOrderRef = pendingRows[0].numero_orden;
  }

  let mpPayment = null;
  if (paymentId && String(paymentId).trim() && String(paymentId).trim() !== 'null') {
    mpPayment = await paymentGatewayService.fetchMercadoPagoPayment(paymentId, fetchImpl);
  } else if (effectiveOrderId) {
    if (!preloadedOrderRef) {
      const [ordRefRows] = await pool.query('SELECT numero_orden, usuario_id, estado FROM pedidos WHERE id = ? LIMIT 1', [effectiveOrderId]);
      if (ordRefRows.length > 0) {
        if (actorUserOrNull) {
          const actorPerms = actorUserOrNull.permisos || [];
          if (ordRefRows[0].usuario_id !== actorUserOrNull.id && !actorPerms.includes('PEDIDOS_VER_TODOS')) {
            throw new AppError('No tienes permiso para verificar este pedido', 403);
          }
        }
        preloadedOrderRef = ordRefRows[0].numero_orden;
      }
    }
    if (preloadedOrderRef) {
      mpPayment = await paymentGatewayService.searchLatestMercadoPagoPaymentByReference(preloadedOrderRef, fetchImpl);
    }
  } else if (outcome !== 'failure' && outcome !== 'cancelled') {
    throw new AppError('Se requiere el identificador de pago o de pedido de Mercado Pago para verificar la transaccion', 400);
  }

  const connection = await pool.getConnection();
  let resolvedOrderId;
  let finalStatus;
  let gatewayStatus;
  let statusDetail = null;

  try {
    await connection.beginTransaction();

    const lookupSql = effectiveOrderId
      ? 'SELECT * FROM pedidos WHERE id = ? FOR UPDATE'
      : 'SELECT * FROM pedidos WHERE numero_orden = ? FOR UPDATE';
    const lookupParam = effectiveOrderId || (mpPayment && mpPayment.external_reference);
    if (!lookupParam) {
      throw new AppError('No se pudo identificar el pedido asociado al pago', 400);
    }

    const [orderRows] = await connection.query(lookupSql, [lookupParam]);
    if (orderRows.length === 0) {
      throw new AppError('Pedido no encontrado para verificar pago', 404);
    }
    const order = orderRows[0];
    resolvedOrderId = order.id;

    if (actorUserOrNull) {
      const actorPerms = actorUserOrNull.permisos || [];
      if (order.usuario_id !== actorUserOrNull.id && !actorPerms.includes('PEDIDOS_VER_TODOS')) {
        throw new AppError('No tienes permiso para verificar este pedido', 403);
      }
    }

    if (['PAGADO', 'EN_PREPARACION', 'ENVIADO', 'ENTREGADO'].includes(order.estado)) {
      await connection.commit();
      const fullOrder = await getOrderById(order.id, { id: order.usuario_id, permisos: [] });
      return { verified: true, gateway_status: 'approved', status_detail: 'accredited', order: fullOrder };
    }

    if (order.estado === 'CANCELADO') {
      await connection.commit();
      const fullOrder = await getOrderById(order.id, { id: order.usuario_id, permisos: [] });
      let savedDetail = 'rejected';
      try {
        const parsed = typeof fullOrder.pago?.detalle_pago === 'string'
          ? JSON.parse(fullOrder.pago.detalle_pago)
          : fullOrder.pago?.detalle_pago;
        if (parsed?.status_detail) savedDetail = parsed.status_detail;
      } catch {
        // Mantener valor por defecto si no hay JSON parseable
      }
      return { verified: true, gateway_status: 'rejected', status_detail: savedDetail, order: fullOrder };
    }

    if (!mpPayment) {
      if (outcome !== 'failure' && outcome !== 'cancelled') {
        await connection.commit();
        const pendingOrder = await getOrderById(order.id, { id: order.usuario_id, permisos: [] });
        return {
          verified: false,
          gateway_status: 'pending',
          status_detail: 'waiting_payment',
          order: pendingOrder
        };
      }

      gatewayStatus = 'rejected';
      statusDetail = 'cancelled_by_user';
      finalStatus = 'CANCELADO';

      await connection.query("UPDATE pedidos SET estado = 'CANCELADO' WHERE id = ?", [order.id]);
      await connection.query(
        `UPDATE pagos SET estado = 'RECHAZADO', detalle_pago = ? WHERE pedido_id = ?`,
        [JSON.stringify({ provider: 'MERCADOPAGO', status: 'cancelled', status_detail: statusDetail }), order.id]
      );
      await connection.query(
        `INSERT INTO historial_estados_pedido (id, pedido_id, estado_anterior, estado_nuevo, cambiado_por, comentario)
         VALUES (?, ?, ?, 'CANCELADO', ?, 'Pago cancelado antes de completar en Mercado Pago')`,
        [uuidv4(), order.id, order.estado, actorUserOrNull ? actorUserOrNull.id : order.usuario_id]
      );
      await releaseOrderCouponInTx(connection, order.id, order.cupon_id);
      await connection.commit();
    } else {
      if (mpPayment.external_reference && mpPayment.external_reference !== order.numero_orden) {
        throw new AppError('La referencia externa de Mercado Pago no coincide con la orden', 400);
      }
      if (mpPayment.currency_id && mpPayment.currency_id !== 'COP') {
        throw new AppError('La moneda de la transaccion en Mercado Pago no coincide (COP)', 400);
      }
      if (Math.abs(Number(mpPayment.transaction_amount) - Number(order.total)) > 1) {
        throw new AppError('El monto verificado en Mercado Pago no coincide con el total del pedido', 400);
      }

      gatewayStatus = mpPayment.status;
      statusDetail = mpPayment.status_detail;

      const paymentMetadata = {
        provider: 'MERCADOPAGO',
        payment_id: mpPayment.id,
        status: mpPayment.status,
        status_detail: mpPayment.status_detail,
        payment_method_id: mpPayment.payment_method_id,
        payment_type_id: mpPayment.payment_type_id,
        transaction_amount: mpPayment.transaction_amount,
        live_mode: mpPayment.live_mode,
        date_approved: mpPayment.date_approved
      };

      if (mpPayment.status === 'approved') {
        finalStatus = 'PAGADO';
        const [itemRows] = await connection.query(
          `SELECT dp.libro_id, dp.tipo_operacion, dp.formato_elegido, dp.dias_alquiler_elegidos, dp.cantidad, dp.precio_unitario, dp.subtotal,
                  l.titulo, f.codigo AS formato, f.requiere_stock, l.stock_fisico, l.dias_alquiler, l.proveedor_id
           FROM detalle_pedidos dp
           INNER JOIN libros l ON dp.libro_id = l.id
           INNER JOIN formatos f ON l.formato_id = f.id
           WHERE dp.pedido_id = ?
           FOR UPDATE`,
          [order.id]
        );

        await connection.query("UPDATE pedidos SET estado = 'PAGADO' WHERE id = ?", [order.id]);
        await connection.query(
          `UPDATE pagos SET referencia_transaccion = ?, estado = 'APROBADO', detalle_pago = ? WHERE pedido_id = ?`,
          [`MP-${mpPayment.id}`, JSON.stringify(paymentMetadata), order.id]
        );
        await connection.query(
          `INSERT INTO historial_estados_pedido (id, pedido_id, estado_anterior, estado_nuevo, cambiado_por, comentario)
           VALUES (?, ?, ?, 'PAGADO', ?, ?)`,
          [
            uuidv4(),
            order.id,
            order.estado,
            actorUserOrNull ? actorUserOrNull.id : order.usuario_id,
            `Pago aprobado en Mercado Pago (ID ${mpPayment.id})`
          ]
        );

        await fulfillOrderAssetsInTx(connection, {
          orderId: order.id,
          numeroOrden: order.numero_orden,
          usuarioId: order.usuario_id,
          subtotalPedido: Number(order.subtotal),
          total: Number(order.total),
          preparedItems: itemRows,
          recordRoyalties: true
        });
      } else if (['rejected', 'cancelled', 'refunded', 'charged_back'].includes(mpPayment.status)) {
        finalStatus = 'CANCELADO';
        await connection.query("UPDATE pedidos SET estado = 'CANCELADO' WHERE id = ?", [order.id]);
        await connection.query(
          `UPDATE pagos SET referencia_transaccion = ?, estado = 'RECHAZADO', detalle_pago = ? WHERE pedido_id = ?`,
          [`MP-${mpPayment.id}`, JSON.stringify(paymentMetadata), order.id]
        );
        await connection.query(
          `INSERT INTO historial_estados_pedido (id, pedido_id, estado_anterior, estado_nuevo, cambiado_por, comentario)
           VALUES (?, ?, ?, 'CANCELADO', ?, ?)`,
          [
            uuidv4(),
            order.id,
            order.estado,
            actorUserOrNull ? actorUserOrNull.id : order.usuario_id,
            `Pago rechazado por Mercado Pago (${mpPayment.status_detail || mpPayment.status})`
          ]
        );
        await releaseOrderCouponInTx(connection, order.id, order.cupon_id);
      } else {
        finalStatus = order.estado;
        await connection.query(
          `UPDATE pagos SET referencia_transaccion = ?, estado = 'PENDIENTE', detalle_pago = ? WHERE pedido_id = ?`,
          [`MP-${mpPayment.id}`, JSON.stringify(paymentMetadata), order.id]
        );
      }

      await connection.commit();
    }
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }

  await logAudit({
    usuarioId: actorUserOrNull ? actorUserOrNull.id : null,
    accion: 'VERIFICAR_PAGO_MERCADOPAGO',
    entidad: 'pedidos',
    entidadId: resolvedOrderId,
    detalle: { gateway_status: gatewayStatus, status_detail: statusDetail, final_status: finalStatus, payment_id: mpPayment?.id || null },
    ipOrigen
  });

  const orderData = await getOrderById(resolvedOrderId, { id: resolvedOrderId, permisos: ['PEDIDOS_VER_TODOS'] });
  return {
    verified: true,
    gateway_status: gatewayStatus,
    status_detail: statusDetail,
    order: orderData
  };
}

async function processMercadoPagoWebhook(query = {}, body = {}, ipOrigen = null, fetchImpl = global.fetch) {
  const topic = body?.type || body?.topic || query?.type || query?.topic;
  const paymentId = body?.data?.id || query?.['data.id'] || query?.id;
  if (!paymentId || (topic && topic !== 'payment')) {
    return { received: true, ignored: true };
  }
  return verifyMercadoPagoOrder({ paymentId: String(paymentId) }, null, ipOrigen, fetchImpl);
}

async function getMyOrders(usuarioId) {
  const [rows] = await pool.query(
    `SELECT p.*, pg.metodo_pago, pg.estado AS estado_pago, f.numero_factura
     FROM pedidos p
     LEFT JOIN pagos pg ON p.id = pg.pedido_id
     LEFT JOIN facturas f ON p.id = f.pedido_id
     WHERE p.usuario_id = ?
     ORDER BY p.creado_en DESC`,
    [usuarioId]
  );
  return rows;
}

async function getMyRentals(usuarioId) {
  const [rows] = await pool.query(
    `SELECT pa.*, l.titulo, f.codigo AS formato, f.nombre AS formato_nombre,
            l.portada_url, l.archivo_digital_url
     FROM prestamos_alquileres pa
     INNER JOIN libros l ON pa.libro_id = l.id
     INNER JOIN formatos f ON l.formato_id = f.id
     WHERE pa.usuario_id = ?
     ORDER BY pa.fecha_inicio DESC`,
    [usuarioId]
  );
  return rows;
}

async function getOrderById(orderId, userOrId) {
  const userId = typeof userOrId === 'object' ? userOrId.id : userOrId;
  const userPerms = typeof userOrId === 'object' ? (userOrId.permisos || []) : [];

  const [orders] = await pool.query(
    `SELECT p.*, u.nombre AS cliente_nombre, u.apellido AS cliente_apellido, u.email AS cliente_email
     FROM pedidos p
     INNER JOIN usuarios u ON p.usuario_id = u.id
     WHERE p.id = ?`,
    [orderId]
  );

  if (orders.length === 0) {
    throw new AppError('Pedido no encontrado', 404);
  }

  const order = orders[0];
  if (!userPerms.includes('PEDIDOS_VER_TODOS') && order.usuario_id !== userId) {
    throw new AppError('No tienes permisos para ver este pedido', 403);
  }

  const [items] = await pool.query(
    `SELECT dp.*, l.titulo, l.isbn, f.codigo AS formato
     FROM detalle_pedidos dp
     INNER JOIN libros l ON dp.libro_id = l.id
     INNER JOIN formatos f ON l.formato_id = f.id
     WHERE dp.pedido_id = ?`,
    [orderId]
  );

  const [pagos] = await pool.query('SELECT * FROM pagos WHERE pedido_id = ?', [orderId]);

  const [historial] = await pool.query(
    `SELECT h.*, u.nombre, u.apellido
     FROM historial_estados_pedido h
     LEFT JOIN usuarios u ON h.cambiado_por = u.id
     WHERE h.pedido_id = ?
     ORDER BY h.creado_en ASC`,
    [orderId]
  );

  return {
    ...order,
    items,
    pago: pagos[0] || null,
    historial_estados: historial
  };
}

async function listAllOrders({ estado }) {
  const conditions = [];
  const params = [];

  if (estado) {
    conditions.push('p.estado = ?');
    params.push(estado);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const [rows] = await pool.query(
    `SELECT p.*, u.nombre AS cliente_nombre, u.apellido AS cliente_apellido, u.email AS cliente_email,
            f.numero_factura
     FROM pedidos p
     INNER JOIN usuarios u ON p.usuario_id = u.id
     LEFT JOIN facturas f ON p.id = f.pedido_id
     ${whereClause}
     ORDER BY p.creado_en DESC`,
    params
  );

  return rows;
}

async function updateOrderStatus(orderId, { estado, comentario = null }, adminId, ipOrigen) {
  const validStates = ['PENDIENTE', 'PAGADO', 'EN_PREPARACION', 'ENVIADO', 'ENTREGADO', 'CANCELADO'];
  if (!validStates.includes(estado)) {
    throw new AppError('Estado de pedido invalido', 400);
  }

  const [rows] = await pool.query('SELECT id, numero_orden, estado, cupon_id FROM pedidos WHERE id = ?', [orderId]);
  if (rows.length === 0) {
    throw new AppError('Pedido no encontrado', 404);
  }

  const orderRow = rows[0];
  const estadoAnterior = orderRow.estado;

  if (estadoAnterior === estado) {
    return getOrderById(orderId, { id: adminId, permisos: ['PEDIDOS_VER_TODOS'] });
  }

  if (estadoAnterior === 'CANCELADO') {
    throw new AppError('Un pedido cancelado no puede cambiar de estado nuevamente', 400);
  }

  let reversedItemsCount = 0;

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    await connection.query('UPDATE pedidos SET estado = ? WHERE id = ?', [estado, orderId]);
    await connection.query(
      `INSERT INTO historial_estados_pedido (id, pedido_id, estado_anterior, estado_nuevo, cambiado_por, comentario)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        uuidv4(),
        orderId,
        estadoAnterior,
        estado,
        adminId,
        comentario || (estado === 'CANCELADO' ? 'Cancelacion con reversion automatica de inventario' : 'Actualizacion de estado')
      ]
    );

    if (estado === 'CANCELADO') {
      const [details] = await connection.query(
        `SELECT dp.libro_id, dp.cantidad, dp.tipo_operacion, dp.formato_elegido, l.stock_fisico, l.estado AS libro_estado, f.requiere_stock
         FROM detalle_pedidos dp
         INNER JOIN libros l ON dp.libro_id = l.id
         INNER JOIN formatos f ON l.formato_id = f.id
         WHERE dp.pedido_id = ?
         FOR UPDATE`,
        [orderId]
      );

      for (const item of details) {
        if (item.formato_elegido === 'FISICO') {
          const nuevoStock = Number(item.stock_fisico) + Number(item.cantidad);
          const nextBookState = item.libro_estado === 'DESCONTINUADO' ? 'DESCONTINUADO' : 'DISPONIBLE';
          await connection.query(
            'UPDATE libros SET stock_fisico = ?, estado = ? WHERE id = ?',
            [nuevoStock, nextBookState, item.libro_id]
          );
          await connection.query(
            `INSERT INTO movimientos_inventario (id, libro_id, usuario_id, tipo_movimiento, cantidad, stock_anterior, stock_nuevo, motivo)
             VALUES (?, ?, ?, 'DEVOLUCION', ?, ?, ?, ?)`,
            [
              uuidv4(),
              item.libro_id,
              adminId,
              item.cantidad,
              item.stock_fisico,
              nuevoStock,
              `Reversion por cancelacion de pedido ${orderRow.numero_orden}`
            ]
          );
          reversedItemsCount += Number(item.cantidad);
        }
      }

      await connection.query(
        `UPDATE prestamos_alquileres
         SET estado = 'DEVUELTO', fecha_devolucion_real = NOW(),
             observaciones = CONCAT(COALESCE(observaciones, ''), ' [Anulado por cancelacion de pedido]')
         WHERE pedido_id = ? AND estado != 'DEVUELTO'`,
        [orderId]
      );

      await connection.query(
        `UPDATE pagos
         SET estado = CASE WHEN estado = 'APROBADO' THEN 'REEMBOLSADO' ELSE 'RECHAZADO' END
         WHERE pedido_id = ?`,
        [orderId]
      );

      await cancelOrderRoyalties(connection, orderId);

      await releaseOrderCouponInTx(connection, orderId, orderRow.cupon_id);
    } else if (['PAGADO', 'EN_PREPARACION', 'ENVIADO', 'ENTREGADO'].includes(estado)) {
      await recordRoyaltiesForOrder(connection, orderId);
    }

    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }

  await logAudit({
    usuarioId: adminId,
    accion: 'CAMBIAR_ESTADO_PEDIDO',
    entidad: 'pedidos',
    entidadId: orderId,
    detalle: {
      numero_orden: orderRow.numero_orden,
      estado_anterior: estadoAnterior,
      estado_nuevo: estado,
      unidades_revertidas: reversedItemsCount
    },
    ipOrigen
  });

  return getOrderById(orderId, { id: adminId, permisos: ['PEDIDOS_VER_TODOS'] });
}

async function listAllRentals({ estado }) {
  const conditions = [];
  const params = [];

  if (estado === 'VENCIDO') {
    conditions.push("((pa.estado = 'ACTIVO' AND pa.fecha_vencimiento < NOW()) OR pa.estado = 'VENCIDO')");
  } else if (estado === 'ACTIVO') {
    conditions.push("pa.estado = 'ACTIVO' AND pa.fecha_vencimiento >= NOW()");
  } else if (estado === 'DEVUELTO') {
    conditions.push("pa.estado = 'DEVUELTO'");
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const [rows] = await pool.query(
    `SELECT pa.*,
            u.nombre AS cliente_nombre, u.apellido AS cliente_apellido, u.email AS cliente_email,
            l.titulo AS libro_titulo, f.codigo AS formato, f.requiere_stock,
            p.numero_orden,
            GREATEST(0, DATEDIFF(COALESCE(pa.fecha_devolucion_real, NOW()), pa.fecha_vencimiento)) AS dias_mora
     FROM prestamos_alquileres pa
     INNER JOIN usuarios u ON pa.usuario_id = u.id
     INNER JOIN libros l ON pa.libro_id = l.id
     INNER JOIN formatos f ON l.formato_id = f.id
     LEFT JOIN pedidos p ON pa.pedido_id = p.id
     ${whereClause}
     ORDER BY pa.fecha_inicio DESC`,
    params
  );

  return rows.map((row) => {
    const diasMora = Number(row.dias_mora) || 0;
    const estadoEfectivo = row.estado === 'ACTIVO' && diasMora > 0 ? 'VENCIDO' : row.estado;
    const multaSugerida = diasMora * DAILY_LATE_FEE;
    return {
      ...row,
      dias_mora: diasMora,
      estado_efectivo: estadoEfectivo,
      multa_sugerida: multaSugerida,
      tarifa_mora_diaria: DAILY_LATE_FEE
    };
  });
}

async function returnRental(rentalId, { observaciones = null, multa = undefined }, adminId, ipOrigen) {
  const [rows] = await pool.query(
    `SELECT pa.*, f.requiere_stock, l.stock_fisico,
            GREATEST(0, DATEDIFF(NOW(), pa.fecha_vencimiento)) AS dias_mora
     FROM prestamos_alquileres pa
     INNER JOIN libros l ON pa.libro_id = l.id
     INNER JOIN formatos f ON l.formato_id = f.id
     WHERE pa.id = ?`,
    [rentalId]
  );

  if (rows.length === 0) {
    throw new AppError('Prestamo o alquiler no encontrado', 404);
  }

  const rental = rows[0];
  if (rental.estado === 'DEVUELTO') {
    throw new AppError('Este alquiler ya fue marcado como devuelto', 400);
  }

  const diasMora = Number(rental.dias_mora) || 0;
  const multaCalculada = multa !== undefined && multa !== null && multa !== ''
    ? Math.max(Number(multa) || 0, 0)
    : diasMora * DAILY_LATE_FEE;

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    await connection.query(
      "UPDATE prestamos_alquileres SET estado = 'DEVUELTO', fecha_devolucion_real = NOW(), multa = ?, observaciones = ? WHERE id = ?",
      [multaCalculada, observaciones, rentalId]
    );

    if (rental.formato_elegido === 'FISICO') {
      const nuevoStock = rental.stock_fisico + 1;
      await connection.query(
        "UPDATE libros SET stock_fisico = ?, estado = 'DISPONIBLE' WHERE id = ?",
        [nuevoStock, rental.libro_id]
      );
      await connection.query(
        `INSERT INTO movimientos_inventario (id, libro_id, usuario_id, tipo_movimiento, cantidad, stock_anterior, stock_nuevo, motivo)
         VALUES (?, ?, ?, 'DEVOLUCION', 1, ?, ?, 'Devolucion de alquiler')`,
        [uuidv4(), rental.libro_id, adminId, rental.stock_fisico, nuevoStock]
      );
    }

    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }

  await logAudit({
    usuarioId: adminId,
    accion: 'DEVOLUCION_ALQUILER',
    entidad: 'prestamos_alquileres',
    entidadId: rentalId,
    detalle: { dias_mora: diasMora, multa: multaCalculada },
    ipOrigen
  });

  const [updated] = await pool.query('SELECT * FROM prestamos_alquileres WHERE id = ?', [rentalId]);
  return updated[0];
}

async function adjustInventory(
  { libro_id, tipo = 'ENTRADA', cantidad, motivo, proveedor_id = null, documento_referencia = null },
  adminId,
  ipOrigen
) {
  const qty = Math.floor(Number(cantidad));
  if (!libro_id) {
    throw new AppError('Debes seleccionar un libro', 400);
  }
  if (Number.isNaN(qty) || qty <= 0) {
    throw new AppError('La cantidad debe ser un numero entero mayor a 0', 400);
  }
  if (!motivo || String(motivo).trim().length < 4) {
    throw new AppError('Ingresa un motivo descriptivo (min. 4 caracteres)', 400);
  }

  const normalizedType = String(tipo).toUpperCase();
  if (!['ENTRADA', 'SALIDA', 'DEVOLUCION'].includes(normalizedType)) {
    throw new AppError('Tipo de movimiento invalido', 400);
  }

  const connection = await pool.getConnection();
  let resultInfo;

  try {
    await connection.beginTransaction();

    const [rows] = await connection.query(
      `SELECT l.id, l.titulo, l.stock_fisico, l.estado, l.proveedor_id, f.requiere_stock
       FROM libros l
       INNER JOIN formatos f ON l.formato_id = f.id
       WHERE l.id = ?
       FOR UPDATE`,
      [libro_id]
    );

    if (rows.length === 0) {
      throw new AppError('Libro no encontrado', 404);
    }

    const book = rows[0];
    if (!book.requiere_stock) {
      throw new AppError('Este libro es exclusivamente digital y no maneja inventario fisico', 400);
    }

    let resolvedSupplierId = proveedor_id || book.proveedor_id || null;
    if (resolvedSupplierId) {
      const [supRows] = await connection.query('SELECT id FROM proveedores WHERE id = ?', [resolvedSupplierId]);
      if (supRows.length === 0) {
        throw new AppError('El proveedor seleccionado no existe', 404);
      }
    }

    const stockAnterior = Number(book.stock_fisico) || 0;
    let stockNuevo = stockAnterior;
    let dbMovementType = normalizedType;

    if (normalizedType === 'SALIDA') {
      if (stockAnterior < qty) {
        throw new AppError(`No puedes descontar ${qty} unidades; stock disponible: ${stockAnterior}`, 400);
      }
      stockNuevo = stockAnterior - qty;
      dbMovementType = 'AJUSTE';
    } else {
      stockNuevo = stockAnterior + qty;
    }

    const nextState = book.estado === 'DESCONTINUADO'
      ? 'DESCONTINUADO'
      : stockNuevo === 0
        ? 'AGOTADO'
        : 'DISPONIBLE';

    await connection.query(
      'UPDATE libros SET stock_fisico = ?, estado = ? WHERE id = ?',
      [stockNuevo, nextState, libro_id]
    );

    const movementReason = normalizedType === 'SALIDA'
      ? `Salida manual: ${String(motivo).trim()}`
      : String(motivo).trim();

    await connection.query(
      `INSERT INTO movimientos_inventario (id, libro_id, proveedor_id, usuario_id, tipo_movimiento, cantidad, stock_anterior, stock_nuevo, documento_referencia, motivo)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        uuidv4(),
        libro_id,
        resolvedSupplierId,
        adminId,
        dbMovementType,
        qty,
        stockAnterior,
        stockNuevo,
        documento_referencia ? String(documento_referencia).trim() : null,
        movementReason
      ]
    );

    await connection.commit();
    resultInfo = {
      libro_id,
      titulo: book.titulo,
      tipo: normalizedType,
      cantidad: qty,
      stock_anterior: stockAnterior,
      stock_nuevo: stockNuevo
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }

  await logAudit({
    usuarioId: adminId,
    accion: 'MOVIMIENTO_INVENTARIO_MANUAL',
    entidad: 'libros',
    entidadId: libro_id,
    detalle: resultInfo,
    ipOrigen
  });

  return resultInfo;
}

async function getInventoryHistory(limit = 50) {
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const [rows] = await pool.query(
    `SELECT m.*, l.titulo AS libro_titulo,
            u.nombre AS usuario_nombre, u.apellido AS usuario_apellido,
            pr.nombre_razon_social AS proveedor_nombre
     FROM movimientos_inventario m
     INNER JOIN libros l ON m.libro_id = l.id
     LEFT JOIN usuarios u ON m.usuario_id = u.id
     LEFT JOIN proveedores pr ON m.proveedor_id = pr.id
     ORDER BY m.creado_en DESC
     LIMIT ?`,
    [safeLimit]
  );
  return rows;
}

async function getAuditHistory(queryParams = {}) {
  const { limit = 50, accion = '', q = '', desde = '', hasta = '' } =
    typeof queryParams === 'object' && queryParams !== null ? queryParams : { limit: queryParams };

  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const conditions = [];
  const params = [];

  if (accion && String(accion).trim()) {
    conditions.push('a.accion = ?');
    params.push(String(accion).trim());
  }
  if (q && String(q).trim()) {
    const term = `%${String(q).trim()}%`;
    conditions.push('(u.email LIKE ? OR a.accion LIKE ? OR a.entidad LIKE ?)');
    params.push(term, term, term);
  }
  if (desde && String(desde).trim()) {
    conditions.push('DATE(a.creado_en) >= ?');
    params.push(String(desde).trim());
  }
  if (hasta && String(hasta).trim()) {
    conditions.push('DATE(a.creado_en) <= ?');
    params.push(String(hasta).trim());
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const [rows] = await pool.query(
    `SELECT a.*, u.email AS usuario_email, u.rol AS usuario_rol
     FROM auditoria_acciones a
     LEFT JOIN usuarios u ON a.usuario_id = u.id
     ${whereClause}
     ORDER BY a.creado_en DESC
     LIMIT ?`,
    [...params, safeLimit]
  );
  return rows;
}

async function getOrderInvoice(orderId, userOrId) {
  const userId = typeof userOrId === 'object' ? userOrId.id : userOrId;
  const userPerms = typeof userOrId === 'object' ? (userOrId.permisos || []) : [];

  const [orders] = await pool.query(
    `SELECT p.*, u.nombre AS cliente_nombre, u.apellido AS cliente_apellido,
            u.email AS cliente_email, u.telefono AS cliente_telefono,
            u.documento_identidad AS cliente_documento
     FROM pedidos p
     INNER JOIN usuarios u ON p.usuario_id = u.id
     WHERE p.id = ?`,
    [orderId]
  );

  if (orders.length === 0) {
    throw new AppError('Pedido no encontrado', 404);
  }

  const order = orders[0];
  if (!userPerms.includes('PEDIDOS_VER_TODOS') && order.usuario_id !== userId) {
    throw new AppError('No tienes permisos para consultar esta factura', 403);
  }

  const [facturas] = await pool.query('SELECT * FROM facturas WHERE pedido_id = ?', [orderId]);
  if (facturas.length === 0) {
    throw new AppError('Factura no encontrada para este pedido', 404);
  }

  const [items] = await pool.query(
    `SELECT dp.*, l.titulo, l.isbn, f.nombre AS formato_nombre, f.codigo AS formato
     FROM detalle_pedidos dp
     INNER JOIN libros l ON dp.libro_id = l.id
     INNER JOIN formatos f ON l.formato_id = f.id
     WHERE dp.pedido_id = ?`,
    [orderId]
  );

  const [pagos] = await pool.query('SELECT * FROM pagos WHERE pedido_id = ?', [orderId]);

  return {
    libreria: {
      nombre: 'Libreria Virtual Danzara',
      nit: '901.450.320-1',
      regimen: 'Regimen Comun - Venta de Libros',
      direccion: 'Carrera 5 # 12-34, Centro',
      telefono: '+57 310 555 0198',
      correo: 'contacto@libreriadanzara.com'
    },
    factura: facturas[0],
    pedido: {
      id: order.id,
      numero_orden: order.numero_orden,
      cupon_codigo: order.cupon_codigo || null,
      subtotal: Number(order.subtotal) || 0,
      descuento: Number(order.descuento) || 0,
      estado: order.estado,
      direccion_envio: order.direccion_envio,
      ciudad: order.ciudad,
      notas: order.notas,
      creado_en: order.creado_en
    },
    cliente: {
      nombre: `${order.cliente_nombre} ${order.cliente_apellido}`.trim(),
      email: order.cliente_email,
      telefono: order.cliente_telefono,
      documento_identidad: order.cliente_documento
    },
    pago: pagos[0] || null,
    items: items.map((item) => ({
      ...item,
      iva_porcentaje: 0
    }))
  };
}

async function getMyLibrary(usuarioId) {
  const hasDocExpr = '((l.contenido_digital IS NOT NULL AND CHAR_LENGTH(l.contenido_digital) > 0) OR (l.archivo_digital_url IS NOT NULL AND CHAR_LENGTH(l.archivo_digital_url) > 0))';

  const [purchased] = await pool.query(
    `SELECT DISTINCT l.id AS libro_id, l.titulo, l.portada_url, a.nombre AS autor_nombre,
            'COMPRA' AS tipo_acceso, NULL AS fecha_vencimiento, 'ACTIVO' AS estado_acceso,
            ${hasDocExpr} AS tiene_contenido_digital,
            COALESCE(pl.porcentaje, 0) AS progreso_porcentaje,
            COALESCE(pl.capitulo_actual, 0) AS capitulo_actual
     FROM detalle_pedidos dp
     INNER JOIN pedidos p ON dp.pedido_id = p.id
     INNER JOIN libros l ON dp.libro_id = l.id
     LEFT JOIN autores a ON l.autor_id = a.id
     LEFT JOIN progreso_lectura pl ON pl.usuario_id = ? AND pl.libro_id = l.id
     WHERE p.usuario_id = ? AND dp.tipo_operacion = 'COMPRA' AND dp.formato_elegido = 'DIGITAL'
       AND p.estado IN ('PAGADO', 'EN_PREPARACION', 'ENVIADO', 'ENTREGADO')`,
    [usuarioId, usuarioId]
  );

  const [rented] = await pool.query(
    `SELECT pa.libro_id, l.titulo, l.portada_url, a.nombre AS autor_nombre,
            'ALQUILER' AS tipo_acceso, pa.fecha_vencimiento,
            CASE WHEN pa.fecha_vencimiento >= NOW() AND pa.estado = 'ACTIVO' THEN 'ACTIVO' ELSE 'VENCIDO' END AS estado_acceso,
            ${hasDocExpr} AS tiene_contenido_digital,
            COALESCE(pl.porcentaje, 0) AS progreso_porcentaje,
            COALESCE(pl.capitulo_actual, 0) AS capitulo_actual
     FROM prestamos_alquileres pa
     INNER JOIN libros l ON pa.libro_id = l.id
     LEFT JOIN autores a ON l.autor_id = a.id
     LEFT JOIN progreso_lectura pl ON pl.usuario_id = ? AND pl.libro_id = l.id
     WHERE pa.usuario_id = ? AND pa.formato_elegido = 'DIGITAL'
     ORDER BY pa.fecha_inicio DESC`,
    [usuarioId, usuarioId]
  );

  const [ownBooks] = await pool.query(
    `SELECT l.id AS libro_id, l.titulo, l.portada_url, a.nombre AS autor_nombre,
            'PROPIO' AS tipo_acceso, NULL AS fecha_vencimiento, 'ACTIVO' AS estado_acceso,
            ${hasDocExpr} AS tiene_contenido_digital,
            COALESCE(pl.porcentaje, 0) AS progreso_porcentaje,
            COALESCE(pl.capitulo_actual, 0) AS capitulo_actual
     FROM libros l
     LEFT JOIN autores a ON l.autor_id = a.id
     LEFT JOIN progreso_lectura pl ON pl.usuario_id = ? AND pl.libro_id = l.id
     WHERE l.publicado_por = ? AND l.estado != 'DESCONTINUADO'
     ORDER BY l.creado_en DESC`,
    [usuarioId, usuarioId]
  );

  return [...ownBooks, ...purchased, ...rented];
}

function detectBookDocumentMode(book) {
  const ref = String(book.archivo_digital_url || '').trim().toLowerCase();
  if (ref.startsWith('private://documents/') && ref.endsWith('.pdf')) return 'PDF';
  if (ref.startsWith('private://documents/') && ref.endsWith('.docx')) return 'DOCX';
  if (book.contenido_digital && String(book.contenido_digital).trim()) return 'TEXT';
  return null;
}

async function authorizeBookReaderAccess(bookId, user) {
  const [books] = await pool.query(
    `SELECT l.id, l.titulo, l.isbn, l.archivo_digital_url, l.contenido_digital, l.portada_url,
            l.publicado_por, l.modalidad_oferta, l.estado_aprobacion,
            a.nombre AS autor_nombre, e.nombre AS editorial_nombre,
            CASE WHEN l.publicado_por IS NULL THEN 'Libreria Danzara' ELSE CONCAT(pub.nombre, ' ', pub.apellido) END AS publicador_nombre
     FROM libros l
     LEFT JOIN autores a ON l.autor_id = a.id
     LEFT JOIN editoriales e ON l.editorial_id = e.id
     LEFT JOIN usuarios pub ON l.publicado_por = pub.id
     WHERE l.id = ?`,
    [bookId]
  );

  if (books.length === 0) {
    throw new AppError('Libro no encontrado', 404);
  }

  const book = books[0];
  const documentMode = detectBookDocumentMode(book);
  if (!documentMode) {
    throw new AppError('Este libro aun no tiene un documento PDF/Word ni contenido digital cargado para el visor', 404);
  }

  const userPerms = user.permisos || [];
  const canModerate = userPerms.some((p) => ['CATALOGO_EDITAR', 'CATALOGO_APROBAR'].includes(p));
  let accessType = null;
  let expiresAt = null;

  if (book.publicado_por && book.publicado_por === user.id) {
    accessType = 'PROPIETARIO';
  } else if (canModerate) {
    accessType = 'ADMINISTRACION';
  } else if (book.modalidad_oferta === 'COMPARTIDO') {
    if (book.estado_aprobacion !== 'APROBADO') {
      throw new AppError('Esta obra aun se encuentra en revision editorial', 403);
    }
    if (!userPerms.includes('LEER_LIBROS_DIGITALES')) {
      throw new AppError('Tu rol actual no tiene habilitado el lector digital de cliente', 403);
    }
    accessType = 'COMPARTIDO';
  } else {
    const [purchases] = await pool.query(
      `SELECT dp.id FROM detalle_pedidos dp
       INNER JOIN pedidos p ON dp.pedido_id = p.id
       WHERE p.usuario_id = ? AND dp.libro_id = ? AND dp.tipo_operacion = 'COMPRA'
         AND dp.formato_elegido = 'DIGITAL'
         AND p.estado IN ('PAGADO', 'EN_PREPARACION', 'ENVIADO', 'ENTREGADO')
       LIMIT 1`,
      [user.id, bookId]
    );

    if (purchases.length > 0) {
      accessType = 'COMPRA';
    } else {
      const [rentals] = await pool.query(
        `SELECT id, fecha_vencimiento FROM prestamos_alquileres
         WHERE usuario_id = ? AND libro_id = ? AND formato_elegido = 'DIGITAL'
           AND estado = 'ACTIVO' AND fecha_vencimiento >= NOW()
         ORDER BY fecha_vencimiento DESC LIMIT 1`,
        [user.id, bookId]
      );
      if (rentals.length > 0) {
        accessType = 'ALQUILER';
        expiresAt = rentals[0].fecha_vencimiento;
      }
    }
  }

  if (!accessType) {
    throw new AppError('No tienes una compra o alquiler vigente para leer este libro', 403);
  }

  return { book, documentMode, accessType, expiresAt };
}

async function getBookForReader(bookId, user, ipOrigen) {
  const { book, documentMode, accessType, expiresAt } = await authorizeBookReaderAccess(bookId, user);

  await logAudit({
    usuarioId: user.id,
    accion: 'LECTURA_LIBRO_DIGITAL',
    entidad: 'libros',
    entidadId: bookId,
    detalle: { titulo: book.titulo, tipo_acceso: accessType, modo_documento: documentMode },
    ipOrigen
  });

  const [progressRows] = await pool.query(
    'SELECT capitulo_actual, porcentaje, tema, tamano_fuente, actualizado_en FROM progreso_lectura WHERE usuario_id = ? AND libro_id = ?',
    [user.id, bookId]
  );
  const progreso = progressRows.length > 0
    ? {
        capitulo_actual: Number(progressRows[0].capitulo_actual) || 0,
        porcentaje: Number(progressRows[0].porcentaje) || 0,
        tema: progressRows[0].tema || 'DIA',
        tamano_fuente: Number(progressRows[0].tamano_fuente) || 17,
        actualizado_en: progressRows[0].actualizado_en
      }
    : {
        capitulo_actual: 0,
        porcentaje: 0,
        tema: 'DIA',
        tamano_fuente: 17,
        actualizado_en: null
      };

  const { archivo_digital_url, ...safeBook } = book;

  return {
    libro: {
      ...safeBook,
      document_mode: documentMode,
      contenido_digital: documentMode === 'TEXT' ? book.contenido_digital : null
    },
    acceso: { tipo: accessType, fecha_vencimiento: expiresAt },
    lector: {
      nombre: `${user.nombre} ${user.apellido}`.trim(),
      email: user.email
    },
    progreso
  };
}

async function getBookProtectedDocument(bookId, user) {
  const { book, documentMode } = await authorizeBookReaderAccess(bookId, user);
  if (documentMode !== 'PDF' && documentMode !== 'DOCX') {
    throw new AppError('Este libro no tiene un archivo PDF o Word asociado', 404);
  }

  const fileName = String(book.archivo_digital_url).replace('private://documents/', '');
  const docsRoot = path.resolve(__dirname, '../../storage/documents');
  const fullPath = path.resolve(docsRoot, fileName);

  if (!fullPath.startsWith(docsRoot + path.sep) || !fs.existsSync(fullPath)) {
    throw new AppError('El documento protegido no se encuentra disponible en almacenamiento', 404);
  }

  const buffer = fs.readFileSync(fullPath);

  if (documentMode === 'PDF') {
    return { mode: 'PDF', buffer };
  }

  const mammoth = require('mammoth');
  const result = await mammoth.convertToHtml({ buffer });
  const sanitizedHtml = String(result.value || '')
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
    .replace(/\son\w+\s*=\s*(['"]).*?\1/gi, '');

  return { mode: 'DOCX', html: sanitizedHtml };
}

async function saveReadingProgress(bookId, usuarioId, { capitulo_actual = 0, porcentaje = 0, tema = 'DIA', tamano_fuente = 17 }) {
  const validThemes = ['DIA', 'SEPIA', 'NOCHE'];
  const safeTema = validThemes.includes(String(tema).toUpperCase()) ? String(tema).toUpperCase() : 'DIA';
  const safeCapitulo = Math.max(Math.floor(Number(capitulo_actual) || 0), 0);
  const safePorcentaje = Math.min(Math.max(Number(porcentaje) || 0, 0), 100);
  const safeFuente = Math.min(Math.max(Math.floor(Number(tamano_fuente) || 17), 14), 26);

  const [books] = await pool.query('SELECT id FROM libros WHERE id = ?', [bookId]);
  if (books.length === 0) {
    throw new AppError('Libro no encontrado', 404);
  }

  await pool.query(
    `INSERT INTO progreso_lectura (usuario_id, libro_id, capitulo_actual, porcentaje, tema, tamano_fuente)
     VALUES (?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       capitulo_actual = VALUES(capitulo_actual),
       porcentaje = VALUES(porcentaje),
       tema = VALUES(tema),
       tamano_fuente = VALUES(tamano_fuente)`,
    [usuarioId, bookId, safeCapitulo, safePorcentaje, safeTema, safeFuente]
  );

  return {
    capitulo_actual: safeCapitulo,
    porcentaje: safePorcentaje,
    tema: safeTema,
    tamano_fuente: safeFuente
  };
}

async function logReaderSecurityEvent(bookId, user, evento, ipOrigen) {
  await authorizeBookReaderAccess(bookId, user);
  await logAudit({
    usuarioId: user.id,
    accion: 'ALERTA_SEGURIDAD_LECTOR',
    entidad: 'libros',
    entidadId: bookId,
    detalle: { evento: String(evento || 'INTENTO_CAPTURA').slice(0, 80) },
    ipOrigen
  });
}

function maskClientNameForProvider(nombre, apellido) {
  const n = String(nombre || '').trim();
  const a = String(apellido || '').trim();
  const maskedN = n ? `${n.slice(0, 2)}***` : 'Cl***';
  const maskedA = a ? `${a.slice(0, 1)}.` : '';
  return `${maskedN} ${maskedA}`.trim();
}

async function listProviderOrders(providerUserId, { estado = null } = {}) {
  const [provRows] = await pool.query('SELECT id, nombre_razon_social FROM proveedores WHERE usuario_id = ? LIMIT 1', [providerUserId]);
  const proveedorId = provRows[0]?.id || null;

  const ownerCond = proveedorId
    ? '(l.publicado_por = ? OR l.proveedor_id = ?)'
    : 'l.publicado_por = ?';
  const baseParams = proveedorId ? [providerUserId, proveedorId] : [providerUserId];

  const conditions = [ownerCond];
  const params = [...baseParams];
  if (estado) {
    conditions.push('p.estado = ?');
    params.push(estado);
  } else {
    conditions.push("p.estado != 'CANCELADO'");
  }

  const [orders] = await pool.query(
    `SELECT DISTINCT p.id, p.numero_orden, p.estado, p.total, p.direccion_envio, p.ciudad, p.notas, p.creado_en,
            u.nombre AS cliente_nombre, u.apellido AS cliente_apellido, u.telefono AS cliente_telefono,
            pg.metodo_pago, pg.estado AS estado_pago, f.numero_factura
     FROM pedidos p
     INNER JOIN detalle_pedidos dp ON dp.pedido_id = p.id
     INNER JOIN libros l ON dp.libro_id = l.id
     INNER JOIN usuarios u ON p.usuario_id = u.id
     LEFT JOIN pagos pg ON pg.pedido_id = p.id
     LEFT JOIN facturas f ON f.pedido_id = p.id
     WHERE ${conditions.join(' AND ')}
     ORDER BY FIELD(p.estado, 'PAGADO', 'EN_PREPARACION', 'ENVIADO', 'PENDIENTE', 'ENTREGADO', 'CANCELADO'), p.creado_en DESC`,
    params
  );

  if (orders.length === 0) {
    return {
      resumen: { total: 0, por_preparar: 0, en_preparacion: 0, enviados: 0, entregados: 0, pendientes_gestion: 0 },
      pedidos: []
    };
  }

  const orderIds = orders.map((o) => o.id);
  const placeholders = orderIds.map(() => '?').join(',');

  const [itemRows] = await pool.query(
    `SELECT dp.id, dp.pedido_id, dp.libro_id, dp.tipo_operacion, dp.formato_elegido, dp.dias_alquiler_elegidos, dp.cantidad, dp.precio_unitario, dp.subtotal,
            l.titulo, l.isbn
     FROM detalle_pedidos dp
     INNER JOIN libros l ON dp.libro_id = l.id
     WHERE dp.pedido_id IN (${placeholders}) AND ${ownerCond}`,
    [...orderIds, ...baseParams]
  );

  const [histRows] = await pool.query(
    `SELECT h.pedido_id, h.estado_anterior, h.estado_nuevo, h.comentario, h.creado_en,
            u.nombre, u.apellido
     FROM historial_estados_pedido h
     LEFT JOIN usuarios u ON h.cambiado_por = u.id
     WHERE h.pedido_id IN (${placeholders})
     ORDER BY h.creado_en ASC`,
    orderIds
  );

  const itemsByOrder = new Map();
  for (const it of itemRows) {
    if (!itemsByOrder.has(it.pedido_id)) itemsByOrder.set(it.pedido_id, []);
    itemsByOrder.get(it.pedido_id).push(it);
  }

  const histByOrder = new Map();
  for (const h of histRows) {
    if (!histByOrder.has(h.pedido_id)) histByOrder.set(h.pedido_id, []);
    histByOrder.get(h.pedido_id).push(h);
  }

  const enriched = orders.map((o) => {
    const items = itemsByOrder.get(o.id) || [];
    const tieneFisicos = items.some((it) => it.formato_elegido === 'FISICO');
    return {
      id: o.id,
      numero_orden: o.numero_orden,
      estado: o.estado,
      total: o.total,
      metodo_pago: o.metodo_pago,
      estado_pago: o.estado_pago,
      numero_factura: o.numero_factura,
      creado_en: o.creado_en,
      tiene_fisicos: tieneFisicos,
      cliente: tieneFisicos
        ? `${o.cliente_nombre || ''} ${o.cliente_apellido || ''}`.trim()
        : maskClientNameForProvider(o.cliente_nombre, o.cliente_apellido),
      cliente_telefono: tieneFisicos ? (o.cliente_telefono || null) : null,
      direccion_envio: tieneFisicos ? o.direccion_envio : 'Entrega digital en plataforma',
      ciudad: tieneFisicos ? o.ciudad : null,
      notas: tieneFisicos ? o.notas : null,
      items,
      historial_estados: histByOrder.get(o.id) || []
    };
  });

  const resumen = {
    total: enriched.length,
    por_preparar: enriched.filter((o) => o.estado === 'PAGADO').length,
    en_preparacion: enriched.filter((o) => o.estado === 'EN_PREPARACION').length,
    enviados: enriched.filter((o) => o.estado === 'ENVIADO').length,
    entregados: enriched.filter((o) => o.estado === 'ENTREGADO').length,
    pendientes_gestion: enriched.filter((o) => ['PAGADO', 'EN_PREPARACION', 'ENVIADO'].includes(o.estado)).length
  };

  return { resumen, pedidos: enriched };
}

async function updateProviderOrderStatus(orderId, { estado, comentario = null }, providerUserId, ipOrigen) {
  const allowedTargets = ['EN_PREPARACION', 'ENVIADO', 'ENTREGADO'];
  if (!allowedTargets.includes(estado)) {
    throw new AppError('Como proveedor solo puedes actualizar el pedido a EN_PREPARACION, ENVIADO o ENTREGADO', 400);
  }

  const [provRows] = await pool.query('SELECT id FROM proveedores WHERE usuario_id = ? LIMIT 1', [providerUserId]);
  const proveedorId = provRows[0]?.id || null;

  const ownerCond = proveedorId
    ? '(l.publicado_por = ? OR l.proveedor_id = ?)'
    : 'l.publicado_por = ?';
  const ownerParams = proveedorId ? [providerUserId, proveedorId] : [providerUserId];

  const [ownedRows] = await pool.query(
    `SELECT dp.id
     FROM detalle_pedidos dp
     INNER JOIN libros l ON dp.libro_id = l.id
     WHERE dp.pedido_id = ? AND ${ownerCond}
     LIMIT 1`,
    [orderId, ...ownerParams]
  );

  if (ownedRows.length === 0) {
    throw new AppError('No tienes libros asociados a este pedido para gestionar su envio', 403);
  }

  const [orders] = await pool.query('SELECT id, numero_orden, estado FROM pedidos WHERE id = ?', [orderId]);
  if (orders.length === 0) {
    throw new AppError('Pedido no encontrado', 404);
  }

  const current = orders[0];
  if (current.estado === 'PENDIENTE') {
    throw new AppError('No puedes despachar un pedido cuyo pago aun esta pendiente', 400);
  }
  if (current.estado === 'CANCELADO') {
    throw new AppError('Este pedido fue cancelado y no admite cambios de estado', 400);
  }
  if (current.estado === 'ENTREGADO') {
    throw new AppError('Este pedido ya figura como entregado', 400);
  }
  if (current.estado === estado) {
    throw new AppError(`El pedido ya se encuentra en estado ${estado}`, 400);
  }

  const allowedTransitions = {
    PAGADO: ['EN_PREPARACION', 'ENVIADO', 'ENTREGADO'],
    EN_PREPARACION: ['ENVIADO', 'ENTREGADO'],
    ENVIADO: ['ENTREGADO']
  };
  const validNext = allowedTransitions[current.estado] || [];
  if (!validNext.includes(estado)) {
    throw new AppError(
      `Transicion de estado no permitida: no puedes pasar un pedido de ${current.estado} a ${estado}`,
      400
    );
  }

  const defaultComments = {
    EN_PREPARACION: 'Pedido recibido por el proveedor y en preparacion para despacho',
    ENVIADO: 'Pedido despachado por el proveedor rumbo a la direccion de entrega',
    ENTREGADO: 'Pedido entregado satisfactoriamente al cliente'
  };

  const finalComment = comentario && String(comentario).trim()
    ? String(comentario).trim().slice(0, 250)
    : defaultComments[estado];

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    await connection.query('UPDATE pedidos SET estado = ? WHERE id = ?', [estado, orderId]);
    await connection.query(
      `INSERT INTO historial_estados_pedido (id, pedido_id, estado_anterior, estado_nuevo, cambiado_por, comentario)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [uuidv4(), orderId, current.estado, estado, providerUserId, finalComment]
    );

    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }

  await logAudit({
    usuarioId: providerUserId,
    accion: 'ACTUALIZAR_ESTADO_PEDIDO_PROVEEDOR',
    entidad: 'pedidos',
    entidadId: orderId,
    detalle: {
      numero_orden: current.numero_orden,
      estado_anterior: current.estado,
      estado_nuevo: estado,
      comentario: finalComment
    },
    ipOrigen
  });

  return getOrderById(orderId, { id: providerUserId, permisos: ['PEDIDOS_VER_TODOS'] });
}

module.exports = {
  validatePaymentDetails,
  createOrder,
  createMercadoPagoCheckout,
  verifyMercadoPagoOrder,
  processMercadoPagoWebhook,
  getMyOrders,
  getMyRentals,
  getMyLibrary,
  getBookForReader,
  getBookProtectedDocument,
  saveReadingProgress,
  logReaderSecurityEvent,
  getOrderById,
  getOrderInvoice,
  listAllOrders,
  listAllRentals,
  listProviderOrders,
  updateProviderOrderStatus,
  updateOrderStatus,
  returnRental,
  adjustInventory,
  getInventoryHistory,
  getAuditHistory
};
