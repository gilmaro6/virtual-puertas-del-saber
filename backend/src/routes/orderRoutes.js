const express = require('express');
const orderController = require('../controllers/orderController');
const { verifyToken, requirePermission } = require('../middlewares/authMiddleware');
const { validateOrderPayload } = require('../middlewares/validators');

const router = express.Router();

// Configuracion publica de pasarela y webhook asincrono de Mercado Pago
router.get('/payment-gateway/config', orderController.getPaymentGatewayConfig);
router.post('/webhooks/mercadopago', orderController.handleMercadoPagoWebhook);

router.use(verifyToken);

// Pasarela real Mercado Pago Sandbox (Checkout Pro + verificacion server-side)
router.post('/checkout/mercadopago', requirePermission('COMPRAR_LIBROS', 'ALQUILAR_LIBROS'), validateOrderPayload, orderController.createMercadoPagoCheckout);
router.post('/checkout/mercadopago/verify', requirePermission('COMPRAR_LIBROS', 'ALQUILAR_LIBROS'), orderController.verifyMercadoPagoOrder);

// Rutas del cliente autenticado
router.post('/', requirePermission('COMPRAR_LIBROS', 'ALQUILAR_LIBROS'), validateOrderPayload, orderController.createOrder);
router.get('/my', requirePermission('COMPRAR_LIBROS', 'ALQUILAR_LIBROS', 'LEER_LIBROS_DIGITALES'), orderController.getMyOrders);
router.get('/rentals/my', requirePermission('COMPRAR_LIBROS', 'ALQUILAR_LIBROS', 'LEER_LIBROS_DIGITALES'), orderController.getMyRentals);
router.get('/library/my', requirePermission('LEER_LIBROS_DIGITALES'), orderController.getMyLibrary);
router.get('/reader/:bookId', requirePermission('LEER_LIBROS_DIGITALES', 'CATALOGO_EDITAR', 'CATALOGO_APROBAR', 'PUBLICAR_LIBROS_PROPIOS'), orderController.getBookForReader);
router.get('/reader/:bookId/document', requirePermission('LEER_LIBROS_DIGITALES', 'CATALOGO_EDITAR', 'CATALOGO_APROBAR', 'PUBLICAR_LIBROS_PROPIOS'), orderController.getBookProtectedDocument);
router.put('/reader/:bookId/progress', requirePermission('LEER_LIBROS_DIGITALES', 'CATALOGO_EDITAR', 'CATALOGO_APROBAR', 'PUBLICAR_LIBROS_PROPIOS'), orderController.saveReadingProgress);
router.post('/reader/:bookId/security-event', requirePermission('LEER_LIBROS_DIGITALES', 'CATALOGO_EDITAR', 'CATALOGO_APROBAR', 'PUBLICAR_LIBROS_PROPIOS'), orderController.logReaderSecurityEvent);

// Rutas del proveedor para gestionar y despachar pedidos de sus propios libros
router.get('/provider/my', requirePermission('PROVEEDOR_PEDIDOS_GESTIONAR'), orderController.listProviderOrders);
router.patch('/provider/:id/status', requirePermission('PROVEEDOR_PEDIDOS_GESTIONAR'), orderController.updateProviderOrderStatus);

// Rutas de administracion e historial por permisos
router.get('/history/inventory', requirePermission('INVENTARIO_VER'), orderController.getInventoryHistory);
router.post('/inventory/adjust', requirePermission('CATALOGO_EDITAR', 'INVENTARIO_VER'), orderController.adjustInventory);
router.get('/history/audit', requirePermission('AUDITORIA_VER'), orderController.getAuditHistory);
router.get('/rentals', requirePermission('PEDIDOS_VER_TODOS'), orderController.listAllRentals);
router.get('/', requirePermission('PEDIDOS_VER_TODOS'), orderController.listAllOrders);
router.patch('/:id/status', requirePermission('PEDIDOS_CAMBIAR_ESTADO'), orderController.updateOrderStatus);
router.patch('/rentals/:rentalId/return', requirePermission('PEDIDOS_CAMBIAR_ESTADO'), orderController.returnRental);

// Detalle y factura de un pedido (dueno con permiso de cliente o usuario con permiso PEDIDOS_VER_TODOS)
router.get('/:id/invoice', requirePermission('COMPRAR_LIBROS', 'ALQUILAR_LIBROS', 'PEDIDOS_VER_TODOS'), orderController.getOrderInvoice);
router.get('/:id', requirePermission('COMPRAR_LIBROS', 'ALQUILAR_LIBROS', 'PEDIDOS_VER_TODOS'), orderController.getOrderById);

module.exports = router;
