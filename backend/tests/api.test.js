const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const jwt = require('jsonwebtoken');

const {
  getJwtSecret,
  optionalVerifyToken,
  requireRole,
  requirePermission
} = require('../src/middlewares/authMiddleware');
const { extractDocumentContent, saveUploadedDocument } = require('../src/services/bookService');
const { resolveChosenFormat, resolveRentalDays, calculateRentalTotal } = require('../src/services/cartService');
const { validatePaymentDetails } = require('../src/services/orderService');
const {
  validatePercentageProposal,
  resolvePercentageDecision,
  calculateRoyaltySplit,
  calculateOrderRoyaltyAllocations
} = require('../src/services/royaltyService');
const { generateCaptcha, verifyCaptcha, hashCaptchaAnswer } = require('../src/services/authService');
const { calculateCouponDiscount, calculateScopedCouponDiscount } = require('../src/services/couponService');
const {
  getGatewayConfig,
  buildPreferenceItems,
  createMercadoPagoPreference,
  fetchMercadoPagoPayment,
  searchLatestMercadoPagoPaymentByReference
} = require('../src/services/paymentGatewayService');
const {
  validateRegister,
  validateResetPassword,
  validateBookPayload,
  validateOrderPayload,
  validateCouponPayload
} = require('../src/middlewares/validators');
const { notFoundHandler, errorHandler } = require('../src/middlewares/errorHandler');
const { openApiSpec } = require('../src/config/openapi');

test('requirePermission permite acceso cuando el usuario tiene el permiso', () => {
  const middleware = requirePermission('DASHBOARD_VER');
  const req = { user: { permisos: ['DASHBOARD_VER', 'CATALOGO_APROBAR'] } };
  let calledWith;
  middleware(req, {}, (err) => {
    calledWith = err;
  });
  assert.equal(calledWith, undefined);
});

test('requirePermission rechaza con 403 cuando falta el permiso', () => {
  const middleware = requirePermission('ROLES_PERMISOS_GESTIONAR');
  const req = { user: { permisos: ['COMPRAR_LIBROS'] } };
  let capturedErr;
  middleware(req, {}, (err) => {
    capturedErr = err;
  });
  assert.ok(capturedErr);
  assert.equal(capturedErr.statusCode, 403);
});

test('requirePermission bloquea ADMIN sin permisos de cliente o publicacion y bloquea CLIENTE en rutas administrativas', () => {
  const adminPerms = [
    'PANEL_ADMIN_ACCESO',
    'DASHBOARD_VER',
    'CATALOGO_ELIMINAR',
    'PARAMETRIZACION_GESTIONAR',
    'PROVEEDORES_GESTIONAR',
    'CATALOGO_APROBAR',
    'LIQUIDACIONES_GESTIONAR',
    'USUARIOS_VER',
    'ROLES_PERMISOS_GESTIONAR',
    'PEDIDOS_VER_TODOS',
    'AUDITORIA_VER'
  ];

  // ADMIN no puede comprar, alquilar ni registrar libros directamente (SEG-09)
  for (const perm of ['COMPRAR_LIBROS', 'ALQUILAR_LIBROS', 'PUBLICAR_LIBROS_PROPIOS', 'CATALOGO_CREAR', 'CATALOGO_EDITAR']) {
    let err;
    requirePermission(perm)({ user: { id: 'adm-1', rol: 'ADMIN', permisos: adminPerms } }, {}, (e) => { err = e; });
    assert.equal(err.statusCode, 403, `ADMIN debe recibir 403 para ${perm}`);
  }

  // PROVEEDOR solo publica libros propios y consulta sus regalias; no aprueba ni liquida
  const providerPerms = ['PUBLICAR_LIBROS_PROPIOS'];
  let okProv;
  requirePermission('PUBLICAR_LIBROS_PROPIOS')({ user: { id: 'prov-1', rol: 'PROVEEDOR', permisos: providerPerms } }, {}, (e) => {
    okProv = e;
  });
  assert.equal(okProv, undefined);

  for (const perm of ['CATALOGO_APROBAR', 'LIQUIDACIONES_GESTIONAR', 'USUARIOS_VER', 'COMPRAR_LIBROS']) {
    let err;
    requirePermission(perm)({ user: { id: 'prov-1', rol: 'PROVEEDOR', permisos: providerPerms } }, {}, (e) => { err = e; });
    assert.equal(err.statusCode, 403, `PROVEEDOR debe recibir 403 para ${perm}`);
  }
});

