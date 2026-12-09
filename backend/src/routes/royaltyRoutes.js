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
router.post(
  '/my/percentage-proposal',
  requirePermission('PUBLICAR_LIBROS_PROPIOS'),
  royaltyController.submitMyPercentageProposal
);
router.get(
  '/publications/:bookId/traceability',
  requirePermission('PUBLICAR_LIBROS_PROPIOS', 'CATALOGO_EDITAR', 'CATALOGO_APROBAR'),
  royaltyController.getMyPublicationTraceability
);

// Liquidaciones y aprobacion de porcentajes a proveedores
router.patch(
  '/admin/suppliers/:id/percentage-decision',
  requirePermission('PROVEEDORES_GESTIONAR'),
  royaltyController.decideSupplierPercentageProposal
);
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
