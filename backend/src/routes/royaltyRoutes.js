const express = require('express');
const royaltyController = require('../controllers/royaltyController');
const { verifyToken, requirePermission } = require('../middlewares/authMiddleware');

const router = express.Router();

router.use(verifyToken);

// Panel financiero y trazabilidad del proveedor / publicador autorizado (permisos granulares por objeto)
router.get(
  '/my',
  requirePermission('PROVEEDOR_GANANCIAS_VER'),
  royaltyController.getMySupplierDashboard
);
router.put(
  '/my/payout-account',
  requirePermission('PROVEEDOR_GANANCIAS_VER'),
  royaltyController.updateMyPayoutAccount
);
router.post(
  '/my/percentage-proposal',
  requirePermission('PROVEEDOR_GANANCIAS_VER'),
  royaltyController.submitMyPercentageProposal
);
router.get(
  '/publications/:bookId/traceability',
  requirePermission('PROVEEDOR_TRAZABILIDAD_VER', 'CATALOGO_EDITAR', 'CATALOGO_APROBAR'),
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
