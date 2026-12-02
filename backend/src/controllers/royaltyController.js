const royaltyService = require('../services/royaltyService');

async function getMySupplierDashboard(req, res, next) {
  try {
    const data = await royaltyService.getMySupplierDashboard(req.user.id);
    res.status(200).json({ status: 'ok', data });
  } catch (error) {
    next(error);
  }
}

async function updateMyPayoutAccount(req, res, next) {
  try {
    const data = await royaltyService.updateMyPayoutAccount(req.user.id, req.body, req.ip);
    res.status(200).json({ status: 'ok', message: 'Cuenta de cobro actualizada correctamente', data });
  } catch (error) {
    next(error);
  }
}

async function getMyPublicationTraceability(req, res, next) {
  try {
    const data = await royaltyService.getMyPublicationTraceability(
      req.params.bookId,
      req.user.id,
      req.user.permisos || []
    );
    res.status(200).json({ status: 'ok', data });
  } catch (error) {
    next(error);
  }
}

async function listSupplierSettlementSummary(req, res, next) {
  try {
    const data = await royaltyService.listSupplierSettlementSummary();
    res.status(200).json({ status: 'ok', data });
  } catch (error) {
    next(error);
  }
}

async function listSettlements(req, res, next) {
  try {
    const data = await royaltyService.listSettlements();
    res.status(200).json({ status: 'ok', data });
  } catch (error) {
    next(error);
  }
}

async function createSupplierSettlement(req, res, next) {
  try {
    const data = await royaltyService.createSupplierSettlement(req.body, req.user.id, req.ip);
    res.status(201).json({ status: 'ok', message: 'Liquidacion y pago registrado correctamente', data });
  } catch (error) {
    next(error);
  }
}

module.exports = {
  getMySupplierDashboard,
  updateMyPayoutAccount,
  getMyPublicationTraceability,
  listSupplierSettlementSummary,
  listSettlements,
  createSupplierSettlement
};
