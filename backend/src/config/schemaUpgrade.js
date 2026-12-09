const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const { pool, buildConnectionConfig } = require('./database');

async function tableExists(tableName) {
  const [rows] = await pool.query(
    `SELECT 1 FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?
     LIMIT 1`,
    [tableName]
  );
  return rows.length > 0;
}

async function ensureBaseSchemaIfEmpty() {
  const hasRoles = await tableExists('roles');
  const hasBooks = await tableExists('libros');
  if (hasRoles && hasBooks) {
    return;
  }

  const initSqlPath = path.resolve(__dirname, '../../database/init.sql');
  if (!fs.existsSync(initSqlPath)) {
    throw new Error('No se encontro backend/database/init.sql para inicializar la base de datos.');
  }

  const rawSql = fs.readFileSync(initSqlPath, 'utf8');
  const cloudSafeSql = rawSql
    .replace(/CREATE\s+DATABASE\s+IF\s+NOT\s+EXISTS[\s\S]*?;/i, '')
    .replace(/USE\s+puertas_del_saber_db\s*;/i, '');

  const connection = await mysql.createConnection(buildConnectionConfig({ multipleStatements: true }));
  try {
    await connection.query(cloudSafeSql);
  } finally {
    await connection.end();
  }
}

async function columnExists(tableName, columnName) {
  const [rows] = await pool.query(
    `SELECT 1 FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?
     LIMIT 1`,
    [tableName, columnName]
  );
  return rows.length > 0;
}

async function ensureColumn(tableName, columnName, alterSql) {
  const exists = await columnExists(tableName, columnName);
  if (!exists) {
    await pool.query(alterSql);
  }
}

async function constraintExists(tableName, constraintName) {
  const [rows] = await pool.query(
    `SELECT 1 FROM information_schema.TABLE_CONSTRAINTS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND CONSTRAINT_NAME = ?
     LIMIT 1`,
    [tableName, constraintName]
  );
  return rows.length > 0;
}

async function ensureConstraint(tableName, constraintName, alterSql) {
  const exists = await constraintExists(tableName, constraintName);
  if (!exists) {
    await pool.query(alterSql);
  }
}

