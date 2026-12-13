/**
 * Owner decision 2026-12-12 (PD-037), over real HTTP: price acceptance is a switch (PRICE_CONFIRMATION_REQUIRED, unset = ON).
 *  - OFF: a Hatly request / store custom request is not held for the customer — it continues while Operations price it; the customer
 *    is told the price (ORDER_PRICE_SET) and may acknowledge it (optional, no timer); a tap is in the timeline.
 *  - Only new orders follow the switch: an order already waiting keeps acceptance and its timer.
 */
import { bootWorld, World } from './support/world';
import { Scenario, Actor, expectData, withQuoteToken } from './support/actors';
import { PriceConfirmationService } from '../../src/modules/admin-platform/orders/price-confirmation.service';
import { OpsAlertsService } from '../../src/modules/notifications/ops-alerts.service';

describe('E2E — PD-037 price acceptance switch (acknowledge only when off)', () => {
  let world: World;
  let s: Scenario;
  let superAdmin: Actor;
  let serviceAddress: Record<string, unknown>;
  let area: { id: string };
  const hatlyItem = { adHocPlaceName: 'Corner Pharmacy', adHocServiceType: 'BUY_FROM_PLACE', pickupLatitude: 30.3, pickupLongitude: 31.45, destinationLatitude: 30.31, destinationLongitude: 31.46, freeTextDescription: 'Panadol', quantity: 1 };

  const orderRow = async (id: string) => (await world.ds.query('SELECT * FROM orders WHERE id = $1', [id]))[0];
  const details = async (c: Actor, id: string) => expectData<any>(await world.api('get', `/orders/${id}`, { token: c.accessToken }));
  const price = (itemId: string, amountMinor: number) => world.api('post', `/admin/orders/items/${itemId}/confirm-price`, { token: superAdmin.accessToken, body: { amountMinor } });
  const acknowledge = (c: Actor, id: string) => world.api('post', `/orders/${id}/price/acknowledge`, { token: c.accessToken, body: {} });
  const accept = (c: Actor, id: string) => world.api('post', `/orders/${id}/price/accept`, { token: c.accessToken, body: {} });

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
    area = await s.serviceArea({ radiusMeters: 50000 });
    superAdmin = await s.superAdmin();
    serviceAddress = { line1: 'Customer Home', latitude: 30.42, longitude: 31.56, deliveryZoneId: (await s.deliveryZone({ serviceAreaId: area.id, feeMinor: 1500 })).id };
    await s.setConfig('AUTOMATIC_DISPATCH_ENABLED', false);
  });
  afterAll(async () => {
    try {
      expect(world.unhandledServerErrors()).toEqual([]);
    } finally {
      await world.close();
    }
  });

  it('the switch is a true/false setting', async () => {
    const bad = await world.api('put', '/admin/business-config/PRICE_CONFIRMATION_REQUIRED', { token: superAdmin.accessToken, body: { value: 'no' } });
    expect(bad.status).toBe(400);
  });

  it('ON (unset): the customer must accept (PD-038: the pickup waits, not the order)', async () => {
    const { c, orderId } = await hatlyOrder();
    const d = await details(c, orderId);
    // PD-038: not held either — a driver is sent at once; the acceptance gates the pickup instead
    expect(d).toMatchObject({ status: 'READY_FOR_PICKUP', priceConfirmation: { status: 'PRICING' }, priceNotice: null });
    expect((await acknowledge(c, orderId)).body.error.details.code).toBe('NO_PRICE_TO_ACKNOWLEDGE');
  });

  it('OFF: the order continues while priced; the customer is told the price; acknowledging is optional, once, and in the timeline', async () => {
    const waiting = await hatlyOrder(); // placed while ON: keeps acceptance after the switch goes OFF
    await s.setConfig('PRICE_CONFIRMATION_REQUIRED', false);
    try {
      const { c, orderId, itemId } = await hatlyOrder();
      const placed = await details(c, orderId);
      expect(placed.priceConfirmation).toBeNull();
      expect(placed.priceNotice).toMatchObject({ status: 'PRICING', readyAt: null, acknowledgedAt: null });
      const row = await orderRow(orderId);
      expect(row.requires_price_confirmation).toBe(false);
      expect(row.price_acknowledgement_only).toBe(true);
      expect(row.status).toBe('READY_FOR_PICKUP'); // a Hatly request has no store: not held, ready for a driver
      expect((await acknowledge(c, orderId)).body.error.details.code).toBe('PRICE_NOT_READY');
      // not held, but the driver cannot leave the shop before the price is in (the driver's repayment is recorded at pickup)
      const driver = await s.driver({ lat: 30.4212, lng: 31.5612 });
      expectData(await world.api('post', `/admin/orders/${orderId}/assign-driver`, { token: superAdmin.accessToken, body: { driverId: driver.driverId } }), 201);
      const delivery = expectData<any[]>(await world.api('get', '/driver/deliveries', { token: driver.accessToken })).find((d) => d.orderId === orderId);
      const pickup = () => world.api('patch', `/driver/deliveries/${delivery.id}/status`, { token: driver.accessToken, body: { status: 'PICKED_UP' } });
      const early = await pickup();
      expect(early.status).toBe(409);
      expect(early.body.error.details.code).toBe('PRICE_NOT_ENTERED');

      expectData(await price(itemId, 5000), 201);
      const priced = await details(c, orderId);
      expect(priced.priceNotice.status).toBe('PRICE_SET');
      expect(priced.priceConfirmation).toBeNull();
      expect((await pickup()).status).toBeLessThan(300); // priced: pickup goes ahead, the driver's repayment is recorded
      expect(await world.ds.query(`SELECT 1 FROM financial_events WHERE order_id = $1 AND type = 'DRIVER_REIMBURSEMENT_OWED'`, [orderId])).toHaveLength(1);
      expect(await world.ds.query(`SELECT type FROM customer_notifications WHERE order_id = $1 AND type IN ('ORDER_PRICE_SET','ORDER_PRICE_READY')`, [orderId])).toEqual([{ type: 'ORDER_PRICE_SET' }]);
      expect((await orderRow(orderId)).price_confirmation_due_at).toBeNull(); // no timer
      expect((await world.app.get(PriceConfirmationService).cancelExpired()).cancelled).not.toContain(orderId);

      const stranger = await s.customer();
      expect((await acknowledge(stranger, orderId)).status).toBe(404);
      expect((await accept(c, orderId)).status).toBe(409); // nothing to accept on this order
      const first = expectData<any>(await acknowledge(c, orderId), 201);
      const again = expectData<any>(await acknowledge(c, orderId), 201); // a repeated tap is harmless
      expect(again.acknowledgedAt).toBe(first.acknowledgedAt);
      const after = await details(c, orderId);
      expect(after.priceNotice.status).toBe('ACKNOWLEDGED');
      const steps = after.timeline.map((t: any) => t.status);
      expect(steps).toEqual(expect.arrayContaining(['PRICE_SET', 'PRICE_ACKNOWLEDGED']));
      expect(steps.filter((x: string) => x === 'PRICE_ACKNOWLEDGED')).toHaveLength(1);
      const admin = expectData<any>(await world.api('get', `/admin/orders/${orderId}`, { token: superAdmin.accessToken }));
      expect(admin.priceNotice.status).toBe('ACKNOWLEDGED');

      // the order placed while ON still waits for acceptance and gets its timer
      expectData(await price(waiting.itemId, 4000), 201);
      const w = await details(waiting.c, waiting.orderId);
      expect(w).toMatchObject({ status: 'READY_FOR_PICKUP', priceConfirmation: { status: 'AWAITING_CUSTOMER' }, priceNotice: null });
      expect(w.priceConfirmation.dueAt).not.toBeNull();
    } finally {
      await s.setConfig('PRICE_CONFIRMATION_REQUIRED', true);
    }
  });

  it('OFF, store custom request: the store can accept at once; the board still asks Operations for the price', async () => {
    const vendor = await s.vendor({ name: 'PD037 Vendor', serviceAreaId: area.id, lat: 30.421, lng: 31.561 });
    await s.assignSector(vendor, (await s.sector('PD037 Pharmacy', { customRequestsEnabled: true })).id);
    await s.setConfig('PRICE_CONFIRMATION_REQUIRED', false);
    try {
      const c = await s.customer();
      expectData(await world.api('post', '/cart/vendor-custom-items', { token: c.accessToken, body: { vendorBranchId: vendor.branchId, freeTextDescription: 'Panadol Extra' } }), 201);
      const order = await s.checkout(c, { lat: 30.425, lng: 31.565 });
      const segment = (await world.ds.query('SELECT id FROM order_vendor_segments WHERE order_id = $1', [order.id]))[0];
      const board = expectData<any>(await world.api('get', '/admin/operations/board', { token: superAdmin.accessToken }));
      expect((board.items ?? board).find((o: any) => o.id === order.id)?.priceHold).toBe('PRICE_NEEDED'); // not held: the store keeps its actions
      await world.app.get(OpsAlertsService).raiseNewOrder(world.ds.manager, { id: order.id, orderNumber: order.orderNumber });
      const alerts = expectData<any[]>(await world.api('get', '/admin/ops-alerts', { token: superAdmin.accessToken }));
      const alert = alerts.find((x) => x.orderId === order.id);
      expect(alert.priceHold).toBe('PRICE_NEEDED');
      expect(alert.pendingParts.length).toBeGreaterThan(0); // "accept for the store" stays offered
      const res = await world.api('patch', `/vendor/orders/segments/${segment.id}/status`, { token: vendor.manager.accessToken, body: { status: 'CONFIRMED' } });
      expect(res.status).toBeLessThan(300);
      const itemId = (await details(c, order.id)).segments[0].items[0].id;
      expectData(await price(itemId, 4000), 201);
      expect((await details(c, order.id)).priceNotice.status).toBe('PRICE_SET');
      const after = expectData<any>(await world.api('get', '/admin/operations/board', { token: superAdmin.accessToken }));
      expect((after.items ?? after).find((o: any) => o.id === order.id)?.priceHold ?? null).toBeNull();
    } finally {
      await s.setConfig('PRICE_CONFIRMATION_REQUIRED', true);
    }
  });
});
