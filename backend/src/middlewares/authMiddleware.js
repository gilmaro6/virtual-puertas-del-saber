const jwt = require('jsonwebtoken');
const { pool } = require('../config/database');
const AppError = require('../utils/appError');
const { getEffectivePermissions } = require('../services/roleService');

function getJwtSecret() {
  const configured = process.env.JWT_SECRET;
  if (
    process.env.NODE_ENV === 'production' &&
    (!configured || configured === 'clave_secreta_desarrollo' || configured.startsWith('tu_clave_secreta'))
  ) {
    throw new Error('JWT_SECRET seguro obligatorio en entorno de produccion');
  }
  return configured || 'clave_secreta_desarrollo';
}

async function verifyToken(req, res, next) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return next(new AppError('Token de autenticacion requerido', 401));
    }

    const token = authHeader.split(' ')[1];
    let decoded;

    try {
      decoded = jwt.verify(token, getJwtSecret());
    } catch (err) {
      return next(new AppError('Token invalido o expirado', 401));
    }

    const [rows] = await pool.query(
      'SELECT id, nombre, apellido, email, rol, estado, token_version FROM usuarios WHERE id = ?',
      [decoded.id]
    );

    if (rows.length === 0) {
      return next(new AppError('Usuario no encontrado', 401));
    }

    const user = rows[0];
    if (user.estado !== 'ACTIVO') {
      return next(new AppError('Cuenta inactiva o bloqueada', 403));
    }

    if (Number(decoded.tokenVersion) !== Number(user.token_version || 1)) {
      return next(new AppError('Sesion expirada o cerrada. Inicia sesion nuevamente.', 401));
    }

    user.permisos = await getEffectivePermissions(user.id, user.rol);
    req.user = user;
    next();
  } catch (error) {
    next(error);
  }
}

function optionalVerifyToken(req, res, next) {
  if (!req.headers.authorization) {
    req.user = null;
    return next();
  }
  return verifyToken(req, res, next);
}

function requireRole(...rolesPermitidos) {
  return (req, res, next) => {
    if (!req.user) {
      return next(new AppError('Usuario no autenticado', 401));
    }

    if (!rolesPermitidos.includes(req.user.rol)) {
      return next(new AppError('No tienes permisos para acceder a este recurso', 403));
    }

    next();
  };
}

function requirePermission(...permisosRequeridos) {
  return (req, res, next) => {
    if (!req.user) {
      return next(new AppError('Usuario no autenticado', 401));
    }

    const userPerms = req.user.permisos || [];
    const hasAccess = permisosRequeridos.some((perm) => userPerms.includes(perm));

    if (!hasAccess) {
      return next(new AppError('No tienes el permiso requerido para realizar esta accion', 403));
    }

    next();
  };
}

module.exports = {
  getJwtSecret,
  verifyToken,
  optionalVerifyToken,
  requireRole,
  requirePermission
};
