# Evidencias Técnicas – Plan de Mejoramiento SENA (`VIRTUAL_PUERTAS_DEL_SABER`)

Documento técnico consolidado de controles de seguridad, integridad relacional, integración oficial de pagos con Mercado Pago Colombia, pruebas automatizadas de autorización y minimización de datos personales para la sustentación final de **Librería Virtual Danzara** (Tecnólogo ADSO – SENA).

---

## 1. Seguridad, Autenticación, RBAC y Regla de Proveedor (`SEG-03`, `SEG-04`, `SEG-09`)

### 1.1 Controles implementados en autenticación (`SEG-03`)
- **Hash de contraseñas:** `bcryptjs` con factor de costo `10`.
- **Anti-bot en autenticación:** CAPTCHA visual SVG distorsionado de 6 caracteres de **un solo uso** (hash SHA-256 salado + `jti` anti-replay, sin exponer texto plano en la respuesta ni en el JWT) con soporte nativo para Google reCAPTCHA v2 (`RECAPTCHA_SITE_KEY`/`RECAPTCHA_SECRET_KEY`) en `POST /api/auth/login`, `POST /api/auth/register` y `POST /api/auth/forgot-password`.
- **Bloqueo por fuerza bruta:** bloqueo automático de cuenta tras 5 intentos fallidos consecutivos (`intentos_fallidos` + `estado = 'BLOQUEADO'`).
- **Revocación real de sesiones (`token_version`):** columna `usuarios.token_version` validada en `verifyToken` ([authMiddleware.js](../backend/src/middlewares/authMiddleware.js)). Al cerrar sesión (`POST /api/auth/logout`), cambiar contraseña, restablecer clave, modificar rol/estado o actualizar permisos individuales de un usuario, se incrementa `token_version` y cualquier JWT anterior es rechazado con `401 Unauthorized`.
- **Recuperación de contraseña sin fuga de OTP:** `POST /api/auth/forgot-password` genera código numérico aleatorio de 6 dígitos con `crypto.randomInt`, almacena su hash SHA-256 con vigencia de 15 minutos en `tokens_sesion`, **nunca** devuelve el código en la respuesta JSON HTTP y responde de forma uniforme para evitar enumeración de correos.

### 1.2 Regla de publicación exclusiva y gestión operativa del proveedor (`SEG-09`)
- **Publicación exclusiva por proveedor:** únicamente el rol **`PROVEEDOR`** (permiso `PUBLICAR_LIBROS_PROPIOS`) puede registrar y editar la información de sus libros mediante `/api/books/my-publications`, incluyendo la creación de **categorías, autores, editoriales y formatos** necesarios al publicar (`POST /api/books/categories`, `/authors`, `/publishers`, `/formats`).
- **Portal de Proveedor con menú lateral dinámico por permisos:** interfaz operativa con barra lateral izquierda alineada al panel administrativo donde cada módulo se habilita como objeto según sus permisos granulares (`PUBLICAR_LIBROS_PROPIOS`, `PROVEEDOR_PEDIDOS_GESTIONAR`, `PROVEEDOR_TRAZABILIDAD_VER`, `CUPONES_PROVEEDOR_GESTIONAR`, `PROVEEDOR_GANANCIAS_VER` y módulos adicionales asignados desde Roles y Permisos).
- **Blindaje de segregación en código y BD:**
  - Los roles **`ADMIN`** y **`BIBLIOTECARIO`** tienen revocados `CATALOGO_CREAR` y `CATALOGO_EDITAR` en [init.sql](../backend/database/init.sql) y [schemaUpgrade.js](../backend/src/config/schemaUpgrade.js).
  - Además, [roleService.js](../backend/src/services/roleService.js) bloquea con `400 Bad Request` cualquier intento de reasignar `CATALOGO_CREAR`, `CATALOGO_EDITAR` o permisos de `Cliente`/`Publicaciones` al rol `ADMIN` (y `CATALOGO_CREAR`/`CATALOGO_EDITAR` a `BIBLIOTECARIO`), tanto a nivel de rol (`PUT /api/roles/:id/permissions`) como de usuario individual (`PUT /api/users/:id/permissions`).
  - El `PROVEEDOR` **no** puede editar ni eliminar parametrización existente (`PUT`/`DELETE` restringidos a `PARAMETRIZACION_GESTIONAR`), ni aprobar obras mediante `/approval`, ni gestionar pedidos de libros de otro proveedor (`403 Forbidden`).

