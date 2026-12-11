import { isFinishExistingOrderCall } from './customer-app-channel.guard';

describe('isFinishExistingOrderCall (owner decision 2026-12-11, Option A)', () => {
  const id = '3f2b9c1e-5a4d-4e8f-9b7a-1c2d3e4f5a6b';
  it.each([
    ['GET', '/api/v1/orders'],
    ['GET', `/api/v1/orders/${id}`],
    ['GET', `/api/v1/orders/${id}/tracking`],
    ['POST', `/api/v1/orders/${id}/cancel`],
    ['POST', `/api/v1/orders/${id}/price/accept`],
    ['POST', `/api/v1/orders/${id}/item-unavailability/${id}/respond`],
    ['GET', '/api/v1/payments/manual-transfer/config'],
    ['POST', `/api/v1/payments/manual-transfer/orders/${id}/claim`],
    ['POST', '/api/v1/uploads'],
    ['POST', '/api/v1/uploads/audio'],
    ['POST', '/api/v1/auth/refresh'],
    ['POST', '/api/v1/auth/customer/logout-all'],
    ['GET', '/api/v1/customer/notifications/unread-count'],
    ['POST', '/api/v1/ratings/vendor'],
    ['GET', `/orders/${id}`],
  ])('%s %s may finish an existing order', (method, path) => {
    expect(isFinishExistingOrderCall(method, path)).toBe(true);
  });

  it.each([
    ['POST', '/api/v1/orders'],
    ['GET', '/api/v1/orders/wasaly-consent'],
    ['GET', '/api/v1/cart'],
    ['POST', '/api/v1/checkout/quote'],
    ['GET', '/api/v1/auth/customer/me'],
    ['POST', '/api/v1/auth/customer/password/login'],
    ['GET', '/api/v1/vendors'],
    ['DELETE', '/api/v1/orders'],
    ['GET', '/api/v1/orders/not-a-uuid'],
    ['GET', '/api/v1/admin/orders'],
    ['GET', `/api/v1/ordersx/${id}`],
    ['PATCH', `/api/v1/orders/${id}/status`],
    ['POST', `/api/v1/orders/${id}/reorder`],
    ['POST', `/api/v1/payments/manual-transfer/orders/${id}/anything`],
  ])('%s %s stays blocked', (method, path) => {
    expect(isFinishExistingOrderCall(method, path)).toBe(false);
  });
});
