const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const { pool } = require('../config/database');
const AppError = require('../utils/appError');
const { logAudit } = require('./auditService');

function sanitizePrivateDocRef(value) {
  if (!value) return null;
  const trimmed = String(value).trim();
  if (!/^private:\/\/documents\/[0-9a-f-]{36}\.(pdf|docx)$/i.test(trimmed)) {
    throw new AppError('Referencia de documento protegido invalida. Carga el archivo desde el boton seguro.', 400);
  }
  return trimmed;
}

function validateBookPricingForModality(modalidad, precioVenta, precioAlquiler) {
  const venta = modalidad === 'COMPARTIDO' ? 0 : Number(precioVenta) || 0;
  const alquiler = modalidad === 'COMPARTIDO' ? 0 : Number(precioAlquiler) || 0;

  if (Number.isNaN(venta) || venta < 0 || Number.isNaN(alquiler) || alquiler < 0) {
    throw new AppError('Los precios de venta y alquiler no pueden ser negativos', 400);
  }
  if ((modalidad === 'VENTA' || modalidad === 'VENTA_ALQUILER') && venta <= 0) {
    throw new AppError('Ingresa un precio de venta mayor a 0', 400);
  }
  if ((modalidad === 'ALQUILER' || modalidad === 'VENTA_ALQUILER') && alquiler <= 0) {
    throw new AppError('Ingresa un precio de alquiler mayor a 0', 400);
  }
  return { finalVenta: venta, finalAlquiler: alquiler };
}

function buildSlug(text) {
  return text
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}

async function ensureNoBooksLinked(column, id, entityLabel) {
  const [rows] = await pool.query(
    `SELECT COUNT(*) AS total FROM libros WHERE ${column} = ?`,
    [id]
  );
  const total = rows[0].total;
  if (total > 0) {
    throw new AppError(
      `No se puede modificar ni eliminar ${entityLabel} porque tiene ${total} libro(s) asociado(s)`,
      409
    );
  }
}

async function listBooks({ q, categoria, formato, estado, sort = 'recent', page = 1, limit = 12 }) {
  const conditions = ["estado_aprobacion = 'APROBADO'"];
  const params = [];

  if (q) {
    conditions.push('(titulo LIKE ? OR autor_nombre LIKE ? OR isbn LIKE ?)');
    const term = `%${q.trim()}%`;
    params.push(term, term, term);
  }

  if (categoria) {
    conditions.push('(CAST(categoria_id AS CHAR) = ? OR categoria_slug = ?)');
    params.push(String(categoria), String(categoria));
  }

  if (formato) {
    conditions.push('(CAST(formato_id AS CHAR) = ? OR formato = ?)');
    params.push(String(formato), String(formato));
  }

  if (estado) {
    conditions.push('estado = ?');
    params.push(estado);
  } else {
    conditions.push("estado != 'DESCONTINUADO'");
  }

  const sortMap = {
    recent: 'creado_en DESC',
    price_asc: 'precio_venta ASC',
    price_desc: 'precio_venta DESC',
    rating: 'calificacion_promedio DESC, total_resenas DESC',
    title: 'titulo ASC'
  };
  const orderBy = sortMap[sort] || sortMap.recent;

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const safeLimit = Math.min(Math.max(Number(limit) || 12, 1), 50);
  const safePage = Math.max(Number(page) || 1, 1);
  const offset = (safePage - 1) * safeLimit;

  const [countRows] = await pool.query(
    `SELECT COUNT(*) AS total FROM vw_catalogo_libros ${whereClause}`,
    params
  );

  const [rows] = await pool.query(
    `SELECT * FROM vw_catalogo_libros ${whereClause}
     ORDER BY ${orderBy}
     LIMIT ? OFFSET ?`,
    [...params, safeLimit, offset]
  );

  return {
    items: rows,
    pagination: {
      total: countRows[0].total,
      page: safePage,
      limit: safeLimit,
      totalPages: Math.ceil(countRows[0].total / safeLimit)
    }
  };
}

async function getBookById(id, user = null) {
  const [rows] = await pool.query('SELECT * FROM vw_catalogo_libros WHERE id = ?', [id]);
  if (rows.length === 0) {
    throw new AppError('Libro no encontrado', 404);
  }

  const book = rows[0];
  if (book.estado_aprobacion !== 'APROBADO' || book.estado === 'DESCONTINUADO') {
    const userPerms = (user && user.permisos) || [];
    const isOwner = Boolean(user && book.publicado_por && book.publicado_por === user.id);
    const canInspectHidden = userPerms.some((p) =>
      ['CATALOGO_APROBAR', 'CATALOGO_EDITAR', 'CATALOGO_ELIMINAR', 'INVENTARIO_VER'].includes(p)
    );
    if (!isOwner && !canInspectHidden) {
      throw new AppError('Libro no encontrado', 404);
    }
  }

  const [reviews] = await pool.query(
    `SELECT r.id, r.calificacion, r.comentario, r.creado_en,
            u.nombre, u.apellido
     FROM resenas r
     INNER JOIN usuarios u ON r.usuario_id = u.id
     WHERE r.libro_id = ?
     ORDER BY r.creado_en DESC`,
    [id]
  );

  return {
    ...book,
    resenas: reviews
  };
}

async function getBookForEditor(id) {
  const [rows] = await pool.query('SELECT * FROM libros WHERE id = ?', [id]);
  if (rows.length === 0) {
    throw new AppError('Libro no encontrado', 404);
  }
  return rows[0];
}

async function getCatalogMetadata() {
  const [categorias] = await pool.query(
    `SELECT c.id, c.nombre, c.slug, c.descripcion, COUNT(l.id) AS libros_asociados
     FROM categorias c
     LEFT JOIN libros l ON l.categoria_id = c.id
     WHERE c.activo = 1
     GROUP BY c.id, c.nombre, c.slug, c.descripcion
     ORDER BY c.nombre ASC`
  );
  const [autores] = await pool.query(
    `SELECT a.id, a.nombre, a.nacionalidad, COUNT(l.id) AS libros_asociados
     FROM autores a
     LEFT JOIN libros l ON l.autor_id = a.id
     GROUP BY a.id, a.nombre, a.nacionalidad
     ORDER BY a.nombre ASC`
  );
  const [editoriales] = await pool.query(
    `SELECT e.id, e.nombre, e.pais, COUNT(l.id) AS libros_asociados
     FROM editoriales e
     LEFT JOIN libros l ON l.editorial_id = e.id
     GROUP BY e.id, e.nombre, e.pais
     ORDER BY e.nombre ASC`
  );
  const [formatos] = await pool.query(
    `SELECT f.id, f.codigo, f.nombre, f.descripcion, f.requiere_stock, COUNT(l.id) AS libros_asociados
     FROM formatos f
     LEFT JOIN libros l ON l.formato_id = f.id
     WHERE f.activo = 1
     GROUP BY f.id, f.codigo, f.nombre, f.descripcion, f.requiere_stock
     ORDER BY f.nombre ASC`
  );

  return { categorias, autores, editoriales, formatos };
}

