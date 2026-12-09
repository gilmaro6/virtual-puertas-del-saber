const { v4: uuidv4 } = require('uuid');
const { pool } = require('../config/database');
const AppError = require('../utils/appError');

function resolveChosenFormat(bookFormat, requestedFormat, stockFisico = 0, tipoOperacion = 'COMPRA') {
  const catalogFmt = String(bookFormat || 'DIGITAL').trim().toUpperCase();
  const reqFmt = requestedFormat ? String(requestedFormat).trim().toUpperCase() : null;

  if (reqFmt && !['FISICO', 'DIGITAL'].includes(reqFmt)) {
    throw new AppError('Formato elegido invalido. Selecciona FISICO o DIGITAL.', 400);
  }

  if (catalogFmt === 'FISICO') {
    if (reqFmt === 'DIGITAL') {
      throw new AppError('Este libro solo esta disponible en formato FISICO', 400);
    }
    return 'FISICO';
  }

  if (catalogFmt === 'DIGITAL') {
    if (reqFmt === 'FISICO') {
      throw new AppError('Este libro solo esta disponible en formato DIGITAL', 400);
    }
    return 'DIGITAL';
  }

  if (catalogFmt === 'AMBOS') {
    if (reqFmt) return reqFmt;
    if (tipoOperacion === 'ALQUILER') return 'DIGITAL';
    return Number(stockFisico) > 0 ? 'FISICO' : 'DIGITAL';
  }

  return reqFmt || (Number(stockFisico) > 0 ? 'FISICO' : 'DIGITAL');
}

function resolveRentalDays(requestedDays, maxAllowedDays = 30) {
  const maxDays = Math.max(Number(maxAllowedDays) || 30, 1);
  if (requestedDays === null || requestedDays === undefined || requestedDays === '') {
    return Math.min(7, maxDays);
  }
  const parsed = Number(requestedDays);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > maxDays) {
    throw new AppError(`Debes elegir entre 1 y ${maxDays} dias de alquiler para este libro`, 400);
  }
  return parsed;
}

function calculateRentalTotal(dailyRate, days) {
  const rate = Math.max(Number(dailyRate) || 0, 0);
  const numDays = Math.max(Number(days) || 1, 1);
  return Math.round(rate * numDays * 100) / 100;
}

async function getCart(usuarioId) {
  const [rows] = await pool.query(
    `SELECT ci.id, ci.libro_id, ci.tipo_operacion, ci.formato_elegido, ci.dias_alquiler_elegidos, ci.cantidad, ci.agregado_en,
            l.titulo, f.codigo AS formato, f.requiere_stock,
            l.precio_venta, l.precio_alquiler, l.dias_alquiler AS max_dias_alquiler,
            l.stock_fisico, l.portada_url, l.estado
     FROM carrito_items ci
     INNER JOIN libros l ON ci.libro_id = l.id
     INNER JOIN formatos f ON l.formato_id = f.id
     WHERE ci.usuario_id = ?
     ORDER BY ci.agregado_en DESC`,
    [usuarioId]
  );

  let total = 0;
  const items = rows.map((row) => {
    const isRental = row.tipo_operacion === 'ALQUILER';
    const maxDays = Math.max(Number(row.max_dias_alquiler) || 30, 1);
    const chosenDays = isRental ? Math.min(Math.max(Number(row.dias_alquiler_elegidos) || Math.min(7, maxDays), 1), maxDays) : null;
    const dailyRate = isRental ? Number(row.precio_alquiler) : null;
    const unitPrice = isRental ? calculateRentalTotal(dailyRate, chosenDays) : Number(row.precio_venta);
    const subtotal = unitPrice * row.cantidad;
    const chosenFormat = row.formato_elegido || (row.formato === 'FISICO' ? 'FISICO' : 'DIGITAL');
    total += subtotal;
    return {
      ...row,
      formato_elegido: chosenFormat,
      dias_alquiler_elegidos: chosenDays,
      tarifa_alquiler_dia: dailyRate,
      max_dias_alquiler: maxDays,
      requiere_envio: chosenFormat === 'FISICO',
      precio_unitario: unitPrice,
      subtotal
    };
  });

  return { items, total };
}

