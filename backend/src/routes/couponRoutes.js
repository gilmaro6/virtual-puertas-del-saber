const express = require('express');
const couponController = require('../controllers/couponController');
const { verifyToken, requirePermission } = require('../middlewares/authMiddleware');
const { validateCouponPayload } = require('../middlewares/validators');

const router = express.Router();

router.use(verifyToken);

// Validacion de cupon en el carrito (solo usuarios autorizados para comprar o alquilar)
router.post('/validate', requirePermission('COMPRAR_LIBROS', 'ALQUILAR_LIBROS'), couponController.validateCoupon);

// Cupones propios del proveedor (aplicables unicamente a sus libros publicados)
router.get('/provider/my', requirePermission('CUPONES_PROVEEDOR_GESTIONAR'), couponController.listMyProviderCoupons);
router.post('/provider/my', requirePermission('CUPONES_PROVEEDOR_GESTIONAR'), validateCouponPayload, couponController.createMyProviderCoupon);
router.put('/provider/my/:id', requirePermission('CUPONES_PROVEEDOR_GESTIONAR'), validateCouponPayload, couponController.updateMyProviderCoupon);
router.delete('/provider/my/:id', requirePermission('CUPONES_PROVEEDOR_GESTIONAR'), couponController.deleteMyProviderCoupon);

// Administracion global de cupones
router.get('/', requirePermission('PARAMETRIZACION_GESTIONAR'), couponController.listCoupons);
router.post('/', requirePermission('PARAMETRIZACION_GESTIONAR'), validateCouponPayload, couponController.createCoupon);
router.put('/:id', requirePermission('PARAMETRIZACION_GESTIONAR'), validateCouponPayload, couponController.updateCoupon);
router.delete('/:id', requirePermission('PARAMETRIZACION_GESTIONAR'), couponController.deleteCoupon);

module.exports = router;
