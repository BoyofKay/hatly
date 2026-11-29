/**
 * Owner decision 2026-11-28 (VN-09), over real HTTP:
 *  - an unpriced Hatly request waits (PENDING) until Operations enter the price; the driver can no longer enter a price;
 *  - the customer then has the configured time (default 10 minutes) to ACCEPT (the order continues) or DECLINE (cancelled);
 *    not accepted in time = cancelled by the sweep;
 *  - a weighed item's final weight must be within ±0.5 kg of the ordered weight, for everyone.
 */
import { bootWorld, World } from './support/world';
import { Scenario, Actor, VendorFixture, expectData, withQuoteToken } from './support/actors';
import { PriceConfirmationService } from '../../src/modules/admin-platform/orders/price-confirmation.service';
import { OpsAlertsService } from '../../src/modules/notifications/ops-alerts.service';

describe('E2E — VN-09 price confirmation and the weight margin', () => {
  let world: World;
  let s: Scenario;
  let superAdmin: Actor;
  let vendor: VendorFixture;
  let serviceAddress: Record<string, unknown>;
  const home = { lat: 30.425, lng: 31.565 };
  const hatlyItem = { adHocPlaceName: 'Corner Pharmacy', adHocServiceType: 'BUY_FROM_PLACE', pickupLatitude: 30.3, pickupLongitude: 31.45, destinationLatitude: 30.31, destinationLongitude: 31.46, freeTextDescription: 'Panadol', quantity: 1 };

  const orderRow = async (id: string) => (await world.ds.query('SELECT * FROM orders WHERE id = $1', [id]))[0];
  const details = async (c: Actor, id: string) => expectData<any>(await world.api('get', `/orders/${id}`, { token: c.accessToken }));
  const price = (itemId: string, amountMinor: number) => world.api('post', `/admin/orders/items/${itemId}/confirm-price`, { token: superAdmin.accessToken, body: { amountMinor } });
  const accept = (c: Actor, id: string) => world.api('post', `/orders/${id}/price/accept`, { token: c.accessToken, body: {} });
  const decline = (c: Actor, id: string) => world.api('post', `/orders/${id}/price/decline`, { token: c.accessToken, body: {} });

  async function hatlyOrder() {
    const c = await s.customer();
    expectData(await world.api('post', '/cart/adhoc-items', { token: c.accessToken, body: hatlyItem }), 201);
    const res = await world.api('post', '/orders', { token: c.accessToken, body: await withQuoteToken(world, c.accessToken, { deliveryAddress: serviceAddress, paymentMethod: 'COD' }) });
    expect(res.status).toBe(201);
    const d = await details(c, res.body.data.id);
    return { c, orderId: d.id as string, itemId: d.segments[0].items[0].id as string };
  }

  beforeAll(async () => {
    world = await bootWorld();
    s = new Scenario(world);
    await s.configureDeliveryPricing();
    const area = await s.serviceArea({ radiusMeters: 50000 });
    superAdmin = await s.superAdmin();
    vendor = await s.vendor({ name: 'VN09 Vendor', serviceAreaId: area.id, lat: 30.421, lng: 31.561 });
    serviceAddress = { line1: 'Customer Home', latitude: 30.42, longitude: 31.56, deliveryZoneId: (await s.deliveryZone({ serviceAreaId: area.id, feeMinor: 1500 })).id };
    await s.setConfig('HATLY_SERVICE_DELIVERY_FEE_MULTIPLIER', 1.5);
    await s.setConfig('AUTOMATIC_DISPATCH_ENABLED', false);
  });
  afterAll(async () => {
    try {
      expect(world.unhandledServerErrors()).toEqual([]);
    } finally {
      await world.close();
    }
  });

  it('waits for Operations; the driver cannot price; Operations price → the customer is asked; accepting releases the order', async () => {
    const { c, orderId, itemId } = await hatlyOrder();
    expect(await details(c, orderId)).toMatchObject({ status: 'PENDING', priceConfirmation: { status: 'PRICING', dueAt: null } });
    expect((await world.api('post', `/orders/${orderId}/price/accept`, { token: c.accessToken, body: {} })).body.error.details.code).toBe('PRICE_NOT_READY');

    const driver = await s.driver({ lat: 30.4212, lng: 31.5612 });
    const refused = await world.api('post', `/driver/order-items/${itemId}/purchase-amount`, { token: driver.accessToken, body: { amountMinor: 5000 } });
    expect(refused.status).toBe(403);
    expect(refused.body.error.details.code).toBe('PRICE_SET_BY_OPERATIONS');

    const before = Date.now();
    expectData(await price(itemId, 5000), 201);
    const waiting = await details(c, orderId);
    expect(waiting).toMatchObject({ status: 'PENDING', priceConfirmation: { status: 'AWAITING_CUSTOMER' } });
    const due = new Date(waiting.priceConfirmation.dueAt).getTime() - before;
    expect(due).toBeGreaterThan(9 * 60_000);
    expect(due).toBeLessThan(11 * 60_000);
    const notes = await world.ds.query(`SELECT type FROM customer_notifications WHERE order_id = $1 AND type = 'ORDER_PRICE_READY'`, [orderId]);
    expect(notes).toHaveLength(1);

    expectData(await accept(c, orderId), 201);
    expectData(await accept(c, orderId), 201); // a repeated tap is harmless
    const after = await details(c, orderId);
    expect(after.priceConfirmation.status).toBe('ACCEPTED');
    expect((await orderRow(orderId)).status).toBe('READY_FOR_PICKUP'); // a Hatly request has no store: ready for a driver
    expect(after.customerCanCancel).toBe(true); // an Operations price is not a purchase: the customer may still cancel before pickup
    // UAT 2026-11-28: the price steps are in the timeline; a Hatly order has no store, so the store steps are not shown
    const steps = after.timeline.map((t: any) => t.status);
    expect(steps).toEqual(expect.arrayContaining(['PENDING', 'PRICE_SET', 'PRICE_ACCEPTED']));
    expect(steps).not.toContain('READY_FOR_PICKUP');
    // Owner UAT 2026-11-29: the driver sees the customer's address details ON the route end that is the delivery address.
    expectData(await world.api('post', `/admin/orders/${orderId}/assign-driver`, { token: superAdmin.accessToken, body: { driverId: driver.driverId } }), 201);
    const delivery = expectData<any[]>(await world.api('get', '/driver/deliveries', { token: driver.accessToken })).find((d) => d.orderId === orderId);
    expect(delivery.serviceRoute.destination).toMatchObject({ source: 'ADDRESS', address: { line1: 'Customer Home' } });
    expect(delivery.serviceRoute.origin.address).toBeUndefined(); // a place the customer chose (not one of their addresses)
    const list = expectData<any>(await world.api('get', '/orders', { token: c.accessToken }));
    expect((list.data ?? list).find((o: any) => o.id === orderId).serviceRequestNames).toEqual(['Corner Pharmacy']);
  });

  it('declining cancels the order; another customer can neither accept nor decline it', async () => {
    const { c, orderId, itemId } = await hatlyOrder();
    expectData(await price(itemId, 7000), 201);
    const stranger = await s.customer();
    expect((await decline(stranger, orderId)).status).toBe(404);
    expectData(await decline(c, orderId), 201);
    const row = await orderRow(orderId);
    expect(row.status).toBe('CANCELLED');
    expect(row.cancellation_reason).toMatch(/^PRICE_DECLINED/);
    expect((await accept(c, orderId)).status).toBe(409);
  });

  it('not accepted in time: the sweep cancels it (PRICE_NOT_CONFIRMED); a late accept is refused', async () => {
    const { c, orderId, itemId } = await hatlyOrder();
    expectData(await price(itemId, 6000), 201);
    await world.ds.query(`UPDATE orders SET price_confirmation_due_at = now() - interval '1 minute' WHERE id = $1`, [orderId]);
    expect((await accept(c, orderId)).body.error.details.code).toBe('PRICE_CONFIRMATION_EXPIRED');
    const result = await world.app.get(PriceConfirmationService).cancelExpired();
    expect(result.cancelled).toContain(orderId);
    const row = await orderRow(orderId);
    expect(row.status).toBe('CANCELLED');
    expect(row.cancellation_reason).toMatch(/^PRICE_NOT_CONFIRMED/);
  });

  it('weighed items: the final weight must be within ±0.5 kg of the order, for the store too', async () => {
    const cheese = await s.product(vendor, { name: 'VN09 Cheese', priceMinor: 20000, pricingUnit: 'WEIGHT', inventoryMode: 'OPEN' });
    const c = await s.customer();
    await s.addToCart(c, cheese.id, 1, { requestedWeightGrams: 1000 });
    const order = await s.checkout(c, home);
    const item = order.segments[0].items[0];
    const record = (grams: number) => world.api('post', `/vendor/orders/order-items/${item.id}/weight`, { token: vendor.manager.accessToken, body: { weightGrams: grams } });
    for (const grams of [400, 1600]) {
      const res = await record(grams);
      expect(res.status).toBe(400);
      expect(res.body.error.details.code).toBe('WEIGHT_OUTSIDE_MARGIN');
    }
    expect((await record(1500)).status).toBeLessThan(300); // exactly +0.5 kg is allowed
    const [row] = await world.ds.query('SELECT estimated_amount_minor, final_amount_minor FROM order_items WHERE id = $1', [item.id]);
    expect({ estimated: Number(row.estimated_amount_minor), final: Number(row.final_amount_minor) }).toEqual({ estimated: 20000, final: 30000 });
    // VN-13: what the driver collects follows the new total
    const o = (await world.ds.query('SELECT total_minor, amount_due_minor FROM orders WHERE id = $1', [order.id]))[0];
    expect(Number(o.amount_due_minor)).toBe(Number(o.total_minor));
    expect(Number(o.total_minor)).toBe(order.totalMinor + 10000);
  });

  it('a store custom request at an AUTO store: held at placement (the store cannot accept), Operations price it, the customer accepts → the store accepts automatically', async () => {
    await s.assignSector(vendor, (await s.sector('VN09 Pharmacy', { customRequestsEnabled: true })).id);
    await world.ds.query(`UPDATE vendor_branches SET acceptance_mode = 'AUTO' WHERE id = $1`, [vendor.branchId]);
    const c = await s.customer();
    expectData(await world.api('post', '/cart/vendor-custom-items', { token: c.accessToken, body: { vendorBranchId: vendor.branchId, freeTextDescription: 'Panadol Extra' } }), 201);
    // UAT 2026-11-29: a bubble request has no price yet — cash on delivery only (no wallet, no transfer)
    const q = expectData<any>(await world.api('post', '/checkout/quote', { token: c.accessToken, body: { deliveryAddress: { line1: 'Checkout Street 1', latitude: home.lat, longitude: home.lng } } }), 201);
    expect(q.payment.options.manualTransfer.available).toBe(false);
    expect(q.payment.wallet.available).toBe(false);
    const order = await s.checkout(c, home);
    const segment = (await world.ds.query('SELECT id, status FROM order_vendor_segments WHERE order_id = $1', [order.id]))[0];
    const board = expectData<any>(await world.api('get', '/admin/operations/board', { token: superAdmin.accessToken }));
    expect((board.items ?? board).find((o: any) => o.id === order.id)?.priceHold).toBe('PRICING');
    expect(segment.status).toBe('PENDING');
    // Owner UAT 2026-11-29: its alert says "enter the price" — no "accept for the store" while the price is not accepted.
    await world.app.get(OpsAlertsService).raiseNewOrder(world.ds.manager, { id: order.id, orderNumber: order.orderNumber });
    const alerts = expectData<any[]>(await world.api('get', '/admin/ops-alerts', { token: superAdmin.accessToken }));
    expect(alerts.find((a) => a.orderId === order.id)).toMatchObject({ priceHold: 'PRICING', pendingParts: [] });
    const tooEarly = await world.api('patch', `/vendor/orders/segments/${segment.id}/status`, { token: vendor.manager.accessToken, body: { status: 'CONFIRMED' } });
    expect(tooEarly.body.error?.details?.code).toBe('PRICE_NOT_CONFIRMED');

    const itemId = (await details(c, order.id)).segments[0].items[0].id;
    expectData(await price(itemId, 4000), 201); // Operations, on behalf of the store
    expectData(await accept(c, order.id), 201);
    expect((await world.ds.query('SELECT status FROM order_vendor_segments WHERE id = $1', [segment.id]))[0].status).toBe('CONFIRMED');
    await world.ds.query(`UPDATE vendor_branches SET acceptance_mode = 'VENDOR' WHERE id = $1`, [vendor.branchId]);
  });
});

