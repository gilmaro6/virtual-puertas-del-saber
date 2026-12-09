const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');
const { pool } = require('../config/database');
const AppError = require('../utils/appError');
const { logAudit } = require('./auditService');
const { getEffectivePermissions } = require('./roleService');
const { getJwtSecret } = require('../middlewares/authMiddleware');
const { logger } = require('../config/logger');

const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '24h';
const MAX_FAILED_ATTEMPTS = 5;

function generateAccessToken(user) {
  return jwt.sign(
    {
      id: user.id,
      email: user.email,
      rol: user.rol,
      tokenVersion: Number(user.token_version) || 1
    },
    getJwtSecret(),
    { expiresIn: JWT_EXPIRES_IN }
  );
}

function generateCaptcha() {
  const a = Math.floor(Math.random() * 12) + 2;
  const b = Math.floor(Math.random() * 9) + 1;
  const isSum = Math.random() >= 0.4;
  const answer = isSum ? a + b : a - b;
  const question = isSum ? `¿Cuanto es ${a} + ${b}?` : `¿Cuanto es ${a} - ${b}?`;

  const captchaToken = jwt.sign(
    { answer: String(answer), type: 'captcha' },
    getJwtSecret(),
    { expiresIn: '5m' }
  );

  return { captchaToken, question };
}

function verifyCaptcha(captchaToken, captchaAnswer) {
  if (!captchaToken || captchaAnswer === undefined || captchaAnswer === null || String(captchaAnswer).trim() === '') {
    throw new AppError('Debes completar la verificacion de seguridad', 400);
  }

  let decoded;
  try {
    decoded = jwt.verify(captchaToken, getJwtSecret());
  } catch {
    throw new AppError('La verificacion de seguridad expiro. Recarga el reto.', 400);
  }

  if (decoded.type !== 'captcha' || String(captchaAnswer).trim() !== decoded.answer) {
    throw new AppError('Respuesta de verificacion de seguridad incorrecta', 400);
  }
}

async function register({ nombre, apellido, email, password, telefono = null, documentoIdentidad = null, captchaToken, captchaAnswer }, ipOrigen) {
  verifyCaptcha(captchaToken, captchaAnswer);

  if (!nombre || !apellido || !email || !password) {
    throw new AppError('Nombre, apellido, correo y contrasena son obligatorios', 400);
  }

  if (password.length < 6) {
    throw new AppError('La contrasena debe tener al menos 6 caracteres', 400);
  }

  const normalizedEmail = email.trim().toLowerCase();

  const [existingEmail] = await pool.query('SELECT id FROM usuarios WHERE email = ?', [normalizedEmail]);
  if (existingEmail.length > 0) {
    throw new AppError('El correo electronico ya esta registrado', 409);
  }

  if (documentoIdentidad) {
    const [existingDoc] = await pool.query(
      'SELECT id FROM usuarios WHERE documento_identidad = ?',
      [documentoIdentidad.trim()]
    );
    if (existingDoc.length > 0) {
      throw new AppError('El documento de identidad ya esta registrado', 409);
    }
  }

  const id = uuidv4();
  const passwordHash = await bcrypt.hash(password, 10);
  const [roleRows] = await pool.query("SELECT id FROM roles WHERE nombre = 'CLIENTE' LIMIT 1");
  const rolId = roleRows.length > 0 ? roleRows[0].id : null;

  await pool.query(
    `INSERT INTO usuarios (id, nombre, apellido, email, telefono, documento_identidad, password_hash, rol, rol_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'CLIENTE', ?)`,
    [
      id,
      nombre.trim(),
      apellido.trim(),
      normalizedEmail,
      telefono ? telefono.trim() : null,
      documentoIdentidad ? documentoIdentidad.trim() : null,
      passwordHash,
      rolId
    ]
  );

  const permisos = await getEffectivePermissions(id, 'CLIENTE');
  const user = {
    id,
    nombre: nombre.trim(),
    apellido: apellido.trim(),
    email: normalizedEmail,
    rol: 'CLIENTE',
    permisos
  };

  const token = generateAccessToken(user);

  await logAudit({
    usuarioId: id,
    accion: 'REGISTRO_USUARIO',
    entidad: 'usuarios',
    entidadId: id,
    detalle: { email: normalizedEmail, rol: 'CLIENTE' },
    ipOrigen
  });

  return { user, token };
}