async function ensureDatabaseUpgrades() {
  // 0. Inicializar esquema base automaticamente si la base de datos esta vacia (ej. nube)
  await ensureBaseSchemaIfEmpty();

  // 1. Tabla proveedores
  await pool.query(`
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
      banco_billetera VARCHAR(80) NULL,
      tipo_cuenta VARCHAR(40) NULL,
      numero_cuenta VARCHAR(60) NULL,
      activo TINYINT(1) NOT NULL DEFAULT 1,
      creado_por CHAR(36) NULL,
      creado_en TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      UNIQUE KEY uk_proveedores_nit (nit_documento),
      UNIQUE KEY uk_proveedores_usuario (usuario_id),
      KEY idx_proveedores_tipo (tipo_proveedor)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  // Columnas financieras y flujo de negociacion de porcentaje de proveedores
  await ensureColumn('proveedores', 'porcentaje_participacion', 'ALTER TABLE proveedores ADD COLUMN porcentaje_participacion DECIMAL(5, 2) NOT NULL DEFAULT 80.00 AFTER direccion');
  await ensureColumn('proveedores', 'porcentaje_propuesto', 'ALTER TABLE proveedores ADD COLUMN porcentaje_propuesto DECIMAL(5, 2) NULL DEFAULT NULL AFTER porcentaje_participacion');
  await ensureColumn(
    'proveedores',
    'estado_propuesta_porcentaje',
    "ALTER TABLE proveedores ADD COLUMN estado_propuesta_porcentaje ENUM('SIN_PROPUESTA', 'PENDIENTE', 'APROBADA', 'RECHAZADA') NOT NULL DEFAULT 'SIN_PROPUESTA' AFTER porcentaje_propuesto"
  );
  await ensureColumn('proveedores', 'motivo_propuesta', 'ALTER TABLE proveedores ADD COLUMN motivo_propuesta VARCHAR(255) NULL DEFAULT NULL AFTER estado_propuesta_porcentaje');
  await ensureColumn('proveedores', 'observacion_admin_porcentaje', 'ALTER TABLE proveedores ADD COLUMN observacion_admin_porcentaje VARCHAR(255) NULL DEFAULT NULL AFTER motivo_propuesta');
  await ensureColumn('proveedores', 'fecha_propuesta', 'ALTER TABLE proveedores ADD COLUMN fecha_propuesta TIMESTAMP NULL DEFAULT NULL AFTER observacion_admin_porcentaje');
  await ensureColumn('proveedores', 'fecha_decision_porcentaje', 'ALTER TABLE proveedores ADD COLUMN fecha_decision_porcentaje TIMESTAMP NULL DEFAULT NULL AFTER fecha_propuesta');
  await ensureColumn('proveedores', 'decidido_por_porcentaje', 'ALTER TABLE proveedores ADD COLUMN decidido_por_porcentaje CHAR(36) NULL DEFAULT NULL AFTER fecha_decision_porcentaje');
  await ensureConstraint(
    'proveedores',
    'chk_prov_pct_propuesto',
    'ALTER TABLE proveedores ADD CONSTRAINT chk_prov_pct_propuesto CHECK (porcentaje_propuesto IS NULL OR (porcentaje_propuesto >= 1 AND porcentaje_propuesto <= 95))'
  );
  await ensureConstraint(
    'proveedores',
    'fk_proveedores_decisor_pct',
    'ALTER TABLE proveedores ADD CONSTRAINT fk_proveedores_decisor_pct FOREIGN KEY (decidido_por_porcentaje) REFERENCES usuarios (id) ON DELETE SET NULL ON UPDATE CASCADE'
  );
  await ensureColumn('proveedores', 'banco_billetera', 'ALTER TABLE proveedores ADD COLUMN banco_billetera VARCHAR(80) NULL AFTER decidido_por_porcentaje');
  await ensureColumn('proveedores', 'tipo_cuenta', 'ALTER TABLE proveedores ADD COLUMN tipo_cuenta VARCHAR(40) NULL AFTER banco_billetera');
  await ensureColumn('proveedores', 'numero_cuenta', 'ALTER TABLE proveedores ADD COLUMN numero_cuenta VARCHAR(60) NULL AFTER tipo_cuenta');

  // Tablas de regalias y liquidaciones a proveedores
  await pool.query(`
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
      KEY idx_liquidaciones_proveedor (proveedor_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.query(`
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
      KEY idx_regalias_pedido (pedido_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  // Cupones por usuario, alcance por proveedor y relacion en pedidos
  await ensureColumn('cupones', 'usos_por_usuario', 'ALTER TABLE cupones ADD COLUMN usos_por_usuario INT NULL DEFAULT 1 AFTER usos_maximos');
  await ensureColumn('cupones', 'proveedor_id', 'ALTER TABLE cupones ADD COLUMN proveedor_id INT NULL DEFAULT NULL AFTER descripcion');
  await ensureConstraint(
    'cupones',
    'fk_cupones_proveedor',
    'ALTER TABLE cupones ADD CONSTRAINT fk_cupones_proveedor FOREIGN KEY (proveedor_id) REFERENCES proveedores (id) ON DELETE CASCADE ON UPDATE CASCADE'
  );
  await ensureColumn('pedidos', 'cupon_id', 'ALTER TABLE pedidos ADD COLUMN cupon_id INT NULL AFTER usuario_id');

  await pool.query(`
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
      CONSTRAINT fk_cupon_uso_cupon
        FOREIGN KEY (cupon_id) REFERENCES cupones (id)
        ON DELETE RESTRICT ON UPDATE CASCADE,
      CONSTRAINT fk_cupon_uso_usuario
        FOREIGN KEY (usuario_id) REFERENCES usuarios (id)
        ON DELETE RESTRICT ON UPDATE CASCADE,
      CONSTRAINT fk_cupon_uso_pedido
        FOREIGN KEY (pedido_id) REFERENCES pedidos (id)
        ON DELETE CASCADE ON UPDATE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  // Integridad referencial en liquidaciones, regalias y pedidos.cupon_id
  await ensureConstraint(
    'liquidaciones_proveedores',
    'fk_liquidaciones_proveedor',
    'ALTER TABLE liquidaciones_proveedores ADD CONSTRAINT fk_liquidaciones_proveedor FOREIGN KEY (proveedor_id) REFERENCES proveedores (id) ON DELETE RESTRICT ON UPDATE CASCADE'
  );
  await ensureConstraint(
    'liquidaciones_proveedores',
    'fk_liquidaciones_pagador',
    'ALTER TABLE liquidaciones_proveedores ADD CONSTRAINT fk_liquidaciones_pagador FOREIGN KEY (pagado_por) REFERENCES usuarios (id) ON DELETE SET NULL ON UPDATE CASCADE'
  );
  await ensureConstraint(
    'regalias_proveedor',
    'fk_regalias_proveedor',
    'ALTER TABLE regalias_proveedor ADD CONSTRAINT fk_regalias_proveedor FOREIGN KEY (proveedor_id) REFERENCES proveedores (id) ON DELETE RESTRICT ON UPDATE CASCADE'
  );
  await ensureConstraint(
    'regalias_proveedor',
    'fk_regalias_libro',
    'ALTER TABLE regalias_proveedor ADD CONSTRAINT fk_regalias_libro FOREIGN KEY (libro_id) REFERENCES libros (id) ON DELETE RESTRICT ON UPDATE CASCADE'
  );
  await ensureConstraint(
    'regalias_proveedor',
    'fk_regalias_pedido',
    'ALTER TABLE regalias_proveedor ADD CONSTRAINT fk_regalias_pedido FOREIGN KEY (pedido_id) REFERENCES pedidos (id) ON DELETE CASCADE ON UPDATE CASCADE'
  );
  await ensureConstraint(
    'regalias_proveedor',
    'fk_regalias_detalle',
    'ALTER TABLE regalias_proveedor ADD CONSTRAINT fk_regalias_detalle FOREIGN KEY (detalle_pedido_id) REFERENCES detalle_pedidos (id) ON DELETE CASCADE ON UPDATE CASCADE'
  );
  await ensureConstraint(
    'regalias_proveedor',
    'fk_regalias_liquidacion',
    'ALTER TABLE regalias_proveedor ADD CONSTRAINT fk_regalias_liquidacion FOREIGN KEY (liquidacion_id) REFERENCES liquidaciones_proveedores (id) ON DELETE SET NULL ON UPDATE CASCADE'
  );
  await ensureConstraint(
    'pedidos',
    'fk_pedidos_cupon',
    'ALTER TABLE pedidos ADD CONSTRAINT fk_pedidos_cupon FOREIGN KEY (cupon_id) REFERENCES cupones (id) ON DELETE SET NULL ON UPDATE CASCADE'
  );

  // Soporte de metodo MERCADOPAGO en pagos existentes
  await pool.query(
    "ALTER TABLE pagos MODIFY COLUMN metodo_pago ENUM('MERCADOPAGO', 'TARJETA', 'PSE', 'TRANSFERENCIA', 'EFECTIVO') NOT NULL"
  );

  // 2. Seguridad de sesiones en usuarios y columnas de trazabilidad en libros
  await ensureColumn('usuarios', 'token_version', 'ALTER TABLE usuarios ADD COLUMN token_version INT NOT NULL DEFAULT 1 AFTER intentos_fallidos');
  await ensureColumn('libros', 'publicado_por', 'ALTER TABLE libros ADD COLUMN publicado_por CHAR(36) NULL AFTER editorial_id');
  await ensureColumn('libros', 'proveedor_id', 'ALTER TABLE libros ADD COLUMN proveedor_id INT NULL AFTER editorial_id');
  await ensureColumn('libros', 'ingresado_por', 'ALTER TABLE libros ADD COLUMN ingresado_por CHAR(36) NULL AFTER publicado_por');
  await ensureColumn('libros', 'aprobado_por', 'ALTER TABLE libros ADD COLUMN aprobado_por CHAR(36) NULL AFTER ingresado_por');
  await ensureColumn('libros', 'fecha_aprobacion', 'ALTER TABLE libros ADD COLUMN fecha_aprobacion TIMESTAMP NULL DEFAULT NULL AFTER aprobado_por');
  await ensureColumn(
    'libros',
    'estado_aprobacion',
    "ALTER TABLE libros ADD COLUMN estado_aprobacion ENUM('PENDIENTE_REVISION', 'APROBADO', 'RECHAZADO') NOT NULL DEFAULT 'APROBADO' AFTER fecha_aprobacion"
  );
  await ensureColumn('libros', 'observacion_revision', 'ALTER TABLE libros ADD COLUMN observacion_revision VARCHAR(255) NULL AFTER estado_aprobacion');
  await ensureColumn('libros', 'documento_ingreso', 'ALTER TABLE libros ADD COLUMN documento_ingreso VARCHAR(60) NULL AFTER observacion_revision');
  await ensureColumn(
    'libros',
    'modalidad_oferta',
    "ALTER TABLE libros ADD COLUMN modalidad_oferta ENUM('VENTA', 'ALQUILER', 'VENTA_ALQUILER', 'COMPARTIDO') NOT NULL DEFAULT 'VENTA_ALQUILER' AFTER documento_ingreso"
  );

  // 3. Columnas de trazabilidad en movimientos_inventario y formato elegido por el cliente
  await ensureColumn('movimientos_inventario', 'proveedor_id', 'ALTER TABLE movimientos_inventario ADD COLUMN proveedor_id INT NULL AFTER libro_id');
  await ensureColumn('movimientos_inventario', 'documento_referencia', 'ALTER TABLE movimientos_inventario ADD COLUMN documento_referencia VARCHAR(60) NULL AFTER stock_nuevo');

  const hadCartFormat = await columnExists('carrito_items', 'formato_elegido');
  if (!hadCartFormat) {
    await pool.query("ALTER TABLE carrito_items ADD COLUMN formato_elegido ENUM('FISICO', 'DIGITAL') NOT NULL DEFAULT 'DIGITAL' AFTER tipo_operacion");
    await pool.query(`
      UPDATE carrito_items ci
      INNER JOIN libros l ON ci.libro_id = l.id
      INNER JOIN formatos f ON l.formato_id = f.id
      SET ci.formato_elegido = CASE WHEN f.codigo = 'FISICO' THEN 'FISICO' ELSE 'DIGITAL' END
    `);
  }

  const [cartIdxRows] = await pool.query(
    `SELECT INDEX_NAME FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'carrito_items'
     GROUP BY INDEX_NAME`
  );
  const cartIdxNames = new Set(cartIdxRows.map((r) => r.INDEX_NAME));
  if (!cartIdxNames.has('uk_carrito_usuario_libro_tipo_fmt')) {
    await pool.query(
      'ALTER TABLE carrito_items ADD UNIQUE KEY uk_carrito_usuario_libro_tipo_fmt (usuario_id, libro_id, tipo_operacion, formato_elegido)'
    );
  }
  if (cartIdxNames.has('uk_carrito_usuario_libro_tipo')) {
    await pool.query('ALTER TABLE carrito_items DROP INDEX uk_carrito_usuario_libro_tipo');
  }

  const hadDetailFormat = await columnExists('detalle_pedidos', 'formato_elegido');
  if (!hadDetailFormat) {
    await pool.query("ALTER TABLE detalle_pedidos ADD COLUMN formato_elegido ENUM('FISICO', 'DIGITAL') NOT NULL DEFAULT 'DIGITAL' AFTER tipo_operacion");
    await pool.query(`
      UPDATE detalle_pedidos dp
      INNER JOIN libros l ON dp.libro_id = l.id
      INNER JOIN formatos f ON l.formato_id = f.id
      SET dp.formato_elegido = CASE WHEN f.codigo = 'FISICO' THEN 'FISICO' ELSE 'DIGITAL' END
    `);
  }

  const hadRentalFormat = await columnExists('prestamos_alquileres', 'formato_elegido');
  if (!hadRentalFormat) {
    await pool.query("ALTER TABLE prestamos_alquileres ADD COLUMN formato_elegido ENUM('FISICO', 'DIGITAL') NOT NULL DEFAULT 'DIGITAL' AFTER pedido_id");
    await pool.query(`
      UPDATE prestamos_alquileres pa
      INNER JOIN libros l ON pa.libro_id = l.id
      INNER JOIN formatos f ON l.formato_id = f.id
      SET pa.formato_elegido = CASE WHEN f.codigo = 'FISICO' THEN 'FISICO' ELSE 'DIGITAL' END
    `);
  }

  // Dias de alquiler elegidos por el cliente (calculo automatico tarifa_diaria * dias)
  await ensureColumn('carrito_items', 'dias_alquiler_elegidos', 'ALTER TABLE carrito_items ADD COLUMN dias_alquiler_elegidos INT NULL DEFAULT NULL AFTER formato_elegido');
  await ensureColumn('detalle_pedidos', 'dias_alquiler_elegidos', 'ALTER TABLE detalle_pedidos ADD COLUMN dias_alquiler_elegidos INT NULL DEFAULT NULL AFTER formato_elegido');
  await ensureConstraint(
    'carrito_items',
    'chk_carrito_dias_alquiler',
    'ALTER TABLE carrito_items ADD CONSTRAINT chk_carrito_dias_alquiler CHECK (dias_alquiler_elegidos IS NULL OR dias_alquiler_elegidos >= 1)'
  );
  await ensureConstraint(
    'detalle_pedidos',
    'chk_detalle_dias_alquiler',
    'ALTER TABLE detalle_pedidos ADD CONSTRAINT chk_detalle_dias_alquiler CHECK (dias_alquiler_elegidos IS NULL OR dias_alquiler_elegidos >= 1)'
  );

  // 4. Roles, permisos y segregacion estricta de ADMIN
  await pool.query(`
    INSERT IGNORE INTO roles (id, nombre, descripcion, es_sistema) VALUES
      (6, 'PROVEEDOR', 'Proveedor o autor autorizado para cargar y ofrecer libros con trazabilidad y revision editorial', 1)
  `);

  await pool.query(`
    INSERT IGNORE INTO permisos (id, codigo, modulo, nombre, descripcion) VALUES
      (19, 'PUBLICAR_LIBROS_PROPIOS', 'Publicaciones', 'Publicar y ofrecer libros propios', 'Permite al usuario proveedor o autorizado subir libros, compartirlos o ofrecerlos en alquiler'),
      (20, 'PROVEEDORES_GESTIONAR', 'Catalogo', 'Gestionar proveedores', 'Crear, editar y vincular proveedores de libros'),
      (21, 'CATALOGO_APROBAR', 'Catalogo', 'Aprobar libros de proveedores', 'Revisar, aprobar o rechazar libros ingresados por proveedores'),
      (22, 'LIQUIDACIONES_GESTIONAR', 'Catalogo', 'Liquidar regalias a proveedores', 'Consultar saldos pendientes y registrar pagos a proveedores'),
      (23, 'PROVEEDOR_PEDIDOS_GESTIONAR', 'Publicaciones', 'Gestionar pedidos recibidos del proveedor', 'Consultar y actualizar el estado logistico de pedidos de libros propios'),
      (24, 'PROVEEDOR_TRAZABILIDAD_VER', 'Publicaciones', 'Consultar trazabilidad de obras propias', 'Ver historial de ventas, inventario y alertas de seguridad de libros propios'),
      (25, 'PROVEEDOR_GANANCIAS_VER', 'Publicaciones', 'Consultar ganancias y proponer porcentaje', 'Ver saldo de regalias, cuenta de cobro y proponer ajuste de porcentaje de ganancia'),
      (26, 'CUPONES_PROVEEDOR_GESTIONAR', 'Publicaciones', 'Gestionar cupones propios del proveedor', 'Crear, activar/inactivar y eliminar cupones promocionales aplicables a libros propios')
  `);

  // Remover permisos transaccionales de cliente/publicacion y creacion directa de libros del rol ADMIN y BIBLIOTECARIO (regla SEG-09: solo PROVEEDOR registra libros)
  await pool.query(`
    DELETE rp FROM rol_permisos rp
    INNER JOIN permisos p ON rp.permiso_id = p.id
    WHERE (rp.rol_id = 1 AND (p.modulo IN ('Cliente', 'Publicaciones') OR p.codigo IN ('CATALOGO_CREAR', 'CATALOGO_EDITAR')))
       OR (rp.rol_id = 2 AND p.codigo IN ('CATALOGO_CREAR', 'CATALOGO_EDITAR'))
  `);

  await pool.query(`
    INSERT IGNORE INTO rol_permisos (rol_id, permiso_id)
    SELECT 1, id FROM permisos
    WHERE modulo NOT IN ('Cliente', 'Publicaciones')
      AND codigo NOT IN ('CATALOGO_CREAR', 'CATALOGO_EDITAR')
  `);

  await pool.query(`
    INSERT IGNORE INTO rol_permisos (rol_id, permiso_id)
    SELECT 2, id FROM permisos WHERE codigo IN ('CATALOGO_ELIMINAR', 'PROVEEDORES_GESTIONAR', 'CATALOGO_APROBAR', 'LIQUIDACIONES_GESTIONAR')
  `);

  await pool.query(`
    INSERT IGNORE INTO rol_permisos (rol_id, permiso_id)
    SELECT 6, id FROM permisos
    WHERE codigo IN (
      'PUBLICAR_LIBROS_PROPIOS',
      'PROVEEDOR_PEDIDOS_GESTIONAR',
      'PROVEEDOR_TRAZABILIDAD_VER',
      'PROVEEDOR_GANANCIAS_VER',
      'CUPONES_PROVEEDOR_GESTIONAR'
    )
  `);

  // 5. Proveedores iniciales y backfill en libros antiguos
  await pool.query(`
    INSERT IGNORE INTO proveedores (id, nombre_razon_social, nit_documento, tipo_proveedor, contacto_nombre, telefono, email, activo) VALUES
      (1, 'Editorial y Distribuidora Danzara', '901.450.320-1', 'DISTRIBUIDORA', 'Coordinacion Editorial', '+57 310 555 0198', 'proveedores@libreriadanzara.com', 1),
      (2, 'Penguin Random House Grupo Editorial', '830.056.120-4', 'EDITORIAL', 'Area Comercial', '+57 601 743 2200', 'distribucion@penguinrandomhouse.co', 1)
  `);

  await pool.query(`
    UPDATE libros
    SET proveedor_id = COALESCE(proveedor_id, 1),
        documento_ingreso = COALESCE(documento_ingreso, 'ING-INI-001')
    WHERE proveedor_id IS NULL OR documento_ingreso IS NULL
  `);

  // 6. Sincronizar vista vw_catalogo_libros desde init.sql
  const initSqlPath = path.resolve(__dirname, '../../database/init.sql');
  if (fs.existsSync(initSqlPath)) {
    const sqlText = fs.readFileSync(initSqlPath, 'utf8');
    const viewStart = sqlText.indexOf('CREATE OR REPLACE VIEW vw_catalogo_libros AS');
    if (viewStart !== -1) {
      const viewEnd = sqlText.indexOf(';', viewStart);
      if (viewEnd !== -1) {
        await pool.query(sqlText.slice(viewStart, viewEnd + 1));
      }
    }
  }
}

module.exports = { ensureDatabaseUpgrades };