test('optionalVerifyToken deja continuar anonimos sin header y rechaza Bearer manipulado con 401', async () => {
  let errAnon;
  const anonReq = { headers: {} };
  await optionalVerifyToken(anonReq, {}, (e) => { errAnon = e; });
  assert.equal(errAnon, undefined);
  assert.equal(anonReq.user, null);

  let errTampered;
  const badReq = { headers: { authorization: 'Bearer token.invalido.firmado' } };
  await optionalVerifyToken(badReq, {}, (e) => { errTampered = e; });
  assert.ok(errTampered);
  assert.equal(errTampered.statusCode, 401);
});

test('requireRole permite rol autorizado y rechaza rol distinto con 403', () => {
  let okErr;
  requireRole('ADMIN', 'BIBLIOTECARIO')({ user: { rol: 'ADMIN' } }, {}, (e) => { okErr = e; });
  assert.equal(okErr, undefined);

  let failErr;
  requireRole('ADMIN')({ user: { rol: 'CLIENTE' } }, {}, (e) => { failErr = e; });
  assert.equal(failErr.statusCode, 403);
});

test('resolveChosenFormat valida eleccion FISICO vs DIGITAL en libros AMBOS y exclusivos', () => {
  assert.equal(resolveChosenFormat('AMBOS', 'DIGITAL', 10), 'DIGITAL');
  assert.equal(resolveChosenFormat('AMBOS', 'FISICO', 10), 'FISICO');
  assert.equal(resolveChosenFormat('AMBOS', null, 5, 'COMPRA'), 'FISICO');
  assert.equal(resolveChosenFormat('AMBOS', null, 5, 'ALQUILER'), 'DIGITAL');
  assert.equal(resolveChosenFormat('AMBOS', null, 0), 'DIGITAL');
  assert.equal(resolveChosenFormat('FISICO', null, 5), 'FISICO');
  assert.equal(resolveChosenFormat('DIGITAL', null, 0), 'DIGITAL');
  assert.throws(() => resolveChosenFormat('FISICO', 'DIGITAL', 5), (err) => err.statusCode === 400);
  assert.throws(() => resolveChosenFormat('DIGITAL', 'FISICO', 0), (err) => err.statusCode === 400);
  assert.throws(() => resolveChosenFormat('AMBOS', 'AUDIO', 5), (err) => err.statusCode === 400);
});

test('resolveRentalDays y calculateRentalTotal calculan automaticamente tarifa diaria por dias elegidos', () => {
  assert.equal(resolveRentalDays(7, 30), 7);
  assert.equal(resolveRentalDays(null, 30), 7);
  assert.equal(resolveRentalDays(null, 5), 5);
  assert.throws(() => resolveRentalDays(0, 30), (err) => err.statusCode === 400);
  assert.throws(() => resolveRentalDays(31, 30), (err) => err.statusCode === 400);
  assert.equal(calculateRentalTotal(1500, 7), 10500);
  assert.equal(calculateRentalTotal(2000, 15), 30000);
});

test('validatePaymentDetails enmascara tarjeta y omite CVV', () => {
  const result = validatePaymentDetails('TARJETA', {
    numero_tarjeta: '4111 1111 1111 4242',
    titular: 'Gilson Martinez',
    expiracion: '12/29',
    cvv: '123',
    cuotas: 3
  });
  assert.equal(result.franquicia, 'VISA');
  assert.equal(result.ultimos_4, '4242');
  assert.equal(result.cuotas, 3);
  assert.equal(result.cvv, undefined);
});

test('validatePaymentDetails rechaza tarjeta con formato invalido', () => {
  assert.throws(
    () => validatePaymentDetails('TARJETA', { numero_tarjeta: '123', titular: 'Test', expiracion: '12/29', cvv: '123' }),
    (err) => err.statusCode === 400
  );
});

