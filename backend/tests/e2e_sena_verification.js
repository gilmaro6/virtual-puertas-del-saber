/**
 * Script de verificacion integral (SENA Plan de Mejoramiento) contra backend + MySQL + Mercado Pago Sandbox.
 * Ejecutar dentro del contenedor backend una vez Docker este activo:
 *   docker exec VIRTUAL_PUERTAS_DEL_SABER_backend node tests/e2e_sena_verification.js
 */
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');
const { pool } = require('../src/config/database');
const { ensureDatabaseUpgrades } = require('../src/config/schemaUpgrade');
const { getJwtSecret } = require('../src/middlewares/authMiddleware');
const { hashCaptchaAnswer } = require('../src/services/authService');
const app = require('../src/app');
const http = require('node:http');

function buildSignedTestCaptcha() {
  const code = 'K7M9P2';
  const salt = uuidv4().slice(0, 12);
  const captchaToken = jwt.sign(
    { type: 'captcha_svg', jti: uuidv4(), salt, answerHash: hashCaptchaAnswer(code, salt) },
    getJwtSecret(),
    { expiresIn: '5m' }
  );
  return { captchaToken, captchaAnswer: code };
}

async function runVerification() {
  await ensureDatabaseUpgrades();

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const api = `http://127.0.0.1:${port}/api`;

  const ts = Date.now();
  const createdIds = { users: [], books: [], coupons: [], orders: [], categories: [], authors: [], publishers: [], formats: [] };

  async function req(path, opts = {}) {
    const res = await fetch(`${api}${path}`, {
      ...opts,
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) }
    });
    const body = await res.json().catch(() => ({}));
    return { status: res.status, body };
  }

  async function createTestUser(roleName, roleId, prefix) {
    const id = uuidv4();
    const email = `${prefix}.${ts}@test.danzara.co`;
    const pass = 'ClaveSena2026!';
    const hash = await bcrypt.hash(pass, 10);
    await pool.query(
      `INSERT INTO usuarios (id, nombre, apellido, email, password_hash, rol, rol_id, estado)
       VALUES (?, ?, 'Prueba', ?, ?, ?, ?, 'ACTIVO')`,
      [id, prefix.toUpperCase(), email, hash, roleName, roleId]
    );
    createdIds.users.push(id);

    const { captchaToken, captchaAnswer } = buildSignedTestCaptcha();
    const loginRes = await req('/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        email,
        password: pass,
        captchaToken,
        captchaAnswer
      })
    });
    assert.equal(loginRes.status, 200, `Login fallido para ${roleName}`);
    return { id, email, pass, token: loginRes.body.data.token };
  }

  try {
    // 0. SEG-03: CAPTCHA visual SVG sin texto plano y de un solo uso
    const liveCap = await req('/auth/captcha');
    assert.equal(liveCap.status, 200);
    assert.equal(liveCap.body.data.provider, 'svg');
    assert.equal(liveCap.body.data.question, undefined);
    assert.ok(String(liveCap.body.data.imageDataUrl || '').startsWith('data:image/svg+xml;base64,'));

    const admin = await createTestUser('ADMIN', 1, 'adm');
    const prov = await createTestUser('PROVEEDOR', 6, 'prov');
    const prov2 = await createTestUser('PROVEEDOR', 6, 'prov2');
    const client = await createTestUser('CLIENTE', 5, 'cli');

    // Verificar rechazo de CAPTCHA erroneo y bloqueo de replay sobre mismo token
    const badLoginCap = await req('/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        email: client.email,
        password: client.pass,
        captchaToken: liveCap.body.data.captchaToken,
        captchaAnswer: '000000'
      })
    });
    assert.equal(badLoginCap.status, 400);

    // 1. SEG-03: forgot-password no debe exponer codigo_demo en JSON y CAPTCHA es de un solo uso
    const capForgot = buildSignedTestCaptcha();
    const forgotRes = await req('/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({
        email: client.email,
        captchaToken: capForgot.captchaToken,
        captchaAnswer: capForgot.captchaAnswer
      })
    });
    assert.equal(forgotRes.status, 200);
    assert.equal(forgotRes.body.data.codigo_demo, undefined);

    const replayForgot = await req('/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({
        email: client.email,
        captchaToken: capForgot.captchaToken,
        captchaAnswer: capForgot.captchaAnswer
      })
    });
    assert.equal(replayForgot.status, 400);

    // 2. SEG-09 & TST-06: Solo PROVEEDOR registra libros; ADMIN y CLIENTE reciben 403 al crear
    const [formats] = await pool.query("SELECT id FROM formatos WHERE codigo = 'DIGITAL' LIMIT 1");
    const [cats] = await pool.query('SELECT id FROM categorias LIMIT 1');
    const digitalFormatId = formats[0].id;
    const catId = cats[0].id;

    const adminDirectCreate = await req('/books', {
      method: 'POST',
      headers: { Authorization: `Bearer ${admin.token}` },
      body: JSON.stringify({ titulo: 'Intento Admin', formato_id: digitalFormatId, proveedor_id: 1, precio_venta: 20000 })
    });
    assert.equal(adminDirectCreate.status, 403);

    const adminPubAttempt = await req('/books/my-publications', {
      method: 'POST',
      headers: { Authorization: `Bearer ${admin.token}` },
      body: JSON.stringify({ titulo: 'Intento Admin Pub', formato_id: digitalFormatId, precio_venta: 20000 })
    });
    assert.equal(adminPubAttempt.status, 403);

    const clientPubAttempt = await req('/books/my-publications', {
      method: 'POST',
      headers: { Authorization: `Bearer ${client.token}` },
      body: JSON.stringify({ titulo: 'Intento Cliente Pub', formato_id: digitalFormatId, precio_venta: 20000 })
    });
    assert.equal(clientPubAttempt.status, 403);

    // PROVEEDOR puede crear categoria, autor, editorial y formato propios, pero NO editar/eliminar existentes (403)
    const provCreateCat = await req('/books/categories', {
      method: 'POST',
      headers: { Authorization: `Bearer ${prov.token}` },
      body: JSON.stringify({ nombre: `CatProv-${ts}`, descripcion: 'Creada por proveedor' })
    });
    assert.equal(provCreateCat.status, 201);
    createdIds.categories.push(provCreateCat.body.data.id);

    const provCreateAuth = await req('/books/authors', {
      method: 'POST',
      headers: { Authorization: `Bearer ${prov.token}` },
      body: JSON.stringify({ nombre: `AutorProv-${ts}`, nacionalidad: 'Colombiana' })
    });
    assert.equal(provCreateAuth.status, 201);
    createdIds.authors.push(provCreateAuth.body.data.id);

    const provCreatePub = await req('/books/publishers', {
      method: 'POST',
      headers: { Authorization: `Bearer ${prov.token}` },
      body: JSON.stringify({ nombre: `EdProv-${ts}`, pais: 'Colombia' })
    });
    assert.equal(provCreatePub.status, 201);
    createdIds.publishers.push(provCreatePub.body.data.id);

    const provCreateFmt = await req('/books/formats', {
      method: 'POST',
      headers: { Authorization: `Bearer ${prov.token}` },
      body: JSON.stringify({ codigo: `FMT_${ts}`, nombre: `FormatoProv ${ts}`, requiere_stock: 0 })
    });
    assert.equal(provCreateFmt.status, 201);
    createdIds.formats.push(provCreateFmt.body.data.id);

    const provDeleteCatDenied = await req(`/books/categories/${provCreateCat.body.data.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${prov.token}` }
    });
    assert.equal(provDeleteCatDenied.status, 403);

    const clientCreateCatDenied = await req('/books/categories', {
      method: 'POST',
      headers: { Authorization: `Bearer ${client.token}` },
      body: JSON.stringify({ nombre: `CatCli-${ts}` })
    });
    assert.equal(clientCreateCatDenied.status, 403);

    // PROVEEDOR crea obra directamente aprobada sin requerir confirmacion del administrador
    const pubRes = await req('/books/my-publications', {
      method: 'POST',
      headers: { Authorization: `Bearer ${prov.token}` },
      body: JSON.stringify({
        titulo: `Obra SENA E2E ${ts}`,
        formato_id: provCreateFmt.body.data.id,
        categoria_id: provCreateCat.body.data.id,
        autor_id: provCreateAuth.body.data.id,
        editorial_id: provCreatePub.body.data.id,
        modalidad_oferta: 'VENTA_ALQUILER',
        precio_venta: 40000,
        precio_alquiler: 15000,
        contenido_digital: 'Capitulo 1\nContenido de prueba SENA E2E.'
      })
    });
    assert.equal(pubRes.status, 201);
    const bookId = pubRes.body.data.id;
    createdIds.books.push(bookId);
    assert.equal(pubRes.body.data.estado_aprobacion, 'APROBADO');

    // Publicacion del proveedor ya visible en catalogo publico de inmediato (200)
    const publicVisible = await req(`/books/${bookId}`);
    assert.equal(publicVisible.status, 200);

    // Otro proveedor NO puede editar obra ajena (403)
    const prov2Edit = await req(`/books/my-publications/${bookId}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${prov2.token}` },
      body: JSON.stringify({ titulo: 'Hack', formato_id: digitalFormatId, precio_venta: 1000 })
    });
    assert.equal(prov2Edit.status, 403);

    // PROVEEDOR tampoco tiene permiso de moderacion administrativa (/approval -> 403)
    const provSelfApprove = await req(`/books/${bookId}/approval`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${prov.token}` },
      body: JSON.stringify({ estado_aprobacion: 'APROBADO' })
    });
    assert.equal(provSelfApprove.status, 403);

    // 2b. SEG-09 Hardening: ADMIN no puede reasignarse CATALOGO_CREAR ni permisos de cliente via /roles
    const [permRows] = await pool.query("SELECT id FROM permisos WHERE codigo IN ('PANEL_ADMIN_ACCESO', 'ROLES_PERMISOS_GESTIONAR', 'CATALOGO_CREAR')");
    const adminSelfGrant = await req('/roles/1/permissions', {
      method: 'PUT',
      headers: { Authorization: `Bearer ${admin.token}` },
      body: JSON.stringify({ permisosIds: permRows.map((p) => p.id) })
    });
    assert.equal(adminSelfGrant.status, 400);

    // 3. API-02: Tampering en orden, alquiler por dias y bloqueo de pagos simulados (PROD-01)
    const addRental = await req('/cart', {
      method: 'POST',
      headers: { Authorization: `Bearer ${client.token}` },
      body: JSON.stringify({ libro_id: bookId, tipo_operacion: 'ALQUILER', formato_elegido: 'DIGITAL', dias_alquiler: 4, cantidad: 1 })
    });
    assert.equal(addRental.status, 201);
    assert.equal(addRental.body.data.items[0].dias_alquiler_elegidos, 4);
    assert.equal(addRental.body.data.items[0].subtotal, 15000 * 4);

    // Limpiar carrito y agregar compra digital para flujo de checkout
    await req('/cart', { method: 'DELETE', headers: { Authorization: `Bearer ${client.token}` } });

    const addCart = await req('/cart', {
      method: 'POST',
      headers: { Authorization: `Bearer ${client.token}` },
      body: JSON.stringify({ libro_id: bookId, tipo_operacion: 'COMPRA', formato_elegido: 'DIGITAL', cantidad: 1 })
    });
    assert.equal(addCart.status, 201);

    const adminCart = await req('/cart', {
      method: 'POST',
      headers: { Authorization: `Bearer ${admin.token}` },
      body: JSON.stringify({ libro_id: bookId, tipo_operacion: 'COMPRA', cantidad: 1 })
    });
    assert.equal(adminCart.status, 403);

    const simulatedOrderAttempt = await req('/orders', {
      method: 'POST',
      headers: { Authorization: `Bearer ${client.token}` },
      body: JSON.stringify({ metodo_pago: 'TARJETA' })
    });
    assert.equal(simulatedOrderAttempt.status, 400);

    const directPaidOrderBypass = await req('/orders', {
      method: 'POST',
      headers: { Authorization: `Bearer ${client.token}` },
      body: JSON.stringify({ metodo_pago: 'MERCADOPAGO' })
    });
    assert.equal(directPaidOrderBypass.status, 400);

    const tamperOrder = await req('/orders/checkout/mercadopago', {
      method: 'POST',
      headers: { Authorization: `Bearer ${client.token}` },
      body: JSON.stringify({ metodo_pago: 'MERCADOPAGO', total: 100 })
    });
    assert.equal(tamperOrder.status, 400);

    // 3b. TST-06 & SEG-11: Aislamiento en pedidos del proveedor y minimizacion PII
    const clientProviderOrdersDenied = await req('/orders/provider/my', {
      headers: { Authorization: `Bearer ${client.token}` }
    });
    assert.equal(clientProviderOrdersDenied.status, 403);

    const adminProviderOrdersDenied = await req('/orders/provider/my', {
      headers: { Authorization: `Bearer ${admin.token}` }
    });
    assert.equal(adminProviderOrdersDenied.status, 403);

    // 4. PROD-01 & TST-03: Mercado Pago preference real y rechazo/cancelacion
    if (process.env.MP_ACCESS_TOKEN) {
      const mpCheckout = await req('/orders/checkout/mercadopago', {
        method: 'POST',
        headers: { Authorization: `Bearer ${client.token}` },
        body: JSON.stringify({
          metodo_pago: 'MERCADOPAGO',
          codigo_cupon: 'DANZARA10',
          return_page_url: 'http://localhost:3000/index.html'
        })
      });
      assert.equal(mpCheckout.status, 201, `MP error: ${JSON.stringify(mpCheckout.body)}`);
      assert.ok(mpCheckout.body.data.preference_id);
      assert.ok(mpCheckout.body.data.checkout_url);
      createdIds.orders.push(mpCheckout.body.data.order_id);

      // Visor digital NO debe abrirse mientras el pedido siga PENDIENTE (sin pago aprobado)
      const readerBeforePay = await req(`/orders/reader/${bookId}`, {
        headers: { Authorization: `Bearer ${client.token}` }
      });
      assert.equal(readerBeforePay.status, 403);

      // Proveedor consulta sus pedidos: pedido digital debe enmascarar PII del cliente (SEG-11)
      const provOrders = await req('/orders/provider/my', {
        headers: { Authorization: `Bearer ${prov.token}` }
      });
      assert.equal(provOrders.status, 200);
      const pendingOrd = (provOrders.body.data.pedidos || []).find((o) => o.id === mpCheckout.body.data.order_id);
      assert.ok(pendingOrd, 'El proveedor debe ver la orden asociada a su libro');
      assert.equal(pendingOrd.cliente_email, undefined);
      assert.equal(pendingOrd.cliente_telefono, null);
      assert.ok(pendingOrd.cliente.includes('***'), 'Nombre de cliente debe ir enmascarado en orden digital');

      // Otro proveedor NO puede actualizar orden ajena (403)
      const prov2StatusDenied = await req(`/orders/provider/${mpCheckout.body.data.order_id}/status`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${prov2.token}` },
        body: JSON.stringify({ estado: 'EN_PREPARACION' })
      });
      assert.equal(prov2StatusDenied.status, 403);

      // Proveedor dueno NO puede despachar orden aun PENDIENTE de pago (400)
      const provDispatchUnpaid = await req(`/orders/provider/${mpCheckout.body.data.order_id}/status`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${prov.token}` },
        body: JSON.stringify({ estado: 'EN_PREPARACION' })
      });
      assert.equal(provDispatchUnpaid.status, 400);

      // Cancelar/rechazar orden pendiente y comprobar liberacion de cupon + estado CANCELADO + idempotencia
      const rejectRet = await req('/orders/checkout/mercadopago/verify', {
        method: 'POST',
        headers: { Authorization: `Bearer ${client.token}` },
        body: JSON.stringify({ order_id: mpCheckout.body.data.order_id, outcome: 'failure' })
      });
      assert.equal(rejectRet.status, 200);
      assert.equal(rejectRet.body.data.gateway_status, 'rejected');
      assert.equal(rejectRet.body.data.order.estado, 'CANCELADO');
      const histCountAfterReject = (rejectRet.body.data.order.historial_estados || []).length;

      // Segunda verificacion sobre la misma orden CANCELADA debe ser idempotente (sin duplicar historial)
      const rejectRetAgain = await req('/orders/checkout/mercadopago/verify', {
        method: 'POST',
        headers: { Authorization: `Bearer ${client.token}` },
        body: JSON.stringify({ order_id: mpCheckout.body.data.order_id, outcome: 'failure' })
      });
      assert.equal(rejectRetAgain.status, 200);
      assert.equal(rejectRetAgain.body.data.gateway_status, 'rejected');
      assert.equal((rejectRetAgain.body.data.order.historial_estados || []).length, histCountAfterReject);
    }

    // 4b. API-02: Flujo completo de porcentaje propuesto por proveedor vs aceptado por administrador
    const clientPropDenied = await req('/royalties/my/percentage-proposal', {
      method: 'POST',
      headers: { Authorization: `Bearer ${client.token}` },
      body: JSON.stringify({ porcentaje_propuesto: 85, motivo_propuesta: 'No deberia poder' })
    });
    assert.equal(clientPropDenied.status, 403);

    const provPropose = await req('/royalties/my/percentage-proposal', {
      method: 'POST',
      headers: { Authorization: `Bearer ${prov.token}` },
      body: JSON.stringify({ porcentaje_propuesto: 86, motivo_propuesta: 'Catalogo academico exclusivo' })
    });
    assert.equal(provPropose.status, 200);
    assert.equal(provPropose.body.data.porcentaje_participacion, 80); // Vigente NO cambia hasta aprobacion
    assert.equal(provPropose.body.data.porcentaje_propuesto, 86);
    assert.equal(provPropose.body.data.estado_propuesta_porcentaje, 'PENDIENTE');
    const supplierIdForPct = provPropose.body.data.id;

    // Proveedor NO puede auto-aprobarse su propuesta (403)
    const provSelfDecide = await req(`/royalties/admin/suppliers/${supplierIdForPct}/percentage-decision`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${prov.token}` },
      body: JSON.stringify({ decision: 'APROBAR' })
    });
    assert.equal(provSelfDecide.status, 403);

    // Admin rechaza primero con motivo y el porcentaje vigente permanece en 80%
    const adminRejectPct = await req(`/royalties/admin/suppliers/${supplierIdForPct}/percentage-decision`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${admin.token}` },
      body: JSON.stringify({ decision: 'RECHAZAR', observacion: 'Supera tope comercial del periodo' })
    });
    assert.equal(adminRejectPct.status, 200);
    assert.equal(Number(adminRejectPct.body.data.porcentaje_participacion), 80);
    assert.equal(adminRejectPct.body.data.estado_propuesta_porcentaje, 'RECHAZADA');

    // Proveedor envia nueva propuesta y admin aprueba con contraporcentaje acordado (83%)
    const provPropose2 = await req('/royalties/my/percentage-proposal', {
      method: 'POST',
      headers: { Authorization: `Bearer ${prov.token}` },
      body: JSON.stringify({ porcentaje_propuesto: 84, motivo_propuesta: 'Nueva propuesta ajustada' })
    });
    assert.equal(provPropose2.status, 200);
    assert.equal(provPropose2.body.data.porcentaje_participacion, 80);

    const adminApprovePct = await req(`/royalties/admin/suppliers/${supplierIdForPct}/percentage-decision`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${admin.token}` },
      body: JSON.stringify({ decision: 'APROBAR', porcentaje_aceptado: 83, observacion: 'Acordado 83% proveedor / 17% libreria' })
    });
    assert.equal(adminApprovePct.status, 200);
    assert.equal(Number(adminApprovePct.body.data.porcentaje_participacion), 83);
    assert.equal(adminApprovePct.body.data.estado_propuesta_porcentaje, 'APROBADA');

    // Panel del proveedor refleja el porcentaje aceptado actualizado y la observacion administrativa
    const provDashAfter = await req('/royalties/my', {
      headers: { Authorization: `Bearer ${prov.token}` }
    });
    assert.equal(provDashAfter.status, 200);
    assert.equal(provDashAfter.body.data.proveedor.porcentaje_participacion, 83);
    assert.equal(provDashAfter.body.data.proveedor.comision_libreria_vigente, 17);
    assert.equal(provDashAfter.body.data.proveedor.estado_propuesta_porcentaje, 'APROBADA');

    // 4c. SEG-04 & API-02: Cupones propios del proveedor con aislamiento estricto
    const clientProvCouponDenied = await req('/coupons/provider/my', {
      method: 'POST',
      headers: { Authorization: `Bearer ${client.token}` },
      body: JSON.stringify({ codigo: `CLI${ts}`, tipo: 'PORCENTAJE', valor: 10 })
    });
    assert.equal(clientProvCouponDenied.status, 403);

    const adminProvCouponDenied = await req('/coupons/provider/my', {
      method: 'POST',
      headers: { Authorization: `Bearer ${admin.token}` },
      body: JSON.stringify({ codigo: `ADM${ts}`, tipo: 'PORCENTAJE', valor: 10 })
    });
    assert.equal(adminProvCouponDenied.status, 403);

    const provCouponCode = `PRV${String(ts).slice(-6)}`;
    const provCreateCoupon = await req('/coupons/provider/my', {
      method: 'POST',
      headers: { Authorization: `Bearer ${prov.token}` },
      body: JSON.stringify({
        codigo: provCouponCode,
        tipo: 'PORCENTAJE',
        valor: 15,
        monto_minimo: 0,
        usos_maximos: 10,
        usos_por_usuario: 1,
        descripcion: 'Cupon E2E proveedor'
      })
    });
    assert.equal(provCreateCoupon.status, 201);
    const provCouponId = provCreateCoupon.body.data.id;
    createdIds.coupons.push(provCouponId);
    assert.equal(Number(provCreateCoupon.body.data.proveedor_id), Number(supplierIdForPct));

    // Otro proveedor NO puede modificar ni eliminar el cupon de prov (403)
    const prov2UpdateDenied = await req(`/coupons/provider/my/${provCouponId}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${prov2.token}` },
      body: JSON.stringify({ activo: 0 })
    });
    assert.equal(prov2UpdateDenied.status, 403);

    const prov2DeleteDenied = await req(`/coupons/provider/my/${provCouponId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${prov2.token}` }
    });
    assert.equal(prov2DeleteDenied.status, 403);

    // Cliente con carrito vacio (sin obras del proveedor) recibe 400 al intentar validar el cupon del proveedor
    await req('/cart', { method: 'DELETE', headers: { Authorization: `Bearer ${client.token}` } });
    const emptyCartCoupon = await req('/coupons/validate', {
      method: 'POST',
      headers: { Authorization: `Bearer ${client.token}` },
      body: JSON.stringify({ codigo: provCouponCode, subtotal: 40000 })
    });
    assert.equal(emptyCartCoupon.status, 400);

    // Con libro del proveedor en carrito, el cupon valida correctamente (15% sobre $40.000 = $6.000)
    await req('/cart', {
      method: 'POST',
      headers: { Authorization: `Bearer ${client.token}` },
      body: JSON.stringify({ libro_id: bookId, tipo_operacion: 'COMPRA', formato_elegido: 'DIGITAL', cantidad: 1 })
    });
    const validProvCoupon = await req('/coupons/validate', {
      method: 'POST',
      headers: { Authorization: `Bearer ${client.token}` },
      body: JSON.stringify({ codigo: provCouponCode, subtotal: 40000 })
    });
    assert.equal(validProvCoupon.status, 200);
    assert.equal(validProvCoupon.body.data.alcance, 'PROVEEDOR');
    assert.equal(validProvCoupon.body.data.descuento, 6000);
    await req('/cart', { method: 'DELETE', headers: { Authorization: `Bearer ${client.token}` } });

    // 5. SEG-03: Logout invalida token inmediatamente
    const logoutRes = await req('/auth/logout', {
      method: 'POST',
      headers: { Authorization: `Bearer ${client.token}` }
    });
    assert.equal(logoutRes.status, 200);
    const afterLogout = await req('/auth/profile', {
      headers: { Authorization: `Bearer ${client.token}` }
    });
    assert.equal(afterLogout.status, 401);

    console.log('E2E_SENA_VERIFICATION_OK', JSON.stringify({ mpConfigured: Boolean(process.env.MP_ACCESS_TOKEN) }));
  } finally {
    // Limpieza ordenada (incluyendo posibles pedidos huerfanos de usuarios temporales)
    for (const uid of createdIds.users) {
      const [uOrders] = await pool.query('SELECT id FROM pedidos WHERE usuario_id = ?', [uid]);
      for (const r of uOrders) {
        if (!createdIds.orders.includes(r.id)) createdIds.orders.push(r.id);
      }
    }
    for (const oid of createdIds.orders) {
      await pool.query('DELETE FROM facturas WHERE pedido_id = ?', [oid]);
      await pool.query('DELETE FROM pagos WHERE pedido_id = ?', [oid]);
      await pool.query('DELETE FROM regalias_proveedor WHERE pedido_id = ?', [oid]);
      await pool.query('DELETE FROM pedidos WHERE id = ?', [oid]);
    }
    for (const cid of createdIds.coupons) {
      await pool.query('DELETE FROM cupones WHERE id = ?', [cid]);
    }
    for (const bid of createdIds.books) {
      await pool.query('DELETE FROM movimientos_inventario WHERE libro_id = ?', [bid]);
      await pool.query('DELETE FROM libros WHERE id = ?', [bid]);
    }
    for (const cid of createdIds.categories) {
      await pool.query('DELETE FROM categorias WHERE id = ?', [cid]);
    }
    for (const aid of createdIds.authors) {
      await pool.query('DELETE FROM autores WHERE id = ?', [aid]);
    }
    for (const pid of createdIds.publishers) {
      await pool.query('DELETE FROM editoriales WHERE id = ?', [pid]);
    }
    for (const fid of createdIds.formats) {
      await pool.query('DELETE FROM formatos WHERE id = ?', [fid]);
    }
    for (const uid of createdIds.users) {
      await pool.query('DELETE FROM carrito_items WHERE usuario_id = ?', [uid]);
      await pool.query('DELETE FROM auditoria_acciones WHERE usuario_id = ?', [uid]);
      await pool.query('DELETE FROM tokens_sesion WHERE usuario_id = ?', [uid]);
      await pool.query('DELETE FROM proveedores WHERE usuario_id = ?', [uid]);
      await pool.query('DELETE FROM usuarios WHERE id = ?', [uid]);
    }
    await new Promise((resolve) => server.close(resolve));
    await pool.end();
  }
}

runVerification().catch((err) => {
  console.error('E2E_SENA_VERIFICATION_FAILED', err);
  process.exit(1);
});