### 1.3 Matriz de Roles y Permisos Efectivos (`SEG-04`)

| Recurso / Operación | Endpoint directo | Anónimo | `CLIENTE` / `CLIENTE_VIP` | `PROVEEDOR` | `SOPORTE_CLIENTE` | `BIBLIOTECARIO` | `ADMIN` |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| Catálogo público aprobado | `GET /api/books` | ✅ 200 | ✅ 200 | ✅ 200 | ✅ 200 | ✅ 200 | ✅ 200 |
| Detalle obra oculta / descontinuada | `GET /api/books/:id` | ❌ 404 | ❌ 404 | ✅ dueño / ❌ 404 otros | ❌ 404 | ✅ 200 | ✅ 200 |
| Publicar / editar libro propio | `POST/PUT /api/books/my-publications` | ❌ 401 | ❌ 403 | ✅ 201/200 (solo propios) | ❌ 403 | ❌ 403 | ❌ 403 |
| Crear categorías, autores, editoriales, formatos | `POST /api/books/categories\|authors\|publishers\|formats` | ❌ 401 | ❌ 403 | ✅ 201 | ❌ 403 | ✅ 201 | ✅ 201 |
| Editar / eliminar parametrización existente | `PUT/DELETE /api/books/categories\|authors\|publishers\|formats/:id` | ❌ 401 | ❌ 403 | ❌ 403 | ❌ 403 | ✅ 200 | ✅ 200 |
| Crear libro directo sin flujo proveedor | `POST /api/books` | ❌ 401 | ❌ 403 | ❌ 403 | ❌ 403 | ❌ 403 | ❌ 403 |
| Aprobar / rechazar / moderar libro | `PATCH /api/books/:id/approval` | ❌ 401 | ❌ 403 | ❌ 403 | ❌ 403 | ✅ 200 | ✅ 200 |
| Carrito, cupones y checkout Mercado Pago | `/api/cart`, `/api/coupons/validate`, `POST /api/orders/checkout/mercadopago` | ❌ 401 | ✅ 200/201 | ❌ 403 | ❌ 403 | ❌ 403 | ❌ 403 |
| Pedidos recibidos y despacho del proveedor | `GET /api/orders/provider/my`, `PATCH /api/orders/provider/:id/status` | ❌ 401 | ❌ 403 | ✅ (`PROVEEDOR_PEDIDOS_GESTIONAR`, solo propios) | ❌ 403 | ❌ 403 | ❌ 403 |
| Cupones promocionales del proveedor | `/api/coupons/provider/my*` | ❌ 401 | ❌ 403 | ✅ (`CUPONES_PROVEEDOR_GESTIONAR`, solo sus libros) | ❌ 403 | ❌ 403 | ❌ 403 |
| Biblioteca Digital y Visor Seguro | `GET /api/orders/library/my`, `GET /api/orders/reader/:bookId` | ❌ 401 | ✅ (solo `DIGITAL` pagado o alquiler vigente) | ✅ (solo obras propias) | ❌ 403 | ✅ (moderación) | ✅ (moderación) |
| Trazabilidad, regalías y propuesta de % propio | `GET /api/royalties/my`, `POST /api/royalties/my/percentage-proposal` | ❌ 401 | ❌ 403 | ✅ (`PROVEEDOR_GANANCIAS_VER` / `PROVEEDOR_TRAZABILIDAD_VER`) | ❌ 403 | ❌ 403 (solo trazabilidad) | ❌ 403 (solo trazabilidad) |
| Aprobar / rechazar propuesta de % de proveedor | `PATCH /api/royalties/admin/suppliers/:id/percentage-decision` | ❌ 401 | ❌ 403 | ❌ 403 | ❌ 403 | ✅ 200 | ✅ 200 |
| Liquidar pagos a proveedores | `POST /api/royalties/admin/settlements` | ❌ 401 | ❌ 403 | ❌ 403 | ❌ 403 | ✅ 201 | ✅ 201 |
| Gestión de usuarios | `GET/PUT /api/users` | ❌ 401 | ❌ 403 | ❌ 403 | ✅ 200 | ❌ 403 (proyección mínima si gestiona proveedores) | ✅ 200 |
| Roles, permisos y auditoría | `/api/roles*`, `/api/orders/history/audit` | ❌ 401 | ❌ 403 | ❌ 403 | ❌ 403 | ❌ 403 | ✅ 200 (con bloqueo `SEG-09`) |

