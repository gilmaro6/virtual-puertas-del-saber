const AppError = require('../utils/appError');

const MP_API_BASE = 'https://api.mercadopago.com';

function getGatewayConfig() {
  const accessToken = String(process.env.MP_ACCESS_TOKEN || '').trim();
  const publicKey = String(process.env.MP_PUBLIC_KEY || '').trim();
  const sandbox = String(process.env.MP_SANDBOX || 'true').toLowerCase() !== 'false';

  return {
    provider: 'MERCADOPAGO',
    enabled: Boolean(accessToken),
    sandbox,
    publicKey: publicKey || null
  };
}

function buildPreferenceItems(order, items) {
  const orderTotal = Math.round(Number(order.total) || 0);
  const hasDiscount = Number(order.descuento) > 0;

  if (!hasDiscount && Array.isArray(items) && items.length > 0) {
    const mapped = items.map((item) => {
      const fmt = item.formato_elegido || item.formato || 'DIGITAL';
      const rentalSuffix = item.tipo_operacion === 'ALQUILER' && item.dias_alquiler_elegidos
        ? ` · ${item.dias_alquiler_elegidos} dias`
        : '';
      return {
        id: String(item.libro_id),
        title: String(item.titulo || 'Libro Libreria Danzara').slice(0, 120),
        description: `${item.tipo_operacion} (${fmt}${rentalSuffix})`,
        quantity: Number(item.cantidad) || 1,
        currency_id: 'COP',
        unit_price: Math.round(Number(item.precio_unitario) || 0)
      };
    });
    const sum = mapped.reduce((acc, it) => acc + it.unit_price * it.quantity, 0);
    if (sum === orderTotal) {
      return mapped;
    }
  }

  return [
    {
      id: String(order.numero_orden),
      title: `Pedido ${order.numero_orden} - Libreria Virtual Danzara`,
      description: `${(items || []).length} articulo(s)${order.cupon_codigo ? ` · Cupon ${order.cupon_codigo}` : ''}`,
      quantity: 1,
      currency_id: 'COP',
      unit_price: orderTotal
    }
  ];
}

function buildBackUrl(baseUrl, mpOutcome, orderId) {
  const url = new URL(baseUrl);
  url.searchParams.set('mp_outcome', mpOutcome);
  url.searchParams.set('order_id', orderId);
  return url.toString();
}

async function createMercadoPagoPreference(
  { order, items, payerEmail, returnPageUrl, notificationUrl = null },
  fetchImpl = global.fetch
) {
  const { enabled, sandbox } = getGatewayConfig();
  if (!enabled) {
    throw new AppError(
      'La pasarela de pagos Mercado Pago no esta disponible en este momento. Verifica la configuracion de credenciales en el servidor.',
      503
    );
  }

  const accessToken = String(process.env.MP_ACCESS_TOKEN || '').trim();
  const fallbackBase = `${String(process.env.FRONTEND_BASE_URL || 'http://localhost:3000').replace(/\/+$/, '')}/index.html`;
  const cleanReturnUrl = returnPageUrl || fallbackBase;

  const successUrl = buildBackUrl(cleanReturnUrl, 'success', order.id);
  const failureUrl = buildBackUrl(cleanReturnUrl, 'failure', order.id);
  const pendingUrl = buildBackUrl(cleanReturnUrl, 'pending', order.id);

  const body = {
    external_reference: order.numero_orden,
    items: buildPreferenceItems(order, items),
    payer: payerEmail ? { email: String(payerEmail).trim() } : undefined,
    statement_descriptor: 'LIBRERIA DANZARA',
    back_urls: {
      success: successUrl,
      failure: failureUrl,
      pending: pendingUrl
    },
    metadata: {
      order_id: order.id,
      numero_orden: order.numero_orden
    }
  };

  if (successUrl.startsWith('https://')) {
    body.auto_return = 'approved';
  }
  if (notificationUrl && notificationUrl.startsWith('https://')) {
    body.notification_url = notificationUrl;
  }

  const response = await fetchImpl(`${MP_API_BASE}/checkout/preferences`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body)
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.id) {
    const providerMessage = payload.message || payload.error || `HTTP ${response.status}`;
    throw new AppError(`Error al crear preferencia en Mercado Pago: ${providerMessage}`, 502);
  }

  return {
    preference_id: payload.id,
    init_point: payload.init_point,
    sandbox_init_point: payload.sandbox_init_point,
    checkout_url: sandbox ? (payload.sandbox_init_point || payload.init_point) : payload.init_point
  };
}

function normalizeMercadoPagoPayment(data) {
  return {
    id: String(data.id),
    status: String(data.status || '').toLowerCase(),
    status_detail: data.status_detail || null,
    transaction_amount: Number(data.transaction_amount),
    currency_id: data.currency_id || null,
    external_reference: data.external_reference || null,
    payment_method_id: data.payment_method_id || null,
    payment_type_id: data.payment_type_id || null,
    date_approved: data.date_approved || null,
    live_mode: Boolean(data.live_mode)
  };
}

async function fetchMercadoPagoPayment(paymentId, fetchImpl = global.fetch) {
  const { enabled } = getGatewayConfig();
  if (!enabled) {
    throw new AppError(
      'La pasarela de pagos Mercado Pago no esta disponible en este momento. Verifica la configuracion de credenciales en el servidor.',
      503
    );
  }

  const cleanId = String(paymentId || '').trim();
  if (!/^\d+$/.test(cleanId)) {
    throw new AppError('Identificador de transaccion de Mercado Pago invalido', 400);
  }

  const accessToken = String(process.env.MP_ACCESS_TOKEN || '').trim();
  const response = await fetchImpl(`${MP_API_BASE}/v1/payments/${cleanId}`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    }
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.id) {
    const providerMsg = data.message || data.error || `HTTP ${response.status}`;
    throw new AppError(`No fue posible verificar el pago en Mercado Pago (${providerMsg})`, 400);
  }

  return normalizeMercadoPagoPayment(data);
}

async function searchLatestMercadoPagoPaymentByReference(externalReference, fetchImpl = global.fetch) {
  const { enabled } = getGatewayConfig();
  if (!enabled) {
    throw new AppError(
      'La pasarela de pagos Mercado Pago no esta disponible en este momento. Verifica la configuracion de credenciales en el servidor.',
      503
    );
  }

  const cleanRef = String(externalReference || '').trim();
  if (!cleanRef) {
    return null;
  }

  const accessToken = String(process.env.MP_ACCESS_TOKEN || '').trim();
  const url = `${MP_API_BASE}/v1/payments/search?external_reference=${encodeURIComponent(cleanRef)}&sort=date_created&criteria=desc`;
  const response = await fetchImpl(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    }
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const providerMsg = data.message || data.error || `HTTP ${response.status}`;
    throw new AppError(`No fue posible consultar el estado del pago en Mercado Pago (${providerMsg})`, 502);
  }

  const results = Array.isArray(data.results) ? data.results.filter((p) => p && p.id) : [];
  if (results.length === 0) {
    return null;
  }

  const approved = results.find((p) => String(p.status || '').toLowerCase() === 'approved');
  return normalizeMercadoPagoPayment(approved || results[0]);
}

module.exports = {
  getGatewayConfig,
  buildPreferenceItems,
  createMercadoPagoPreference,
  fetchMercadoPagoPayment,
  searchLatestMercadoPagoPaymentByReference
};
