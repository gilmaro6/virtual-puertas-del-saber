const AppError = require('../utils/appError');

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function validateRegister(req, res, next) {
  const { nombre, apellido, email, password } = req.body || {};
  if (!nombre || !String(nombre).trim() || !apellido || !String(apellido).trim()) {
    return next(new AppError('Nombre y apellido son obligatorios', 400));
  }
  if (!email || !EMAIL_REGEX.test(String(email).trim())) {
    return next(new AppError('Ingresa un correo electronico valido', 400));
  }
  if (!password || String(password).length < 6) {
    return next(new AppError('La contrasena debe tener al menos 6 caracteres', 400));
  }
  return next();
}

function validateLogin(req, res, next) {
  const { email, password } = req.body || {};
  if (!email || !EMAIL_REGEX.test(String(email).trim())) {
    return next(new AppError('Ingresa un correo electronico valido', 400));
  }
  if (!password) {
    return next(new AppError('La contrasena es obligatoria', 400));
  }
  return next();
}

function validateForgotPassword(req, res, next) {
  const { email } = req.body || {};
  if (!email || !EMAIL_REGEX.test(String(email).trim())) {
    return next(new AppError('Ingresa un correo electronico valido', 400));
  }
  return next();
}

function validateResetPassword(req, res, next) {
  const { email, codigo, nuevaContrasena } = req.body || {};
  if (!email || !EMAIL_REGEX.test(String(email).trim())) {
    return next(new AppError('Ingresa un correo electronico valido', 400));
  }
  if (!codigo || !/^\d{6}$/.test(String(codigo).trim())) {
    return next(new AppError('El codigo de recuperacion debe tener 6 digitos numericos', 400));
  }
  if (!nuevaContrasena || String(nuevaContrasena).length < 6) {
    return next(new AppError('La nueva contrasena debe tener al menos 6 caracteres', 400));
  }
  return next();
}

function validateBookPayload(req, res, next) {
  const { titulo, precio_venta, precio_alquiler, stock_fisico, dias_alquiler, modalidad_oferta, proveedor_id } = req.body || {};
  if (req.method === 'POST' && (!titulo || !String(titulo).trim())) {
    return next(new AppError('El titulo del libro es obligatorio', 400));
  }
  if (proveedor_id !== undefined && proveedor_id !== null && proveedor_id !== '' && (Number.isNaN(Number(proveedor_id)) || Number(proveedor_id) < 1)) {
    return next(new AppError('El proveedor seleccionado es invalido', 400));
  }
  if (modalidad_oferta !== undefined && !['VENTA', 'ALQUILER', 'VENTA_ALQUILER', 'COMPARTIDO'].includes(modalidad_oferta)) {
    return next(new AppError('Modalidad de oferta invalida', 400));
  }
  if (precio_venta !== undefined && (Number.isNaN(Number(precio_venta)) || Number(precio_venta) < 0)) {
    return next(new AppError('El precio de venta debe ser un numero mayor o igual a 0', 400));
  }
  if (precio_alquiler !== undefined && (Number.isNaN(Number(precio_alquiler)) || Number(precio_alquiler) < 0)) {
    return next(new AppError('El precio de alquiler debe ser un numero mayor o igual a 0', 400));
  }
  if (stock_fisico !== undefined && (Number.isNaN(Number(stock_fisico)) || Number(stock_fisico) < 0)) {
    return next(new AppError('El stock fisico no puede ser negativo', 400));
  }
  if (dias_alquiler !== undefined && (Number.isNaN(Number(dias_alquiler)) || Number(dias_alquiler) < 1 || Number(dias_alquiler) > 365)) {
    return next(new AppError('Los dias de alquiler deben estar entre 1 y 365', 400));
  }
  return next();
}

function validateOrderPayload(req, res, next) {
  const body = req.body || {};
  const { metodo_pago = 'MERCADOPAGO' } = body;
  const allowed = ['MERCADOPAGO'];
  if (!allowed.includes(metodo_pago)) {
    return next(new AppError('Metodo de pago no soportado. El unico canal oficial habilitado es Mercado Pago.', 400));
  }
  const forbiddenCalculatedFields = [
    'subtotal',
    'descuento',
    'impuestos',
    'total',
    'precio_unitario',
    'porcentaje_proveedor',
    'monto_proveedor',
    'comision_libreria',
    'formato_elegido',
    'dias_alquiler_elegidos'
  ];
  const tamperedField = forbiddenCalculatedFields.find((field) => body[field] !== undefined);
  if (tamperedField) {
    return next(
      new AppError(
        `No se permite enviar el campo calculado "${tamperedField}" desde el cliente`,
        400
      )
    );
  }
  return next();
}

function validateCouponPayload(req, res, next) {
  const isUpdate = req.method === 'PUT' || req.method === 'PATCH';
  const {
    codigo,
    tipo,
    valor,
    monto_minimo,
    usos_maximos,
    usos_por_usuario,
    fecha_expiracion
  } = req.body || {};

  if (!isUpdate || codigo !== undefined) {
    if (!codigo || !/^[A-Za-z0-9_-]{3,40}$/.test(String(codigo).trim())) {
      return next(new AppError('El codigo del cupon debe tener entre 3 y 40 caracteres alfanumericos', 400));
    }
  }

  const effectiveType = tipo !== undefined ? tipo : (isUpdate ? undefined : 'PORCENTAJE');
  if (effectiveType !== undefined && !['PORCENTAJE', 'MONTO_FIJO'].includes(effectiveType)) {
    return next(new AppError('El tipo de cupon debe ser PORCENTAJE o MONTO_FIJO', 400));
  }

  if (!isUpdate || valor !== undefined) {
    const numVal = Number(valor);
    if (Number.isNaN(numVal) || numVal <= 0) {
      return next(new AppError('El valor del cupon debe ser mayor a 0', 400));
    }
    if ((effectiveType || 'PORCENTAJE') === 'PORCENTAJE' && numVal > 100) {
      return next(new AppError('Un cupon porcentual no puede superar el 100%', 400));
    }
  }

  if (monto_minimo !== undefined && monto_minimo !== null && monto_minimo !== '') {
    const minNum = Number(monto_minimo);
    if (Number.isNaN(minNum) || minNum < 0) {
      return next(new AppError('El monto minimo del cupon no puede ser negativo', 400));
    }
  }

  if (usos_maximos !== undefined && usos_maximos !== null && usos_maximos !== '') {
    const maxNum = Number(usos_maximos);
    if (!Number.isInteger(maxNum) || maxNum < 1) {
      return next(new AppError('Los usos maximos deben ser un numero entero mayor o igual a 1', 400));
    }
  }

  if (usos_por_usuario !== undefined && usos_por_usuario !== null && usos_por_usuario !== '') {
    const perUserNum = Number(usos_por_usuario);
    if (!Number.isInteger(perUserNum) || perUserNum < 1) {
      return next(new AppError('Los usos por usuario deben ser un numero entero mayor o igual a 1', 400));
    }
  }

  if (fecha_expiracion !== undefined && fecha_expiracion !== null && fecha_expiracion !== '') {
    const parsedDate = new Date(fecha_expiracion);
    if (Number.isNaN(parsedDate.getTime())) {
      return next(new AppError('La fecha de expiracion del cupon no es valida', 400));
    }
  }

  return next();
}

module.exports = {
  validateRegister,
  validateLogin,
  validateForgotPassword,
  validateResetPassword,
  validateBookPayload,
  validateOrderPayload,
  validateCouponPayload
};