test('validatePaymentDetails valida campos obligatorios de PSE', () => {
  const pse = validatePaymentDetails('PSE', {
    banco: 'Bancolombia',
    tipo_persona: 'NATURAL',
    tipo_documento: 'CC',
    numero_documento: '1020304050',
    email_pse: 'cliente@correo.com'
  });
  assert.equal(pse.banco, 'Bancolombia');
  assert.ok(pse.cus_simulado.startsWith('CUS-'));
});

test('generateCaptcha y verifyCaptcha generan SVG distorsionado de un solo uso sin exponer texto plano y soportan reCAPTCHA v2', async () => {
  const prevSite = process.env.RECAPTCHA_SITE_KEY;
  const prevSecret = process.env.RECAPTCHA_SECRET_KEY;
  delete process.env.RECAPTCHA_SITE_KEY;
  delete process.env.RECAPTCHA_SECRET_KEY;

  try {
    const captcha = generateCaptcha();
    assert.equal(captcha.provider, 'svg');
    assert.equal(captcha.question, undefined);
    assert.ok(captcha.imageDataUrl.startsWith('data:image/svg+xml;base64,'));
    const decoded = jwt.verify(captcha.captchaToken, getJwtSecret());
    assert.equal(decoded.type, 'captcha_svg');
    assert.equal(decoded.answer, undefined);
    assert.ok(decoded.jti && decoded.salt && decoded.answerHash);

    // Token firmado valido (insensible a mayusculas) y bloqueo de reutilizacion (un solo uso)
    const salt = 'test-salt-01';
    const validToken = jwt.sign(
      { type: 'captcha_svg', jti: 'jti-valid-once', salt, answerHash: hashCaptchaAnswer('AB3K7M', salt) },
      getJwtSecret(),
      { expiresIn: '5m' }
    );
    await verifyCaptcha(validToken, 'ab3k7m');
    await assert.rejects(() => verifyCaptcha(validToken, 'AB3K7M'), (err) => err.statusCode === 400);

    // Respuesta incorrecta rechaza y quema el token
    const badAttemptToken = jwt.sign(
      { type: 'captcha_svg', jti: 'jti-wrong-once', salt, answerHash: hashCaptchaAnswer('XY9P2Q', salt) },
      getJwtSecret(),
      { expiresIn: '5m' }
    );
    await assert.rejects(() => verifyCaptcha(badAttemptToken, 'ZZZZZZ'), (err) => err.statusCode === 400);
    await assert.rejects(() => verifyCaptcha(badAttemptToken, 'XY9P2Q'), (err) => err.statusCode === 400);

    // Modo Google reCAPTCHA v2 cuando se configuran llaves
    process.env.RECAPTCHA_SITE_KEY = 'site-key-test';
    process.env.RECAPTCHA_SECRET_KEY = 'secret-key-test';
    const rc = generateCaptcha();
    assert.equal(rc.provider, 'recaptcha_v2');
    assert.equal(rc.siteKey, 'site-key-test');

    await verifyCaptcha(null, null, 'valid-rc-token', '127.0.0.1', async () => ({
      json: async () => ({ success: true })
    }));
    await assert.rejects(
      () => verifyCaptcha(null, null, 'invalid-rc-token', '127.0.0.1', async () => ({
        json: async () => ({ success: false })
      })),
      (err) => err.statusCode === 400
    );
  } finally {
    if (prevSite !== undefined) process.env.RECAPTCHA_SITE_KEY = prevSite;
    else delete process.env.RECAPTCHA_SITE_KEY;
    if (prevSecret !== undefined) process.env.RECAPTCHA_SECRET_KEY = prevSecret;
    else delete process.env.RECAPTCHA_SECRET_KEY;
  }
});

test('calculateCouponDiscount aplica descuento porcentual y monto fijo correctamente', () => {
  const coupon = {
    codigo: 'DANZARA10',
    tipo: 'PORCENTAJE',
    valor: 10,
    monto_minimo: 30000,
    usos_maximos: 100,
    usos_actuales: 1,
    fecha_expiracion: null,
    activo: 1
  };
  const res = calculateCouponDiscount(coupon, 50000);
  assert.equal(res.descuento, 5000);
  assert.equal(res.total_con_descuento, 45000);

  const fixedCoupon = { ...coupon, tipo: 'MONTO_FIJO', valor: 80000 };
  const fixedRes = calculateCouponDiscount(fixedCoupon, 50000);
  assert.equal(fixedRes.descuento, 50000);
  assert.equal(fixedRes.total_con_descuento, 0);
});