---

## 2. Reglas de Negocio, Cupones, Comisión, Ganancia e Integridad (`API-02`, `DAT-01`, `DAT-02`)

### 2.1 Tres modalidades diferenciadas y cálculos exclusivamente en servidor (`API-02`)
1. **Cero confianza en el cliente:** `validateOrderPayload` ([validators.js](../backend/src/middlewares/validators.js)) rechaza con HTTP `400` cualquier petición que envíe métodos de pago no autorizados o campos calculados (`subtotal`, `descuento`, `impuestos`, `total`, `precio_unitario`, `porcentaje_proveedor`, `monto_proveedor`, `comision_libreria`, `formato_elegido`, `dias_alquiler_elegidos`).
2. **Diferenciación estricta entre modalidades ([cartService.js](../backend/src/services/cartService.js), [orderService.js](../backend/src/services/orderService.js)):**
   - **Alquiler por días (`ALQUILER`):** el proveedor parametriza la tarifa diaria (`precio_alquiler`) y el máximo de días (`dias_alquiler`, `1..365`). El cliente elige la duración (`dias_alquiler_elegidos`) y el backend calcula automáticamente `precio_unitario = tarifa_diaria × dias_alquiler_elegidos`, creando el acceso temporal en `prestamos_alquileres` con fecha exacta de vencimiento.
   - **Compra Digital (`COMPRA` + `DIGITAL`):** sin límite de días (propiedad permanente de lectura exclusiva en plataforma), no descuenta `stock_fisico`, no exige dirección de envío y habilita al instante **Mi Biblioteca Digital** y el **Visor Seguro**.
   - **Compra Física (`COMPRA` + `FISICO`):** valida y descuenta `stock_fisico`, exige dirección y ciudad de envío, **no** habilita lectura en el visor digital (`403`) y queda en estado `PAGADO` para gestión logística del proveedor (`PAGADO → EN_PREPARACION → ENVIADO → ENTREGADO`, sin retrocesos).
3. **Reglas de cupones ([couponService.js](../backend/src/services/couponService.js)):**
   - Tipos válidos: `PORCENTAJE` (`0 < valor <= 100`) y `MONTO_FIJO` (`valor > 0`, acotado al subtotal).
   - **Alcance global vs. por proveedor (`cupones.proveedor_id`):** los cupones del administrador (`proveedor_id IS NULL`) aplican a toda la orden; los cupones creados por un proveedor (`CUPONES_PROVEEDOR_GESTIONAR`) aplican **exclusivamente** sobre el subtotal de las obras de ese proveedor, sin afectar las regalías de otros proveedores en carritos mixtos.
   - Verificación atómica en transacción (`FOR UPDATE`): estado `activo`, `fecha_expiracion`, `monto_minimo`, tope global `usos_actuales < usos_maximos` y tope individual `usos_por_usuario` en `cupon_usos`. Al cancelar o rechazar un pago pendiente se libera el cupón.
4. **Distribución exacta entre ganancia del proveedor y comisión de la librería ([royaltyService.js](../backend/src/services/royaltyService.js)):**
   - Base neta prorrateada: cuando aplica un cupón de descuento, el total neto real (`order.total = subtotal - descuento`) se prorratea entre los ítems del pedido mediante `calculateOrderRoyaltyAllocations`, ajustando el residuo de redondeo en el último ítem (`SUM(valor_bruto) === order.total`).
   - Reparto por línea (`calculateRoyaltySplit`):
     - `monto_proveedor = round2(valor_bruto * (porcentaje_participacion / 100))`
     - `comision_libreria = round2(valor_bruto - monto_proveedor)`
     - Invariante garantizada: `monto_proveedor + comision_libreria === valor_bruto`.
   - **Separación auditable entre porcentaje propuesto y porcentaje aceptado:** el proveedor puede enviar una propuesta (`porcentaje_propuesto` entre `1%` y `95%` + `motivo_propuesta`) mediante `POST /api/royalties/my/percentage-proposal`, quedando en estado `PENDIENTE` sin alterar `porcentaje_participacion`. Todas las ventas y alquileres se calculan exclusivamente con el porcentaje **aceptado vigente** (`porcentaje_participacion`), que solo cambia cuando un administrador o bibliotecario con `PROVEEDORES_GESTIONAR` aprueba la propuesta (o fija un contraporcentaje acordado) vía `PATCH /api/royalties/admin/suppliers/:id/percentage-decision`, dejando observación y registro en `auditoria_acciones`.
   - Protección contable: si un pedido ya tiene regalías en estado `LIQUIDADA`, `cancelOrderRoyalties` bloquea su cancelación con `409 Conflict`.

