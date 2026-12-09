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
const CAPTCHA_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CAPTCHA_LENGTH = 6;
const CAPTCHA_TTL_MS = 5 * 60 * 1000;
const usedCaptchaNonces = new Map();

function pruneUsedCaptchaNonces() {
  const now = Date.now();
  for (const [jti, expiresAt] of usedCaptchaNonces.entries()) {
    if (expiresAt <= now) {
      usedCaptchaNonces.delete(jti);
    }
  }
}

function hashCaptchaAnswer(answer, salt) {
  return crypto
    .createHash('sha256')
    .update(`${String(salt)}:${String(answer || '').trim().toUpperCase()}`)
    .digest('hex');
}

function getRecaptchaConfig() {
  const siteKey = String(process.env.RECAPTCHA_SITE_KEY || '').trim();
  const secretKey = String(process.env.RECAPTCHA_SECRET_KEY || '').trim();
  return {
    enabled: Boolean(siteKey && secretKey),
    siteKey,
    secretKey
  };
}

function buildCaptchaSvg(code) {
  const width = 200;
  const height = 56;
  const palette = ['#142D4E', '#1E4E79', '#8B2635', '#1F5C45', '#4A2C6B', '#7C4A03'];
  const bgA = '#F4F7FB';
  const bgB = '#E8EFF8';

  const noiseLines = [];
  for (let i = 0; i < 6; i += 1) {
    const x1 = crypto.randomInt(0, 45);
    const y1 = crypto.randomInt(4, height - 4);
    const cx = crypto.randomInt(55, width - 55);
    const cy = crypto.randomInt(4, height - 4);
    const x2 = crypto.randomInt(width - 45, width);
    const y2 = crypto.randomInt(4, height - 4);
    const color = palette[crypto.randomInt(0, palette.length)];
    const opacity = (0.25 + crypto.randomInt(0, 25) / 100).toFixed(2);
    noiseLines.push(
      `<path d="M ${x1} ${y1} Q ${cx} ${cy} ${x2} ${y2}" fill="none" stroke="${color}" stroke-width="${1 + crypto.randomInt(0, 2)}" stroke-opacity="${opacity}"/>`
    );
  }

  const noiseDots = [];
  for (let i = 0; i < 28; i += 1) {
    const cx = crypto.randomInt(4, width - 4);
    const cy = crypto.randomInt(4, height - 4);
    const r = (0.8 + crypto.randomInt(0, 14) / 10).toFixed(1);
    const color = palette[crypto.randomInt(0, palette.length)];
    noiseDots.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${color}" fill-opacity="0.32"/>`);
  }

  const charsSvg = [];
  const stepX = Math.floor((width - 28) / code.length);
  for (let i = 0; i < code.length; i += 1) {
    const ch = code[i];
    const x = 18 + i * stepX + crypto.randomInt(-2, 4);
    const y = 36 + crypto.randomInt(-5, 6);
    const rot = crypto.randomInt(-20, 21);
    const fontSize = crypto.randomInt(25, 31);
    const color = palette[crypto.randomInt(0, palette.length)];
    const family = i % 2 === 0 ? 'Georgia, serif' : 'Verdana, sans-serif';
    charsSvg.push(
      `<text x="${x}" y="${y}" fill="${color}" font-family="${family}" font-size="${fontSize}" font-weight="700" transform="rotate(${rot} ${x} ${y})" style="user-select:none;">${ch}</text>`
    );
  }

  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${bgA}"/><stop offset="100%" stop-color="${bgB}"/></linearGradient></defs>`,
    `<rect width="100%" height="100%" rx="6" fill="url(#g)"/>`,
    ...noiseDots,
    ...noiseLines.slice(0, 3),
    ...charsSvg,
    ...noiseLines.slice(3),
    '</svg>'
  ].join('');

  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
}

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
  const recaptcha = getRecaptchaConfig();
  if (recaptcha.enabled) {
    return {
      provider: 'recaptcha_v2',
      siteKey: recaptcha.siteKey
    };
  }

  let code = '';
  for (let i = 0; i < CAPTCHA_LENGTH; i += 1) {
    code += CAPTCHA_ALPHABET[crypto.randomInt(0, CAPTCHA_ALPHABET.length)];
  }

  const jti = uuidv4();
  const salt = crypto.randomBytes(12).toString('hex');
  const answerHash = hashCaptchaAnswer(code, salt);

  const captchaToken = jwt.sign(
    { type: 'captcha_svg', jti, salt, answerHash },
    getJwtSecret(),
    { expiresIn: '5m' }
  );

  return {
    provider: 'svg',
    captchaToken,
    imageDataUrl: buildCaptchaSvg(code),
    length: CAPTCHA_LENGTH
  };
}