test('calculateCouponDiscount rechaza cupon cuando no alcanza monto minimo, alcanzo maximo de usos o esta vencido', () => {
  const minCoupon = {
    codigo: 'MIN50',
    tipo: 'MONTO_FIJO',
    valor: 10000,
    monto_minimo: 60000,
    usos_maximos: 5,
    usos_actuales: 0,
    fecha_expiracion: null,
    activo: 1
  };
  assert.throws(() => calculateCouponDiscount(minCoupon, 40000), (err) => err.statusCode === 400);

  const expiredCoupon = {
    ...minCoupon,
    monto_minimo: 0,
    fecha_expiracion: '2020-01-01T00:00:00.000Z'
  };
  assert.throws(() => calculateCouponDiscount(expiredCoupon, 40000), (err) => err.statusCode === 400);

  const exhaustedCoupon = {
    ...minCoupon,
    monto_minimo: 0,
    usos_actuales: 5
  };
  assert.throws(() => calculateCouponDiscount(exhaustedCoupon, 40000), (err) => err.statusCode === 400);
});

test('validateRegister y validateResetPassword validan entradas de autenticacion', () => {
  let errReg;
  validateRegister({ body: { nombre: 'Ana', apellido: 'Ruiz', email: 'correo-malo', password: '123' } }, {}, (e) => {
    errReg = e;
  });
  assert.equal(errReg.statusCode, 400);

  let errReset;
  validateResetPassword({ body: { email: 'ana@correo.com', codigo: 'abc', nuevaContrasena: 'password123' } }, {}, (e) => {
    errReset = e;
  });
  assert.equal(errReset.statusCode, 400);
});

test('validateBookPayload rechaza precios negativos, valida modalidad_oferta y proveedor_id', () => {
  let errNeg;
  validateBookPayload({ method: 'POST', body: { titulo: 'Libro Prueba', precio_venta: -5000 } }, {}, (e) => {
    errNeg = e;
  });
  assert.equal(errNeg.statusCode, 400);

  let errInvalid;
  validateBookPayload({ method: 'POST', body: { titulo: 'Obra', modalidad_oferta: 'REGALO_NO_VALIDO' } }, {}, (e) => {
    errInvalid = e;
  });
  assert.equal(errInvalid.statusCode, 400);

  let errValid;
  validateBookPayload({ method: 'POST', body: { titulo: 'Obra Compartida', modalidad_oferta: 'COMPARTIDO', precio_venta: 0, proveedor_id: 1 } }, {}, (e) => {
    errValid = e;
  });
  assert.equal(errValid, undefined);
});

test('validateOrderPayload rechaza metodos simulados/no soportados y cualquier manipulacion de totales/comisiones desde cliente (API-02)', () => {
  for (const forbiddenMethod of ['BITCOIN', 'TARJETA', 'PSE', 'TRANSFERENCIA', 'EFECTIVO']) {
    let errMethod;
    validateOrderPayload({ body: { metodo_pago: forbiddenMethod } }, {}, (e) => {
      errMethod = e;
    });
    assert.ok(errMethod, `Debe rechazar metodo ${forbiddenMethod}`);
    assert.equal(errMethod.statusCode, 400);
  }

  for (const field of ['total', 'descuento', 'subtotal', 'porcentaje_proveedor', 'monto_proveedor', 'comision_libreria', 'formato_elegido', 'dias_alquiler_elegidos']) {
    let errTamper;
    validateOrderPayload({ body: { metodo_pago: 'MERCADOPAGO', [field]: 1 } }, {}, (e) => {
      errTamper = e;
    });
    assert.ok(errTamper, `Debe rechazar manipulacion de ${field}`);
    assert.equal(errTamper.statusCode, 400);
  }

  let errValid;
  validateOrderPayload({ body: { metodo_pago: 'MERCADOPAGO', codigo_cupon: 'DANZARA10' } }, {}, (e) => {
    errValid = e;
  });
  assert.equal(errValid, undefined);
});

