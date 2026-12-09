const orderService = require('../services/orderService');
const paymentGatewayService = require('../services/paymentGatewayService');

function getPaymentGatewayConfig(req, res) {
  const config = paymentGatewayService.getGatewayConfig();
  res.status(200).json({ status: 'ok', data: config });
}

async function createMercadoPagoCheckout(req, res, next) {
  try {
    const result = await orderService.createMercadoPagoCheckout(req.user.id, req.body, req.ip);
    res.status(201).json({
      status: 'ok',
      message: 'Preferencia de pago generada en Mercado Pago',
      data: result
    });
  } catch (error) {
    next(error);
  }
}

async function verifyMercadoPagoOrder(req, res, next) {
  try {
    const result = await orderService.verifyMercadoPagoOrder(
      {
        orderId: req.body?.order_id || null,
        paymentId: req.body?.payment_id || null,
        outcome: req.body?.outcome || null
      },
      req.user,
      req.ip
    );
    res.status(200).json({ status: 'ok', data: result });
  } catch (error) {
    next(error);
  }
}

async function handleMercadoPagoWebhook(req, res, next) {
  try {
    const result = await orderService.processMercadoPagoWebhook(req.query, req.body, req.ip);
    res.status(200).json({ status: 'ok', data: result });
  } catch (error) {
    next(error);
  }
}

async function createOrder(req, res, next) {
  try {
    const order = await orderService.createOrder(req.user.id, req.body, req.ip);
    res.status(201).json({ status: 'ok', message: 'Pedido realizado correctamente', data: order });
  } catch (error) {
    next(error);
  }
}

async function getMyOrders(req, res, next) {
  try {
    const orders = await orderService.getMyOrders(req.user.id);
    res.status(200).json({ status: 'ok', data: orders });
  } catch (error) {
    next(error);
  }
}

async function getMyRentals(req, res, next) {
  try {
    const rentals = await orderService.getMyRentals(req.user.id);
    res.status(200).json({ status: 'ok', data: rentals });
  } catch (error) {
    next(error);
  }
}

async function getOrderById(req, res, next) {
  try {
    const order = await orderService.getOrderById(req.params.id, req.user);
    res.status(200).json({ status: 'ok', data: order });
  } catch (error) {
    next(error);
  }
}

async function listAllOrders(req, res, next) {
  try {
    const orders = await orderService.listAllOrders(req.query);
    res.status(200).json({ status: 'ok', data: orders });
  } catch (error) {
    next(error);
  }
}

async function listAllRentals(req, res, next) {
  try {
    const rentals = await orderService.listAllRentals(req.query);
    res.status(200).json({ status: 'ok', data: rentals });
  } catch (error) {
    next(error);
  }
}

async function listProviderOrders(req, res, next) {
  try {
    const data = await orderService.listProviderOrders(req.user.id, req.query);
    res.status(200).json({ status: 'ok', data });
  } catch (error) {
    next(error);
  }
}

async function updateProviderOrderStatus(req, res, next) {
  try {
    const order = await orderService.updateProviderOrderStatus(req.params.id, req.body, req.user.id, req.ip);
    res.status(200).json({ status: 'ok', message: 'Estado del pedido actualizado por el proveedor', data: order });
  } catch (error) {
    next(error);
  }
}

async function updateOrderStatus(req, res, next) {
  try {
    const order = await orderService.updateOrderStatus(req.params.id, req.body, req.user.id, req.ip);
    res.status(200).json({ status: 'ok', message: 'Estado del pedido actualizado', data: order });
  } catch (error) {
    next(error);
  }
}

async function returnRental(req, res, next) {
  try {
    const rental = await orderService.returnRental(req.params.rentalId, req.body, req.user.id, req.ip);
    res.status(200).json({ status: 'ok', message: 'Devolucion registrada correctamente', data: rental });
  } catch (error) {
    next(error);
  }
}

async function adjustInventory(req, res, next) {
  try {
    const result = await orderService.adjustInventory(req.body, req.user.id, req.ip);
    res.status(200).json({ status: 'ok', message: 'Movimiento de inventario registrado correctamente', data: result });
  } catch (error) {
    next(error);
  }
}

async function getInventoryHistory(req, res, next) {
  try {
    const history = await orderService.getInventoryHistory(req.query.limit);
    res.status(200).json({ status: 'ok', data: history });
  } catch (error) {
    next(error);
  }
}

async function getAuditHistory(req, res, next) {
  try {
    const history = await orderService.getAuditHistory(req.query);
    res.status(200).json({ status: 'ok', data: history });
  } catch (error) {
    next(error);
  }
}

async function getOrderInvoice(req, res, next) {
  try {
    const invoice = await orderService.getOrderInvoice(req.params.id, req.user);
    res.status(200).json({ status: 'ok', data: invoice });
  } catch (error) {
    next(error);
  }
}

async function getMyLibrary(req, res, next) {
  try {
    const library = await orderService.getMyLibrary(req.user.id);
    res.status(200).json({ status: 'ok', data: library });
  } catch (error) {
    next(error);
  }
}

async function getBookForReader(req, res, next) {
  try {
    const data = await orderService.getBookForReader(req.params.bookId, req.user, req.ip);
    res.status(200).json({ status: 'ok', data });
  } catch (error) {
    next(error);
  }
}

async function getBookProtectedDocument(req, res, next) {
  try {
    const result = await orderService.getBookProtectedDocument(req.params.bookId, req.user);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    if (result.mode === 'PDF') {
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', 'inline');
      return res.status(200).send(result.buffer);
    }

    return res.status(200).json({
      status: 'ok',
      data: {
        mode: result.mode,
        html: result.html
      }
    });
  } catch (error) {
    next(error);
  }
}

async function saveReadingProgress(req, res, next) {
  try {
    const data = await orderService.saveReadingProgress(req.params.bookId, req.user.id, req.body);
    res.status(200).json({ status: 'ok', data });
  } catch (error) {
    next(error);
  }
}

async function logReaderSecurityEvent(req, res, next) {
  try {
    await orderService.logReaderSecurityEvent(req.params.bookId, req.user, req.body?.evento, req.ip);
    res.status(200).json({ status: 'ok' });
  } catch (error) {
    next(error);
  }
}

module.exports = {
  getPaymentGatewayConfig,
  createMercadoPagoCheckout,
  verifyMercadoPagoOrder,
  handleMercadoPagoWebhook,
  createOrder,
  getMyOrders,
  getMyRentals,
  getMyLibrary,
  getBookForReader,
  getBookProtectedDocument,
  saveReadingProgress,
  logReaderSecurityEvent,
  getOrderById,
  getOrderInvoice,
  listAllOrders,
  listAllRentals,
  listProviderOrders,
  updateProviderOrderStatus,
  updateOrderStatus,
  returnRental,
  adjustInventory,
  getInventoryHistory,
  getAuditHistory
};