async function verifyRecaptchaToken(recaptchaToken, ipOrigen, fetchImpl = fetch) {
  const recaptcha = getRecaptchaConfig();
  if (!recaptchaToken || !String(recaptchaToken).trim()) {
    throw new AppError('Debes completar la verificacion reCAPTCHA ("No soy un robot")', 400);
  }
  const params = new URLSearchParams();
  params.set('secret', recaptcha.secretKey);
  params.set('response', String(recaptchaToken).trim());
  if (ipOrigen) params.set('remoteip', String(ipOrigen));

  let data;
  try {
    const resp = await fetchImpl('https://www.google.com/recaptcha/api/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString()
    });
    data = await resp.json();
  } catch {
    throw new AppError('No se pudo validar reCAPTCHA en este momento. Intenta nuevamente.', 503);
  }

  if (!data?.success) {
    throw new AppError('Verificacion reCAPTCHA invalida o expirada. Intenta nuevamente.', 400);
  }
}

async function verifyCaptcha(captchaToken, captchaAnswer, recaptchaToken = null, ipOrigen = null, fetchImpl = fetch) {
  const recaptcha = getRecaptchaConfig();
  if (recaptcha.enabled) {
    await verifyRecaptchaToken(recaptchaToken || captchaAnswer, ipOrigen, fetchImpl);
    return;
  }

  if (!captchaToken || captchaAnswer === undefined || captchaAnswer === null || String(captchaAnswer).trim() === '') {
    throw new AppError('Debes ingresar el codigo de la imagen de seguridad', 400);
  }

  let decoded;
  try {
    decoded = jwt.verify(captchaToken, getJwtSecret());
  } catch {
    throw new AppError('El codigo de seguridad expiro. Genera una nueva imagen.', 400);
  }

  if (decoded.type !== 'captcha_svg' || !decoded.jti || !decoded.salt || !decoded.answerHash) {
    throw new AppError('Token de verificacion de seguridad invalido. Recarga la imagen.', 400);
  }

  pruneUsedCaptchaNonces();
  if (usedCaptchaNonces.has(decoded.jti)) {
    throw new AppError('Este codigo de seguridad ya fue utilizado. Genera uno nuevo.', 400);
  }
  // Marcar como consumido inmediatamente (un solo uso, evita reintentos por fuerza bruta sobre el mismo reto)
  const expMs = decoded.exp ? decoded.exp * 1000 : Date.now() + CAPTCHA_TTL_MS;
  usedCaptchaNonces.set(decoded.jti, expMs);

  const candidateHash = hashCaptchaAnswer(captchaAnswer, decoded.salt);
  const expectedBuf = Buffer.from(decoded.answerHash, 'hex');
  const candidateBuf = Buffer.from(candidateHash, 'hex');
  if (expectedBuf.length !== candidateBuf.length || !crypto.timingSafeEqual(expectedBuf, candidateBuf)) {
    throw new AppError('Codigo de verificacion incorrecto. Se genero un nuevo reto.', 400);
  }
}

async function register({ nombre, apellido, email, password, telefono = null, documentoIdentidad = null, captchaToken, captchaAnswer, recaptchaToken = null }, ipOrigen) {
  await verifyCaptcha(captchaToken, captchaAnswer, recaptchaToken, ipOrigen);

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

async function login({ email, password, captchaToken, captchaAnswer, recaptchaToken = null }, ipOrigen) {
  await verifyCaptcha(captchaToken, captchaAnswer, recaptchaToken, ipOrigen);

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

async function requestPasswordReset({ email, captchaToken, captchaAnswer, recaptchaToken = null }, ipOrigen) {
  await verifyCaptcha(captchaToken, captchaAnswer, recaptchaToken, ipOrigen);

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
  verifyCaptcha,
  hashCaptchaAnswer,
  register,
  login,
  getProfile,
  updateProfile,
  requestPasswordReset,
  resetPasswordWithCode,
  logout
};