test('validateCouponPayload valida creacion y actualizacion completa (incluyendo usos_maximos, usos_por_usuario y porcentaje)', () => {
  let errPct;
  validateCouponPayload({ method: 'POST', body: { codigo: 'MEGA200', tipo: 'PORCENTAJE', valor: 150 } }, {}, (e) => {
    errPct = e;
  });
  assert.equal(errPct.statusCode, 400);

  let errPutNegMin;
  validateCouponPayload({ method: 'PUT', body: { monto_minimo: -100 } }, {}, (e) => {
    errPutNegMin = e;
  });
  assert.equal(errPutNegMin.statusCode, 400);

  let errPutUses;
  validateCouponPayload({ method: 'PUT', body: { usos_por_usuario: 0 } }, {}, (e) => {
    errPutUses = e;
  });
  assert.equal(errPutUses.statusCode, 400);

  let errPutValid;
  validateCouponPayload({ method: 'PUT', body: { tipo: 'PORCENTAJE', valor: 15, usos_maximos: 50, usos_por_usuario: 2 } }, {}, (e) => {
    errPutValid = e;
  });
  assert.equal(errPutValid, undefined);
});

test('extractDocumentContent y saveUploadedDocument rechazan formatos inseguros y permiten TXT/PDF/DOCX validos', async () => {
  const sampleText = 'Capitulo 1\nContenido de prueba para lectura protegida en Danzara.';
  const dataUrl = `data:text/plain;base64,${Buffer.from(sampleText, 'utf8').toString('base64')}`;
  const res = await extractDocumentContent({ dataUrl, fileName: 'libro-prueba.txt' }, null, '127.0.0.1');
  assert.equal(res.extension, '.txt');
  assert.ok(res.text.includes('Contenido de prueba'));

  await assert.rejects(
    () => extractDocumentContent({ dataUrl, fileName: 'antiguo.doc' }, null, '127.0.0.1'),
    (err) => err.statusCode === 400
  );

  await assert.rejects(
    () => saveUploadedDocument({ dataUrl, fileName: 'nota.txt' }, null, '127.0.0.1'),
    (err) => err.statusCode === 400
  );
});

test('calculateRoyaltySplit y calculateOrderRoyaltyAllocations garantizan cuadre exacto sin desfase por redondeo (DAT-01/API-02)', () => {
  const split = calculateRoyaltySplit(50000, 80);
  assert.equal(split.valor_bruto, 50000);
  assert.equal(split.monto_proveedor, 40000);
  assert.equal(split.comision_libreria, 10000);
  assert.equal(split.monto_proveedor + split.comision_libreria, split.valor_bruto);

  assert.throws(() => calculateRoyaltySplit(10000, 120), (err) => err.statusCode === 400);
  assert.throws(() => calculateRoyaltySplit(-10, 80), (err) => err.statusCode === 400);

  // Pedido multi-item con cupon que podria generar decimales periodicos
  const allocations = calculateOrderRoyaltyAllocations(
    { subtotal: 100000, total: 85003 },
    [
      { detalle_id: 'd1', libro_id: 'l1', proveedor_id: 1, porcentaje_participacion: 80, subtotal: 33333 },
      { detalle_id: 'd2', libro_id: 'l2', proveedor_id: 2, porcentaje_participacion: 75, subtotal: 66667 }
    ]
  );

  assert.equal(allocations.length, 2);
  const sumBruto = Math.round(allocations.reduce((acc, a) => acc + a.split.valor_bruto, 0) * 100) / 100;
  assert.equal(sumBruto, 85003);
  for (const a of allocations) {
    assert.equal(Math.round((a.split.monto_proveedor + a.split.comision_libreria) * 100), Math.round(a.split.valor_bruto * 100));
  }
});