async function addItem(usuarioId, { libro_id, tipo_operacion = 'COMPRA', formato_elegido = null, dias_alquiler = null, cantidad = 1 }) {
  if (!libro_id) {
    throw new AppError('El identificador del libro es obligatorio', 400);
  }

  const rawQty = Number(cantidad);
  if (!Number.isInteger(rawQty) || rawQty < 1 || rawQty > 50) {
    throw new AppError('La cantidad debe ser un numero entero entre 1 y 50', 400);
  }
  const qty = rawQty;
  if (!['COMPRA', 'ALQUILER'].includes(tipo_operacion)) {
    throw new AppError('Tipo de operacion invalido', 400);
  }

  const [books] = await pool.query(
    `SELECT l.id, l.titulo, f.codigo AS formato, f.requiere_stock, l.stock_fisico, l.dias_alquiler, l.estado, l.estado_aprobacion, l.modalidad_oferta
     FROM libros l
     INNER JOIN formatos f ON l.formato_id = f.id
     WHERE l.id = ?`,
    [libro_id]
  );

  if (books.length === 0) {
    throw new AppError('Libro no encontrado', 404);
  }

  const book = books[0];
  if (book.estado_aprobacion !== 'APROBADO') {
    throw new AppError('Este libro aun no se encuentra aprobado para comercializacion', 400);
  }
  if (book.estado === 'DESCONTINUADO') {
    throw new AppError('Este libro no se encuentra disponible', 400);
  }

  if (book.modalidad_oferta === 'COMPARTIDO') {
    throw new AppError('Este libro es de lectura compartida gratuita; abrelo directamente en el Visor Seguro', 400);
  }
  if (tipo_operacion === 'COMPRA' && book.modalidad_oferta === 'ALQUILER') {
    throw new AppError('Este libro se ofrece unicamente en modalidad de alquiler', 400);
  }
  if (tipo_operacion === 'ALQUILER' && book.modalidad_oferta === 'VENTA') {
    throw new AppError('Este libro se ofrece unicamente para compra', 400);
  }

  const chosenFormat = resolveChosenFormat(book.formato, formato_elegido, book.stock_fisico, tipo_operacion);
  const chosenDays = tipo_operacion === 'ALQUILER' ? resolveRentalDays(dias_alquiler, book.dias_alquiler) : null;
  const needsStock = chosenFormat === 'FISICO';

  const [existing] = await pool.query(
    'SELECT id, cantidad FROM carrito_items WHERE usuario_id = ? AND libro_id = ? AND tipo_operacion = ? AND formato_elegido = ?',
    [usuarioId, libro_id, tipo_operacion, chosenFormat]
  );

  const isDigitalUnique = chosenFormat === 'DIGITAL';
  const totalQty = existing.length > 0
    ? (isDigitalUnique ? 1 : existing[0].cantidad + qty)
    : (isDigitalUnique ? 1 : qty);

  if (needsStock && totalQty > book.stock_fisico) {
    throw new AppError(`Stock fisico insuficiente para ${book.titulo}. Disponible: ${book.stock_fisico}`, 400);
  }

  if (existing.length > 0) {
    await pool.query(
      'UPDATE carrito_items SET cantidad = ?, dias_alquiler_elegidos = ? WHERE id = ?',
      [totalQty, chosenDays, existing[0].id]
    );
  } else {
    await pool.query(
      'INSERT INTO carrito_items (id, usuario_id, libro_id, tipo_operacion, formato_elegido, dias_alquiler_elegidos, cantidad) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [uuidv4(), usuarioId, libro_id, tipo_operacion, chosenFormat, chosenDays, totalQty]
    );
  }

  return getCart(usuarioId);
}

async function updateItem(usuarioId, itemId, { cantidad, dias_alquiler = undefined }) {
  const [rows] = await pool.query(
    `SELECT ci.id, ci.libro_id, ci.tipo_operacion, ci.formato_elegido, ci.cantidad, ci.dias_alquiler_elegidos,
            f.requiere_stock, l.stock_fisico, l.dias_alquiler AS max_dias_alquiler, l.titulo
     FROM carrito_items ci
     INNER JOIN libros l ON ci.libro_id = l.id
     INNER JOIN formatos f ON l.formato_id = f.id
     WHERE ci.id = ? AND ci.usuario_id = ?`,
    [itemId, usuarioId]
  );

  if (rows.length === 0) {
    throw new AppError('Item no encontrado en el carrito', 404);
  }

  const item = rows[0];
  let qty = item.cantidad;
  if (cantidad !== undefined && cantidad !== null) {
    qty = Number(cantidad);
    if (!Number.isInteger(qty) || qty < 1 || qty > 50) {
      throw new AppError('La cantidad debe ser un numero entero entre 1 y 50', 400);
    }
    if (item.formato_elegido === 'DIGITAL') {
      qty = 1;
    }
  }

  let nextDays = item.dias_alquiler_elegidos;
  if (item.tipo_operacion === 'ALQUILER' && dias_alquiler !== undefined && dias_alquiler !== null) {
    nextDays = resolveRentalDays(dias_alquiler, item.max_dias_alquiler);
  }

  if (item.formato_elegido === 'FISICO' && qty > item.stock_fisico) {
    throw new AppError(`Stock fisico insuficiente para ${item.titulo}. Disponible: ${item.stock_fisico}`, 400);
  }

  await pool.query(
    'UPDATE carrito_items SET cantidad = ?, dias_alquiler_elegidos = ? WHERE id = ?',
    [qty, nextDays, itemId]
  );
  return getCart(usuarioId);
}

async function removeItem(usuarioId, itemId) {
  const [result] = await pool.query(
    'DELETE FROM carrito_items WHERE id = ? AND usuario_id = ?',
    [itemId, usuarioId]
  );

  if (result.affectedRows === 0) {
    throw new AppError('Item no encontrado en el carrito', 404);
  }

  return getCart(usuarioId);
}

async function clearCart(usuarioId) {
  await pool.query('DELETE FROM carrito_items WHERE usuario_id = ?', [usuarioId]);
  return { items: [], total: 0 };
}

module.exports = {
  resolveChosenFormat,
  resolveRentalDays,
  calculateRentalTotal,
  getCart,
  addItem,
  updateItem,
  removeItem,
  clearCart
};
