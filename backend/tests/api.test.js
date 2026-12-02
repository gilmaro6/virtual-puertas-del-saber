const test = require('node:test');
const assert = require('node:assert/strict');

const { requirePermission } = require('../src/middlewares/authMiddleware');
const { extractDocumentContent, saveUploadedDocument } = require('../src/services/bookService');
const { validatePaymentDetails } = require('../src/services/orderService');
const { calculateRoyaltySplit } = require('../src/services/royaltyService');
const { generateCaptcha } = require('../src/services/authService');
const { calculateCouponDiscount } = require('../src/services/couponService');
const {
  validateRegister,
  validateResetPassword,
  validateBookPayload,
  validateOrderPayload,
  validateCouponPayload
} = require('../src/middlewares/validators');
const { openApiSpec } = require('../src/config/openapi');

test('requirePermission permite acceso cuando el usuario tiene el permiso', () => {
  const middleware = requirePermission('DASHBOARD_VER');
  const req = { user: { permisos: ['DASHBOARD_VER', 'CATALOGO_CREAR'] } };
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

test('generateCaptcha genera pregunta y token JWT', () => {
  const captcha = generateCaptcha();
  assert.ok(captcha.question.includes('?'));
  assert.ok(captcha.captchaToken.split('.').length === 3);
});

test('calculateCouponDiscount aplica descuento porcentual correctamente', () => {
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
});

test('calculateCouponDiscount rechaza cupon cuando no alcanza monto minimo o esta vencido', () => {
  const minCoupon = {
    codigo: 'MIN50',
    tipo: 'MONTO_FIJO',
    valor: 10000,
    monto_minimo: 60000,
    usos_maximos: null,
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
});

test('validateRegister rechaza correo invalido o contrasena corta', () => {
  let err;
  validateRegister({ body: { nombre: 'Ana', apellido: 'Ruiz', email: 'correo-malo', password: '123' } }, {}, (e) => {
    err = e;
  });
  assert.ok(err);
  assert.equal(err.statusCode, 400);
});

test('validateResetPassword exige codigo numerico de 6 digitos', () => {
  let err;
  validateResetPassword({ body: { email: 'ana@correo.com', codigo: 'abc', nuevaContrasena: 'password123' } }, {}, (e) => {
    err = e;
  });
  assert.ok(err);
  assert.equal(err.statusCode, 400);
});

test('validateBookPayload rechaza precios negativos en creacion de libro', () => {
  let err;
  validateBookPayload({ method: 'POST', body: { titulo: 'Libro Prueba', precio_venta: -5000 } }, {}, (e) => {
    err = e;
  });
  assert.ok(err);
  assert.equal(err.statusCode, 400);
});

test('validateBookPayload valida modalidad_oferta en publicaciones propias', () => {
  let errInvalid;
  validateBookPayload({ method: 'POST', body: { titulo: 'Obra', modalidad_oferta: 'REGALO_NO_VALIDO' } }, {}, (e) => {
    errInvalid = e;
  });
  assert.ok(errInvalid);
  assert.equal(errInvalid.statusCode, 400);

  let errValid;
  validateBookPayload({ method: 'POST', body: { titulo: 'Obra Compartida', modalidad_oferta: 'COMPARTIDO', precio_venta: 0 } }, {}, (e) => {
    errValid = e;
  });
  assert.equal(errValid, undefined);
});

test('validateOrderPayload rechaza metodos de pago no soportados', () => {
  let err;
  validateOrderPayload({ body: { metodo_pago: 'BITCOIN' } }, {}, (e) => {
    err = e;
  });
  assert.ok(err);
  assert.equal(err.statusCode, 400);
});

test('validateCouponPayload rechaza porcentaje mayor a 100', () => {
  let err;
  validateCouponPayload({ body: { codigo: 'MEGA200', tipo: 'PORCENTAJE', valor: 150 } }, {}, (e) => {
    err = e;
  });
  assert.ok(err);
  assert.equal(err.statusCode, 400);
});

test('requirePermission rechaza ADMIN sin permiso COMPRAR_LIBROS (sin bypass por rol)', () => {
  const middleware = requirePermission('COMPRAR_LIBROS', 'ALQUILAR_LIBROS');
  const req = {
    user: {
      id: 'admin-1',
      rol: 'ADMIN',
      permisos: ['PANEL_ADMIN_ACCESO', 'DASHBOARD_VER', 'PROVEEDORES_GESTIONAR']
    }
  };
  let capturedErr;
  middleware(req, {}, (err) => {
    capturedErr = err;
  });
  assert.ok(capturedErr);
  assert.equal(capturedErr.statusCode, 403);
});

test('validateBookPayload rechaza proveedor_id invalido y acepta proveedor_id entero positivo', () => {
  let errInvalid;
  validateBookPayload({ method: 'POST', body: { titulo: 'Obra', proveedor_id: 0 } }, {}, (e) => {
    errInvalid = e;
  });
  assert.ok(errInvalid);
  assert.equal(errInvalid.statusCode, 400);

  let errValid;
  validateBookPayload({ method: 'POST', body: { titulo: 'Obra', proveedor_id: 1 } }, {}, (e) => {
    errValid = e;
  });
  assert.equal(errValid, undefined);
});

test('extractDocumentContent extrae texto de archivo TXT y rechaza formatos .doc no soportados', async () => {
  const sampleText = 'Capitulo 1\nContenido de prueba para lectura protegida en Danzara.';
  const dataUrl = `data:text/plain;base64,${Buffer.from(sampleText, 'utf8').toString('base64')}`;
  const res = await extractDocumentContent({ dataUrl, fileName: 'libro-prueba.txt' }, null, '127.0.0.1');
  assert.equal(res.extension, '.txt');
  assert.ok(res.text.includes('Contenido de prueba'));

  await assert.rejects(
    () => extractDocumentContent({ dataUrl, fileName: 'antiguo.doc' }, null, '127.0.0.1'),
    (err) => err.statusCode === 400
  );
});

test('saveUploadedDocument rechaza formatos distintos a PDF y DOCX', async () => {
  const txtUrl = `data:text/plain;base64,${Buffer.from('hola', 'utf8').toString('base64')}`;
  await assert.rejects(
    () => saveUploadedDocument({ dataUrl: txtUrl, fileName: 'nota.txt' }, null, '127.0.0.1'),
    (err) => err.statusCode === 400
  );
  await assert.rejects(
    () => saveUploadedDocument({ dataUrl: txtUrl, fileName: 'libro.doc' }, null, '127.0.0.1'),
    (err) => err.statusCode === 400
  );
});

test('calculateRoyaltySplit reparte correctamente porcentaje de proveedor y comision de libreria', () => {
  const split = calculateRoyaltySplit(50000, 80);
  assert.equal(split.valor_bruto, 50000);
  assert.equal(split.porcentaje_proveedor, 80);
  assert.equal(split.monto_proveedor, 40000);
  assert.equal(split.comision_libreria, 10000);

  const customSplit = calculateRoyaltySplit(25000, 70);
  assert.equal(customSplit.monto_proveedor, 17500);
  assert.equal(customSplit.comision_libreria, 7500);
});

test('openApiSpec define version 3.0.3 y documenta endpoints principales', () => {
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
  assert.ok(openApiSpec.paths['/coupons/validate']);
  assert.ok(openApiSpec.paths['/orders/reader/{bookId}/progress']);
});