test('Negociacion de porcentaje de ganancia: valida propuesta del proveedor y decision del administrador (API-02)', () => {
  assert.equal(validatePercentageProposal(85, 80), 85);
  assert.throws(() => validatePercentageProposal(80, 80), (err) => err.statusCode === 400);
  assert.throws(() => validatePercentageProposal(0, 80), (err) => err.statusCode === 400);
  assert.throws(() => validatePercentageProposal(99, 80), (err) => err.statusCode === 400);

  // Rechazo mantiene porcentaje vigente y exige observacion clara
  assert.throws(
    () => resolvePercentageDecision({ decision: 'RECHAZAR', porcentaje_propuesto: 88, porcentaje_actual: 80, observacion: 'No' }),
    (err) => err.statusCode === 400
  );
  const rejected = resolvePercentageDecision({
    decision: 'RECHAZAR',
    porcentaje_propuesto: 88,
    porcentaje_actual: 80,
    observacion: 'El margen maximo aprobado para esta categoria es 82%'
  });
  assert.equal(rejected.nextStatus, 'RECHAZADA');
  assert.equal(rejected.nextAcceptedPct, 80);

  // Aprobacion exacta y aprobacion con contraporcentaje acordado
  const approvedExact = resolvePercentageDecision({
    decision: 'APROBAR',
    porcentaje_propuesto: 85,
    porcentaje_actual: 80,
    observacion: 'Aprobado por volumen de catalogo'
  });
  assert.equal(approvedExact.nextStatus, 'APROBADA');
  assert.equal(approvedExact.nextAcceptedPct, 85);

  const approvedCounter = resolvePercentageDecision({
    decision: 'APROBAR',
    porcentaje_propuesto: 90,
    porcentaje_aceptado: 82.5,
    porcentaje_actual: 80,
    observacion: 'Acuerdo intermedio del 82.5%'
  });
  assert.equal(approvedCounter.nextStatus, 'APROBADA');
  assert.equal(approvedCounter.nextAcceptedPct, 82.5);
});

test('Cupones de proveedor aplican solo a sus propias obras y no reducen regalias de otros proveedores (API-02/SEG-04)', () => {
  const provCoupon = {
    codigo: 'PROV20',
    proveedor_id: 3,
    tipo: 'PORCENTAJE',
    valor: 20,
    monto_minimo: 0,
    usos_maximos: 10,
    usos_actuales: 0,
    fecha_expiracion: null,
    activo: 1
  };

  // Carrito sin libros del proveedor 3 -> rechazado (400)
  assert.throws(
    () => calculateScopedCouponDiscount(provCoupon, 100000, 0),
    (err) => err.statusCode === 400
  );

  // Carrito mixto: $50.000 proveedor 3 + $50.000 proveedor 2 = $100.000 -> 20% solo sobre $50.000 = $10.000
  const scoped = calculateScopedCouponDiscount(provCoupon, 100000, 50000);
  assert.equal(scoped.descuento, 10000);
  assert.equal(scoped.base_aplicada, 50000);
  assert.equal(scoped.total_con_descuento, 90000);

  // Regalias en carrito mixto: proveedor 3 absorbe los $10.000 (bruto $40.000), proveedor 2 conserva sus $50.000 integros
  const mixedAllocs = calculateOrderRoyaltyAllocations(
    { subtotal: 100000, total: 90000, cupon_proveedor_id: 3 },
    [
      { detalle_id: 'd1', libro_id: 'l1', proveedor_id: 3, porcentaje_participacion: 80, subtotal: 50000 },
      { detalle_id: 'd2', libro_id: 'l2', proveedor_id: 2, porcentaje_participacion: 80, subtotal: 50000 }
    ]
  );
  assert.equal(mixedAllocs.length, 2);
  assert.equal(mixedAllocs[0].split.valor_bruto, 40000);
  assert.equal(mixedAllocs[0].split.monto_proveedor, 32000);
  assert.equal(mixedAllocs[1].split.valor_bruto, 50000);
  assert.equal(mixedAllocs[1].split.monto_proveedor, 40000);
});

