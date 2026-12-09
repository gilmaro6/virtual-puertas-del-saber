const bookService = require('../services/bookService');

async function listBooks(req, res, next) {
  try {
    const result = await bookService.listBooks(req.query);
    res.status(200).json({ status: 'ok', data: result });
  } catch (error) {
    next(error);
  }
}

async function listAdminBooks(req, res, next) {
  try {
    const rows = await bookService.listAdminBooks(req.query);
    res.status(200).json({ status: 'ok', data: rows });
  } catch (error) {
    next(error);
  }
}

async function getBookById(req, res, next) {
  try {
    const book = await bookService.getBookById(req.params.id, req.user || null);
    res.status(200).json({ status: 'ok', data: book });
  } catch (error) {
    next(error);
  }
}

async function getBookForEditor(req, res, next) {
  try {
    const book = await bookService.getBookForEditor(req.params.id);
    res.status(200).json({ status: 'ok', data: book });
  } catch (error) {
    next(error);
  }
}

async function getCatalogMetadata(req, res, next) {
  try {
    const meta = await bookService.getCatalogMetadata();
    res.status(200).json({ status: 'ok', data: meta });
  } catch (error) {
    next(error);
  }
}

async function createBook(req, res, next) {
  try {
    const book = await bookService.createBook(req.body, req.user.id, req.ip);
    res.status(201).json({ status: 'ok', message: 'Libro registrado correctamente', data: book });
  } catch (error) {
    next(error);
  }
}

async function updateBook(req, res, next) {
  try {
    const book = await bookService.updateBook(req.params.id, req.body, req.user.id, req.ip);
    res.status(200).json({ status: 'ok', message: 'Libro actualizado correctamente', data: book });
  } catch (error) {
    next(error);
  }
}

async function deleteBook(req, res, next) {
  try {
    await bookService.deleteBook(req.params.id, req.user.id, req.ip);
    res.status(200).json({ status: 'ok', message: 'Libro descontinuado correctamente' });
  } catch (error) {
    next(error);
  }
}

async function listMyPublications(req, res, next) {
  try {
    const items = await bookService.listMyPublications(req.user.id);
    res.status(200).json({ status: 'ok', data: items });
  } catch (error) {
    next(error);
  }
}

async function getMyPublicationForEditor(req, res, next) {
  try {
    const book = await bookService.getMyPublicationForEditor(req.params.id, req.user.id, req.user.permisos);
    res.status(200).json({ status: 'ok', data: book });
  } catch (error) {
    next(error);
  }
}

async function createMyPublication(req, res, next) {
  try {
    const book = await bookService.createMyPublication(req.body, req.user.id, req.ip);
    res.status(201).json({ status: 'ok', message: 'Tu libro fue publicado con proteccion en el catalogo', data: book });
  } catch (error) {
    next(error);
  }
}

async function updateMyPublication(req, res, next) {
  try {
    const book = await bookService.updateMyPublication(req.params.id, req.body, req.user.id, req.user.permisos, req.ip);
    res.status(200).json({ status: 'ok', message: 'Tu publicacion fue actualizada correctamente', data: book });
  } catch (error) {
    next(error);
  }
}

async function deleteMyPublication(req, res, next) {
  try {
    await bookService.deleteMyPublication(req.params.id, req.user.id, req.user.permisos, req.ip);
    res.status(200).json({ status: 'ok', message: 'Publicacion retirada del catalogo' });
  } catch (error) {
    next(error);
  }
}

async function addOrUpdateReview(req, res, next) {
  try {
    const book = await bookService.addOrUpdateReview(req.params.id, req.user.id, req.body);
    res.status(201).json({ status: 'ok', message: 'Resena guardada correctamente', data: book });
  } catch (error) {
    next(error);
  }
}

async function getMyFavorites(req, res, next) {
  try {
    const items = await bookService.getMyFavorites(req.user.id);
    res.status(200).json({ status: 'ok', data: items });
  } catch (error) {
    next(error);
  }
}

async function toggleFavorite(req, res, next) {
  try {
    const result = await bookService.toggleFavorite(req.params.id, req.user.id);
    res.status(200).json({
      status: 'ok',
      message: result.isFavorite ? 'Libro guardado en favoritos' : 'Libro eliminado de favoritos',
      data: result
    });
  } catch (error) {
    next(error);
  }
}

async function createCategory(req, res, next) {
  try {
    const category = await bookService.createCategory(req.body, req.user.id, req.ip);
    res.status(201).json({ status: 'ok', message: 'Categoria creada correctamente', data: category });
  } catch (error) {
    next(error);
  }
}

async function updateCategory(req, res, next) {
  try {
    const category = await bookService.updateCategory(req.params.id, req.body, req.user.id, req.ip);
    res.status(200).json({ status: 'ok', message: 'Categoria actualizada correctamente', data: category });
  } catch (error) {
    next(error);
  }
}

async function deleteCategory(req, res, next) {
  try {
    await bookService.deleteCategory(req.params.id, req.user.id, req.ip);
    res.status(200).json({ status: 'ok', message: 'Categoria eliminada correctamente' });
  } catch (error) {
    next(error);
  }
}

