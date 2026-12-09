# Evidencias Técnicas – Plan de Mejoramiento SENA (`VIRTUAL_PUERTAS_DEL_SABER`)

Documento técnico consolidado de implementación, controles de seguridad, integridad relacional, integración de pasarela de pagos en Sandbox, pruebas de autorización y protección de datos personales para la nueva sustentación de **Librería Virtual Danzara**.

---

## 1. Seguridad, Autenticación, RBAC y Regla de Proveedor (`SEG-03`, `SEG-04`, `SEG-09`)

### 1.1 Controles implementados en autenticación (`SEG-03`)
- **Hash de contraseñas:** `bcryptjs` con factor de costo `10`.
- **Anti-bot en autenticación:** CAPTCHA matemático firmado con JWT (`POST /api/auth/login`, `POST /api/auth/register`, `POST /api/auth/forgot-password`).
- **Bloqueo por fuerza bruta:** bloqueo automático de cuenta tras 5 intentos fallidos consecutivos (`intentos_fallidos` + `estado = 'BLOQUEADO'`).
- **Revocación real de sesiones (`token_version`):** columna `usuarios.token_version` validada en `verifyToken` ([authMiddleware.js](file:///c:/xampp/htdocs/VIRTUAL_PUERTAS_DEL_SABER/backend/src/middlewares/authMiddleware.js)). Al cerrar sesión (`POST /api/auth/logout`), cambiar contraseña, restablecer clave o modificar rol/estado de un usuario, se incrementa `token_version` y cualquier JWT anterior queda rechazado con `401 Unauthorized`.
- **Recuperación de contraseña sin fuga de OTP:** `POST /api/auth/forgot-password` genera código numérico aleatorio de 6 dígitos con `crypto.randomInt`, almacena su hash SHA-256 con vigencia de 15 minutos en `tokens_sesion`, **nunca** devuelve el código en la respuesta JSON HTTP y responde de forma uniforme para evitar enumeración de correos.

### 1.2 Regla de publicación exclusiva por proveedor (`SEG-09`)
- **Principio aplicado:** únicamente el rol **`PROVEEDOR`** (permiso `PUBLICAR_LIBROS_PROPIOS`) puede registrar y modificar la información de los libros mediante `/api/books/my-publications`, incluyendo la creación directa de **categorías, autores, editoriales y formatos** necesarios al momento de registrar una obra (`POST /api/books/categories`, `/authors`, `/publishers`, `/formats`).
- Toda obra registrada entra automáticamente vinculada al registro del proveedor (`proveedor_id`, `publicado_por`, `documento_ingreso: AUTOPUB-XXXXXX`) y queda publicada de forma directa e inmediata en el catálogo (`estado_aprobacion = 'APROBADO'`) sin requerir confirmación previa del administrador.
- Los roles **`ADMIN`** y **`BIBLIOTECARIO`** tienen revocados los permisos `CATALOGO_CREAR` y `CATALOGO_EDITAR` en BD ([init.sql](file:///c:/xampp/htdocs/VIRTUAL_PUERTAS_DEL_SABER/backend/database/init.sql) y [schemaUpgrade.js](file:///c:/xampp/htdocs/VIRTUAL_PUERTAS_DEL_SABER/backend/src/config/schemaUpgrade.js)); su función es exclusivamente de **moderación posterior** (`CATALOGO_APROBAR`, `CATALOGO_ELIMINAR`), **gestión/edición maestra de parametrización** (`PUT/DELETE` con `PARAMETRIZACION_GESTIONAR`), **control de inventario** (`INVENTARIO_VER`) y **liquidación de regalías** (`LIQUIDACIONES_GESTIONAR`).
- El `PROVEEDOR` **no** puede editar ni eliminar parámetros existentes (`PUT`/`DELETE` restringidos a `PARAMETRIZACION_GESTIONAR`), garantizando la integridad referencial del resto del catálogo.

### 1.3 Matriz de Roles y Permisos Efectivos (`SEG-04`)

| Recurso / Operación | Endpoint directo | Anónimo | `CLIENTE` / `CLIENTE_VIP` | `PROVEEDOR` | `SOPORTE_CLIENTE` | `BIBLIOTECARIO` | `ADMIN` |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| Catálogo público aprobado | `GET /api/books` | ✅ 200 | ✅ 200 | ✅ 200 | ✅ 200 | ✅ 200 | ✅ 200 |
| Detalle obra oculta / descontinuada | `GET /api/books/:id` | ❌ 404 | ❌ 404 | ✅ dueño / ❌ 404 otros | ❌ 404 | ✅ 200 | ✅ 200 |
| Publicar / editar libro propio | `POST/PUT /api/books/my-publications` | ❌ 401 | ❌ 403 | ✅ 201/200 (directo `APROBADO`, solo propios) | ❌ 403 | ❌ 403 | ❌ 403 |
| Crear categorías, autores, editoriales, formatos | `POST /api/books/categories\|authors\|publishers\|formats` | ❌ 401 | ❌ 403 | ✅ 201 | ❌ 403 | ✅ 201 | ✅ 201 |
| Editar / eliminar parametrización existente | `PUT/DELETE /api/books/categories\|authors\|publishers\|formats/:id` | ❌ 401 | ❌ 403 | ❌ 403 | ❌ 403 | ✅ 200 | ✅ 200 |
| Crear libro directo sin flujo proveedor | `POST /api/books` | ❌ 401 | ❌ 403 | ❌ 403 | ❌ 403 | ❌ 403 | ❌ 403 |
| Aprobar / rechazar libro | `PATCH /api/books/:id/approval` | ❌ 401 | ❌ 403 | ❌ 403 | ❌ 403 | ✅ 200 | ✅ 200 |
| Carrito, cupones y pedidos/pagos | `/api/cart`, `/api/coupons/validate`, `POST /api/orders*` | ❌ 401 | ✅ 200/201 | ❌ 403 | ❌ 403 | ❌ 403 | ❌ 403 |
| Ver pedidos/alquileres propios | `GET /api/orders/my`, `GET /api/orders/:id/invoice` | ❌ 401 | ✅ (solo propios) | ❌ 403 | ❌ 403 | ❌ 403 | ❌ 403 (`PEDIDOS_VER_TODOS` usa `/orders` y `/:id`) |
| Trazabilidad y regalías propias | `GET /api/royalties/my`, `/publications/:id/traceability` | ❌ 401 | ❌ 403 | ✅ (solo propios) | ❌ 403 | ❌ 403 (solo trazabilidad) | ❌ 403 (solo trazabilidad) |
| Liquidar pagos a proveedores | `POST /api/royalties/admin/settlements` | ❌ 401 | ❌ 403 | ❌ 403 | ❌ 403 | ✅ 201 | ✅ 201 |
| Gestión de usuarios | `GET/PUT /api/users` | ❌ 401 | ❌ 403 | ❌ 403 | ✅ 200 | ❌ 403 (proyección mínima si gestiona proveedores) | ✅ 200 |
| Roles, permisos y auditoría | `/api/roles*`, `/api/orders/history/audit` | ❌ 401 | ❌ 403 | ❌ 403 | ❌ 403 | ❌ 403 | ✅ 200 |

---

## 2. Cupones, Comisión, Ganancia del Proveedor e Integridad (`API-02`, `DAT-01`, `DAT-02`)

### 2.1 Reglas de negocio y cálculos en servidor (`API-02`)
1. **Cero confianza en el cliente:** `validateOrderPayload` ([validators.js](file:///c:/xampp/htdocs/VIRTUAL_PUERTAS_DEL_SABER/backend/src/middlewares/validators.js)) rechaza con HTTP `400` cualquier petición que envíe `subtotal`, `descuento`, `impuestos`, `total`, `precio_unitario`, `porcentaje_proveedor`, `monto_proveedor` o `comision_libreria`. Todo se calcula en transacción SQL usando precios y porcentajes vigentes en BD.
2. **Precios obligatorios:** los libros en modalidad `VENTA` o `VENTA_ALQUILER` exigen `precio_venta > 0`; `ALQUILER` o `VENTA_ALQUILER` exigen `precio_alquiler > 0`; únicamente `COMPARTIDO` opera en `$0`.
3. **Reglas de cupones ([couponService.js](file:///c:/xampp/htdocs/VIRTUAL_PUERTAS_DEL_SABER/backend/src/services/couponService.js)):**
   - Tipos válidos: `PORCENTAJE` (`0 < valor <= 100`) y `MONTO_FIJO` (`valor > 0`, acotado al subtotal).
   - Validación tanto en creación (`POST /api/coupons`) como en actualización (`PUT /api/coupons/:id`).
   - Restricciones verificadas en transacción (`FOR UPDATE`): estado `activo`, `fecha_expiracion`, `monto_minimo`, tope global `usos_actuales < usos_maximos` (actualización atómica condicional) y tope individual por cliente `usos_por_usuario` mediante la tabla `cupon_usos`.
   - Al cancelar o rechazar un pedido pendiente se libera `cupon_usos` y se revierte `usos_actuales`.
4. **Distribución exacta entre proveedor y librería ([royaltyService.js](file:///c:/xampp/htdocs/VIRTUAL_PUERTAS_DEL_SABER/backend/src/services/royaltyService.js)):**
   - Base neta prorrateada: cuando un pedido incluye descuento por cupón, el ingreso neto efectivo (`order.total = subtotal - descuento`) se distribuye proporcionalmente entre los ítems del pedido mediante `calculateOrderRoyaltyAllocations`, ajustando cualquier residuo de redondeo en el último ítem para garantizar exactitud (`SUM(valor_bruto) === order.total`).
   - Reparto por línea (`calculateRoyaltySplit`):
     - `monto_proveedor = round2(valor_bruto * (porcentaje_participacion / 100))`
     - `comision_libreria = round2(valor_bruto - monto_proveedor)`
     - Invariante garantizada: `monto_proveedor + comision_libreria === valor_bruto`.
   - Si un pedido ya tiene regalías en estado `LIQUIDADA`, `cancelOrderRoyalties` impide la cancelación automática con HTTP `409 Conflict` para proteger la integridad contable.

### 2.2 Restricciones relacionales y de dominio en MySQL (`DAT-01`, `DAT-02`)
- **Llaves foráneas verificadas** en [init.sql](file:///c:/xampp/htdocs/VIRTUAL_PUERTAS_DEL_SABER/backend/database/init.sql) y [schemaUpgrade.js](file:///c:/xampp/htdocs/VIRTUAL_PUERTAS_DEL_SABER/backend/src/config/schemaUpgrade.js):
  - `libros.proveedor_id -> proveedores.id` (`ON DELETE RESTRICT`)
  - `cupon_usos -> cupones.id`, `usuarios.id`, `pedidos.id`
  - `pedidos.cupon_id -> cupones.id` (`ON DELETE SET NULL`)
  - `liquidaciones_proveedores -> proveedores.id` (`ON DELETE RESTRICT`), `usuarios.id`
  - `regalias_proveedor -> proveedores.id`, `libros.id`, `pedidos.id`, `detalle_pedidos.id`, `liquidaciones_proveedores.id`
- **Restricciones `CHECK`:** precios/stocks no negativos, porcentajes entre `0` y `100`, cupones válidos (`chk_cupones_reglas`), totales coherentes (`descuento <= subtotal`, `chk_pedidos_totales`) y liquidaciones positivas (`monto_total > 0`).

---

## 3. Integración de Pagos en Entorno Sandbox Real (`PROD-01`, `TST-03`)

- **Proveedor integrado:** **Mercado Pago Colombia Sandbox (Checkout Pro · COP)**.
- **Arquitectura real implementada ([paymentGatewayService.js](file:///c:/xampp/htdocs/VIRTUAL_PUERTAS_DEL_SABER/backend/src/services/paymentGatewayService.js), [orderService.js](file:///c:/xampp/htdocs/VIRTUAL_PUERTAS_DEL_SABER/backend/src/services/orderService.js)):**
  1. `POST /api/orders/checkout/mercadopago`: valida carrito y cupón, crea orden `PENDIENTE` en MySQL (sin entregar acceso ni causar regalías aún), llama por HTTPS a `POST https://api.mercadopago.com/checkout/preferences` enviando monto exacto en `COP`, `external_reference` y `back_urls`, y redirige al usuario a `sandbox_init_point`.
  2. `POST /api/orders/checkout/mercadopago/verify` (y webhook `POST /api/orders/webhooks/mercadopago`): consulta directamente `GET https://api.mercadopago.com/v1/payments/{id}` contra la API oficial de Mercado Pago, verifica coincidencia de `external_reference`, moneda `COP` y monto total:
     - **Caso exitoso (`approved`):** registra `MP-{id}`, pasa pago a `APROBADO` y pedido a `PAGADO`, descuenta stock, genera factura `FV-XXXX`, activa lectura/alquiler y registra regalías en `regalias_proveedor`.
     - **Caso fallido (`rejected` / `cancelled`):** registra pago `RECHAZADO` con el `status_detail` devuelto por Mercado Pago (ej. `cc_rejected_insufficient_amount`), pasa pedido a `CANCELADO`, libera el cupón y **no** entrega libros, **no** descuenta inventario definitivo ni genera regalías; mantiene el carrito intacto para reintento.

---

## 4. Pruebas Automatizadas (`TST-06`)

1. **Suite unitaria y de rutas HTTP Express ([api.test.js](file:///c:/xampp/htdocs/VIRTUAL_PUERTAS_DEL_SABER/backend/tests/api.test.js)):**
   - Ejecución: `docker exec VIRTUAL_PUERTAS_DEL_SABER_backend npm test`
   - Cubre matriz RBAC (`requirePermission`, `optionalVerifyToken`), bloqueo anti-tampering de precios/totales (`validateOrderPayload`), validaciones de cupones y documentos, cálculo y reconciliación de regalías, e integración Mercado Pago Sandbox (preferencia, pago aprobado y pago rechazado).
2. **Suite E2E contra MySQL y API real ([e2e_sena_verification.js](file:///c:/xampp/htdocs/VIRTUAL_PUERTAS_DEL_SABER/backend/tests/e2e_sena_verification.js)):**
   - Ejecución: `docker exec VIRTUAL_PUERTAS_DEL_SABER_backend node tests/e2e_sena_verification.js`
   - Prueba en vivo creación real de usuarios por rol (`ADMIN`, `PROVEEDOR`, `CLIENTE`), denegación `403` por acceso directo a endpoints, aislamiento entre proveedores, `forgot-password` sin OTP expuesto, invalidación de JWT tras `logout` (`401`), bloqueo de manipulación de `total` (`400`) y creación/cancelación de preferencia en Mercado Pago Sandbox.

---

## 5. Tratamiento y Minimización de Datos Personales (`SEG-11`)

- **Aplicabilidad:** **Aplica**, porque la plataforma registra y trata datos personales en el contexto colombiano (**Ley 1581 de 2012**) para autenticación, facturación comercial, entrega de libros físicos y pago a proveedores.

### 5.1 Inventario de datos personales y controles

| Tabla / Campo | Finalidad estricta | Control de acceso y minimización |
| :--- | :--- | :--- |
| `usuarios.nombre`, `apellido`, `email` | Autenticación, facturación `FV-XXXX`, marca de agua en Visor Seguro y notificaciones | Exposición completa solo al titular (`GET /api/auth/profile`) y soporte/admin (`USUARIOS_VER`). En listados para vincular proveedores sin `USUARIOS_VER` se omite `email` y PII. En trazabilidad del proveedor los lectores se enmascaran (`Ju*** M.`). |
| `usuarios.telefono`, `documento_identidad` | Facturación comercial y contacto en envíos/alquileres físicos | Solo titular, factura del propietario y `USUARIOS_VER`. No se retorna a clientes, público ni proveedores. |
| `usuarios.password_hash` | Autenticación segura | Hash irreversible `bcryptjs`; nunca se proyecta ni retorna en ninguna respuesta API. |
| `pedidos.direccion_envio`, `ciudad` | Exclusivamente logística de entrega de libros físicos | En pedidos solo digitales se omite la captura obligatoria (`Entrega digital en plataforma`). Acceso limitado al dueño y `PEDIDOS_VER_TODOS`. |
| `pagos.detalle_pago` | Evidencia y auditoría de transacciones | Nunca se almacena CVV ni PAN completo de tarjeta (solo marca + últimos 4 dígitos). |
| `proveedores.banco_billetera`, `numero_cuenta` | Desembolso de liquidaciones de regalías (`LQ-XXXX`) | Solo configurable por el propio proveedor o administración autorizada; en tablas resumen se expone versión enmascarada (`****1234`). |
| `auditoria_acciones.ip_origen` | Trazabilidad de seguridad, alertas anti-captura y rate limiting | Visible solo para roles con `AUDITORIA_VER`; filtrado y enmascarado cuando el proveedor consulta trazabilidad de su obra. |