test('Mercado Pago Sandbox service crea preferencias y verifica respuestas exitosas y rechazadas (PROD-01/TST-03)', async () => {
  const prevToken = process.env.MP_ACCESS_TOKEN;
  const prevPub = process.env.MP_PUBLIC_KEY;
  process.env.MP_ACCESS_TOKEN = 'APP_USR-test-token-unit';
  process.env.MP_PUBLIC_KEY = 'APP_USR-test-pub-unit';
  process.env.MP_SANDBOX = 'true';

  try {
    const cfg = getGatewayConfig();
    assert.equal(cfg.provider, 'MERCADOPAGO');
    assert.equal(cfg.enabled, true);
    assert.equal(cfg.sandbox, true);

    const items = buildPreferenceItems(
      { numero_orden: 'PDS-20261208-1001', total: 45000, descuento: 5000, cupon_codigo: 'DANZARA10' },
      [{ libro_id: 'b1', titulo: 'Cien anos', tipo_operacion: 'COMPRA', cantidad: 1, precio_unitario: 50000 }]
    );
    assert.equal(items.length, 1);
    assert.equal(items[0].unit_price, 45000);
    assert.equal(items[0].currency_id, 'COP');

    const pref = await createMercadoPagoPreference(
      {
        order: { id: 'ord-1', numero_orden: 'PDS-20261208-1001', total: 45000, descuento: 5000, cupon_codigo: 'DANZARA10' },
        items: [],
        payerEmail: 'cliente@danzara.com',
        returnPageUrl: 'http://localhost:3000/index.html'
      },
      async (url, opts) => {
        assert.ok(url.endsWith('/checkout/preferences'));
        assert.equal(opts.method, 'POST');
        return {
          ok: true,
          status: 201,
          json: async () => ({
            id: 'pref_12345',
            init_point: 'https://www.mercadopago.com.co/checkout/v1/redirect?pref_id=pref_12345',
            sandbox_init_point: 'https://sandbox.mercadopago.com.co/checkout/v1/redirect?pref_id=pref_12345'
          })
        };
      }
    );
    assert.equal(pref.preference_id, 'pref_12345');
    assert.ok(pref.checkout_url.includes('sandbox.mercadopago.com.co'));

    const approved = await fetchMercadoPagoPayment('1324567890', async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        id: 1324567890,
        status: 'approved',
        status_detail: 'accredited',
        transaction_amount: 45000,
        currency_id: 'COP',
        external_reference: 'PDS-20261208-1001',
        payment_method_id: 'visa',
        payment_type_id: 'credit_card',
        live_mode: false
      })
    }));
    assert.equal(approved.status, 'approved');
    assert.equal(approved.transaction_amount, 45000);

    const rejected = await fetchMercadoPagoPayment('1324567891', async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        id: 1324567891,
        status: 'rejected',
        status_detail: 'cc_rejected_insufficient_amount',
        transaction_amount: 45000,
        currency_id: 'COP',
        external_reference: 'PDS-20261208-1002',
        payment_method_id: 'visa',
        payment_type_id: 'credit_card',
        live_mode: false
      })
    }));
    assert.equal(rejected.status, 'rejected');
    assert.equal(rejected.status_detail, 'cc_rejected_insufficient_amount');

    await assert.rejects(() => fetchMercadoPagoPayment('abc-no-valido'), (err) => err.statusCode === 400);

    const foundByRef = await searchLatestMercadoPagoPaymentByReference('PDS-20261208-1001', async (url) => {
      assert.ok(url.includes('/v1/payments/search?external_reference=PDS-20261208-1001'));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          results: [
            { id: 9001, status: 'rejected', transaction_amount: 45000, currency_id: 'COP', external_reference: 'PDS-20261208-1001' },
            { id: 9002, status: 'approved', status_detail: 'accredited', transaction_amount: 45000, currency_id: 'COP', external_reference: 'PDS-20261208-1001' }
          ]
        })
      };
    });
    assert.equal(foundByRef.id, '9002');
    assert.equal(foundByRef.status, 'approved');

    const emptySearch = await searchLatestMercadoPagoPaymentByReference('PDS-NO-EXISTE', async () => ({
      ok: true,
      status: 200,
      json: async () => ({ results: [] })
    }));
    assert.equal(emptySearch, null);
  } finally {
    process.env.MP_ACCESS_TOKEN = prevToken;
    process.env.MP_PUBLIC_KEY = prevPub;
  }
});