async function createAuthor(req, res, next) {
  try {
    const author = await bookService.createAuthor(req.body, req.user.id, req.ip);
    res.status(201).json({ status: 'ok', message: 'Autor creado correctamente', data: author });
  } catch (error) {
    next(error);
  }
}

async function updateAuthor(req, res, next) {
  try {
    const author = await bookService.updateAuthor(req.params.id, req.body, req.user.id, req.ip);
    res.status(200).json({ status: 'ok', message: 'Autor actualizado correctamente', data: author });
  } catch (error) {
    next(error);
  }
}

async function deleteAuthor(req, res, next) {
  try {
    await bookService.deleteAuthor(req.params.id, req.user.id, req.ip);
    res.status(200).json({ status: 'ok', message: 'Autor eliminado correctamente' });
  } catch (error) {
    next(error);
  }
}

async function createPublisher(req, res, next) {
  try {
    const publisher = await bookService.createPublisher(req.body, req.user.id, req.ip);
    res.status(201).json({ status: 'ok', message: 'Editorial creada correctamente', data: publisher });
  } catch (error) {
    next(error);
  }
}

async function updatePublisher(req, res, next) {
  try {
    const publisher = await bookService.updatePublisher(req.params.id, req.body, req.user.id, req.ip);
    res.status(200).json({ status: 'ok', message: 'Editorial actualizada correctamente', data: publisher });
  } catch (error) {
    next(error);
  }
}

async function deletePublisher(req, res, next) {
  try {
    await bookService.deletePublisher(req.params.id, req.user.id, req.ip);
    res.status(200).json({ status: 'ok', message: 'Editorial eliminada correctamente' });
  } catch (error) {
    next(error);
  }
}

async function createFormat(req, res, next) {
  try {
    const format = await bookService.createFormat(req.body, req.user.id, req.ip);
    res.status(201).json({ status: 'ok', message: 'Formato creado correctamente', data: format });
  } catch (error) {
    next(error);
  }
}

async function updateFormat(req, res, next) {
  try {
    const format = await bookService.updateFormat(req.params.id, req.body, req.user.id, req.ip);
    res.status(200).json({ status: 'ok', message: 'Formato actualizado correctamente', data: format });
  } catch (error) {
    next(error);
  }
}

async function deleteFormat(req, res, next) {
  try {
    await bookService.deleteFormat(req.params.id, req.user.id, req.ip);
    res.status(200).json({ status: 'ok', message: 'Formato eliminado correctamente' });
  } catch (error) {
    next(error);
  }
}

async function uploadCover(req, res, next) {
  try {
    const result = await bookService.saveUploadedCover(req.body, req.user.id, req.ip);
    res.status(201).json({ status: 'ok', message: 'Portada cargada correctamente', data: result });
  } catch (error) {
    next(error);
  }
}

async function extractDocument(req, res, next) {
  try {
    const result = await bookService.extractDocumentContent(req.body, req.user.id, req.ip);
    res.status(200).json({ status: 'ok', message: 'Contenido extraido de forma segura para el Visor', data: result });
  } catch (error) {
    next(error);
  }
}

async function uploadDocument(req, res, next) {
  try {
    const result = await bookService.saveUploadedDocument(req.body, req.user.id, req.ip);
    res.status(201).json({ status: 'ok', message: 'Documento protegido cargado correctamente', data: result });
  } catch (error) {
    next(error);
  }
}

async function reviewBookApproval(req, res, next) {
  try {
    const book = await bookService.reviewBookApproval(req.params.id, req.body, req.user.id, req.ip);
    res.status(200).json({ status: 'ok', message: 'Revision editorial registrada correctamente', data: book });
  } catch (error) {
    next(error);
  }
}

async function listSuppliers(req, res, next) {
  try {
    const rows = await bookService.listSuppliers();
    res.status(200).json({ status: 'ok', data: rows });
  } catch (error) {
    next(error);
  }
}

async function createSupplier(req, res, next) {
  try {
    const supplier = await bookService.createSupplier(req.body, req.user.id, req.ip);
    res.status(201).json({ status: 'ok', message: 'Proveedor registrado correctamente', data: supplier });
  } catch (error) {
    next(error);
  }
}

async function updateSupplier(req, res, next) {
  try {
    const supplier = await bookService.updateSupplier(req.params.id, req.body, req.user.id, req.ip);
    res.status(200).json({ status: 'ok', message: 'Proveedor actualizado correctamente', data: supplier });
  } catch (error) {
    next(error);
  }
}

async function deleteSupplier(req, res, next) {
  try {
    await bookService.deleteSupplier(req.params.id, req.user.id, req.ip);
    res.status(200).json({ status: 'ok', message: 'Proveedor eliminado correctamente' });
  } catch (error) {
    next(error);
  }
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
  addOrUpdateReview,
  getMyFavorites,
  toggleFavorite,
  uploadCover,
  uploadDocument,
  extractDocument,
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
