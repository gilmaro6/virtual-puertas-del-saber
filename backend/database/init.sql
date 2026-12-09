SET NAMES utf8mb4;
SET CHARACTER SET utf8mb4;

CREATE DATABASE IF NOT EXISTS puertas_del_saber_db
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE puertas_del_saber_db;

-- ==========================================================
-- 1. MODULO DE ROLES, PERMISOS, USUARIOS Y SESIONES (RBAC)
-- ==========================================================

CREATE TABLE IF NOT EXISTS roles (
  id INT NOT NULL AUTO_INCREMENT,
  nombre VARCHAR(50) NOT NULL,
  descripcion VARCHAR(255) NULL,
  es_sistema TINYINT(1) NOT NULL DEFAULT 0,
  activo TINYINT(1) NOT NULL DEFAULT 1,
  creado_en TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_roles_nombre (nombre)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS permisos (
  id INT NOT NULL AUTO_INCREMENT,
  codigo VARCHAR(60) NOT NULL,
  modulo VARCHAR(50) NOT NULL,
  nombre VARCHAR(100) NOT NULL,
  descripcion VARCHAR(255) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uk_permisos_codigo (codigo),
  KEY idx_permisos_modulo (modulo)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS rol_permisos (
  rol_id INT NOT NULL,
  permiso_id INT NOT NULL,
  PRIMARY KEY (rol_id, permiso_id),
  CONSTRAINT fk_rp_rol
    FOREIGN KEY (rol_id) REFERENCES roles (id)
    ON DELETE CASCADE
    ON UPDATE CASCADE,
  CONSTRAINT fk_rp_permiso
    FOREIGN KEY (permiso_id) REFERENCES permisos (id)
    ON DELETE CASCADE
    ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS usuarios (
  id CHAR(36) NOT NULL,
  nombre VARCHAR(100) NOT NULL,
  apellido VARCHAR(100) NOT NULL,
  email VARCHAR(150) NOT NULL,
  telefono VARCHAR(25) NULL,
  documento_identidad VARCHAR(30) NULL,
  password_hash VARCHAR(255) NOT NULL,
  rol VARCHAR(50) NOT NULL DEFAULT 'CLIENTE',
  rol_id INT NULL,
  email_verificado TINYINT(1) NOT NULL DEFAULT 0,
  estado ENUM('ACTIVO', 'INACTIVO', 'BLOQUEADO') NOT NULL DEFAULT 'ACTIVO',
  intentos_fallidos INT NOT NULL DEFAULT 0,
  token_version INT NOT NULL DEFAULT 1,
  ultimo_acceso TIMESTAMP NULL DEFAULT NULL,
  creado_en TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  actualizado_en TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_usuarios_email (email),
  UNIQUE KEY uk_usuarios_documento (documento_identidad),
  KEY idx_usuarios_rol_estado (rol, estado),
  KEY idx_usuarios_rol_id (rol_id),
  CONSTRAINT fk_usuarios_rol
    FOREIGN KEY (rol_id) REFERENCES roles (id)
    ON DELETE SET NULL
    ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS usuario_permisos (
  usuario_id CHAR(36) NOT NULL,
  permiso_id INT NOT NULL,
  concedido TINYINT(1) NOT NULL DEFAULT 1,
  asignado_por CHAR(36) NULL,
  creado_en TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (usuario_id, permiso_id),
  CONSTRAINT fk_up_usuario
    FOREIGN KEY (usuario_id) REFERENCES usuarios (id)
    ON DELETE CASCADE
    ON UPDATE CASCADE,
  CONSTRAINT fk_up_permiso
    FOREIGN KEY (permiso_id) REFERENCES permisos (id)
    ON DELETE CASCADE
    ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS tokens_sesion (
  id CHAR(36) NOT NULL,
  usuario_id CHAR(36) NOT NULL,
  token_hash VARCHAR(255) NOT NULL,
  tipo ENUM('REFRESH', 'VERIFICACION', 'RECUPERACION') NOT NULL,
  expira_en TIMESTAMP NOT NULL,
  usado TINYINT(1) NOT NULL DEFAULT 0,
  ip_origen VARCHAR(45) NULL,
  creado_en TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_tokens_usuario (usuario_id),
  KEY idx_tokens_tipo_expira (tipo, expira_en),
  CONSTRAINT fk_tokens_usuario
    FOREIGN KEY (usuario_id) REFERENCES usuarios (id)
    ON DELETE CASCADE
    ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ==========================================================
-- 2. MODULO DE CATALOGO NORMALIZADO
-- ==========================================================

CREATE TABLE IF NOT EXISTS categorias (
  id INT NOT NULL AUTO_INCREMENT,
  nombre VARCHAR(80) NOT NULL,
  slug VARCHAR(100) NOT NULL,
  descripcion VARCHAR(255) NULL,
  activo TINYINT(1) NOT NULL DEFAULT 1,
  creado_en TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_categorias_nombre (nombre),
  UNIQUE KEY uk_categorias_slug (slug)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS autores (
  id INT NOT NULL AUTO_INCREMENT,
  nombre VARCHAR(150) NOT NULL,
  nacionalidad VARCHAR(80) NULL,
  biografia TEXT NULL,
  creado_en TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_autores_nombre (nombre)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS editoriales (
  id INT NOT NULL AUTO_INCREMENT,
  nombre VARCHAR(120) NOT NULL,
  pais VARCHAR(80) NULL,
  sitio_web VARCHAR(200) NULL,
  creado_en TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_editoriales_nombre (nombre)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS formatos (
  id INT NOT NULL AUTO_INCREMENT,
  codigo VARCHAR(30) NOT NULL,
  nombre VARCHAR(60) NOT NULL,
  descripcion VARCHAR(255) NULL,
  requiere_stock TINYINT(1) NOT NULL DEFAULT 1,
  activo TINYINT(1) NOT NULL DEFAULT 1,
  creado_en TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_formatos_codigo (codigo),
  UNIQUE KEY uk_formatos_nombre (nombre)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS proveedores (
  id INT NOT NULL AUTO_INCREMENT,
  nombre_razon_social VARCHAR(150) NOT NULL,
  nit_documento VARCHAR(40) NOT NULL,
  tipo_proveedor ENUM('EDITORIAL', 'DISTRIBUIDORA', 'USUARIO_PROVEEDOR') NOT NULL DEFAULT 'DISTRIBUIDORA',
  usuario_id CHAR(36) NULL,
  contacto_nombre VARCHAR(120) NULL,
  telefono VARCHAR(30) NULL,
  email VARCHAR(150) NULL,
  direccion VARCHAR(200) NULL,
  porcentaje_participacion DECIMAL(5, 2) NOT NULL DEFAULT 80.00,
  porcentaje_propuesto DECIMAL(5, 2) NULL DEFAULT NULL,
  estado_propuesta_porcentaje ENUM('SIN_PROPUESTA', 'PENDIENTE', 'APROBADA', 'RECHAZADA') NOT NULL DEFAULT 'SIN_PROPUESTA',
  motivo_propuesta VARCHAR(255) NULL DEFAULT NULL,
  observacion_admin_porcentaje VARCHAR(255) NULL DEFAULT NULL,
  fecha_propuesta TIMESTAMP NULL DEFAULT NULL,
  fecha_decision_porcentaje TIMESTAMP NULL DEFAULT NULL,
  decidido_por_porcentaje CHAR(36) NULL DEFAULT NULL,
  banco_billetera VARCHAR(80) NULL,
  tipo_cuenta VARCHAR(40) NULL,
  numero_cuenta VARCHAR(60) NULL,
  activo TINYINT(1) NOT NULL DEFAULT 1,
  creado_por CHAR(36) NULL,
  creado_en TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  CONSTRAINT chk_prov_participacion CHECK (porcentaje_participacion >= 0 AND porcentaje_participacion <= 100),
  CONSTRAINT chk_prov_pct_propuesto CHECK (porcentaje_propuesto IS NULL OR (porcentaje_propuesto >= 1 AND porcentaje_propuesto <= 95)),
  UNIQUE KEY uk_proveedores_nit (nit_documento),
  UNIQUE KEY uk_proveedores_usuario (usuario_id),
  KEY idx_proveedores_tipo (tipo_proveedor),
  KEY idx_proveedores_estado_propuesta (estado_propuesta_porcentaje),
  CONSTRAINT fk_proveedores_usuario
    FOREIGN KEY (usuario_id) REFERENCES usuarios (id)
    ON DELETE SET NULL
    ON UPDATE CASCADE,
  CONSTRAINT fk_proveedores_creador
    FOREIGN KEY (creado_por) REFERENCES usuarios (id)
    ON DELETE SET NULL
    ON UPDATE CASCADE,
  CONSTRAINT fk_proveedores_decisor_pct
    FOREIGN KEY (decidido_por_porcentaje) REFERENCES usuarios (id)
    ON DELETE SET NULL
    ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS libros (
  id CHAR(36) NOT NULL,
  titulo VARCHAR(200) NOT NULL,
  isbn VARCHAR(20) NULL,
  sinopsis TEXT NULL,
  anio_publicacion SMALLINT NULL,
  idioma VARCHAR(30) NOT NULL DEFAULT 'Espanol',
  paginas INT NULL,
  formato_id INT NOT NULL,
  precio_venta DECIMAL(10, 2) NOT NULL,
  precio_alquiler DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
  stock_fisico INT NOT NULL DEFAULT 0,
  stock_minimo INT NOT NULL DEFAULT 3,
  portada_url VARCHAR(255) NULL,
  archivo_digital_url VARCHAR(255) NULL,
  contenido_digital LONGTEXT NULL,
  dias_alquiler INT NOT NULL DEFAULT 15,
  categoria_id INT NULL,
  autor_id INT NULL,
  editorial_id INT NULL,
  proveedor_id INT NULL,
  publicado_por CHAR(36) NULL,
  ingresado_por CHAR(36) NULL,
  aprobado_por CHAR(36) NULL,
  fecha_aprobacion TIMESTAMP NULL DEFAULT NULL,
  estado_aprobacion ENUM('PENDIENTE_REVISION', 'APROBADO', 'RECHAZADO') NOT NULL DEFAULT 'APROBADO',
  observacion_revision VARCHAR(255) NULL,
  documento_ingreso VARCHAR(60) NULL,
  modalidad_oferta ENUM('VENTA', 'ALQUILER', 'VENTA_ALQUILER', 'COMPARTIDO') NOT NULL DEFAULT 'VENTA_ALQUILER',
  estado ENUM('DISPONIBLE', 'AGOTADO', 'DESCONTINUADO') NOT NULL DEFAULT 'DISPONIBLE',
  creado_en TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  actualizado_en TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  CONSTRAINT chk_libros_valores CHECK (precio_venta >= 0 AND precio_alquiler >= 0 AND stock_fisico >= 0 AND dias_alquiler >= 1),
  UNIQUE KEY uk_libros_isbn (isbn),
  KEY idx_libros_titulo (titulo),
  KEY idx_libros_formato (formato_id),
  KEY idx_libros_categoria (categoria_id),
  KEY idx_libros_autor (autor_id),
  KEY idx_libros_editorial (editorial_id),
  KEY idx_libros_proveedor (proveedor_id),
  KEY idx_libros_publicador (publicado_por),
  KEY idx_libros_ingresador (ingresado_por),
  KEY idx_libros_aprobacion (estado_aprobacion),
  KEY idx_libros_estado (estado),
  CONSTRAINT fk_libros_formato
    FOREIGN KEY (formato_id) REFERENCES formatos (id)
    ON DELETE RESTRICT
    ON UPDATE CASCADE,
  CONSTRAINT fk_libros_categoria
    FOREIGN KEY (categoria_id) REFERENCES categorias (id)
    ON DELETE RESTRICT
    ON UPDATE CASCADE,
  CONSTRAINT fk_libros_autor
    FOREIGN KEY (autor_id) REFERENCES autores (id)
    ON DELETE RESTRICT
    ON UPDATE CASCADE,
  CONSTRAINT fk_libros_editorial
    FOREIGN KEY (editorial_id) REFERENCES editoriales (id)
    ON DELETE RESTRICT
    ON UPDATE CASCADE,
  CONSTRAINT fk_libros_proveedor
    FOREIGN KEY (proveedor_id) REFERENCES proveedores (id)
    ON DELETE RESTRICT
    ON UPDATE CASCADE,
  CONSTRAINT fk_libros_publicador
    FOREIGN KEY (publicado_por) REFERENCES usuarios (id)
    ON DELETE SET NULL
    ON UPDATE CASCADE,
  CONSTRAINT fk_libros_ingresador
    FOREIGN KEY (ingresado_por) REFERENCES usuarios (id)
    ON DELETE SET NULL
    ON UPDATE CASCADE,
  CONSTRAINT fk_libros_aprobador
    FOREIGN KEY (aprobado_por) REFERENCES usuarios (id)
    ON DELETE SET NULL
    ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS resenas (
  id CHAR(36) NOT NULL,
  usuario_id CHAR(36) NOT NULL,
  libro_id CHAR(36) NOT NULL,
  calificacion TINYINT NOT NULL,
  comentario TEXT NULL,
  creado_en TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_resena_usuario_libro (usuario_id, libro_id),
  KEY idx_resenas_libro (libro_id),
  CONSTRAINT chk_resena_calificacion CHECK (calificacion BETWEEN 1 AND 5),
  CONSTRAINT fk_resenas_usuario
    FOREIGN KEY (usuario_id) REFERENCES usuarios (id)
    ON DELETE CASCADE
    ON UPDATE CASCADE,
  CONSTRAINT fk_resenas_libro
    FOREIGN KEY (libro_id) REFERENCES libros (id)
    ON DELETE CASCADE
    ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS favoritos (
  usuario_id CHAR(36) NOT NULL,
  libro_id CHAR(36) NOT NULL,
  creado_en TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (usuario_id, libro_id),
  KEY idx_favoritos_libro (libro_id),
  CONSTRAINT fk_favoritos_usuario
    FOREIGN KEY (usuario_id) REFERENCES usuarios (id)
    ON DELETE CASCADE
    ON UPDATE CASCADE,
  CONSTRAINT fk_favoritos_libro
    FOREIGN KEY (libro_id) REFERENCES libros (id)
    ON DELETE CASCADE
    ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS progreso_lectura (
  usuario_id CHAR(36) NOT NULL,
  libro_id CHAR(36) NOT NULL,
  capitulo_actual INT NOT NULL DEFAULT 0,
  porcentaje DECIMAL(5, 2) NOT NULL DEFAULT 0.00,
  tema ENUM('DIA', 'SEPIA', 'NOCHE') NOT NULL DEFAULT 'DIA',
  tamano_fuente TINYINT NOT NULL DEFAULT 17,
  actualizado_en TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (usuario_id, libro_id),
  KEY idx_progreso_libro (libro_id),
  CONSTRAINT fk_progreso_usuario
    FOREIGN KEY (usuario_id) REFERENCES usuarios (id)
    ON DELETE CASCADE
    ON UPDATE CASCADE,
  CONSTRAINT fk_progreso_libro
    FOREIGN KEY (libro_id) REFERENCES libros (id)
    ON DELETE CASCADE
    ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ==========================================================
-- 3. MODULO DE CARRITO, COMPRAS, ALQUILERES Y PAGOS
-- ==========================================================

CREATE TABLE IF NOT EXISTS carrito_items (
  id CHAR(36) NOT NULL,
  usuario_id CHAR(36) NOT NULL,
  libro_id CHAR(36) NOT NULL,
  tipo_operacion ENUM('COMPRA', 'ALQUILER') NOT NULL DEFAULT 'COMPRA',
  formato_elegido ENUM('FISICO', 'DIGITAL') NOT NULL DEFAULT 'DIGITAL',
  dias_alquiler_elegidos INT NULL DEFAULT NULL,
  cantidad INT NOT NULL DEFAULT 1,
  agregado_en TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_carrito_usuario_libro_tipo_fmt (usuario_id, libro_id, tipo_operacion, formato_elegido),
  KEY idx_carrito_usuario (usuario_id),
  CONSTRAINT chk_carrito_dias_alquiler CHECK (dias_alquiler_elegidos IS NULL OR dias_alquiler_elegidos >= 1),
  CONSTRAINT fk_carrito_usuario
    FOREIGN KEY (usuario_id) REFERENCES usuarios (id)
    ON DELETE CASCADE
    ON UPDATE CASCADE,
  CONSTRAINT fk_carrito_libro
    FOREIGN KEY (libro_id) REFERENCES libros (id)
    ON DELETE CASCADE
    ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS cupones (
  id INT NOT NULL AUTO_INCREMENT,
  codigo VARCHAR(40) NOT NULL,
  descripcion VARCHAR(200) NULL,
  proveedor_id INT NULL DEFAULT NULL,
  tipo ENUM('PORCENTAJE', 'MONTO_FIJO') NOT NULL DEFAULT 'PORCENTAJE',
  valor DECIMAL(10, 2) NOT NULL,
  monto_minimo DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
  usos_maximos INT NULL,
  usos_por_usuario INT NULL DEFAULT 1,
  usos_actuales INT NOT NULL DEFAULT 0,
  fecha_expiracion TIMESTAMP NULL DEFAULT NULL,
  activo TINYINT(1) NOT NULL DEFAULT 1,
  creado_en TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_cupones_codigo (codigo),
  KEY idx_cupones_proveedor (proveedor_id),
  CONSTRAINT chk_cupones_reglas CHECK (
    valor > 0 AND monto_minimo >= 0 AND usos_actuales >= 0
    AND (usos_maximos IS NULL OR usos_maximos >= 1)
    AND (usos_por_usuario IS NULL OR usos_por_usuario >= 1)
    AND (tipo != 'PORCENTAJE' OR valor <= 100)
  ),
  CONSTRAINT fk_cupones_proveedor
    FOREIGN KEY (proveedor_id) REFERENCES proveedores (id)
    ON DELETE CASCADE
    ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS pedidos (
  id CHAR(36) NOT NULL,
  numero_orden VARCHAR(20) NOT NULL,
  usuario_id CHAR(36) NOT NULL,
  cupon_id INT NULL,
  cupon_codigo VARCHAR(40) NULL,
  subtotal DECIMAL(10, 2) NOT NULL,
  descuento DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
  impuestos DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
  total DECIMAL(10, 2) NOT NULL,
  estado ENUM('PENDIENTE', 'PAGADO', 'EN_PREPARACION', 'ENVIADO', 'ENTREGADO', 'CANCELADO') NOT NULL DEFAULT 'PENDIENTE',
  direccion_envio VARCHAR(255) NULL,
  ciudad VARCHAR(100) NULL,
  notas VARCHAR(255) NULL,
  creado_en TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  actualizado_en TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_pedidos_numero_orden (numero_orden),
  KEY idx_pedidos_usuario (usuario_id),
  KEY idx_pedidos_cupon (cupon_id),
  KEY idx_pedidos_estado (estado),
  CONSTRAINT chk_pedidos_totales CHECK (subtotal >= 0 AND descuento >= 0 AND impuestos >= 0 AND total >= 0 AND descuento <= subtotal),
  CONSTRAINT fk_pedidos_usuario
    FOREIGN KEY (usuario_id) REFERENCES usuarios (id)
    ON DELETE RESTRICT
    ON UPDATE CASCADE,
  CONSTRAINT fk_pedidos_cupon
    FOREIGN KEY (cupon_id) REFERENCES cupones (id)
    ON DELETE SET NULL
    ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS cupon_usos (
  id CHAR(36) NOT NULL,
  cupon_id INT NOT NULL,
  usuario_id CHAR(36) NOT NULL,
  pedido_id CHAR(36) NOT NULL,
  descuento_aplicado DECIMAL(10, 2) NOT NULL,
  usado_en TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_cupon_uso_pedido (pedido_id),
  KEY idx_cupon_uso_usuario (cupon_id, usuario_id),
  CONSTRAINT chk_cupon_uso_descuento CHECK (descuento_aplicado >= 0),
  CONSTRAINT fk_cupon_uso_cupon
    FOREIGN KEY (cupon_id) REFERENCES cupones (id)
    ON DELETE RESTRICT
    ON UPDATE CASCADE,
  CONSTRAINT fk_cupon_uso_usuario
    FOREIGN KEY (usuario_id) REFERENCES usuarios (id)
    ON DELETE RESTRICT
    ON UPDATE CASCADE,
  CONSTRAINT fk_cupon_uso_pedido
    FOREIGN KEY (pedido_id) REFERENCES pedidos (id)
    ON DELETE CASCADE
    ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS detalle_pedidos (
  id CHAR(36) NOT NULL,
  pedido_id CHAR(36) NOT NULL,
  libro_id CHAR(36) NOT NULL,
  tipo_operacion ENUM('COMPRA', 'ALQUILER') NOT NULL DEFAULT 'COMPRA',
  formato_elegido ENUM('FISICO', 'DIGITAL') NOT NULL DEFAULT 'DIGITAL',
  dias_alquiler_elegidos INT NULL DEFAULT NULL,
  cantidad INT NOT NULL,
  precio_unitario DECIMAL(10, 2) NOT NULL,
  subtotal DECIMAL(10, 2) NOT NULL,
  PRIMARY KEY (id),
  KEY idx_detalle_pedido (pedido_id),
  KEY idx_detalle_libro (libro_id),
  CONSTRAINT chk_detalle_dias_alquiler CHECK (dias_alquiler_elegidos IS NULL OR dias_alquiler_elegidos >= 1),
  CONSTRAINT fk_detalle_pedido
    FOREIGN KEY (pedido_id) REFERENCES pedidos (id)
    ON DELETE CASCADE
    ON UPDATE CASCADE,
  CONSTRAINT fk_detalle_libro
    FOREIGN KEY (libro_id) REFERENCES libros (id)
    ON DELETE RESTRICT
    ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS prestamos_alquileres (
  id CHAR(36) NOT NULL,
  usuario_id CHAR(36) NOT NULL,
  libro_id CHAR(36) NOT NULL,
  pedido_id CHAR(36) NULL,
  formato_elegido ENUM('FISICO', 'DIGITAL') NOT NULL DEFAULT 'DIGITAL',
  fecha_inicio TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  fecha_vencimiento TIMESTAMP NOT NULL,
  fecha_devolucion_real TIMESTAMP NULL DEFAULT NULL,
  estado ENUM('ACTIVO', 'DEVUELTO', 'VENCIDO') NOT NULL DEFAULT 'ACTIVO',
  multa DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
  observaciones VARCHAR(255) NULL,
  PRIMARY KEY (id),
  KEY idx_prestamos_usuario (usuario_id),
  KEY idx_prestamos_libro (libro_id),
  KEY idx_prestamos_estado_venc (estado, fecha_vencimiento),
  CONSTRAINT fk_prestamos_usuario
    FOREIGN KEY (usuario_id) REFERENCES usuarios (id)
    ON DELETE RESTRICT
    ON UPDATE CASCADE,
  CONSTRAINT fk_prestamos_libro
    FOREIGN KEY (libro_id) REFERENCES libros (id)
    ON DELETE RESTRICT
    ON UPDATE CASCADE,
  CONSTRAINT fk_prestamos_pedido
    FOREIGN KEY (pedido_id) REFERENCES pedidos (id)
    ON DELETE SET NULL
    ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS pagos (
  id CHAR(36) NOT NULL,
  pedido_id CHAR(36) NOT NULL,
  metodo_pago ENUM('MERCADOPAGO', 'TARJETA', 'PSE', 'TRANSFERENCIA', 'EFECTIVO') NOT NULL,
  referencia_transaccion VARCHAR(100) NOT NULL,
  monto DECIMAL(10, 2) NOT NULL,
  estado ENUM('PENDIENTE', 'APROBADO', 'RECHAZADO', 'REEMBOLSADO') NOT NULL DEFAULT 'PENDIENTE',
  detalle_pago JSON NULL,
  fecha_pago TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_pagos_referencia (referencia_transaccion),
  KEY idx_pagos_pedido (pedido_id),
  CONSTRAINT fk_pagos_pedido
    FOREIGN KEY (pedido_id) REFERENCES pedidos (id)
    ON DELETE RESTRICT
    ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS facturas (
  id CHAR(36) NOT NULL,
  consecutivo INT NOT NULL AUTO_INCREMENT,
  numero_factura VARCHAR(20) NOT NULL,
  pedido_id CHAR(36) NOT NULL,
  subtotal_exento DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
  subtotal_gravado DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
  iva_porcentaje DECIMAL(5, 2) NOT NULL DEFAULT 0.00,
  iva_valor DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
  total DECIMAL(10, 2) NOT NULL,
  nota_fiscal VARCHAR(255) NOT NULL DEFAULT 'Bienes exentos de IVA - Art. 478 del Estatuto Tributario',
  fecha_emision TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_facturas_consecutivo (consecutivo),
  UNIQUE KEY uk_facturas_numero (numero_factura),
  UNIQUE KEY uk_facturas_pedido (pedido_id),
  CONSTRAINT fk_facturas_pedido
    FOREIGN KEY (pedido_id) REFERENCES pedidos (id)
    ON DELETE RESTRICT
    ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ==========================================================
-- 4. MODULO DE HISTORIAL, INVENTARIO Y AUDITORIA
-- ==========================================================

CREATE TABLE IF NOT EXISTS historial_estados_pedido (
  id CHAR(36) NOT NULL,
  pedido_id CHAR(36) NOT NULL,
  estado_anterior ENUM('PENDIENTE', 'PAGADO', 'EN_PREPARACION', 'ENVIADO', 'ENTREGADO', 'CANCELADO') NULL,
  estado_nuevo ENUM('PENDIENTE', 'PAGADO', 'EN_PREPARACION', 'ENVIADO', 'ENTREGADO', 'CANCELADO') NOT NULL,
  cambiado_por CHAR(36) NULL,
  comentario VARCHAR(255) NULL,
  creado_en TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_historial_pedido (pedido_id),
  KEY idx_historial_usuario (cambiado_por),
  CONSTRAINT fk_historial_pedido
    FOREIGN KEY (pedido_id) REFERENCES pedidos (id)
    ON DELETE CASCADE
    ON UPDATE CASCADE,
    CONSTRAINT fk_historial_usuario
    FOREIGN KEY (cambiado_por) REFERENCES usuarios (id)
    ON DELETE SET NULL
    ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS movimientos_inventario (
  id CHAR(36) NOT NULL,
  libro_id CHAR(36) NOT NULL,
  usuario_id CHAR(36) NULL,
  proveedor_id INT NULL,
  documento_referencia VARCHAR(60) NULL,
  tipo_movimiento ENUM('ENTRADA', 'SALIDA_VENTA', 'SALIDA_ALQUILER', 'DEVOLUCION', 'AJUSTE') NOT NULL,
  cantidad INT NOT NULL,
  stock_anterior INT NOT NULL,
  stock_nuevo INT NOT NULL,
  motivo VARCHAR(255) NULL,
  creado_en TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_movimientos_libro (libro_id),
  KEY idx_movimientos_proveedor (proveedor_id),
  KEY idx_movimientos_fecha (creado_en),
  CONSTRAINT fk_movimientos_libro
    FOREIGN KEY (libro_id) REFERENCES libros (id)
    ON DELETE RESTRICT
    ON UPDATE CASCADE,
  CONSTRAINT fk_movimientos_usuario
    FOREIGN KEY (usuario_id) REFERENCES usuarios (id)
    ON DELETE SET NULL
    ON UPDATE CASCADE,
  CONSTRAINT fk_movimientos_proveedor
    FOREIGN KEY (proveedor_id) REFERENCES proveedores (id)
    ON DELETE SET NULL
    ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS auditoria_acciones (
  id CHAR(36) NOT NULL,
  usuario_id CHAR(36) NULL,
  accion VARCHAR(80) NOT NULL,
  entidad VARCHAR(60) NOT NULL,
  entidad_id CHAR(36) NULL,
  detalle JSON NULL,
  ip_origen VARCHAR(45) NULL,
  creado_en TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_auditoria_usuario (usuario_id),
  KEY idx_auditoria_entidad (entidad, entidad_id),
  KEY idx_auditoria_fecha (creado_en),
  CONSTRAINT fk_auditoria_usuario
    FOREIGN KEY (usuario_id) REFERENCES usuarios (id)
    ON DELETE SET NULL
    ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS liquidaciones_proveedores (
  id CHAR(36) NOT NULL,
  consecutivo INT NOT NULL,
  numero_comprobante VARCHAR(30) NOT NULL,
  proveedor_id INT NOT NULL,
  monto_total DECIMAL(12, 2) NOT NULL,
  metodo_desembolso VARCHAR(40) NOT NULL DEFAULT 'TRANSFERENCIA',
  referencia_pago VARCHAR(80) NULL,
  cuenta_destino VARCHAR(120) NULL,
  observacion VARCHAR(255) NULL,
  pagado_por CHAR(36) NULL,
  fecha_pago TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_liquidaciones_consecutivo (consecutivo),
  UNIQUE KEY uk_liquidaciones_comprobante (numero_comprobante),
  KEY idx_liquidaciones_proveedor (proveedor_id),
  CONSTRAINT chk_liquidacion_monto CHECK (monto_total > 0),
  CONSTRAINT fk_liquidaciones_proveedor
    FOREIGN KEY (proveedor_id) REFERENCES proveedores (id)
    ON DELETE RESTRICT
    ON UPDATE CASCADE,
  CONSTRAINT fk_liquidaciones_pagador
    FOREIGN KEY (pagado_por) REFERENCES usuarios (id)
    ON DELETE SET NULL
    ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS regalias_proveedor (
  id CHAR(36) NOT NULL,
  proveedor_id INT NOT NULL,
  libro_id CHAR(36) NOT NULL,
  pedido_id CHAR(36) NOT NULL,
  detalle_pedido_id CHAR(36) NOT NULL,
  liquidacion_id CHAR(36) NULL,
  tipo_operacion ENUM('COMPRA', 'ALQUILER') NOT NULL,
  cantidad INT NOT NULL DEFAULT 1,
  valor_bruto DECIMAL(12, 2) NOT NULL,
  porcentaje_proveedor DECIMAL(5, 2) NOT NULL,
  monto_proveedor DECIMAL(12, 2) NOT NULL,
  comision_libreria DECIMAL(12, 2) NOT NULL,
  estado ENUM('PENDIENTE', 'LIQUIDADA', 'ANULADA') NOT NULL DEFAULT 'PENDIENTE',
  creado_en TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  actualizado_en TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_regalias_detalle (detalle_pedido_id),
  KEY idx_regalias_proveedor_estado (proveedor_id, estado),
  KEY idx_regalias_libro (libro_id),
  KEY idx_regalias_pedido (pedido_id),
  CONSTRAINT chk_regalia_valores CHECK (
    cantidad >= 1 AND valor_bruto >= 0
    AND porcentaje_proveedor >= 0 AND porcentaje_proveedor <= 100
    AND monto_proveedor >= 0 AND comision_libreria >= 0
  ),
  CONSTRAINT fk_regalias_proveedor
    FOREIGN KEY (proveedor_id) REFERENCES proveedores (id)
    ON DELETE RESTRICT
    ON UPDATE CASCADE,
  CONSTRAINT fk_regalias_libro
    FOREIGN KEY (libro_id) REFERENCES libros (id)
    ON DELETE RESTRICT
    ON UPDATE CASCADE,
  CONSTRAINT fk_regalias_pedido
    FOREIGN KEY (pedido_id) REFERENCES pedidos (id)
    ON DELETE CASCADE
    ON UPDATE CASCADE,
  CONSTRAINT fk_regalias_detalle
    FOREIGN KEY (detalle_pedido_id) REFERENCES detalle_pedidos (id)
    ON DELETE CASCADE
    ON UPDATE CASCADE,
  CONSTRAINT fk_regalias_liquidacion
    FOREIGN KEY (liquidacion_id) REFERENCES liquidaciones_proveedores (id)
    ON DELETE SET NULL
    ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ==========================================================
-- 5. VISTA DE CONSULTA PARA CATALOGO DE LIBROS
-- ==========================================================

CREATE OR REPLACE VIEW vw_catalogo_libros AS
SELECT
  l.id,
  l.titulo,
  l.isbn,
  l.sinopsis,
  l.anio_publicacion,
  l.idioma,
  l.paginas,
  f.id AS formato_id,
  f.codigo AS formato,
  f.nombre AS formato_nombre,
  f.requiere_stock,
  l.precio_venta,
  l.precio_alquiler,
  l.stock_fisico,
  l.stock_minimo,
  l.portada_url,
  l.dias_alquiler,
  (
    (l.contenido_digital IS NOT NULL AND CHAR_LENGTH(l.contenido_digital) > 0)
    OR (l.archivo_digital_url IS NOT NULL AND CHAR_LENGTH(l.archivo_digital_url) > 0)
  ) AS tiene_contenido_digital,
  CASE
    WHEN l.archivo_digital_url LIKE 'private://documents/%.pdf' THEN 'PDF'
    WHEN l.archivo_digital_url LIKE 'private://documents/%.docx' THEN 'DOCX'
    WHEN l.contenido_digital IS NOT NULL AND CHAR_LENGTH(l.contenido_digital) > 0 THEN 'TEXT'
    ELSE NULL
  END AS tipo_documento_digital,
  l.publicado_por,
  CASE WHEN l.publicado_por IS NULL THEN 'Libreria Danzara' ELSE CONCAT(u.nombre, ' ', u.apellido) END AS publicador_nombre,
  l.proveedor_id,
  pr.nombre_razon_social AS proveedor_nombre,
  pr.tipo_proveedor,
  l.ingresado_por,
  CONCAT(ing.nombre, ' ', ing.apellido) AS ingresado_por_nombre,
  l.aprobado_por,
  CONCAT(apr.nombre, ' ', apr.apellido) AS aprobado_por_nombre,
  l.fecha_aprobacion,
  l.estado_aprobacion,
  l.observacion_revision,
  l.documento_ingreso,
  l.modalidad_oferta,
  l.estado,
  c.id AS categoria_id,
  c.nombre AS categoria_nombre,
  c.slug AS categoria_slug,
  a.id AS autor_id,
  a.nombre AS autor_nombre,
  e.id AS editorial_id,
  e.nombre AS editorial_nombre,
  COALESCE(ROUND(AVG(r.calificacion), 1), 0.0) AS calificacion_promedio,
  COUNT(r.id) AS total_resenas,
  l.creado_en,
  l.actualizado_en
FROM libros l
INNER JOIN formatos f ON l.formato_id = f.id
LEFT JOIN categorias c ON l.categoria_id = c.id
LEFT JOIN autores a ON l.autor_id = a.id
LEFT JOIN editoriales e ON l.editorial_id = e.id
LEFT JOIN proveedores pr ON l.proveedor_id = pr.id
LEFT JOIN usuarios u ON l.publicado_por = u.id
LEFT JOIN usuarios ing ON l.ingresado_por = ing.id
LEFT JOIN usuarios apr ON l.aprobado_por = apr.id
LEFT JOIN resenas r ON l.id = r.libro_id
GROUP BY
  l.id, l.titulo, l.isbn, l.sinopsis, l.anio_publicacion,
  l.idioma, l.paginas, f.id, f.codigo, f.nombre, f.requiere_stock,
  l.precio_venta, l.precio_alquiler, l.stock_fisico, l.stock_minimo,
  l.portada_url, l.dias_alquiler, l.publicado_por, u.nombre, u.apellido,
  l.proveedor_id, pr.nombre_razon_social, pr.tipo_proveedor,
  l.ingresado_por, ing.nombre, ing.apellido,
  l.aprobado_por, apr.nombre, apr.apellido,
  l.fecha_aprobacion, l.estado_aprobacion, l.observacion_revision, l.documento_ingreso,
  l.modalidad_oferta, l.estado,
  c.id, c.nombre, c.slug,
  a.id, a.nombre,
  e.id, e.nombre,
  l.creado_en, l.actualizado_en;

-- ==========================================================
-- 6. DATOS INICIALES DE ROLES, PERMISOS Y CATALOGO (SEED)
-- ==========================================================

INSERT IGNORE INTO roles (id, nombre, descripcion, es_sistema) VALUES
  (1, 'ADMIN', 'Administrador del sistema encargado de configuracion, usuarios, roles, auditoria y aprobaciones (sin funciones de compra)', 1),
  (2, 'BIBLIOTECARIO', 'Gestion de catalogo, proveedores, inventario, aprobaciones editoriales y devoluciones', 1),
  (3, 'SOPORTE_CLIENTE', 'Atencion al cliente, gestion de usuarios y seguimiento de pedidos', 1),
  (4, 'CLIENTE_VIP', 'Cliente con acceso completo de lectura, compra, alquiler y resenas', 0),
  (5, 'CLIENTE', 'Cliente estandar para compra, alquiler y lectura de libros digitales', 1),
  (6, 'PROVEEDOR', 'Proveedor o autor autorizado para cargar y ofrecer libros con trazabilidad y revision editorial', 1);

INSERT IGNORE INTO permisos (id, codigo, modulo, nombre, descripcion) VALUES
  (1, 'PANEL_ADMIN_ACCESO', 'Administracion', 'Acceso al panel administrativo', 'Permite ingresar al panel de administracion'),
  (2, 'DASHBOARD_VER', 'Dashboard', 'Ver indicadores y reportes', 'Acceso a graficas, alertas de stock y exportacion CSV'),
  (3, 'CATALOGO_CREAR', 'Catalogo', 'Crear libros', 'Registrar nuevos libros y su contenido digital'),
  (4, 'CATALOGO_EDITAR', 'Catalogo', 'Editar libros', 'Actualizar informacion, stock, portadas y contenido digital'),
  (5, 'CATALOGO_ELIMINAR', 'Catalogo', 'Descontinuar libros', 'Descontinuar libros del catalogo publico'),
  (6, 'PARAMETRIZACION_GESTIONAR', 'Catalogo', 'Gestionar parametrizacion', 'Crear, editar y eliminar categorias, autores, editoriales y formatos'),
  (7, 'USUARIOS_VER', 'Usuarios', 'Ver usuarios', 'Listar y buscar usuarios registrados'),
  (8, 'USUARIOS_EDITAR', 'Usuarios', 'Editar usuarios', 'Actualizar datos, rol y estado de usuarios'),
  (9, 'USUARIOS_RESET_PASSWORD', 'Usuarios', 'Restablecer contrasenas', 'Cambiar contrasena de usuarios desde soporte'),
  (10, 'ROLES_PERMISOS_GESTIONAR', 'Seguridad', 'Gestionar roles y permisos', 'Crear roles y asignar permisos a roles o usuarios'),
  (11, 'PEDIDOS_VER_TODOS', 'Pedidos', 'Ver todos los pedidos', 'Consultar todos los pedidos y facturas de clientes'),
  (12, 'PEDIDOS_CAMBIAR_ESTADO', 'Pedidos', 'Actualizar estado de pedidos', 'Cambiar estado de pedidos y registrar devoluciones'),
  (13, 'INVENTARIO_VER', 'Historial', 'Ver historial de inventario', 'Consultar movimientos de entrada y salida de stock'),
  (14, 'AUDITORIA_VER', 'Historial', 'Ver bitacora de auditoria', 'Consultar registros de seguridad y acciones del sistema'),
  (15, 'COMPRAR_LIBROS', 'Cliente', 'Comprar libros', 'Agregar libros para compra y confirmar pedidos'),
  (16, 'ALQUILAR_LIBROS', 'Cliente', 'Alquilar libros', 'Solicitar alquiler temporal de libros'),
  (17, 'LEER_LIBROS_DIGITALES', 'Cliente', 'Leer libros digitales', 'Visualizar contenido en pantalla de libros comprados o alquilados'),
  (18, 'ESCRIBIR_RESENAS', 'Cliente', 'Publicar resenas', 'Calificar y comentar libros del catalogo'),
  (19, 'PUBLICAR_LIBROS_PROPIOS', 'Publicaciones', 'Publicar y ofrecer libros propios', 'Permite al usuario proveedor o autorizado subir libros, compartirlos o ofrecerlos en alquiler'),
  (20, 'PROVEEDORES_GESTIONAR', 'Catalogo', 'Gestionar proveedores', 'Crear, editar y vincular proveedores de libros'),
  (21, 'CATALOGO_APROBAR', 'Catalogo', 'Aprobar libros de proveedores', 'Revisar, aprobar o rechazar libros ingresados por proveedores'),
  (22, 'LIQUIDACIONES_GESTIONAR', 'Catalogo', 'Liquidar regalias a proveedores', 'Consultar saldos pendientes y registrar pagos a proveedores'),
  (23, 'PROVEEDOR_PEDIDOS_GESTIONAR', 'Publicaciones', 'Gestionar pedidos recibidos del proveedor', 'Consultar y actualizar el estado logistico de pedidos de libros propios'),
  (24, 'PROVEEDOR_TRAZABILIDAD_VER', 'Publicaciones', 'Consultar trazabilidad de obras propias', 'Ver historial de ventas, inventario y alertas de seguridad de libros propios'),
  (25, 'PROVEEDOR_GANANCIAS_VER', 'Publicaciones', 'Consultar ganancias y proponer porcentaje', 'Ver saldo de regalias, cuenta de cobro y proponer ajuste de porcentaje de ganancia'),
  (26, 'CUPONES_PROVEEDOR_GESTIONAR', 'Publicaciones', 'Gestionar cupones propios del proveedor', 'Crear, activar/inactivar y eliminar cupones promocionales aplicables a libros propios');

-- Permisos administrativos para ADMIN (sin permisos transaccionales de cliente, publicacion personal ni creacion directa de libros)
INSERT IGNORE INTO rol_permisos (rol_id, permiso_id)
SELECT 1, id FROM permisos
WHERE modulo NOT IN ('Cliente', 'Publicaciones')
  AND codigo NOT IN ('CATALOGO_CREAR', 'CATALOGO_EDITAR');

-- Permisos para BIBLIOTECARIO (revision, aprobacion, parametrizacion, proveedores e inventario; solo PROVEEDOR registra libros)
INSERT IGNORE INTO rol_permisos (rol_id, permiso_id)
SELECT 2, id FROM permisos
WHERE codigo IN (
  'PANEL_ADMIN_ACCESO', 'DASHBOARD_VER', 'CATALOGO_ELIMINAR',
  'PARAMETRIZACION_GESTIONAR', 'PROVEEDORES_GESTIONAR', 'CATALOGO_APROBAR', 'LIQUIDACIONES_GESTIONAR',
  'PEDIDOS_VER_TODOS', 'PEDIDOS_CAMBIAR_ESTADO', 'INVENTARIO_VER'
);

-- Permisos para SOPORTE_CLIENTE
INSERT IGNORE INTO rol_permisos (rol_id, permiso_id)
SELECT 3, id FROM permisos
WHERE codigo IN (
  'PANEL_ADMIN_ACCESO', 'USUARIOS_VER', 'USUARIOS_EDITAR',
  'USUARIOS_RESET_PASSWORD', 'PEDIDOS_VER_TODOS', 'PEDIDOS_CAMBIAR_ESTADO'
);

-- Permisos para CLIENTE y CLIENTE_VIP
INSERT IGNORE INTO rol_permisos (rol_id, permiso_id)
SELECT 4, id FROM permisos
WHERE modulo = 'Cliente';

INSERT IGNORE INTO rol_permisos (rol_id, permiso_id)
SELECT 5, id FROM permisos
WHERE modulo = 'Cliente';

-- Permisos para PROVEEDOR (granulares por objeto del Portal de Proveedor)
INSERT IGNORE INTO rol_permisos (rol_id, permiso_id)
SELECT 6, id FROM permisos
WHERE codigo IN (
  'PUBLICAR_LIBROS_PROPIOS',
  'PROVEEDOR_PEDIDOS_GESTIONAR',
  'PROVEEDOR_TRAZABILIDAD_VER',
  'PROVEEDOR_GANANCIAS_VER',
  'CUPONES_PROVEEDOR_GESTIONAR'
);

INSERT IGNORE INTO categorias (id, nombre, slug, descripcion) VALUES
  (1, 'Literatura', 'literatura', 'Novelas, cuentos y obras clasicas de la literatura universal'),
  (2, 'Tecnologia', 'tecnologia', 'Programacion, arquitectura de software e ingenieria'),
  (3, 'Historia', 'historia', 'Ensayos historicos, biografias y cronicas'),
  (4, 'Ciencia', 'ciencia', 'Divulgacion cientifica, fisica, matematicas y biologia'),
  (5, 'Negocios', 'negocios', 'Emprendimiento, gestion de proyectos y economia'),
  (6, 'Musica', 'musica', 'Libros de contenido musical y artistas'),
  (7, 'Novela', 'novela', 'Novela literaria y psicologica'),
  (8, 'Religion', 'religion', 'Libros de contenido espiritual y religioso');

INSERT IGNORE INTO autores (id, nombre, nacionalidad, biografia) VALUES
  (1, 'Gabriel Garcia Marquez', 'Colombiana', 'Escritor y periodista colombiano, Premio Nobel de Literatura 1982.'),
  (2, 'Robert C. Martin', 'Estadounidense', 'Ingeniero de software y autor referente en desarrollo agil y codigo limpio.'),
  (3, 'Yuval Noah Harari', 'Israeli', 'Historiador y escritor especializado en historia de la humanidad.'),
  (4, 'Stephen Hawking', 'Britanica', 'Fisico teorico y divulgador cientifico.'),
  (5, 'Eric Ries', 'Estadounidense', 'Emprendedor y autor de la metodologia Lean Startup.'),
  (6, 'Fiódor Dostoyevski', 'Ruso', NULL),
  (7, 'Maria Luisa Piraquive', 'Colombiana', NULL);

INSERT IGNORE INTO editoriales (id, nombre, pais, sitio_web) VALUES
  (1, 'Penguin Random House', 'Espana', 'https://www.penguinrandomhouse.com'),
  (2, 'Prentice Hall', 'Estados Unidos', 'https://www.pearson.com'),
  (3, 'Debate', 'Espana', 'https://www.penguinlibros.com'),
  (4, 'Critica', 'Espana', 'https://www.planetadelibros.com'),
  (5, 'Papeleria Futuro', 'Colombia', NULL);

INSERT IGNORE INTO formatos (id, codigo, nombre, descripcion, requiere_stock) VALUES
  (1, 'FISICO', 'Fisico', 'Ejemplar impreso con control de inventario fisico', 1),
  (2, 'DIGITAL', 'Digital', 'Libro electronico de entrega inmediata sin stock fisico', 0),
  (3, 'AMBOS', 'Fisico y Digital', 'Disponible tanto en version impresa como digital', 1);

INSERT IGNORE INTO proveedores (id, nombre_razon_social, nit_documento, tipo_proveedor, contacto_nombre, telefono, email, activo) VALUES
  (1, 'Editorial y Distribuidora Danzara', '901.450.320-1', 'DISTRIBUIDORA', 'Coordinacion Editorial', '+57 310 555 0198', 'proveedores@libreriadanzara.com', 1),
  (2, 'Penguin Random House Grupo Editorial', '830.056.120-4', 'EDITORIAL', 'Area Comercial', '+57 601 743 2200', 'distribucion@penguinrandomhouse.co', 1);

INSERT IGNORE INTO libros (
  id, titulo, isbn, sinopsis, anio_publicacion, idioma, paginas, formato_id,
  precio_venta, precio_alquiler, dias_alquiler, stock_fisico, stock_minimo, portada_url,
  categoria_id, autor_id, editorial_id, proveedor_id, estado_aprobacion, documento_ingreso, estado
) VALUES
  (
    '22222222-2222-4222-8222-222222222201',
    'Cien anos de soledad',
    '978-0307474728',
    'Obra maestra del realismo magico que narra la historia de la familia Buendia en Macondo.',
    1967, 'Espanol', 496, 3,
    58000.00, 1500.00, 30, 15, 3,
    'https://m.media-amazon.com/images/I/91S1vKWiZWL._SL1500_.jpg',
    1, 1, 1, 2, 'APROBADO', 'ING-INI-001',
    'DISPONIBLE'
  ),
  (
    '22222222-2222-4222-8222-222222222204',
    'Breve historia del tiempo',
    '978-0553380163',
    'Introduccion clara a la cosmologia, el origen del universo y los agujeros negros.',
    1988, 'Espanol', 256, 3,
    64000.00, 1800.00, 30, 7, 2,
    'https://images-na.ssl-images-amazon.com/images/S/compressed.photo.goodreads.com/books/1539358813i/42286901.jpg',
    4, 4, 4, 1, 'APROBADO', 'ING-INI-002',
    'DISPONIBLE'
  ),
  (
    '22222222-2222-4222-8222-222222222205',
    'El metodo Lean Startup',
    '978-8423409495',
    'Guia para crear productos y empresas mediante experimentacion y aprendizaje validado.',
    2011, 'Espanol', 320, 2,
    52000.00, 1200.00, 30, 0, 0,
    'https://m.media-amazon.com/images/I/71lpDUnEbQL._SL1500_.jpg',
    5, 5, 1, 2, 'APROBADO', 'ING-INI-003',
    'DISPONIBLE'
  ),
  (
    '9f226434-0440-46b0-9fe4-b9452547e4e7',
    'Vivencias',
    '856217-RG',
    'Vivencias, la publicación de la Hermana María Luisa Piraquive en la cual relata desde una perspectiva histórica los inicios de la Iglesia de Dios Ministerial de Jesucristo Internacional, y comparte pasajes de su vida personal y familiar, ahora se encuentra disponible en formato digital para dispositivos Android, iOS, Mac y PC, por medio de la aplicación Kindle.',
    NULL, 'Espanol', NULL, 2,
    50000.00, 1500.00, 30, 5, 3,
    'https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcTaxT-MmXXYS6mkyiAQvWfqVffyijLXTp0z1YxtKkv4OI08lV7wsFUZAwbh&s=10',
    8, 7, 5, 1, 'APROBADO', 'ING-INI-004',
    'DISPONIBLE'
  ),
  (
    'f7dfb9ca-378c-4edd-afff-31e9e8042ea2',
    'Crimen y castigo',
    '12547-PS',
    '“Crimen y castigo” es una novela psicológica de Fiódor Dostoyevski publicada en 1866, centrada en Rodión Raskólnikov, un estudiante que asesina a una usurera y enfrenta un profundo conflicto moral que lo conduce finalmente a confesar y ser condenado a Siberia.',
    NULL, 'Espanol', NULL, 1,
    150000.00, 3000.00, 30, 4, 3,
    'https://assets-global.website-files.com/6034d7d1f3e0f52c50b2adee/6254541d8ae4df16d4e69bc8_6034d7d1f3e0f54529b2b1a1_Crimen-y-castigo-fiodor-dostoyevski-editorial-alma.jpeg',
    7, 6, 2, 1, 'APROBADO', 'ING-INI-005',
    'DISPONIBLE'
  );

INSERT IGNORE INTO cupones (id, codigo, descripcion, tipo, valor, monto_minimo, usos_maximos, activo) VALUES
  (1, 'DANZARA10', 'Descuento de bienvenida del 10% en tu pedido', 'PORCENTAJE', 10.00, 30000.00, 100, 1);

UPDATE libros
SET contenido_digital = CONCAT(
  'Capitulo 1 - ', titulo, '\n\n',
  'Material digital autorizado para lectura en linea dentro de la Libreria Virtual Danzara. ',
  'Este contenido cuenta con proteccion contra copia, impresion o captura no autorizada.\n\n',
  COALESCE(sinopsis, '')
)
WHERE contenido_digital IS NULL;