test('Pruebas HTTP Express directas: control de acceso permitido (200) y denegado (403) + validacion anti-tampering (400)', async () => {
  const testApp = express();
  testApp.use(express.json());

  const injectActor = (req, res, next) => {
    const roleHeader = req.headers['x-test-role'] || 'CLIENTE';
    const permMap = {
      ADMIN: ['PANEL_ADMIN_ACCESO', 'CATALOGO_APROBAR', 'LIQUIDACIONES_GESTIONAR'],
      PROVEEDOR: ['PUBLICAR_LIBROS_PROPIOS'],
      CLIENTE: ['COMPRAR_LIBROS', 'ALQUILAR_LIBROS', 'LEER_LIBROS_DIGITALES']
    };
    req.user = { id: `u-${roleHeader}`, rol: roleHeader, permisos: permMap[roleHeader] || [] };
    next();
  };

  testApp.post('/test-books', injectActor, requirePermission('CATALOGO_CREAR'), (req, res) => res.status(201).json({ status: 'ok' }));
  testApp.post('/test-publications', injectActor, requirePermission('PUBLICAR_LIBROS_PROPIOS'), (req, res) => res.status(201).json({ status: 'ok' }));
  testApp.post('/test-orders', injectActor, requirePermission('COMPRAR_LIBROS'), validateOrderPayload, (req, res) => res.status(201).json({ status: 'ok' }));
  testApp.use(notFoundHandler);
  testApp.use(errorHandler);

  const server = http.createServer(testApp);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // ADMIN no puede crear libros por /test-books (403) ni publicar por /test-publications (403) ni comprar (403)
    const r1 = await fetch(`${baseUrl}/test-books`, { method: 'POST', headers: { 'x-test-role': 'ADMIN', 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(r1.status, 403);

    const r2 = await fetch(`${baseUrl}/test-orders`, { method: 'POST', headers: { 'x-test-role': 'ADMIN', 'Content-Type': 'application/json' }, body: JSON.stringify({ metodo_pago: 'MERCADOPAGO' }) });
    assert.equal(r2.status, 403);

    // PROVEEDOR si puede publicar (201) pero no comprar (403)
    const r3 = await fetch(`${baseUrl}/test-publications`, { method: 'POST', headers: { 'x-test-role': 'PROVEEDOR', 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(r3.status, 201);

    // CLIENTE no puede publicar (403), ni enviar total manipulado en pedido (400), pero si pedido valido (201)
    const r4 = await fetch(`${baseUrl}/test-publications`, { method: 'POST', headers: { 'x-test-role': 'CLIENTE', 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(r4.status, 403);

    const r5 = await fetch(`${baseUrl}/test-orders`, { method: 'POST', headers: { 'x-test-role': 'CLIENTE', 'Content-Type': 'application/json' }, body: JSON.stringify({ metodo_pago: 'MERCADOPAGO', total: 1 }) });
    assert.equal(r5.status, 400);

    const r6 = await fetch(`${baseUrl}/test-orders`, { method: 'POST', headers: { 'x-test-role': 'CLIENTE', 'Content-Type': 'application/json' }, body: JSON.stringify({ metodo_pago: 'MERCADOPAGO' }) });
    assert.equal(r6.status, 201);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('openApiSpec define version 3.0.3 y documenta endpoints principales incluyendo Mercado Pago Sandbox', () => {
  assert.equal(openApiSpec.openapi, '3.0.3');
  assert.ok(openApiSpec.paths['/books']);
  assert.ok(openApiSpec.paths['/books/suppliers']);
  assert.ok(openApiSpec.paths['/books/admin/list']);
  assert.ok(openApiSpec.paths['/books/upload-document']);
  assert.ok(openApiSpec.paths['/books/extract-document']);
  assert.ok(openApiSpec.paths['/books/{id}/approval']);
  assert.ok(openApiSpec.paths['/royalties/my']);
  assert.ok(openApiSpec.paths['/royalties/publications/{bookId}/traceability']);
  assert.ok(openApiSpec.paths['/royalties/admin/settlements']);
  assert.ok(openApiSpec.paths['/orders']);
  assert.ok(openApiSpec.paths['/orders/payment-gateway/config']);
  assert.ok(openApiSpec.paths['/orders/checkout/mercadopago']);
  assert.ok(openApiSpec.paths['/orders/checkout/mercadopago/verify']);
  assert.ok(openApiSpec.paths['/orders/webhooks/mercadopago']);
  assert.ok(openApiSpec.paths['/coupons/validate']);
  assert.ok(openApiSpec.paths['/orders/reader/{bookId}/progress']);
});