### 2.2 Restricciones relacionales y de dominio en MySQL (`DAT-01`, `DAT-02`)
- **Llaves foráneas y unicidad** en [init.sql](../backend/database/init.sql) y [schemaUpgrade.js](../backend/src/config/schemaUpgrade.js):
  - `carrito_items`: `UNIQUE KEY uk_carrito_usuario_libro_tipo_fmt (usuario_id, libro_id, tipo_operacion, formato_elegido)` + `CHECK (dias_alquiler_elegidos IS NULL OR dias_alquiler_elegidos >= 1)`.
  - `detalle_pedidos`: columnas `formato_elegido`, `dias_alquiler_elegidos` + `CHECK (dias_alquiler_elegidos IS NULL OR dias_alquiler_elegidos >= 1)`.
  - `libros.proveedor_id -> proveedores.id` (`ON DELETE RESTRICT`), `cupon_usos -> cupones/usuarios/pedidos`, `liquidaciones_proveedores -> proveedores/usuarios`, `regalias_proveedor -> proveedores/libros/pedidos/detalle_pedidos/liquidaciones_proveedores`.
- **Restricciones `CHECK`:** precios/stocks no negativos, porcentajes vigentes `0..100` y propuestos `1..95` (`chk_prov_pct_propuesto`), cupones válidos (`chk_cupones_reglas`), totales coherentes (`descuento <= subtotal`, `chk_pedidos_totales`) y liquidaciones positivas (`monto_total > 0`).

---

## 3. Integración Funcional de Pagos con Mercado Pago (`PROD-01`, `TST-03`)

- **Pasarela única oficial:** **Mercado Pago Colombia (Checkout Pro · COP)**. Se eliminaron todos los formularios simulados (Tarjeta local, PSE simulado, Transferencia simulada, Contraentrega y `pasarela-banco.html`) y se bloqueó en backend cualquier pago con saldo `> $0` por fuera de `/api/orders/checkout/mercadopago`.
- **Flujo técnico ([paymentGatewayService.js](../backend/src/services/paymentGatewayService.js), [orderService.js](../backend/src/services/orderService.js)):**
  1. `POST /api/orders/checkout/mercadopago`: valida carrito, formato, días y cupón en transacción, crea orden `PENDIENTE` (sin entregar acceso ni causar regalías), crea preferencia real contra `POST https://api.mercadopago.com/checkout/preferences` y retorna `checkout_url`.
  2. `POST /api/orders/checkout/mercadopago/verify` y webhook `POST /api/orders/webhooks/mercadopago`: verifican el estado real directamente contra `GET /v1/payments/{id}` o `GET /v1/payments/search?external_reference={numero_orden}`, validando coincidencia de referencia, moneda `COP` y monto exacto:
     - **Resultado exitoso (`approved`):** registra `MP-{id}`, marca pago `APROBADO`, descuenta stock solo en ítems `FISICO`, genera factura secuencial `FV-XXXX`, habilita lectura digital solo en ítems `DIGITAL`, registra alquiler por los días exactos elegidos y causa regalías.
     - **Resultado fallido (`rejected` / `cancelled`):** registra `RECHAZADO` con el `status_detail` real de Mercado Pago, marca orden `CANCELADO`, libera el cupón, **no** descuenta inventario, **no** otorga acceso al visor y **no** genera regalías.

---

## 4. Pruebas Automatizadas de Autenticación, Autorización y Negocio (`TST-06`)

