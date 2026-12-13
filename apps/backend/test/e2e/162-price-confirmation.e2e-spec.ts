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

  it('PD-038: a driver is sent at once; the driver cannot price; the pickup waits for Operations\' price and the customer\'s acceptance', async () => {
    const { c, orderId, itemId } = await hatlyOrder();
    // PD-038 (owner 2026-12-13): not held — ready for a driver at once, the price still to enter.
    expect(await details(c, orderId)).toMatchObject({ status: 'READY_FOR_PICKUP', priceConfirmation: { status: 'PRICING', dueAt: null } });
    expect((await world.api('post', `/orders/${orderId}/price/accept`, { token: c.accessToken, body: {} })).body.error.details.code).toBe('PRICE_NOT_READY');

    const driver = await s.driver({ lat: 30.4212, lng: 31.5612 });
    const refused = await world.api('post', `/driver/order-items/${itemId}/purchase-amount`, { token: driver.accessToken, body: { amountMinor: 5000 } });
    expect(refused.status).toBe(403);
    expect(refused.body.error.details.code).toBe('PRICE_SET_BY_OPERATIONS');
    // The driver can be assigned now, but cannot leave the shop before the price is entered…
    expectData(await world.api('post', `/admin/orders/${orderId}/assign-driver`, { token: superAdmin.accessToken, body: { driverId: driver.driverId } }), 201);
    const delivery = expectData<any[]>(await world.api('get', '/driver/deliveries', { token: driver.accessToken })).find((d) => d.orderId === orderId);
    const pickup = () => world.api('patch', `/driver/deliveries/${delivery.id}/status`, { token: driver.accessToken, body: { status: 'PICKED_UP' } });
    const unpriced = await pickup();
    expect(unpriced.status).toBe(409);
    expect(unpriced.body.error.details.code).toBe('PRICE_NOT_ENTERED');

    const before = Date.now();
    expectData(await price(itemId, 5000), 201);
    const waiting = await details(c, orderId);
    expect(waiting).toMatchObject({ status: 'ASSIGNED_TO_DRIVER', priceConfirmation: { status: 'AWAITING_CUSTOMER' } });
    // …nor before the customer accepted it (switch ON).
    const notAccepted = await pickup();
    expect(notAccepted.status).toBe(409);
    expect(notAccepted.body.error.details.code).toBe('PRICE_NOT_CONFIRMED');
    const due = new Date(waiting.priceConfirmation.dueAt).getTime() - before;
    expect(due).toBeGreaterThan(9 * 60_000);
    expect(due).toBeLessThan(11 * 60_000);
    const notes = await world.ds.query(`SELECT type FROM customer_notifications WHERE order_id = $1 AND type = 'ORDER_PRICE_READY'`, [orderId]);
    expect(notes).toHaveLength(1);

    expectData(await accept(c, orderId), 201);
    expectData(await accept(c, orderId), 201); // a repeated tap is harmless
    const after = await details(c, orderId);
    expect(after.priceConfirmation.status).toBe('ACCEPTED');
    expect((await orderRow(orderId)).status).toBe('ASSIGNED_TO_DRIVER'); // still with its driver; the pickup is now allowed
    expect(after.customerCanCancel).toBe(true); // an Operations price is not a purchase: the customer may still cancel before pickup
    // UAT 2026-11-28: the price steps are in the timeline; a Hatly order has no store, so the store steps are not shown
    const steps = after.timeline.map((t: any) => t.status);
    expect(steps).toEqual(expect.arrayContaining(['PENDING', 'PRICE_SET', 'PRICE_ACCEPTED']));
    expect(steps).not.toContain('READY_FOR_PICKUP');
    // Owner UAT 2026-11-29: the driver sees the customer's address details ON the route end that is the delivery address.
    expect(delivery.serviceRoute.destination).toMatchObject({ source: 'ADDRESS', address: { line1: 'Customer Home' } });
    expect(delivery.serviceRoute.origin.address).toBeUndefined(); // a place the customer chose (not one of their addresses)
    const list = expectData<any>(await world.api('get', '/orders', { token: c.accessToken }));
    expect((list.data ?? list).find((o: any) => o.id === orderId).serviceRequestNames).toEqual(['Corner Pharmacy']);
    expectData(await pickup()); // priced and accepted: the driver leaves the shop
  });

  it('PD-038: Operations accept the price for the customer (recorded as Operations), or record the decline (the order is cancelled)', async () => {
    const one = await hatlyOrder();
    const forCustomer = (id: string, what: 'accept' | 'decline') => world.api('post', `/admin/orders/${id}/price/${what}-for-customer`, { token: superAdmin.accessToken, body: what === 'decline' ? { note: 'by phone' } : {} });
    expect((await forCustomer(one.orderId, 'accept')).body.error.details.code).toBe('PRICE_NOT_READY'); // nothing to accept yet
    expectData(await price(one.itemId, 3000), 201);
    expectData(await forCustomer(one.orderId, 'accept'), 201);
    const row = await orderRow(one.orderId);
    expect(row.price_confirmed_at).not.toBeNull();
    expect(row.price_confirmed_by_user_id).toBe(superAdmin.id);
    const timeline = (await details(one.c, one.orderId)).timeline;
    expect(timeline.find((t: any) => t.status === 'PRICE_ACCEPTED')).toMatchObject({ actorRole: 'ADMIN' });
    expect((await forCustomer(one.orderId, 'decline')).body.error.details.code).toBe('PRICE_ALREADY_ACCEPTED');

    const two = await hatlyOrder();
    expectData(await price(two.itemId, 3000), 201);
    expectData(await forCustomer(two.orderId, 'decline'), 201);
    const declined = await orderRow(two.orderId);
    expect(declined.status).toBe('CANCELLED');
    expect(declined.cancellation_reason).toMatch(/^PRICE_DECLINED/);
    // Customer-side routes stay the customer's own: Operations need their own permission (an ordinary customer is refused).
    expect((await world.api('post', `/admin/orders/${two.orderId}/price/accept-for-customer`, { token: two.c.accessToken, body: {} })).status).toBe(403);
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

  it('PD-038: a store custom request at an AUTO store is accepted at once; "Enter the price" next to the store actions; READY waits for the price and acceptance', async () => {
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
    expect((board.items ?? board).find((o: any) => o.id === order.id)?.priceHold).toBe('PRICE_NEEDED');
    expect(segment.status).toBe('CONFIRMED'); // automatic acceptance is not held any more
    await world.app.get(OpsAlertsService).raiseNewOrder(world.ds.manager, { id: order.id, orderNumber: order.orderNumber });
    const alerts = expectData<any[]>(await world.api('get', '/admin/ops-alerts', { token: superAdmin.accessToken }));
    expect(alerts.find((a) => a.orderId === order.id)).toMatchObject({ priceHold: 'PRICE_NEEDED' });
    const go = (status: string) => world.api('patch', `/vendor/orders/segments/${segment.id}/status`, { token: vendor.manager.accessToken, body: { status } });
    expectData(await go('PREPARING'));
    expect((await go('READY_FOR_PICKUP')).body.error?.details?.code).toBe('UNPRICED_CUSTOM_ITEMS_REMAIN');

    const itemId = (await details(c, order.id)).segments[0].items[0].id;
    expectData(await price(itemId, 4000), 201); // Operations, on behalf of the store
    expect((await go('READY_FOR_PICKUP')).body.error?.details?.code).toBe('PRICE_NOT_CONFIRMED');
    const waiting = expectData<any>(await world.api('get', '/admin/operations/board', { token: superAdmin.accessToken }));
    expect((waiting.items ?? waiting).find((o: any) => o.id === order.id)?.priceHold).toBe('AWAITING_CUSTOMER');
    expectData(await accept(c, order.id), 201);
    expectData(await go('READY_FOR_PICKUP'));
    await world.ds.query(`UPDATE vendor_branches SET acceptance_mode = 'VENDOR' WHERE id = $1`, [vendor.branchId]);
  });

  describe('owner 2026-12-13: an order from two stores, one with a custom request', () => {
    let menuVendor: VendorFixture;
    let productId: string;
    let customStoreProductId: string;
    beforeAll(async () => {
      const [{ service_area_id: areaId }] = await world.ds.query('SELECT service_area_id FROM vendor_branches WHERE id = $1', [vendor.branchId]);
      menuVendor = await s.vendor({ name: 'Menu Only Store', serviceAreaId: areaId, lat: 30.4215, lng: 31.5615 });
      productId = (await s.product(menuVendor, { priceMinor: 10000, inventoryMode: 'OPEN' })).id;
      customStoreProductId = (await s.product(vendor, { priceMinor: 5000, inventoryMode: 'OPEN' })).id;
    });
    const twoStoreOrder = async () => {
      const c = await s.customer();
      await s.addToCart(c, productId, 1);
      expectData(await world.api('post', '/cart/vendor-custom-items', { token: c.accessToken, body: { vendorBranchId: vendor.branchId, freeTextDescription: 'Panadol Extra' } }), 201);
      const order = await s.checkout(c, home);
      const segs: Array<{ id: string; vendor_branch_id: string }> = await world.ds.query('SELECT id, vendor_branch_id FROM order_vendor_segments WHERE order_id = $1', [order.id]);
      const menuSeg = segs.find((g) => g.vendor_branch_id === menuVendor.branchId)!.id;
      const customSeg = segs.find((g) => g.vendor_branch_id === vendor.branchId)!.id;
      const go = (who: VendorFixture, segId: string, status: string) => world.api('patch', `/vendor/orders/segments/${segId}/status`, { token: who.manager.accessToken, body: { status } });
      const d = await details(c, order.id);
      const itemId = d.segments.flatMap((g: any) => g.items).find((i: any) => i.productId == null).id as string;
      return { c, order, menuSeg, customSeg, go, itemId };
    };

    it('the menu-only store marks Ready while the price waits; a decline cancels ONLY the custom-request store and the rest continues', async () => {
      const { c, order, menuSeg, customSeg, go, itemId } = await twoStoreOrder();
      for (const st of ['CONFIRMED', 'PREPARING', 'READY_FOR_PICKUP']) expectData(await go(menuVendor, menuSeg, st)); // not held by the other store's price
      expectData(await go(vendor, customSeg, 'CONFIRMED'));
      expectData(await go(vendor, customSeg, 'PREPARING'));
      expectData(await price(itemId, 4000), 201);
      expect((await go(vendor, customSeg, 'READY_FOR_PICKUP')).body.error?.details?.code).toBe('PRICE_NOT_CONFIRMED'); // the custom store still waits
      const waiting = await details(c, order.id);
      expect(waiting.priceConfirmation).toMatchObject({ status: 'AWAITING_CUSTOMER', declineCancels: 'PART', declineStores: ['VN09 Vendor'] });
      const totalBefore = Number((await orderRow(order.id)).total_minor);

      const res = expectData<any>(await decline(c, order.id), 201);
      expect(res).toMatchObject({ scope: 'PART', cancelledSegmentIds: [customSeg], removedItemIds: [] });
      // A code the apps turn into their own sentence (never the English details).
      const [hist] = await world.ds.query(`SELECT reason FROM order_vendor_segment_events WHERE segment_id = $1 AND to_status = 'CANCELLED'`, [customSeg]);
      expect(hist.reason).toMatch(/^PRICE_DECLINED: /);
      const after = await orderRow(order.id);
      expect(after.status).not.toBe('CANCELLED');
      expect(after.requires_price_confirmation).toBe(false);
      expect(after.price_confirmation_due_at).toBeNull();
      const segs = await world.ds.query('SELECT id, status FROM order_vendor_segments WHERE order_id = $1', [order.id]);
      expect(segs.find((g: any) => g.id === customSeg).status).toBe('CANCELLED');
      expect(segs.find((g: any) => g.id === menuSeg).status).toBe('READY_FOR_PICKUP');
      expect(Number(after.subtotal_minor)).toBe(10000); // the custom request's 40 EGP left the order
      expect(Number(after.total_minor)).toBeLessThan(totalBefore - 4000 + 1);
      const notes = await world.ds.query(`SELECT type FROM customer_notifications WHERE order_id = $1 AND type = 'ORDER_PART_CANCELLED'`, [order.id]);
      expect(notes).toHaveLength(1);
      expect((await details(c, order.id)).priceConfirmation).toBeNull(); // nothing is waited for any more
    });

    it('the acceptance time running out also cancels only the custom-request store', async () => {
      const { order, menuSeg, customSeg, itemId } = await twoStoreOrder();
      expectData(await price(itemId, 4000), 201);
      await world.ds.query(`UPDATE orders SET price_confirmation_due_at = now() - interval '1 minute' WHERE id = $1`, [order.id]);
      const swept = await world.app.get(PriceConfirmationService).cancelExpired();
      expect(swept.cancelled).toContain(order.id);
      const segs = await world.ds.query('SELECT id, status FROM order_vendor_segments WHERE order_id = $1', [order.id]);
      expect(segs.find((g: any) => g.id === customSeg).status).toBe('CANCELLED');
      expect(segs.find((g: any) => g.id === menuSeg).status).not.toBe('CANCELLED');
      expect((await orderRow(order.id)).status).not.toBe('CANCELLED');
    });

    it('owner test 2026-12-13: a store with menu items AND a custom item — a decline removes ONLY the custom item; that store and the other continue', async () => {
      const c = await s.customer();
      await s.addToCart(c, productId, 1); // 100 EGP at the menu-only store
      await s.addToCart(c, customStoreProductId, 1); // 50 EGP at the store with the custom request
      expectData(await world.api('post', '/cart/vendor-custom-items', { token: c.accessToken, body: { vendorBranchId: vendor.branchId, freeTextDescription: 'Panadol Extra' } }), 201);
      const order = await s.checkout(c, home);
      const segs0: Array<{ id: string; vendor_branch_id: string }> = await world.ds.query('SELECT id, vendor_branch_id FROM order_vendor_segments WHERE order_id = $1', [order.id]);
      const mixedSeg = segs0.find((g) => g.vendor_branch_id === vendor.branchId)!.id;
      const d = await details(c, order.id);
      const itemId = d.segments.flatMap((g: any) => g.items).find((i: any) => i.productId == null).id as string;
      expectData(await price(itemId, 4000), 201);
      expect((await details(c, order.id)).priceConfirmation).toMatchObject({ declineCancels: 'PART', declineSegmentIds: [mixedSeg] });
      const totalBefore = Number((await orderRow(order.id)).total_minor);

      expect(expectData<any>(await decline(c, order.id), 201)).toMatchObject({ scope: 'PART', cancelledSegmentIds: [], removedItemIds: [itemId] });
      const after = await orderRow(order.id);
      expect(after.status).not.toBe('CANCELLED');
      expect(after.requires_price_confirmation).toBe(false);
      expect(Number(after.subtotal_minor)).toBe(15000); // only the custom item's 40 EGP left
      expect(Number(after.total_minor)).toBe(totalBefore - 4000); // the delivery fee is unchanged (both stores remain)
      const segs = await world.ds.query('SELECT id, status, subtotal_minor FROM order_vendor_segments WHERE order_id = $1', [order.id]);
      expect(segs.every((g: any) => g.status !== 'CANCELLED')).toBe(true);
      expect(Number(segs.find((g: any) => g.id === mixedSeg).subtotal_minor)).toBe(5000);
      const [item] = await world.ds.query('SELECT removed_at, removed_amount_minor FROM order_items WHERE id = $1', [itemId]);
      expect(item.removed_at).not.toBeNull();
      expect(Number(item.removed_amount_minor)).toBe(4000);
      // The customer sees what was removed (the custom request's own words), and the store is told to prepare without it.
      const seg = (await details(c, order.id)).segments.find((g: any) => g.id === mixedSeg);
      expect(seg.removedItems).toEqual([expect.objectContaining({ freeTextDescriptionSnapshot: 'Panadol Extra', removedAmountMinor: 4000 })]);
      expect(seg.items.map((i: any) => i.productId)).toEqual([customStoreProductId]);
      const alerts = await world.ds.query(`SELECT 1 FROM staff_notifications WHERE order_id = $1 AND category = 'VENDOR_ITEMS_REMOVED'`, [order.id]);
      expect(alerts.length).toBeGreaterThan(0);
    });

    it('one store with menu items and a custom item: a decline removes the custom item and the order continues', async () => {
      const c = await s.customer();
      await s.addToCart(c, customStoreProductId, 1);
      expectData(await world.api('post', '/cart/vendor-custom-items', { token: c.accessToken, body: { vendorBranchId: vendor.branchId, freeTextDescription: 'Vitamin D' } }), 201);
      const order = await s.checkout(c, home);
      const itemId = (await details(c, order.id)).segments[0].items.find((i: any) => i.productId == null).id as string;
      expectData(await price(itemId, 3000), 201);
      // Two declines at the same moment (a double tap, or the customer and Operations): the item leaves once, never twice.
      const both = await Promise.all([decline(c, order.id), decline(c, order.id)]);
      const ok = both.filter((r: any) => r.status === 201);
      expect(ok).toHaveLength(1);
      expect(ok[0].body.data).toMatchObject({ scope: 'PART', removedItemIds: [itemId] });
      expect(both.find((r: any) => r.status !== 201)!.status).toBe(409);
      const after = await orderRow(order.id);
      expect(after.status).not.toBe('CANCELLED');
      expect(Number(after.subtotal_minor)).toBe(5000);
      // Nothing waits for a price any more: the store prepares the menu item and marks it Ready.
      const [{ id: segId }] = await world.ds.query('SELECT id FROM order_vendor_segments WHERE order_id = $1', [order.id]);
      for (const st of ['CONFIRMED', 'PREPARING', 'READY_FOR_PICKUP']) {
        expectData(await world.api('patch', `/vendor/orders/segments/${segId}/status`, { token: vendor.manager.accessToken, body: { status: st } }));
      }
    });

    it('owner 2026-12-13: the time running out removes only the custom item, and the customer is told (in-app and push)', async () => {
      const c = await s.customer();
      await s.addToCart(c, customStoreProductId, 1);
      expectData(await world.api('post', '/cart/vendor-custom-items', { token: c.accessToken, body: { vendorBranchId: vendor.branchId, freeTextDescription: 'Zinc' } }), 201);
      const order = await s.checkout(c, home);
      const itemId = (await details(c, order.id)).segments[0].items.find((i: any) => i.productId == null).id as string;
      expectData(await price(itemId, 2500), 201);
      await world.ds.query(`UPDATE orders SET price_confirmation_due_at = now() - interval '1 minute' WHERE id = $1`, [order.id]);
      await world.app.get(PriceConfirmationService).cancelExpired();
      expect((await orderRow(order.id)).status).not.toBe('CANCELLED');
      const notes = await world.ds.query(`SELECT 1 FROM customer_notifications WHERE order_id = $1 AND type = 'ORDER_CUSTOM_ITEMS_REMOVED'`, [order.id]);
      expect(notes).toHaveLength(1);
      const pushes = await world.ds.query(`SELECT 1 FROM notification_outbox WHERE event_key = $1`, [`customer:custom-items-removed:${order.id}`]);
      expect(pushes).toHaveLength(1);
    });

    it('a customer who declines themselves gets no extra message (they did it)', async () => {
      const c = await s.customer();
      await s.addToCart(c, customStoreProductId, 1);
      expectData(await world.api('post', '/cart/vendor-custom-items', { token: c.accessToken, body: { vendorBranchId: vendor.branchId, freeTextDescription: 'Iron' } }), 201);
      const order = await s.checkout(c, home);
      const itemId = (await details(c, order.id)).segments[0].items.find((i: any) => i.productId == null).id as string;
      expectData(await price(itemId, 2500), 201);
      expectData(await decline(c, order.id), 201);
      expect(await world.ds.query(`SELECT 1 FROM customer_notifications WHERE order_id = $1 AND type = 'ORDER_CUSTOM_ITEMS_REMOVED'`, [order.id])).toHaveLength(0);
    });

    it('a single store with a custom request is still cancelled whole', async () => {
      const c = await s.customer();
      expectData(await world.api('post', '/cart/vendor-custom-items', { token: c.accessToken, body: { vendorBranchId: vendor.branchId, freeTextDescription: 'Vitamin C' } }), 201);
      const order = await s.checkout(c, home);
      const itemId = (await details(c, order.id)).segments[0].items[0].id;
      expectData(await price(itemId, 2000), 201);
      expect((await details(c, order.id)).priceConfirmation).toMatchObject({ declineCancels: 'ORDER', declineStores: [] });
      expect(expectData<any>(await decline(c, order.id), 201)).toMatchObject({ scope: 'ORDER' });
      expect((await orderRow(order.id)).status).toBe('CANCELLED');
    });
  });
});