async function login({ email, password, captchaToken, captchaAnswer }, ipOrigen) {
  verifyCaptcha(captchaToken, captchaAnswer);

  if (!email || !password) {
    throw new AppError('Correo y contrasena son obligatorios', 400);
  }

  const normalizedEmail = email.trim().toLowerCase();

  const [rows] = await pool.query(
    `SELECT id, nombre, apellido, email, password_hash, rol, estado, intentos_fallidos, token_version
     FROM usuarios WHERE email = ?`,
    [normalizedEmail]
  );

  if (rows.length === 0) {
    throw new AppError('Credenciales invalidas', 401);
  }

  const user = rows[0];

  if (user.estado === 'BLOQUEADO') {
    throw new AppError('Cuenta bloqueada por multiples intentos fallidos. Contacta al administrador.', 403);
  }

  if (user.estado !== 'ACTIVO') {
    throw new AppError('La cuenta se encuentra inactiva', 403);
  }

  const isPasswordValid = await bcrypt.compare(password, user.password_hash);
  if (!isPasswordValid) {
    const newAttempts = user.intentos_fallidos + 1;
    const shouldBlock = newAttempts >= MAX_FAILED_ATTEMPTS;

    await pool.query(
      'UPDATE usuarios SET intentos_fallidos = ?, estado = ? WHERE id = ?',
      [newAttempts, shouldBlock ? 'BLOQUEADO' : user.estado, user.id]
    );

    if (shouldBlock) {
      await logAudit({
        usuarioId: user.id,
        accion: 'CUENTA_BLOQUEADA',
        entidad: 'usuarios',
        entidadId: user.id,
        detalle: { intentos: newAttempts },
        ipOrigen
      });
    }

    throw new AppError('Credenciales invalidas', 401);
  }

  await pool.query(
    'UPDATE usuarios SET intentos_fallidos = 0, ultimo_acceso = NOW() WHERE id = ?',
    [user.id]
  );

  const permisos = await getEffectivePermissions(user.id, user.rol);
  const safeUser = {
    id: user.id,
    nombre: user.nombre,
    apellido: user.apellido,
    email: user.email,
    rol: user.rol,
    permisos
  };

  const token = generateAccessToken({ ...safeUser, token_version: user.token_version || 1 });

  await logAudit({
    usuarioId: user.id,
    accion: 'LOGIN',
    entidad: 'usuarios',
    entidadId: user.id,
    detalle: { email: user.email },
    ipOrigen
  });

  return { user: safeUser, token };
}

async function getProfile(usuarioId) {
  const [rows] = await pool.query(
    `SELECT id, nombre, apellido, email, telefono, documento_identidad, rol,
            email_verificado, estado, ultimo_acceso, creado_en
     FROM usuarios WHERE id = ?`,
    [usuarioId]
  );

  if (rows.length === 0) {
    throw new AppError('Usuario no encontrado', 404);
  }

  const profile = rows[0];
  const permisos = await getEffectivePermissions(profile.id, profile.rol);
  return {
    ...profile,
    permisos
  };
}

async function updateProfile(usuarioId, { nombre, apellido, telefono, passwordActual, passwordNueva }, ipOrigen) {
  const [rows] = await pool.query(
    'SELECT id, nombre, apellido, telefono, password_hash FROM usuarios WHERE id = ?',
    [usuarioId]
  );

  if (rows.length === 0) {
    throw new AppError('Usuario no encontrado', 404);
  }

  const currentUser = rows[0];
  let newPasswordHash = currentUser.password_hash;

  if (passwordNueva) {
    if (!passwordActual) {
      throw new AppError('Debes ingresar tu contrasena actual para cambiarla', 400);
    }
    if (passwordNueva.length < 6) {
      throw new AppError('La nueva contrasena debe tener al menos 6 caracteres', 400);
    }
    const validCurrent = await bcrypt.compare(passwordActual, currentUser.password_hash);
    if (!validCurrent) {
      throw new AppError('La contrasena actual es incorrecta', 400);
    }
    newPasswordHash = await bcrypt.hash(passwordNueva, 10);
  }

  const updatedNombre = nombre ? nombre.trim() : currentUser.nombre;
  const updatedApellido = apellido ? apellido.trim() : currentUser.apellido;
  const updatedTelefono = telefono !== undefined ? (telefono ? telefono.trim() : null) : currentUser.telefono;

  await pool.query(
    `UPDATE usuarios
     SET nombre = ?, apellido = ?, telefono = ?, password_hash = ?,
         token_version = CASE WHEN ? THEN token_version + 1 ELSE token_version END
     WHERE id = ?`,
    [updatedNombre, updatedApellido, updatedTelefono, newPasswordHash, passwordNueva ? 1 : 0, usuarioId]
  );

  await logAudit({
    usuarioId,
    accion: 'ACTUALIZAR_PERFIL',
    entidad: 'usuarios',
    entidadId: usuarioId,
    detalle: { cambio_password: Boolean(passwordNueva) },
    ipOrigen
  });

  return getProfile(usuarioId);
}