1. **Suite unitaria y HTTP Express ([api.test.js](../backend/tests/api.test.js)):**
   - Ejecución: `npm test` (en `backend/`) -> **24/24 pruebas aprobadas**.
   - Cubre matriz RBAC (`requirePermission`, `optionalVerifyToken`, `requireRole`), bloqueo de métodos simulados (`TARJETA`, `PSE`, `TRANSFERENCIA`, `EFECTIVO`) y anti-tampering en `validateOrderPayload`, `resolveChosenFormat`, `resolveRentalDays`, `calculateRentalTotal`, validaciones de cupones/documentos, prorrateo exacto de regalías y servicio Mercado Pago (creación de preferencia, búsqueda por referencia, pago aprobado y pago rechazado).
2. **Suite E2E contra MySQL y API real de Mercado Pago ([e2e_sena_verification.js](../backend/tests/e2e_sena_verification.js)):**
   - Ejecución: `node -r dotenv/config tests/e2e_sena_verification.js` -> **`E2E_SENA_VERIFICATION_OK`**.
   - Valida por acceso directo HTTP:
     - `forgot-password` sin fuga de OTP y revocación inmediata de JWT tras `logout` (`401`).
     - Regla `SEG-09`: `ADMIN` y `CLIENTE` reciben `403` al intentar registrar libros; `ADMIN` recibe `400` al intentar reasignarse `CATALOGO_CREAR` vía `/api/roles/1/permissions`; `PROVEEDOR` publica obras y crea parametrización pero recibe `403` al intentar borrar parámetros o editar libros/pedidos de otro proveedor.
     - Bloqueo de `POST /api/orders` simulado (`400`) y manipulación de `total` (`400`).
     - Alquiler por días (`tarifa × días`), bloqueo del visor (`403`) antes de pago aprobado, minimización de PII del proveedor (`SEG-11`) y creación/cancelación real de preferencia en Mercado Pago.

---

## 5. Tratamiento y Minimización de Datos Personales (`SEG-11`)

- **Aplicabilidad:** **Aplica**, conforme a la **Ley 1581 de 2012 (Colombia)**, dado que la plataforma trata datos personales para autenticación, facturación comercial `FV-XXXX`, logística de envíos físicos y liquidación de regalías a proveedores.

| Tabla / Campo | Finalidad estricta | Control de acceso y minimización |
| :--- | :--- | :--- |
| `usuarios.nombre`, `apellido`, `email` | Autenticación, facturación `FV-XXXX` y marca de agua en Visor Seguro | Acceso completo solo al titular (`GET /api/auth/profile`) y personal con `USUARIOS_VER`. En trazabilidad de obras y en pedidos **solo digitales** del proveedor, el nombre se enmascara (`Cl*** P.`) y el `email` **nunca** se expone al proveedor. |
| `usuarios.telefono`, `documento_identidad` | Facturación comercial y contacto logístico únicamente en envíos físicos | Solo titular, factura del propietario y `USUARIOS_VER`. El proveedor **no** recibe teléfono en pedidos digitales y **nunca** recibe `documento_identidad`; solo consulta teléfono y dirección cuando existe un libro **físico** por despachar. |
| `usuarios.password_hash` | Autenticación segura | Hash irreversible `bcryptjs`; nunca proyectado ni devuelto en ninguna respuesta API. |
| `pedidos.direccion_envio`, `ciudad` | Exclusivamente entrega física de ejemplares impresos | En compras/alquileres digitales no se solicita captura (`Entrega digital en plataforma`). Acceso restringido al cliente dueño, `PEDIDOS_VER_TODOS` y al proveedor únicamente en órdenes físicas. |
| `pagos.detalle_pago` | Evidencia y auditoría de transacciones | Todos los datos de tarjeta/banco se procesan directamente en **Mercado Pago**; la plataforma nunca almacena CVV ni PAN completo. |
| `proveedores.banco_billetera`, `numero_cuenta` | Desembolso de liquidaciones (`LQ-XXXX`) | Solo editable por el titular proveedor o administración autorizada; en vistas resumen se expone enmascarado (`****1234`). |
| `auditoria_acciones.ip_origen` | Trazabilidad de seguridad, alertas anti-captura y rate limiting | Visible solo para roles con `AUDITORIA_VER`; enmascarado en consultas del proveedor. |
