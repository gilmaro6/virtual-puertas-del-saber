const express = require('express');
const bookController = require('../controllers/bookController');
const { verifyToken, optionalVerifyToken, requirePermission } = require('../middlewares/authMiddleware');
const { validateBookPayload } = require('../middlewares/validators');

const router = express.Router();

// Rutas publicas del catalogo
router.get('/', bookController.listBooks);
router.get('/meta', bookController.getCatalogMetadata);
router.get('/favorites/my', verifyToken, requirePermission('COMPRAR_LIBROS', 'ALQUILAR_LIBROS', 'LEER_LIBROS_DIGITALES'), bookController.getMyFavorites);

// Rutas administrativas de catalogo, proveedores y aprobacion editorial (antes de /:id)
router.get(
  '/admin/list',
  verifyToken,
  requirePermission('CATALOGO_CREAR', 'CATALOGO_EDITAR', 'CATALOGO_ELIMINAR', 'CATALOGO_APROBAR', 'INVENTARIO_VER'),
  bookController.listAdminBooks
);
router.get(
  '/suppliers',
  verifyToken,
  requirePermission('PROVEEDORES_GESTIONAR', 'CATALOGO_CREAR', 'CATALOGO_EDITAR', 'INVENTARIO_VER'),
  bookController.listSuppliers
);
router.post('/suppliers', verifyToken, requirePermission('PROVEEDORES_GESTIONAR'), bookController.createSupplier);
router.put('/suppliers/:id', verifyToken, requirePermission('PROVEEDORES_GESTIONAR'), bookController.updateSupplier);
router.delete('/suppliers/:id', verifyToken, requirePermission('PROVEEDORES_GESTIONAR'), bookController.deleteSupplier);

// Publicaciones propias de usuarios con permiso asignado
router.get('/my-publications', verifyToken, requirePermission('PUBLICAR_LIBROS_PROPIOS', 'PROVEEDOR_TRAZABILIDAD_VER'), bookController.listMyPublications);
router.get('/my-publications/:id', verifyToken, requirePermission('PUBLICAR_LIBROS_PROPIOS'), bookController.getMyPublicationForEditor);
router.post('/my-publications', verifyToken, requirePermission('PUBLICAR_LIBROS_PROPIOS'), validateBookPayload, bookController.createMyPublication);
router.put('/my-publications/:id', verifyToken, requirePermission('PUBLICAR_LIBROS_PROPIOS'), validateBookPayload, bookController.updateMyPublication);
router.delete('/my-publications/:id', verifyToken, requirePermission('PUBLICAR_LIBROS_PROPIOS'), bookController.deleteMyPublication);

router.get('/:id', optionalVerifyToken, bookController.getBookById);

// Contenido editable para administrador/bibliotecario o revisor editorial
router.get('/:id/editor', verifyToken, requirePermission('CATALOGO_EDITAR', 'CATALOGO_APROBAR'), bookController.getBookForEditor);
router.patch('/:id/approval', verifyToken, requirePermission('CATALOGO_APROBAR'), bookController.reviewBookApproval);

// Favoritos y resenas (usuarios clientes autorizados)
router.post('/:id/favorite', verifyToken, requirePermission('COMPRAR_LIBROS', 'ALQUILAR_LIBROS', 'LEER_LIBROS_DIGITALES'), bookController.toggleFavorite);
router.post('/:id/reviews', verifyToken, requirePermission('ESCRIBIR_RESENAS'), bookController.addOrUpdateReview);

// Parametrizacion del catalogo (alta permitida tambien a proveedores al publicar; edicion/eliminacion solo admin/bibliotecario)
router.post('/categories', verifyToken, requirePermission('PARAMETRIZACION_GESTIONAR', 'PUBLICAR_LIBROS_PROPIOS'), bookController.createCategory);
router.put('/categories/:id', verifyToken, requirePermission('PARAMETRIZACION_GESTIONAR'), bookController.updateCategory);
router.delete('/categories/:id', verifyToken, requirePermission('PARAMETRIZACION_GESTIONAR'), bookController.deleteCategory);

router.post('/authors', verifyToken, requirePermission('PARAMETRIZACION_GESTIONAR', 'PUBLICAR_LIBROS_PROPIOS'), bookController.createAuthor);
router.put('/authors/:id', verifyToken, requirePermission('PARAMETRIZACION_GESTIONAR'), bookController.updateAuthor);
router.delete('/authors/:id', verifyToken, requirePermission('PARAMETRIZACION_GESTIONAR'), bookController.deleteAuthor);

router.post('/publishers', verifyToken, requirePermission('PARAMETRIZACION_GESTIONAR', 'PUBLICAR_LIBROS_PROPIOS'), bookController.createPublisher);
router.put('/publishers/:id', verifyToken, requirePermission('PARAMETRIZACION_GESTIONAR'), bookController.updatePublisher);
router.delete('/publishers/:id', verifyToken, requirePermission('PARAMETRIZACION_GESTIONAR'), bookController.deletePublisher);

router.post('/formats', verifyToken, requirePermission('PARAMETRIZACION_GESTIONAR', 'PUBLICAR_LIBROS_PROPIOS'), bookController.createFormat);
router.put('/formats/:id', verifyToken, requirePermission('PARAMETRIZACION_GESTIONAR'), bookController.updateFormat);
router.delete('/formats/:id', verifyToken, requirePermission('PARAMETRIZACION_GESTIONAR'), bookController.deleteFormat);

// Administracion de libros, carga privada de documentos y portadas
router.post('/upload-cover', verifyToken, requirePermission('CATALOGO_CREAR', 'CATALOGO_EDITAR', 'PUBLICAR_LIBROS_PROPIOS'), bookController.uploadCover);
router.post('/upload-document', verifyToken, requirePermission('CATALOGO_CREAR', 'CATALOGO_EDITAR', 'PUBLICAR_LIBROS_PROPIOS'), bookController.uploadDocument);
router.post('/extract-document', verifyToken, requirePermission('CATALOGO_CREAR', 'CATALOGO_EDITAR', 'PUBLICAR_LIBROS_PROPIOS'), bookController.extractDocument);
router.post('/', verifyToken, requirePermission('CATALOGO_CREAR'), validateBookPayload, bookController.createBook);
router.put('/:id', verifyToken, requirePermission('CATALOGO_EDITAR'), validateBookPayload, bookController.updateBook);
router.delete('/:id', verifyToken, requirePermission('CATALOGO_ELIMINAR'), bookController.deleteBook);

module.exports = router;