async function createBook(data, usuarioId, ipOrigen) {
  const {
    titulo,
    isbn = null,
    sinopsis = null,
    anio_publicacion = null,
    idioma = 'Espanol',
    paginas = null,
    formato_id,
    precio_venta = 0,
    precio_alquiler = 0,
    stock_fisico = 0,
    stock_minimo = 3,
    portada_url = null,
    archivo_digital_url = null,
    contenido_digital = null,
    dias_alquiler = 15,
    categoria_id = null,
    autor_id = null,
    editorial_id = null,
    publicado_por = null,
    modalidad_oferta = 'VENTA_ALQUILER',
    proveedor_id = null,
    ingresado_por = null,
    aprobado_por = null,
    estado_aprobacion = 'APROBADO',
    observacion_revision = null,
    documento_ingreso = null
  } = data;

  const validModalities = ['VENTA', 'ALQUILER', 'VENTA_ALQUILER', 'COMPARTIDO'];
  const safeModalidad = validModalities.includes(modalidad_oferta) ? modalidad_oferta : 'VENTA_ALQUILER';

  if (!titulo || !formato_id) {
    throw new AppError('El titulo y el formato del libro son obligatorios', 400);
  }
  if (!proveedor_id) {
    throw new AppError('Debes seleccionar un proveedor para registrar el ingreso del libro', 400);
  }

  const [supRows] = await pool.query('SELECT id, activo FROM proveedores WHERE id = ?', [Number(proveedor_id)]);
  if (supRows.length === 0 || !supRows[0].activo) {
    throw new AppError('El proveedor seleccionado no existe o esta inactivo', 400);
  }

  const validApprovals = ['PENDIENTE_REVISION', 'APROBADO', 'RECHAZADO'];
  const safeApproval = validApprovals.includes(estado_aprobacion) ? estado_aprobacion : 'APROBADO';
  const resolvedIngresadoPor = ingresado_por || usuarioId;
  const resolvedAprobadoPor = safeApproval === 'APROBADO' ? (aprobado_por || usuarioId) : null;
  const resolvedFechaAprobacion = safeApproval === 'APROBADO' ? new Date() : null;
  const cleanDocIngreso = documento_ingreso ? String(documento_ingreso).trim() : null;

  const { finalVenta, finalAlquiler } = validateBookPricingForModality(safeModalidad, precio_venta, precio_alquiler);
  const safeArchivoUrl = sanitizePrivateDocRef(archivo_digital_url);
  if (safeModalidad === 'COMPARTIDO' && !safeArchivoUrl && (!contenido_digital || !String(contenido_digital).trim())) {
    throw new AppError('Para compartir un libro gratis debes cargar un archivo PDF/Word o ingresar el contenido digital protegido', 400);
  }

  const [formats] = await pool.query('SELECT id, requiere_stock FROM formatos WHERE id = ?', [formato_id]);
  if (formats.length === 0) {
    throw new AppError('Formato seleccionado no existe', 400);
  }

  if (isbn) {
    const [existing] = await pool.query('SELECT id FROM libros WHERE isbn = ?', [isbn.trim()]);
    if (existing.length > 0) {
      throw new AppError('Ya existe un libro con ese ISBN', 409);
    }
  }

  const id = uuidv4();
  const stockNum = Math.max(Number(stock_fisico) || 0, 0);
  const estadoInicial = formats[0].requiere_stock && stockNum === 0 ? 'AGOTADO' : 'DISPONIBLE';

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    await connection.query(
      `INSERT INTO libros (
        id, titulo, isbn, sinopsis, anio_publicacion, idioma, paginas, formato_id,
        precio_venta, precio_alquiler, stock_fisico, stock_minimo,
        portada_url, archivo_digital_url, contenido_digital, dias_alquiler,
        categoria_id, autor_id, editorial_id, proveedor_id, ingresado_por,
        aprobado_por, fecha_aprobacion, estado_aprobacion, observacion_revision, documento_ingreso,
        publicado_por, modalidad_oferta, estado
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        titulo.trim(),
        isbn ? isbn.trim() : null,
        sinopsis,
        anio_publicacion,
        idioma,
        paginas,
        Number(formato_id),
        finalVenta,
        finalAlquiler,
        stockNum,
        Number(stock_minimo) || 0,
        portada_url,
        safeArchivoUrl,
        contenido_digital || null,
        Math.max(Number(dias_alquiler) || 15, 1),
        categoria_id ? Number(categoria_id) : null,
        autor_id ? Number(autor_id) : null,
        editorial_id ? Number(editorial_id) : null,
        Number(proveedor_id),
        resolvedIngresadoPor,
        resolvedAprobadoPor,
        resolvedFechaAprobacion,
        safeApproval,
        observacion_revision || null,
        cleanDocIngreso,
        publicado_por || null,
        safeModalidad,
        estadoInicial
      ]
    );

    if (stockNum > 0) {
      await connection.query(
        `INSERT INTO movimientos_inventario (id, libro_id, proveedor_id, usuario_id, tipo_movimiento, cantidad, stock_anterior, stock_nuevo, documento_referencia, motivo)
         VALUES (?, ?, ?, ?, 'ENTRADA', ?, 0, ?, ?, ?)`,
        [
          uuidv4(),
          id,
          Number(proveedor_id),
          usuarioId,
          stockNum,
          stockNum,
          cleanDocIngreso,
          publicado_por ? 'Publicacion de libro por usuario/proveedor autorizado' : 'Registro inicial de libro'
        ]
      );
    }

    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }

  await logAudit({
    usuarioId,
    accion: publicado_por ? 'PUBLICAR_LIBRO_USUARIO' : 'CREAR_LIBRO',
    entidad: 'libros',
    entidadId: id,
    detalle: {
      titulo: titulo.trim(),
      modalidad_oferta: safeModalidad,
      stock_fisico: stockNum,
      proveedor_id: Number(proveedor_id),
      estado_aprobacion: safeApproval,
      documento_ingreso: cleanDocIngreso
    },
    ipOrigen
  });

  return getBookById(id, { id: usuarioId, permisos: ['CATALOGO_APROBAR'] });
}

async function updateBook(id, data, usuarioId, ipOrigen) {
  const [rows] = await pool.query('SELECT * FROM libros WHERE id = ?', [id]);
  if (rows.length === 0) {
    throw new AppError('Libro no encontrado', 404);
  }

  const current = rows[0];
  const nextFormatoId = data.formato_id || current.formato_id;
  const [formats] = await pool.query('SELECT id, requiere_stock FROM formatos WHERE id = ?', [nextFormatoId]);
  if (formats.length === 0) {
    throw new AppError('Formato seleccionado no existe', 400);
  }

  let nextProveedorId = current.proveedor_id;
  if (data.proveedor_id !== undefined) {
    if (!data.proveedor_id) {
      throw new AppError('Debes mantener un proveedor asociado al libro', 400);
    }
    const [supRows] = await pool.query('SELECT id, activo FROM proveedores WHERE id = ?', [Number(data.proveedor_id)]);
    if (supRows.length === 0 || !supRows[0].activo) {
      throw new AppError('El proveedor seleccionado no existe o esta inactivo', 400);
    }
    nextProveedorId = Number(data.proveedor_id);
  }

  const nextDocIngreso = data.documento_ingreso !== undefined
    ? (data.documento_ingreso ? String(data.documento_ingreso).trim() : null)
    : current.documento_ingreso;

  const validApprovals = ['PENDIENTE_REVISION', 'APROBADO', 'RECHAZADO'];
  const nextEstadoAprobacion = data.estado_aprobacion && validApprovals.includes(data.estado_aprobacion)
    ? data.estado_aprobacion
    : current.estado_aprobacion;
  const nextAprobadoPor = data.aprobado_por !== undefined ? data.aprobado_por : current.aprobado_por;
  const nextFechaAprobacion = data.fecha_aprobacion !== undefined ? data.fecha_aprobacion : current.fecha_aprobacion;
  const nextObservacion = data.observacion_revision !== undefined ? data.observacion_revision : current.observacion_revision;

  const validModalities = ['VENTA', 'ALQUILER', 'VENTA_ALQUILER', 'COMPARTIDO'];
  const nextModalidad = data.modalidad_oferta && validModalities.includes(data.modalidad_oferta)
    ? data.modalidad_oferta
    : current.modalidad_oferta;

  const { finalVenta: nextPrecioVenta, finalAlquiler: nextPrecioAlquiler } = validateBookPricingForModality(
    nextModalidad,
    data.precio_venta !== undefined ? data.precio_venta : current.precio_venta,
    data.precio_alquiler !== undefined ? data.precio_alquiler : current.precio_alquiler
  );

  const nextStock = data.stock_fisico !== undefined ? Math.max(Number(data.stock_fisico), 0) : current.stock_fisico;
  let nextEstado = data.estado || current.estado;

  if (!data.estado && formats[0].requiere_stock) {
    nextEstado = nextStock === 0 ? 'AGOTADO' : 'DISPONIBLE';
  }

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    await connection.query(
      `UPDATE libros SET
        titulo = ?, isbn = ?, sinopsis = ?, anio_publicacion = ?, idioma = ?, paginas = ?,
        formato_id = ?, precio_venta = ?, precio_alquiler = ?, stock_fisico = ?, stock_minimo = ?,
        portada_url = ?, archivo_digital_url = ?, contenido_digital = ?, dias_alquiler = ?,
        categoria_id = ?, autor_id = ?, editorial_id = ?, proveedor_id = ?, documento_ingreso = ?,
        estado_aprobacion = ?, aprobado_por = ?, fecha_aprobacion = ?, observacion_revision = ?,
        modalidad_oferta = ?, estado = ?
       WHERE id = ?`,
      [
        data.titulo !== undefined ? data.titulo.trim() : current.titulo,
        data.isbn !== undefined ? (data.isbn ? data.isbn.trim() : null) : current.isbn,
        data.sinopsis !== undefined ? data.sinopsis : current.sinopsis,
        data.anio_publicacion !== undefined ? data.anio_publicacion : current.anio_publicacion,
        data.idioma !== undefined ? data.idioma : current.idioma,
        data.paginas !== undefined ? data.paginas : current.paginas,
        Number(nextFormatoId),
        nextPrecioVenta,
        nextPrecioAlquiler,
        nextStock,
        data.stock_minimo !== undefined ? Number(data.stock_minimo) : current.stock_minimo,
        data.portada_url !== undefined ? data.portada_url : current.portada_url,
        data.archivo_digital_url !== undefined ? sanitizePrivateDocRef(data.archivo_digital_url) : current.archivo_digital_url,
        data.contenido_digital !== undefined ? data.contenido_digital : current.contenido_digital,
        data.dias_alquiler !== undefined ? Math.max(Number(data.dias_alquiler) || 15, 1) : current.dias_alquiler,
        data.categoria_id !== undefined ? (data.categoria_id ? Number(data.categoria_id) : null) : current.categoria_id,
        data.autor_id !== undefined ? (data.autor_id ? Number(data.autor_id) : null) : current.autor_id,
        data.editorial_id !== undefined ? (data.editorial_id ? Number(data.editorial_id) : null) : current.editorial_id,
        nextProveedorId,
        nextDocIngreso,
        nextEstadoAprobacion,
        nextAprobadoPor,
        nextFechaAprobacion,
        nextObservacion,
        nextModalidad,
        nextEstado,
        id
      ]
    );

    if (nextStock !== current.stock_fisico) {
      await connection.query(
        `INSERT INTO movimientos_inventario (id, libro_id, proveedor_id, usuario_id, tipo_movimiento, cantidad, stock_anterior, stock_nuevo, documento_referencia, motivo)
         VALUES (?, ?, ?, ?, 'AJUSTE', ?, ?, ?, ?, ?)`,
        [
          uuidv4(),
          id,
          nextProveedorId,
          usuarioId,
          Math.abs(nextStock - current.stock_fisico),
          current.stock_fisico,
          nextStock,
          nextDocIngreso,
          data.motivo_ajuste || 'Actualizacion manual de inventario'
        ]
      );
    }

    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }

  await logAudit({
    usuarioId,
    accion: 'ACTUALIZAR_LIBRO',
    entidad: 'libros',
    entidadId: id,
    detalle: { stock_anterior: current.stock_fisico, stock_nuevo: nextStock, proveedor_id: nextProveedorId },
    ipOrigen
  });

  return getBookById(id, { id: usuarioId, permisos: ['CATALOGO_APROBAR'] });
}

async function deleteBook(id, usuarioId, ipOrigen) {
  const [rows] = await pool.query('SELECT id, titulo FROM libros WHERE id = ?', [id]);
  if (rows.length === 0) {
    throw new AppError('Libro no encontrado', 404);
  }

  await pool.query("UPDATE libros SET estado = 'DESCONTINUADO' WHERE id = ?", [id]);

  await logAudit({
    usuarioId,
    accion: 'DESCONTINUAR_LIBRO',
    entidad: 'libros',
    entidadId: id,
    detalle: { titulo: rows[0].titulo },
    ipOrigen
  });
}

async function addOrUpdateReview(libroId, usuarioId, { calificacion, comentario = null }) {
  const score = Number(calificacion);
  if (!score || score < 1 || score > 5) {
    throw new AppError('La calificacion debe estar entre 1 y 5', 400);
  }

  const [books] = await pool.query('SELECT id, estado, estado_aprobacion FROM libros WHERE id = ?', [libroId]);
  if (books.length === 0 || books[0].estado === 'DESCONTINUADO' || books[0].estado_aprobacion !== 'APROBADO') {
    throw new AppError('Libro no encontrado o no disponible en catalogo', 404);
  }

  const [existing] = await pool.query(
    'SELECT id FROM resenas WHERE usuario_id = ? AND libro_id = ?',
    [usuarioId, libroId]
  );

  if (existing.length > 0) {
    await pool.query(
      'UPDATE resenas SET calificacion = ?, comentario = ? WHERE id = ?',
      [score, comentario, existing[0].id]
    );
  } else {
    await pool.query(
      'INSERT INTO resenas (id, usuario_id, libro_id, calificacion, comentario) VALUES (?, ?, ?, ?, ?)',
      [uuidv4(), usuarioId, libroId, score, comentario]
    );
  }

  return getBookById(libroId);
}

async function getMyFavorites(usuarioId) {
  const [rows] = await pool.query(
    `SELECT v.*, fav.creado_en AS guardado_en
     FROM favoritos fav
     INNER JOIN vw_catalogo_libros v ON fav.libro_id = v.id
     WHERE fav.usuario_id = ? AND v.estado != 'DESCONTINUADO' AND v.estado_aprobacion = 'APROBADO'
     ORDER BY fav.creado_en DESC`,
    [usuarioId]
  );
  return rows;
}

async function toggleFavorite(libroId, usuarioId) {
  const [books] = await pool.query('SELECT id, estado, estado_aprobacion FROM libros WHERE id = ?', [libroId]);
  if (books.length === 0 || books[0].estado === 'DESCONTINUADO' || books[0].estado_aprobacion !== 'APROBADO') {
    throw new AppError('Libro no encontrado o no disponible en catalogo', 404);
  }

  const [existing] = await pool.query(
    'SELECT usuario_id FROM favoritos WHERE usuario_id = ? AND libro_id = ?',
    [usuarioId, libroId]
  );

  if (existing.length > 0) {
    await pool.query('DELETE FROM favoritos WHERE usuario_id = ? AND libro_id = ?', [usuarioId, libroId]);
    return { isFavorite: false };
  }

  await pool.query('INSERT INTO favoritos (usuario_id, libro_id) VALUES (?, ?)', [usuarioId, libroId]);
  return { isFavorite: true };
}

// --- Parametrizacion: Categorias ---

async function createCategory({ nombre, descripcion = null }, usuarioId = null, ipOrigen = null) {
  if (!nombre || !String(nombre).trim()) throw new AppError('El nombre de la categoria es obligatorio', 400);
  const cleanName = String(nombre).trim();
  const slug = buildSlug(cleanName);
  const [dup] = await pool.query('SELECT id FROM categorias WHERE slug = ? OR LOWER(nombre) = LOWER(?)', [slug, cleanName]);
  if (dup.length > 0) throw new AppError('Ya existe una categoria con ese nombre', 409);

  const [res] = await pool.query(
    'INSERT INTO categorias (nombre, slug, descripcion) VALUES (?, ?, ?)',
    [cleanName, slug, descripcion ? String(descripcion).trim() : null]
  );
  if (usuarioId) {
    await logAudit({ usuarioId, accion: 'CREAR_CATEGORIA', entidad: 'categorias', entidadId: String(res.insertId), detalle: { nombre: cleanName }, ipOrigen });
  }
  return { id: res.insertId, nombre: cleanName, slug, descripcion };
}

async function updateCategory(id, { nombre, descripcion = null }, usuarioId, ipOrigen) {
  const numericId = Number(id);
  const [rows] = await pool.query('SELECT * FROM categorias WHERE id = ?', [numericId]);
  if (rows.length === 0) throw new AppError('Categoria no encontrada', 404);

  await ensureNoBooksLinked('categoria_id', numericId, 'esta categoria');

  if (!nombre) throw new AppError('El nombre de la categoria es obligatorio', 400);
  const slug = buildSlug(nombre);
  await pool.query(
    'UPDATE categorias SET nombre = ?, slug = ?, descripcion = ? WHERE id = ?',
    [nombre.trim(), slug, descripcion, numericId]
  );

  await logAudit({ usuarioId, accion: 'ACTUALIZAR_CATEGORIA', entidad: 'categorias', entidadId: numericId, ipOrigen });
  return { id: numericId, nombre: nombre.trim(), slug, descripcion };
}

async function deleteCategory(id, usuarioId, ipOrigen) {
  const numericId = Number(id);
  const [rows] = await pool.query('SELECT id FROM categorias WHERE id = ?', [numericId]);
  if (rows.length === 0) throw new AppError('Categoria no encontrada', 404);

  await ensureNoBooksLinked('categoria_id', numericId, 'esta categoria');
  await pool.query('DELETE FROM categorias WHERE id = ?', [numericId]);
  await logAudit({ usuarioId, accion: 'ELIMINAR_CATEGORIA', entidad: 'categorias', entidadId: numericId, ipOrigen });
}

// --- Parametrizacion: Autores ---

async function createAuthor({ nombre, nacionalidad = null, biografia = null }, usuarioId = null, ipOrigen = null) {
  if (!nombre || !String(nombre).trim()) throw new AppError('El nombre del autor es obligatorio', 400);
  const cleanName = String(nombre).trim();
  const [dup] = await pool.query('SELECT id FROM autores WHERE LOWER(nombre) = LOWER(?)', [cleanName]);
  if (dup.length > 0) throw new AppError('Ya existe un autor registrado con ese nombre', 409);

  const [res] = await pool.query(
    'INSERT INTO autores (nombre, nacionalidad, biografia) VALUES (?, ?, ?)',
    [cleanName, nacionalidad ? String(nacionalidad).trim() : null, biografia]
  );
  if (usuarioId) {
    await logAudit({ usuarioId, accion: 'CREAR_AUTOR', entidad: 'autores', entidadId: String(res.insertId), detalle: { nombre: cleanName }, ipOrigen });
  }
  return { id: res.insertId, nombre: cleanName, nacionalidad, biografia };
}

async function updateAuthor(id, { nombre, nacionalidad = null, biografia = null }, usuarioId, ipOrigen) {
  const numericId = Number(id);
  const [rows] = await pool.query('SELECT * FROM autores WHERE id = ?', [numericId]);
  if (rows.length === 0) throw new AppError('Autor no encontrado', 404);

  await ensureNoBooksLinked('autor_id', numericId, 'este autor');

  if (!nombre) throw new AppError('El nombre del autor es obligatorio', 400);
  await pool.query(
    'UPDATE autores SET nombre = ?, nacionalidad = ?, biografia = ? WHERE id = ?',
    [nombre.trim(), nacionalidad, biografia, numericId]
  );

  await logAudit({ usuarioId, accion: 'ACTUALIZAR_AUTOR', entidad: 'autores', entidadId: numericId, ipOrigen });
  return { id: numericId, nombre: nombre.trim(), nacionalidad, biografia };
}

async function deleteAuthor(id, usuarioId, ipOrigen) {
  const numericId = Number(id);
  const [rows] = await pool.query('SELECT id FROM autores WHERE id = ?', [numericId]);
  if (rows.length === 0) throw new AppError('Autor no encontrado', 404);

  await ensureNoBooksLinked('autor_id', numericId, 'este autor');
  await pool.query('DELETE FROM autores WHERE id = ?', [numericId]);
  await logAudit({ usuarioId, accion: 'ELIMINAR_AUTOR', entidad: 'autores', entidadId: numericId, ipOrigen });
}

// --- Parametrizacion: Editoriales ---

async function createPublisher({ nombre, pais = null, sitio_web = null }, usuarioId = null, ipOrigen = null) {
  if (!nombre || !String(nombre).trim()) throw new AppError('El nombre de la editorial es obligatorio', 400);
  const cleanName = String(nombre).trim();
  const [dup] = await pool.query('SELECT id FROM editoriales WHERE LOWER(nombre) = LOWER(?)', [cleanName]);
  if (dup.length > 0) throw new AppError('Ya existe una editorial registrada con ese nombre', 409);

  const [res] = await pool.query(
    'INSERT INTO editoriales (nombre, pais, sitio_web) VALUES (?, ?, ?)',
    [cleanName, pais ? String(pais).trim() : null, sitio_web ? String(sitio_web).trim() : null]
  );
  if (usuarioId) {
    await logAudit({ usuarioId, accion: 'CREAR_EDITORIAL', entidad: 'editoriales', entidadId: String(res.insertId), detalle: { nombre: cleanName }, ipOrigen });
  }
  return { id: res.insertId, nombre: cleanName, pais, sitio_web };
}

async function updatePublisher(id, { nombre, pais = null, sitio_web = null }, usuarioId, ipOrigen) {
  const numericId = Number(id);
  const [rows] = await pool.query('SELECT * FROM editoriales WHERE id = ?', [numericId]);
  if (rows.length === 0) throw new AppError('Editorial no encontrada', 404);

  await ensureNoBooksLinked('editorial_id', numericId, 'esta editorial');

  if (!nombre) throw new AppError('El nombre de la editorial es obligatorio', 400);
  await pool.query(
    'UPDATE editoriales SET nombre = ?, pais = ?, sitio_web = ? WHERE id = ?',
    [nombre.trim(), pais, sitio_web, numericId]
  );

  await logAudit({ usuarioId, accion: 'ACTUALIZAR_EDITORIAL', entidad: 'editoriales', entidadId: numericId, ipOrigen });
  return { id: numericId, nombre: nombre.trim(), pais, sitio_web };
}

async function deletePublisher(id, usuarioId, ipOrigen) {
  const numericId = Number(id);
  const [rows] = await pool.query('SELECT id FROM editoriales WHERE id = ?', [numericId]);
  if (rows.length === 0) throw new AppError('Editorial no encontrada', 404);

  await ensureNoBooksLinked('editorial_id', numericId, 'esta editorial');
  await pool.query('DELETE FROM editoriales WHERE id = ?', [numericId]);
  await logAudit({ usuarioId, accion: 'ELIMINAR_EDITORIAL', entidad: 'editoriales', entidadId: numericId, ipOrigen });
}

// --- Parametrizacion: Formatos ---

async function createFormat({ codigo, nombre, descripcion = null, requiere_stock = 1 }, usuarioId = null, ipOrigen = null) {
  if (!codigo || !String(codigo).trim() || !nombre || !String(nombre).trim()) {
    throw new AppError('El codigo y el nombre del formato son obligatorios', 400);
  }
  const cleanCode = String(codigo).trim().toUpperCase().replace(/\s+/g, '_');
  const cleanName = String(nombre).trim();
  const [dup] = await pool.query('SELECT id FROM formatos WHERE codigo = ? OR LOWER(nombre) = LOWER(?)', [cleanCode, cleanName]);
  if (dup.length > 0) throw new AppError('Ya existe un formato con ese codigo o nombre', 409);

  const reqStock = requiere_stock === false || requiere_stock === 0 || requiere_stock === '0' ? 0 : 1;
  const [res] = await pool.query(
    'INSERT INTO formatos (codigo, nombre, descripcion, requiere_stock) VALUES (?, ?, ?, ?)',
    [cleanCode, cleanName, descripcion ? String(descripcion).trim() : null, reqStock]
  );
  if (usuarioId) {
    await logAudit({ usuarioId, accion: 'CREAR_FORMATO', entidad: 'formatos', entidadId: String(res.insertId), detalle: { codigo: cleanCode, nombre: cleanName }, ipOrigen });
  }
  return { id: res.insertId, codigo: cleanCode, nombre: cleanName, descripcion, requiere_stock: reqStock };
}

async function updateFormat(id, { codigo, nombre, descripcion = null, requiere_stock = 1 }, usuarioId, ipOrigen) {
  const numericId = Number(id);
  const [rows] = await pool.query('SELECT * FROM formatos WHERE id = ?', [numericId]);
  if (rows.length === 0) throw new AppError('Formato no encontrado', 404);

  await ensureNoBooksLinked('formato_id', numericId, 'este formato');

  if (!codigo || !nombre) {
    throw new AppError('El codigo y el nombre del formato son obligatorios', 400);
  }
  const cleanCode = codigo.trim().toUpperCase().replace(/\s+/g, '_');
  await pool.query(
    'UPDATE formatos SET codigo = ?, nombre = ?, descripcion = ?, requiere_stock = ? WHERE id = ?',
    [cleanCode, nombre.trim(), descripcion, requiere_stock ? 1 : 0, numericId]
  );

  await logAudit({ usuarioId, accion: 'ACTUALIZAR_FORMATO', entidad: 'formatos', entidadId: numericId, ipOrigen });
  return { id: numericId, codigo: cleanCode, nombre: nombre.trim(), descripcion, requiere_stock: requiere_stock ? 1 : 0 };
}

async function deleteFormat(id, usuarioId, ipOrigen) {
  const numericId = Number(id);
  const [rows] = await pool.query('SELECT id FROM formatos WHERE id = ?', [numericId]);
  if (rows.length === 0) throw new AppError('Formato no encontrado', 404);

  await ensureNoBooksLinked('formato_id', numericId, 'este formato');
  await pool.query('DELETE FROM formatos WHERE id = ?', [numericId]);
  await logAudit({ usuarioId, accion: 'ELIMINAR_FORMATO', entidad: 'formatos', entidadId: numericId, ipOrigen });
}

async function saveUploadedCover({ dataUrl }, usuarioId, ipOrigen) {
  if (!dataUrl || typeof dataUrl !== 'string') {
    throw new AppError('Debes seleccionar una imagen valida', 400);
  }

  const match = dataUrl.match(/^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/);
  if (!match) {
    throw new AppError('Formato de imagen no permitido. Usa JPG, PNG o WEBP', 400);
  }

  const ext = match[1] === 'jpeg' ? 'jpg' : match[1];
  const buffer = Buffer.from(match[2], 'base64');

  if (buffer.length > 2 * 1024 * 1024) {
    throw new AppError('La imagen supera el tamano maximo permitido de 2 MB', 400);
  }

  const coversDir = path.resolve(__dirname, '../../uploads/covers');
  fs.mkdirSync(coversDir, { recursive: true });

  const fileName = `${uuidv4()}.${ext}`;
  const fullPath = path.join(coversDir, fileName);
  fs.writeFileSync(fullPath, buffer);

  const publicUrl = `/uploads/covers/${fileName}`;

  await logAudit({
    usuarioId,
    accion: 'SUBIR_PORTADA',
    entidad: 'libros',
    detalle: { url: publicUrl, bytes: buffer.length },
    ipOrigen
  });

  return { url: publicUrl };
}

async function extractDocumentContent({ dataUrl, fileName = '' }, usuarioId, ipOrigen) {
  if (!dataUrl || typeof dataUrl !== 'string') {
    throw new AppError('Debes seleccionar un archivo PDF, Word (.docx) o texto (.txt/.md)', 400);
  }

  const ext = path.extname(String(fileName || '')).toLowerCase();
  if (ext === '.doc') {
    throw new AppError(
      'El formato Word antiguo (.doc) no esta soportado. Guardalo como .docx o .pdf y vuelve a cargarlo.',
      400
    );
  }

  const allowedExts = ['.pdf', '.docx', '.txt', '.md'];
  if (!allowedExts.includes(ext)) {
    throw new AppError('Formato no permitido. Usa archivos PDF (.pdf), Word (.docx) o texto (.txt/.md).', 400);
  }

  const match = dataUrl.match(/^data:[^;]*;base64,([A-Za-z0-9+/=\s]+)$/);
  if (!match) {
    throw new AppError('El archivo cargado no tiene una codificacion Base64 valida', 400);
  }

  const buffer = Buffer.from(match[1].replace(/\s+/g, ''), 'base64');
  if (buffer.length === 0) {
    throw new AppError('El archivo seleccionado esta vacio', 400);
  }
  if (buffer.length > 12 * 1024 * 1024) {
    throw new AppError('El documento supera el tamano maximo permitido de 12 MB', 400);
  }

  let extractedText = '';
  let pagesCount = null;

  if (ext === '.pdf') {
    const pdfParse = require('pdf-parse');
    try {
      const parsed = await pdfParse(buffer);
      extractedText = parsed && parsed.text ? parsed.text : '';
      pagesCount = parsed && parsed.numpages ? parsed.numpages : null;
    } catch (err) {
      throw new AppError(
        'No se pudo procesar el archivo PDF. Verifica que no este danado ni protegido con contrasena.',
        400
      );
    }
  } else if (ext === '.docx') {
    const mammoth = require('mammoth');
    try {
      const result = await mammoth.extractRawText({ buffer });
      extractedText = result && result.value ? result.value : '';
    } catch (err) {
      throw new AppError(
        'No se pudo leer el archivo Word (.docx). Verifica que sea un documento .docx valido.',
        400
      );
    }
  } else {
    extractedText = buffer.toString('utf8');
  }

  const cleanText = String(extractedText || '')
    .replace(/\r\n/g, '\n')
    .replace(/\u0000/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (cleanText.length < 10) {
    throw new AppError(
      ext === '.pdf'
        ? 'No se detecto texto legible en el PDF (puede ser un documento escaneado como imagen). Exportalo como PDF con texto seleccionable o Word (.docx).'
        : 'El archivo no contiene suficiente texto legible para mostrar en el Visor Seguro.',
      400
    );
  }

  if (usuarioId) {
    await logAudit({
      usuarioId,
      accion: 'EXTRAER_DOCUMENTO_LIBRO',
      entidad: 'libros',
      detalle: { fileName: path.basename(fileName), ext, bytes: buffer.length, characters: cleanText.length, pages: pagesCount },
      ipOrigen
    });
  }

  return {
    text: cleanText,
    fileName: path.basename(fileName),
    extension: ext,
    characters: cleanText.length,
    pages: pagesCount
  };
}

async function saveUploadedDocument({ dataUrl, fileName = '' }, usuarioId, ipOrigen) {
  if (!dataUrl || typeof dataUrl !== 'string') {
    throw new AppError('Debes seleccionar un archivo PDF (.pdf) o Word (.docx)', 400);
  }

  const ext = path.extname(String(fileName || '')).toLowerCase();
  if (ext === '.doc') {
    throw new AppError(
      'El formato Word antiguo (.doc) no esta soportado. Guardalo como .docx o .pdf y vuelve a subirlo.',
      400
    );
  }
  if (!['.pdf', '.docx'].includes(ext)) {
    throw new AppError('Formato no permitido para visor documental. Usa PDF (.pdf) o Word (.docx).', 400);
  }

  const match = dataUrl.match(/^data:[^;]*;base64,([A-Za-z0-9+/=\s]+)$/);
  if (!match) {
    throw new AppError('El archivo cargado no tiene una codificacion Base64 valida', 400);
  }

  const buffer = Buffer.from(match[1].replace(/\s+/g, ''), 'base64');
  if (buffer.length === 0) {
    throw new AppError('El archivo seleccionado esta vacio', 400);
  }
  if (buffer.length > 15 * 1024 * 1024) {
    throw new AppError('El documento supera el tamano maximo permitido de 15 MB', 400);
  }

  let pagesCount = null;
  if (ext === '.pdf') {
    if (buffer.subarray(0, 4).toString('ascii') !== '%PDF') {
      throw new AppError('El archivo no corresponde a un documento PDF valido', 400);
    }
    try {
      const pdfParse = require('pdf-parse');
      const parsed = await pdfParse(buffer);
      pagesCount = parsed && parsed.numpages ? parsed.numpages : null;
    } catch {
      pagesCount = null;
    }
  } else if (ext === '.docx') {
    if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
      throw new AppError('El archivo no corresponde a un documento Word (.docx) valido', 400);
    }
    try {
      const mammoth = require('mammoth');
      await mammoth.convertToHtml({ buffer });
    } catch {
      throw new AppError('No se pudo validar la estructura del documento Word (.docx)', 400);
    }
  }

  const docsDir = path.resolve(__dirname, '../../storage/documents');
  fs.mkdirSync(docsDir, { recursive: true });

  const storedFileName = `${uuidv4()}${ext}`;
  const fullPath = path.join(docsDir, storedFileName);
  fs.writeFileSync(fullPath, buffer);

  const docRef = `private://documents/${storedFileName}`;

  if (usuarioId) {
    await logAudit({
      usuarioId,
      accion: 'SUBIR_DOCUMENTO_PROTEGIDO',
      entidad: 'libros',
      detalle: {
        original_name: path.basename(fileName),
        doc_ref: docRef,
        ext,
        bytes: buffer.length,
        pages: pagesCount
      },
      ipOrigen
    });
  }

  return {
    docRef,
    fileName: path.basename(fileName),
    extension: ext,
    sizeBytes: buffer.length,
    pages: pagesCount
  };
}

async function listMyPublications(usuarioId) {
  const [rows] = await pool.query(
    `SELECT v.*,
            (SELECT COUNT(*)
             FROM detalle_pedidos dp
             INNER JOIN pedidos p ON dp.pedido_id = p.id
             WHERE dp.libro_id = v.id AND p.estado != 'CANCELADO') AS veces_adquirido,
            (SELECT COUNT(*)
             FROM auditoria_acciones a
             WHERE a.entidad = 'libros' AND a.entidad_id = v.id AND a.accion = 'LECTURA_LIBRO_DIGITAL') AS total_lecturas,
            (SELECT COUNT(*)
             FROM auditoria_acciones a
             WHERE a.entidad = 'libros' AND a.entidad_id = v.id AND a.accion = 'ALERTA_SEGURIDAD_LECTOR') AS alertas_seguridad
     FROM vw_catalogo_libros v
     WHERE v.publicado_por = ? AND v.estado != 'DESCONTINUADO'
     ORDER BY v.creado_en DESC`,
    [usuarioId]
  );
  return rows;
}

async function getMyPublicationForEditor(id, usuarioId) {
  const [rows] = await pool.query('SELECT * FROM libros WHERE id = ?', [id]);
  if (rows.length === 0) {
    throw new AppError('Libro no encontrado', 404);
  }
  const book = rows[0];
  if (book.publicado_por !== usuarioId) {
    throw new AppError('Solo el proveedor propietario puede consultar o modificar esta publicacion', 403);
  }
  return book;
}

async function ensureUserSupplier(usuarioId) {
  const { resolveOrCreateUserSupplier } = require('./royaltyService');
  const supplier = await resolveOrCreateUserSupplier(usuarioId);
  if (!supplier.activo) {
    throw new AppError('Tu registro como proveedor se encuentra inactivo. Contacta al administrador.', 403);
  }
  return supplier;
}

async function listSuppliers() {
  const [rows] = await pool.query(
    `SELECT pr.*, u.email AS usuario_email, u.rol AS usuario_rol,
            CONCAT(udec.nombre, ' ', udec.apellido) AS decidido_por_nombre,
            (SELECT COUNT(*) FROM libros l WHERE l.proveedor_id = pr.id) AS total_libros
     FROM proveedores pr
     LEFT JOIN usuarios u ON pr.usuario_id = u.id
     LEFT JOIN usuarios udec ON pr.decidido_por_porcentaje = udec.id
     ORDER BY (pr.estado_propuesta_porcentaje = 'PENDIENTE') DESC, pr.activo DESC, pr.nombre_razon_social ASC`
  );
  return rows;
}

async function createSupplier(data, usuarioId, ipOrigen) {
  const {
    tipo_proveedor = 'EDITORIAL',
    usuario_id = null,
    nombre_razon_social,
    nit_documento = null,
    email = null,
    telefono = null,
    direccion = null,
    porcentaje_participacion = 80,
    banco_billetera = null,
    tipo_cuenta = null,
    numero_cuenta = null,
    activo = true
  } = data;

  const rawPct = porcentaje_participacion ?? 80;
  const pct = Number(rawPct);
  if (Number.isNaN(pct) || pct < 0 || pct > 100) {
    throw new AppError('El porcentaje de participacion del proveedor debe estar entre 0% y 100%', 400);
  }

  if (!nombre_razon_social || !String(nombre_razon_social).trim()) {
    throw new AppError('El nombre o razon social del proveedor es obligatorio', 400);
  }
  const validTypes = ['EDITORIAL', 'DISTRIBUIDORA', 'USUARIO_PROVEEDOR'];
  if (!validTypes.includes(tipo_proveedor)) {
    throw new AppError('Tipo de proveedor invalido', 400);
  }

  const cleanUserId = usuario_id ? String(usuario_id).trim() : null;
  if (cleanUserId) {
    const [uRows] = await pool.query('SELECT id FROM usuarios WHERE id = ?', [cleanUserId]);
    if (uRows.length === 0) {
      throw new AppError('El usuario vinculado no existe', 404);
    }
    const [dup] = await pool.query('SELECT id FROM proveedores WHERE usuario_id = ?', [cleanUserId]);
    if (dup.length > 0) {
      throw new AppError('Este usuario ya tiene un proveedor vinculado', 409);
    }
  }

  const finalNit = nit_documento && String(nit_documento).trim()
    ? String(nit_documento).trim()
    : `PRV-${Date.now().toString().slice(-8)}`;

  const [res] = await pool.query(
    `INSERT INTO proveedores (
      tipo_proveedor, usuario_id, nombre_razon_social, nit_documento, email, telefono, direccion,
      porcentaje_participacion, banco_billetera, tipo_cuenta, numero_cuenta, activo, creado_por
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      tipo_proveedor,
      cleanUserId,
      String(nombre_razon_social).trim(),
      finalNit,
      email ? String(email).trim() : null,
      telefono ? String(telefono).trim() : null,
      direccion ? String(direccion).trim() : null,
      Number.isNaN(pct) ? 80 : pct,
      banco_billetera ? String(banco_billetera).trim() : null,
      tipo_cuenta ? String(tipo_cuenta).trim() : null,
      numero_cuenta ? String(numero_cuenta).trim() : null,
      activo === false || activo === 0 ? 0 : 1,
      usuarioId
    ]
  );

  await logAudit({
    usuarioId,
    accion: 'CREAR_PROVEEDOR',
    entidad: 'proveedores',
    entidadId: String(res.insertId),
    detalle: { nombre_razon_social: String(nombre_razon_social).trim(), tipo_proveedor, usuario_id: cleanUserId },
    ipOrigen
  });

  const [rows] = await pool.query('SELECT * FROM proveedores WHERE id = ?', [res.insertId]);
  return rows[0];
}

async function updateSupplier(id, data, usuarioId, ipOrigen) {
  const numericId = Number(id);
  const [rows] = await pool.query('SELECT * FROM proveedores WHERE id = ?', [numericId]);
  if (rows.length === 0) {
    throw new AppError('Proveedor no encontrado', 404);
  }
  const current = rows[0];

  const nextTipo = data.tipo_proveedor || current.tipo_proveedor;
  const validTypes = ['EDITORIAL', 'DISTRIBUIDORA', 'USUARIO_PROVEEDOR'];
  if (!validTypes.includes(nextTipo)) {
    throw new AppError('Tipo de proveedor invalido', 400);
  }

  const nextNombre = data.nombre_razon_social !== undefined ? String(data.nombre_razon_social).trim() : current.nombre_razon_social;
  if (!nextNombre) {
    throw new AppError('El nombre o razon social es obligatorio', 400);
  }

  let nextUsuarioId = current.usuario_id;
  if (data.usuario_id !== undefined) {
    nextUsuarioId = data.usuario_id ? String(data.usuario_id).trim() : null;
    if (nextUsuarioId) {
      const [uRows] = await pool.query('SELECT id FROM usuarios WHERE id = ?', [nextUsuarioId]);
      if (uRows.length === 0) {
        throw new AppError('El usuario vinculado no existe', 404);
      }
      const [dup] = await pool.query('SELECT id FROM proveedores WHERE usuario_id = ? AND id != ?', [nextUsuarioId, numericId]);
      if (dup.length > 0) {
        throw new AppError('Este usuario ya esta vinculado a otro proveedor', 409);
      }
    }
  }

  const nextActivo = data.activo !== undefined ? (data.activo === false || data.activo === 0 ? 0 : 1) : current.activo;
  const nextPct = data.porcentaje_participacion !== undefined
    ? Number(data.porcentaje_participacion)
    : Number(current.porcentaje_participacion ?? 80);
  if (Number.isNaN(nextPct) || nextPct < 0 || nextPct > 100) {
    throw new AppError('El porcentaje de participacion del proveedor debe estar entre 0% y 100%', 400);
  }

  await pool.query(
    `UPDATE proveedores SET
      tipo_proveedor = ?, usuario_id = ?, nombre_razon_social = ?, nit_documento = ?,
      email = ?, telefono = ?, direccion = ?,
      porcentaje_participacion = ?, banco_billetera = ?, tipo_cuenta = ?, numero_cuenta = ?, activo = ?
     WHERE id = ?`,
    [
      nextTipo,
      nextUsuarioId,
      nextNombre,
      data.nit_documento !== undefined ? (data.nit_documento ? String(data.nit_documento).trim() : null) : current.nit_documento,
      data.email !== undefined ? (data.email ? String(data.email).trim() : null) : current.email,
      data.telefono !== undefined ? (data.telefono ? String(data.telefono).trim() : null) : current.telefono,
      data.direccion !== undefined ? (data.direccion ? String(data.direccion).trim() : null) : current.direccion,
      nextPct,
      data.banco_billetera !== undefined ? (data.banco_billetera ? String(data.banco_billetera).trim() : null) : current.banco_billetera,
      data.tipo_cuenta !== undefined ? (data.tipo_cuenta ? String(data.tipo_cuenta).trim() : null) : current.tipo_cuenta,
      data.numero_cuenta !== undefined ? (data.numero_cuenta ? String(data.numero_cuenta).trim() : null) : current.numero_cuenta,
      nextActivo,
      numericId
    ]
  );

  await logAudit({
    usuarioId,
    accion: 'ACTUALIZAR_PROVEEDOR',
    entidad: 'proveedores',
    entidadId: String(numericId),
    detalle: {
      nombre_razon_social: nextNombre,
      porcentaje_anterior: Number(current.porcentaje_participacion ?? 80),
      porcentaje_participacion: nextPct,
      activo: nextActivo
    },
    ipOrigen
  });

  const [updated] = await pool.query('SELECT * FROM proveedores WHERE id = ?', [numericId]);
  return updated[0];
}

async function deleteSupplier(id, usuarioId, ipOrigen) {
  const numericId = Number(id);
  const [rows] = await pool.query('SELECT * FROM proveedores WHERE id = ?', [numericId]);
  if (rows.length === 0) {
    throw new AppError('Proveedor no encontrado', 404);
  }

  await ensureNoBooksLinked('proveedor_id', numericId, 'este proveedor');
  await pool.query('DELETE FROM proveedores WHERE id = ?', [numericId]);

  await logAudit({
    usuarioId,
    accion: 'ELIMINAR_PROVEEDOR',
    entidad: 'proveedores',
    entidadId: String(numericId),
    detalle: { nombre_razon_social: rows[0].nombre_razon_social },
    ipOrigen
  });
}

async function listAdminBooks({ q, estado_aprobacion, proveedor_id, estado } = {}) {
  const conditions = [];
  const params = [];

  if (q && String(q).trim()) {
    const term = `%${String(q).trim()}%`;
    conditions.push('(titulo LIKE ? OR autor_nombre LIKE ? OR isbn LIKE ? OR proveedor_nombre LIKE ?)');
    params.push(term, term, term, term);
  }
  if (estado_aprobacion) {
    conditions.push('estado_aprobacion = ?');
    params.push(estado_aprobacion);
  }
  if (proveedor_id) {
    conditions.push('proveedor_id = ?');
    params.push(Number(proveedor_id));
  }
  if (estado) {
    conditions.push('estado = ?');
    params.push(estado);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const [rows] = await pool.query(
    `SELECT * FROM vw_catalogo_libros
     ${whereClause}
     ORDER BY FIELD(estado_aprobacion, 'PENDIENTE_REVISION', 'RECHAZADO', 'APROBADO'), creado_en DESC
     LIMIT 200`,
    params
  );
  return rows;
}

async function reviewBookApproval(id, { estado_aprobacion, observacion_revision = null }, usuarioId, ipOrigen) {
  const validTargets = ['APROBADO', 'RECHAZADO'];
  if (!validTargets.includes(estado_aprobacion)) {
    throw new AppError('Estado de aprobacion editorial invalido (usa APROBADO o RECHAZADO)', 400);
  }
  if (estado_aprobacion === 'RECHAZADO' && (!observacion_revision || !String(observacion_revision).trim())) {
    throw new AppError('Debes indicar el motivo de rechazo en la observacion de revision', 400);
  }

  const [rows] = await pool.query('SELECT id, titulo, estado_aprobacion FROM libros WHERE id = ?', [id]);
  if (rows.length === 0) {
    throw new AppError('Libro no encontrado', 404);
  }

  await pool.query(
    `UPDATE libros
     SET estado_aprobacion = ?, aprobado_por = ?, fecha_aprobacion = NOW(), observacion_revision = ?
     WHERE id = ?`,
    [estado_aprobacion, usuarioId, observacion_revision ? String(observacion_revision).trim() : null, id]
  );

  await logAudit({
    usuarioId,
    accion: 'REVISAR_APROBACION_LIBRO',
    entidad: 'libros',
    entidadId: id,
    detalle: {
      titulo: rows[0].titulo,
      estado_anterior: rows[0].estado_aprobacion,
      estado_nuevo: estado_aprobacion,
      observacion_revision: observacion_revision ? String(observacion_revision).trim() : null
    },
    ipOrigen
  });

  return getBookById(id, { id: usuarioId, permisos: ['CATALOGO_APROBAR'] });
}

async function createMyPublication(data, usuarioId, ipOrigen) {
  const supplier = await ensureUserSupplier(usuarioId);
  const autoDoc = data.documento_ingreso && String(data.documento_ingreso).trim()
    ? String(data.documento_ingreso).trim()
    : `AUTOPUB-${Date.now().toString().slice(-6)}`;

  return createBook(
    {
      ...data,
      publicado_por: usuarioId,
      proveedor_id: supplier.id,
      ingresado_por: usuarioId,
      aprobado_por: usuarioId,
      estado_aprobacion: 'APROBADO',
      observacion_revision: 'Publicacion directa por proveedor autorizado',
      documento_ingreso: autoDoc,
      archivo_digital_url: sanitizePrivateDocRef(data.archivo_digital_url)
    },
    usuarioId,
    ipOrigen
  );
}

async function updateMyPublication(id, data, usuarioId, userPerms = [], ipOrigen) {
  const currentBook = await getMyPublicationForEditor(id, usuarioId, userPerms);
  const supplier = await ensureUserSupplier(usuarioId);
  const nextArchivoUrl = data.archivo_digital_url !== undefined
    ? sanitizePrivateDocRef(data.archivo_digital_url)
    : currentBook.archivo_digital_url;

  return updateBook(
    id,
    {
      ...data,
      proveedor_id: supplier.id,
      archivo_digital_url: nextArchivoUrl,
      estado_aprobacion: 'APROBADO',
      aprobado_por: usuarioId,
      fecha_aprobacion: new Date(),
      observacion_revision: 'Actualizacion directa por proveedor autorizado'
    },
    usuarioId,
    ipOrigen
  );
}

async function deleteMyPublication(id, usuarioId, userPerms = [], ipOrigen) {
  await getMyPublicationForEditor(id, usuarioId, userPerms);
  return deleteBook(id, usuarioId, ipOrigen);
}

module.exports = {
  listBooks,
  listAdminBooks,
  getBookById,
  getBookForEditor,
  getCatalogMetadata,
  createBook,
  updateBook,
  deleteBook,
  reviewBookApproval,
  listMyPublications,
  getMyPublicationForEditor,
  createMyPublication,
  updateMyPublication,
  deleteMyPublication,
  listSuppliers,
  createSupplier,
  updateSupplier,
  deleteSupplier,
  ensureUserSupplier,
  addOrUpdateReview,
  getMyFavorites,
  toggleFavorite,
  saveUploadedCover,
  saveUploadedDocument,
  extractDocumentContent,
  createCategory,
  updateCategory,
  deleteCategory,
  createAuthor,
  updateAuthor,
  deleteAuthor,
  createPublisher,
  updatePublisher,
  deletePublisher,
  createFormat,
  updateFormat,
  deleteFormat
};
