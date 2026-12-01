const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const { pool } = require('../config/database');
const AppError = require('../utils/appError');
const { logAudit } = require('./auditService');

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
  const conditions = [];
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

async function getBookById(id) {
  const [rows] = await pool.query('SELECT * FROM vw_catalogo_libros WHERE id = ?', [id]);
  if (rows.length === 0) {
    throw new AppError('Libro no encontrado', 404);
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
    ...rows[0],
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
    modalidad_oferta = 'VENTA_ALQUILER'
  } = data;

  const validModalities = ['VENTA', 'ALQUILER', 'VENTA_ALQUILER', 'COMPARTIDO'];
  const safeModalidad = validModalities.includes(modalidad_oferta) ? modalidad_oferta : 'VENTA_ALQUILER';

  if (!titulo || !formato_id) {
    throw new AppError('El titulo y el formato del libro son obligatorios', 400);
  }

  const finalVenta = safeModalidad === 'COMPARTIDO' || safeModalidad === 'ALQUILER' ? (safeModalidad === 'COMPARTIDO' ? 0 : Number(precio_venta) || 0) : Number(precio_venta);
  const finalAlquiler = safeModalidad === 'COMPARTIDO' ? 0 : Number(precio_alquiler) || 0;

  if (safeModalidad === 'ALQUILER' && finalAlquiler <= 0) {
    throw new AppError('Ingresa un precio de alquiler mayor a 0 para ofrecer el libro en alquiler', 400);
  }
  if ((safeModalidad === 'VENTA' || safeModalidad === 'VENTA_ALQUILER') && (Number.isNaN(finalVenta) || finalVenta < 0)) {
    throw new AppError('El precio de venta es obligatorio', 400);
  }
  if (safeModalidad === 'COMPARTIDO' && (!contenido_digital || !String(contenido_digital).trim())) {
    throw new AppError('Para compartir un libro gratis debes ingresar el contenido digital protegido', 400);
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
        categoria_id, autor_id, editorial_id, publicado_por, modalidad_oferta, estado
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
        archivo_digital_url,
        contenido_digital || null,
        Math.max(Number(dias_alquiler) || 15, 1),
        categoria_id ? Number(categoria_id) : null,
        autor_id ? Number(autor_id) : null,
        editorial_id ? Number(editorial_id) : null,
        publicado_por || null,
        safeModalidad,
        estadoInicial
      ]
    );

    if (stockNum > 0) {
      await connection.query(
        `INSERT INTO movimientos_inventario (id, libro_id, usuario_id, tipo_movimiento, cantidad, stock_anterior, stock_nuevo, motivo)
         VALUES (?, ?, ?, 'ENTRADA', ?, 0, ?, ?)`,
        [uuidv4(), id, usuarioId, stockNum, stockNum, publicado_por ? 'Publicacion de libro por usuario autorizado' : 'Registro inicial de libro']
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
    detalle: { titulo: titulo.trim(), modalidad_oferta: safeModalidad, stock_fisico: stockNum },
    ipOrigen
  });

  return getBookById(id);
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

  const validModalities = ['VENTA', 'ALQUILER', 'VENTA_ALQUILER', 'COMPARTIDO'];
  const nextModalidad = data.modalidad_oferta && validModalities.includes(data.modalidad_oferta)
    ? data.modalidad_oferta
    : current.modalidad_oferta;

  const nextPrecioVenta = nextModalidad === 'COMPARTIDO'
    ? 0
    : data.precio_venta !== undefined ? Number(data.precio_venta) : current.precio_venta;
  const nextPrecioAlquiler = nextModalidad === 'COMPARTIDO'
    ? 0
    : data.precio_alquiler !== undefined ? Number(data.precio_alquiler) : current.precio_alquiler;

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
        categoria_id = ?, autor_id = ?, editorial_id = ?, modalidad_oferta = ?, estado = ?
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
        data.archivo_digital_url !== undefined ? data.archivo_digital_url : current.archivo_digital_url,
        data.contenido_digital !== undefined ? data.contenido_digital : current.contenido_digital,
        data.dias_alquiler !== undefined ? Math.max(Number(data.dias_alquiler) || 15, 1) : current.dias_alquiler,
        data.categoria_id !== undefined ? (data.categoria_id ? Number(data.categoria_id) : null) : current.categoria_id,
        data.autor_id !== undefined ? (data.autor_id ? Number(data.autor_id) : null) : current.autor_id,
        data.editorial_id !== undefined ? (data.editorial_id ? Number(data.editorial_id) : null) : current.editorial_id,
        nextModalidad,
        nextEstado,
        id
      ]
    );

    if (nextStock !== current.stock_fisico) {
      await connection.query(
        `INSERT INTO movimientos_inventario (id, libro_id, usuario_id, tipo_movimiento, cantidad, stock_anterior, stock_nuevo, motivo)
         VALUES (?, ?, ?, 'AJUSTE', ?, ?, ?, ?)`,
        [
          uuidv4(),
          id,
          usuarioId,
          Math.abs(nextStock - current.stock_fisico),
          current.stock_fisico,
          nextStock,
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
    detalle: { stock_anterior: current.stock_fisico, stock_nuevo: nextStock },
    ipOrigen
  });

  return getBookById(id);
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

  const [books] = await pool.query('SELECT id FROM libros WHERE id = ?', [libroId]);
  if (books.length === 0) {
    throw new AppError('Libro no encontrado', 404);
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
     WHERE fav.usuario_id = ? AND v.estado != 'DESCONTINUADO'
     ORDER BY fav.creado_en DESC`,
    [usuarioId]
  );
  return rows;
}

async function toggleFavorite(libroId, usuarioId) {
  const [books] = await pool.query('SELECT id FROM libros WHERE id = ?', [libroId]);
  if (books.length === 0) {
    throw new AppError('Libro no encontrado', 404);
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

async function createCategory({ nombre, descripcion = null }) {
  if (!nombre) throw new AppError('El nombre de la categoria es obligatorio', 400);
  const slug = buildSlug(nombre);
  const [res] = await pool.query(
    'INSERT INTO categorias (nombre, slug, descripcion) VALUES (?, ?, ?)',
    [nombre.trim(), slug, descripcion]
  );
  return { id: res.insertId, nombre: nombre.trim(), slug, descripcion };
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

async function createAuthor({ nombre, nacionalidad = null, biografia = null }) {
  if (!nombre) throw new AppError('El nombre del autor es obligatorio', 400);
  const [res] = await pool.query(
    'INSERT INTO autores (nombre, nacionalidad, biografia) VALUES (?, ?, ?)',
    [nombre.trim(), nacionalidad, biografia]
  );
  return { id: res.insertId, nombre: nombre.trim(), nacionalidad, biografia };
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

async function createPublisher({ nombre, pais = null, sitio_web = null }) {
  if (!nombre) throw new AppError('El nombre de la editorial es obligatorio', 400);
  const [res] = await pool.query(
    'INSERT INTO editoriales (nombre, pais, sitio_web) VALUES (?, ?, ?)',
    [nombre.trim(), pais, sitio_web]
  );
  return { id: res.insertId, nombre: nombre.trim(), pais, sitio_web };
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

async function createFormat({ codigo, nombre, descripcion = null, requiere_stock = 1 }) {
  if (!codigo || !nombre) {
    throw new AppError('El codigo y el nombre del formato son obligatorios', 400);
  }
  const cleanCode = codigo.trim().toUpperCase().replace(/\s+/g, '_');
  const [res] = await pool.query(
    'INSERT INTO formatos (codigo, nombre, descripcion, requiere_stock) VALUES (?, ?, ?, ?)',
    [cleanCode, nombre.trim(), descripcion, requiere_stock ? 1 : 0]
  );
  return { id: res.insertId, codigo: cleanCode, nombre: nombre.trim(), descripcion, requiere_stock: requiere_stock ? 1 : 0 };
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

async function getMyPublicationForEditor(id, usuarioId, userPerms = []) {
  const [rows] = await pool.query('SELECT * FROM libros WHERE id = ?', [id]);
  if (rows.length === 0) {
    throw new AppError('Libro no encontrado', 404);
  }
  const book = rows[0];
  const isStaff = userPerms.includes('CATALOGO_EDITAR');
  if (book.publicado_por !== usuarioId && !isStaff) {
    throw new AppError('No tienes permiso para editar esta publicacion', 403);
  }
  return book;
}

async function createMyPublication(data, usuarioId, ipOrigen) {
  return createBook(
    {
      ...data,
      publicado_por: usuarioId,
      archivo_digital_url: null
    },
    usuarioId,
    ipOrigen
  );
}

async function updateMyPublication(id, data, usuarioId, userPerms = [], ipOrigen) {
  await getMyPublicationForEditor(id, usuarioId, userPerms);
  return updateBook(
    id,
    {
      ...data,
      archivo_digital_url: null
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
  getBookById,
  getBookForEditor,
  getCatalogMetadata,
  createBook,
  updateBook,
  deleteBook,
  listMyPublications,
  getMyPublicationForEditor,
  createMyPublication,
  updateMyPublication,
  deleteMyPublication,
  addOrUpdateReview,
  getMyFavorites,
  toggleFavorite,
  saveUploadedCover,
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
