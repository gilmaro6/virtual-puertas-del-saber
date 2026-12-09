const bcrypt = require('bcryptjs');
const { pool } = require('../config/database');
const AppError = require('../utils/appError');
const { logAudit } = require('./auditService');

async function listUsers({ q = '' }, userPerms = []) {
  const hasFullAccess = userPerms.includes('USUARIOS_VER');
  const conditions = [];
  const params = [];

  if (q && q.trim()) {
    const term = `%${q.trim()}%`;
    if (hasFullAccess) {
      conditions.push('(nombre LIKE ? OR apellido LIKE ? OR email LIKE ? OR documento_identidad LIKE ?)');
      params.push(term, term, term, term);
    } else {
      conditions.push('(nombre LIKE ? OR apellido LIKE ?)');
      params.push(term, term);
    }
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const selectColumns = hasFullAccess
    ? `id, nombre, apellido, email, telefono, documento_identidad, rol,
       email_verificado, estado, intentos_fallidos, ultimo_acceso, creado_en`
    : 'id, nombre, apellido, rol, estado';

  const [rows] = await pool.query(
    `SELECT ${selectColumns}
     FROM usuarios
     ${whereClause}
     ORDER BY creado_en DESC`,
    params
  );

  return rows;
}

async function updateUser(userId, data, adminId, ipOrigen) {
  const [rows] = await pool.query('SELECT * FROM usuarios WHERE id = ?', [userId]);
  if (rows.length === 0) {
    throw new AppError('Usuario no encontrado', 404);
  }

  const current = rows[0];
  const validStates = ['ACTIVO', 'INACTIVO', 'BLOQUEADO'];

  const nextRol = data.rol ? data.rol.trim().toUpperCase() : current.rol;
  const nextEstado = data.estado || current.estado;

  const [roleRows] = await pool.query('SELECT id, nombre FROM roles WHERE nombre = ? AND activo = 1', [nextRol]);
  if (roleRows.length === 0) {
    throw new AppError('El rol seleccionado no existe o esta inactivo', 400);
  }
  if (!validStates.includes(nextEstado)) {
    throw new AppError('Estado invalido', 400);
  }

  const resetAttempts = nextEstado === 'ACTIVO' ? 0 : current.intentos_fallidos;
  let nextEmail = current.email;
  if (data.email !== undefined && String(data.email).trim()) {
    const cleanEmail = String(data.email).trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      throw new AppError('El correo electronico ingresado no es valido', 400);
    }
    if (cleanEmail !== current.email) {
      const [dup] = await pool.query('SELECT id FROM usuarios WHERE email = ? AND id != ?', [cleanEmail, userId]);
      if (dup.length > 0) {
        throw new AppError('Ya existe otro usuario registrado con ese correo electronico', 409);
      }
      nextEmail = cleanEmail;
    }
  }

  const resetSessionVersion = roleRows[0].nombre !== current.rol || nextEstado !== current.estado;

  await pool.query(
    `UPDATE usuarios
     SET email = ?, nombre = ?, apellido = ?, telefono = ?, documento_identidad = ?,
         rol = ?, rol_id = ?, estado = ?, intentos_fallidos = ?,
         token_version = CASE WHEN ? THEN token_version + 1 ELSE token_version END
     WHERE id = ?`,
    [
      nextEmail,
      data.nombre !== undefined ? data.nombre.trim() : current.nombre,
      data.apellido !== undefined ? data.apellido.trim() : current.apellido,
      data.telefono !== undefined ? (data.telefono ? data.telefono.trim() : null) : current.telefono,
      data.documento_identidad !== undefined
        ? (data.documento_identidad ? data.documento_identidad.trim() : null)
        : current.documento_identidad,
      roleRows[0].nombre,
      roleRows[0].id,
      nextEstado,
      resetAttempts,
      resetSessionVersion ? 1 : 0,
      userId
    ]
  );

  if (roleRows[0].nombre === 'PROVEEDOR') {
    const [existingSup] = await pool.query('SELECT id FROM proveedores WHERE usuario_id = ? LIMIT 1', [userId]);
    const fullName = `${data.nombre !== undefined ? data.nombre.trim() : current.nombre} ${data.apellido !== undefined ? data.apellido.trim() : current.apellido}`.trim();
    const doc = (data.documento_identidad !== undefined ? data.documento_identidad : current.documento_identidad) || `PROV-${userId.slice(0, 8).toUpperCase()}`;
    if (existingSup.length === 0) {
      await pool.query(
        `INSERT IGNORE INTO proveedores (nombre_razon_social, nit_documento, tipo_proveedor, usuario_id, contacto_nombre, telefono, email, activo, creado_por)
         VALUES (?, ?, 'USUARIO_PROVEEDOR', ?, ?, ?, ?, 1, ?)`,
        [fullName, doc, userId, fullName, current.telefono, nextEmail, adminId]
      );
    }
  }

  await logAudit({
    usuarioId: adminId,
    accion: 'ADMIN_ACTUALIZAR_USUARIO',
    entidad: 'usuarios',
    entidadId: userId,
    detalle: { rol: nextRol, estado: nextEstado },
    ipOrigen
  });

  const [updated] = await pool.query(
    `SELECT id, nombre, apellido, email, telefono, documento_identidad, rol,
            email_verificado, estado, intentos_fallidos, ultimo_acceso, creado_en
     FROM usuarios WHERE id = ?`,
    [userId]
  );
  return updated[0];
}

async function resetUserPassword(userId, { nueva_contrasena }, adminId, ipOrigen) {
  if (!nueva_contrasena || nueva_contrasena.length < 6) {
    throw new AppError('La nueva contrasena debe tener al menos 6 caracteres', 400);
  }

  const [rows] = await pool.query('SELECT id, email FROM usuarios WHERE id = ?', [userId]);
  if (rows.length === 0) {
    throw new AppError('Usuario no encontrado', 404);
  }

  const passwordHash = await bcrypt.hash(nueva_contrasena, 10);
  await pool.query(
    "UPDATE usuarios SET password_hash = ?, intentos_fallidos = 0, estado = 'ACTIVO', token_version = token_version + 1 WHERE id = ?",
    [passwordHash, userId]
  );

  await logAudit({
    usuarioId: adminId,
    accion: 'ADMIN_RESET_PASSWORD',
    entidad: 'usuarios',
    entidadId: userId,
    detalle: { email: rows[0].email },
    ipOrigen
  });
}

module.exports = {
  listUsers,
  updateUser,
  resetUserPassword
};