async function requestPasswordReset({ email, captchaToken, captchaAnswer }, ipOrigen) {
  verifyCaptcha(captchaToken, captchaAnswer);

  if (!email || !email.trim()) {
    throw new AppError('Ingresa tu correo electronico', 400);
  }

  const normalizedEmail = email.trim().toLowerCase();
  const [rows] = await pool.query('SELECT id, email, estado FROM usuarios WHERE email = ?', [normalizedEmail]);
  if (rows.length === 0 || rows[0].estado !== 'ACTIVO') {
    await logAudit({
      usuarioId: rows[0]?.id || null,
      accion: 'SOLICITUD_RECUPERACION_IGNORADA',
      entidad: 'tokens_sesion',
      entidadId: rows[0]?.id || null,
      detalle: { email: normalizedEmail },
      ipOrigen
    });
    return {
      expira_minutos: 15,
      enviado: true
    };
  }

  const user = rows[0];
  const code = String(crypto.randomInt(100000, 1000000));
  const tokenHash = crypto.createHash('sha256').update(code).digest('hex');

  await pool.query(
    "UPDATE tokens_sesion SET usado = 1 WHERE usuario_id = ? AND tipo = 'RECUPERACION' AND usado = 0",
    [user.id]
  );

  await pool.query(
    `INSERT INTO tokens_sesion (id, usuario_id, token_hash, tipo, expira_en, usado, ip_origen)
     VALUES (?, ?, ?, 'RECUPERACION', DATE_ADD(NOW(), INTERVAL 15 MINUTE), 0, ?)`,
    [uuidv4(), user.id, tokenHash, ipOrigen]
  );

  if (process.env.NODE_ENV !== 'production') {
    logger.info(`[OTP RECUPERACION LOCAL] Usuario: ${user.email} | Codigo: ${code} (expira en 15 min)`);
  }

  await logAudit({
    usuarioId: user.id,
    accion: 'SOLICITAR_RECUPERACION_PASSWORD',
    entidad: 'tokens_sesion',
    entidadId: user.id,
    detalle: { email: user.email },
    ipOrigen
  });

  return {
    expira_minutos: 15,
    enviado: true
  };
}

async function resetPasswordWithCode({ email, codigo, nuevaContrasena }, ipOrigen) {
  if (!email || !codigo || !nuevaContrasena) {
    throw new AppError('Correo, codigo de verificacion y nueva contrasena son obligatorios', 400);
  }

  if (String(nuevaContrasena).length < 6) {
    throw new AppError('La nueva contrasena debe tener al menos 6 caracteres', 400);
  }

  const normalizedEmail = email.trim().toLowerCase();
  const [users] = await pool.query('SELECT id, email FROM usuarios WHERE email = ?', [normalizedEmail]);
  if (users.length === 0) {
    throw new AppError('Datos de recuperacion invalidos', 400);
  }

  const user = users[0];
  const tokenHash = crypto.createHash('sha256').update(String(codigo).trim()).digest('hex');

  const [tokens] = await pool.query(
    `SELECT id FROM tokens_sesion
     WHERE usuario_id = ? AND tipo = 'RECUPERACION' AND token_hash = ? AND usado = 0 AND expira_en > NOW()
     ORDER BY creado_en DESC LIMIT 1`,
    [user.id, tokenHash]
  );

  if (tokens.length === 0) {
    throw new AppError('El codigo de recuperacion es invalido o ha expirado', 400);
  }

  const passwordHash = await bcrypt.hash(nuevaContrasena, 10);

  await pool.query(
    "UPDATE usuarios SET password_hash = ?, intentos_fallidos = 0, estado = 'ACTIVO', token_version = token_version + 1 WHERE id = ?",
    [passwordHash, user.id]
  );
  await pool.query('UPDATE tokens_sesion SET usado = 1 WHERE id = ?', [tokens[0].id]);

  await logAudit({
    usuarioId: user.id,
    accion: 'RESTABLECER_PASSWORD_TOKEN',
    entidad: 'usuarios',
    entidadId: user.id,
    detalle: { email: user.email },
    ipOrigen
  });
}

async function logout(usuarioId, ipOrigen) {
  await pool.query('UPDATE usuarios SET token_version = token_version + 1 WHERE id = ?', [usuarioId]);
  await logAudit({
    usuarioId,
    accion: 'LOGOUT',
    entidad: 'usuarios',
    entidadId: usuarioId,
    ipOrigen
  });
}

module.exports = {
  generateCaptcha,
  register,
  login,
  getProfile,
  updateProfile,
  requestPasswordReset,
  resetPasswordWithCode,
  logout
};
