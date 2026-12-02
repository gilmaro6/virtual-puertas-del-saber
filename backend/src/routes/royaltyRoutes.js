const express = require('express');
const royaltyController = require('../controllers/royaltyController');
const { verifyToken, requirePermission } = require('../middlewares/authMiddleware');

const router = express.Router();

router.use(verifyToken);

// Panel financiero y trazabilidad del proveedor / publicador autorizado
router.get(
  '/my',
  requirePermission('PUBLICAR_LIBROS_PROPIOS'),
  royaltyController.getMySupplierDashboard
);
router.put(
  '/my/payout-account',
  requirePermission('PUBLICAR_LIBROS_PROPIOS'),
  royaltyController.updateMyPayoutAccount
);
router.get(
  '/publications/:bookId/traceability',
  requirePermission('PUBLICAR_LIBROS_PROPIOS', 'CATALOGO_EDITAR', 'CATALOGO_APROBAR'),
  royaltyController.getMyPublicationTraceability
);

// Liquidaciones administrativas a proveedores
router.get(
  '/admin/summary',
  requirePermission('LIQUIDACIONES_GESTIONAR'),
  royaltyController.listSupplierSettlementSummary
);
router.get(
  '/admin/settlements',
  requirePermission('LIQUIDACIONES_GESTIONAR'),
  royaltyController.listSettlements
);
router.post(
  '/admin/settlements',
  requirePermission('LIQUIDACIONES_GESTIONAR'),
  royaltyController.createSupplierSettlement
);

module.exports = router;
