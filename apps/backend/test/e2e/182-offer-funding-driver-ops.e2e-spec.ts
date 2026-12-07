/**
 * PD-027 (owner 2026-12-07) over real HTTP:
 *  - who pays a store offer: STORE (the driver pays the store less at pickup), HATLY (store paid in full, Hatly's cost), SHARED (store paid
 *    in full, its share owed at its settlement); the "Hatly-funded discount" ledger only ever carries Hatly's part;
 *  - Buy X get Y: the cheapest piece gets the discount, recorded per order item;
 *  - a Hatly deal that a store shares: the store's part is owed at its settlement, and a cancellation gives back only Hatly's part;
 *  - the driver sees what to pay each store and what to collect from the customer, and picks up a multi-store order store by store;
 *  - store phone numbers (with a WhatsApp mark) for Operations.
 */
import { bootWorld, World } from './support/world';
import { Scenario, Actor, VendorFixture, expectData } from './support/actors';
import { AutomaticDispatchService } from '../../src/modules/delivery/automatic-dispatch.service';

const HOUR = 3_600_000;
const window = () => ({ startAt: new Date(Date.now() - HOUR).toISOString(), endAt: new Date(Date.now() + 24 * HOUR).toISOString() });

describe('E2E — offer funding, Buy X get Y, per-store pickup, store phones (PD-027)', () => {
  let world: World;
  let s: Scenario;
  let area: { id: string; lat: number; lng: number };
  let admin: Actor;
  const home = { lat: 30.425, lng: 31.565 };
  const api = (method: 'get' | 'post' | 'put' | 'patch', a: Actor, path: string, body?: unknown) => world.api(method, path, { token: a.accessToken, body });
  const createOffer = (body: Record<string, unknown>) => api('post', admin, '/admin/offers', body);
  const hatlyEvent = async (orderId: string) =>
    (await world.ds.query(`SELECT amount_minor FROM financial_events WHERE order_id = $1 AND type = 'HATLY_FUNDED_OFFER_DISCOUNT_RECORDED'`, [orderId])).map((r: any) => Number(r.amount_minor));
  const segRow = async (orderId: string) => (await world.ds.query(`SELECT * FROM order_vendor_segments WHERE order_id = $1 ORDER BY created_at, id`, [orderId]));
  let n = 0;
  const vendor = (lat = 30.421, lng = 31.561) => s.vendor({ name: `Funding Store ${++n}`, serviceAreaId: area.id, lat, lng, commissionBasisPoints: 1000 });

  beforeAll(async () => {
    world = await bootWorld();
    s = new Scenario(world);
    await s.configureDeliveryPricing();
    area = await s.serviceArea({ radiusMeters: 50000 });
    admin = await s.superAdmin();
    await s.setConfig('VENDOR_SETTLEMENT_FREQUENCY', 'WEEKLY');
  });
  afterAll(async () => {
    try {
      expect(world.unhandledServerErrors()).toEqual([]);
    } finally {
      await world.close();
    }
  });

  it('a new store offer is paid by the store by default: the driver pays it less, and Hatly records no cost', async () => {
    const v = await vendor();
    const p = await s.product(v, { priceMinor: 20000, inventoryMode: 'OPEN' });
    const offer = expectData<any>(await createOffer({ vendorBranchId: v.branchId, name: 'Store 10', mechanism: 'SUBTOTAL_DISCOUNT', discountType: 'FIXED', discountValue: 2000, ...window() }), 201);
    expect(offer.fundedBy).toBe('STORE');
    const c = await s.customer();
    await s.addToCart(c, p.id, 1);
    const order = await s.checkout(c, home);
    expect(order.discountMinor).toBe(2000);
    const [seg] = await segRow(order.id);
    expect(Number(seg.store_paid_discount_minor)).toBe(2000);
    expect(Number(seg.store_share_owed_minor)).toBe(0);
    expect(await hatlyEvent(order.id)).toEqual([]);

    // the driver: pay the store 180, collect from the customer the order total
    await s.driver({ lat: 30.42, lng: 31.56 });
    await s.vendorPrepares(v, order.id);
    const d = await s.driverAssignedTo(order.id);
    const delivery = expectData<any[]>(await api('get', d, '/driver/deliveries')).find((x) => x.orderId === order.id);
    expect(delivery.segments[0].payStoreMinor).toBe(18000);
    expect(delivery.payStoresTotalMinor).toBe(18000);
    expect(delivery.collectFromCustomerMinor).toBe(order.amountDueMinor);
  });

  it('a SHARED offer: the store is paid in full and owes its share; Hatly records only its part', async () => {
    const v = await vendor();
    const p = await s.product(v, { priceMinor: 20000, inventoryMode: 'OPEN' });
    const bad = await createOffer({ vendorBranchId: v.branchId, name: 'Shared', mechanism: 'SUBTOTAL_DISCOUNT', fundedBy: 'SHARED', discountType: 'FIXED', discountValue: 4000, ...window() });
    expect(bad.body.error?.details?.code).toBe('MISSING_STORE_SHARE');
    expectData(await createOffer({ vendorBranchId: v.branchId, name: 'Shared', mechanism: 'SUBTOTAL_DISCOUNT', fundedBy: 'SHARED', storeSharePercent: 25, discountType: 'FIXED', discountValue: 4000, ...window() }), 201);
    const c = await s.customer();
    await s.addToCart(c, p.id, 1);
    const order = await s.checkout(c, home);
    const [seg] = await segRow(order.id);
    expect(Number(seg.store_paid_discount_minor)).toBe(0);
    expect(Number(seg.store_share_owed_minor)).toBe(1000);
    expect(await hatlyEvent(order.id)).toEqual([3000]);

    // delivered → the store's closing: commission on the FULL amount (owner answer 4) plus its share of the discount
    await s.driver({ lat: 30.42, lng: 31.56 });
    await s.vendorPrepares(v, order.id);
    const d = await s.driverAssignedTo(order.id);
    const delivery = expectData<any[]>(await api('get', d, '/driver/deliveries')).find((x) => x.orderId === order.id);
    expect(delivery.segments[0].payStoreMinor).toBe(20000); // paid in full at pickup
    const step = (status: string, extra: Record<string, unknown> = {}) => api('patch', d, `/driver/deliveries/${delivery.id}/status`, { status, ...extra });
    expectData(await step('PICKED_UP'));
    expectData(await step('ON_THE_WAY'));
    expectData(await step('DELIVERED', { proofPhotoUrl: await s.uploadFakePhoto(d.accessToken), recipientName: 'Mona' }));
    const preview = expectData<any>(await api('get', admin, `/admin/settlement/vendor-branches/${v.branchId}/close-preview`));
    expect(preview.lines).toHaveLength(1);
    expect(preview.lines[0]).toMatchObject({ segmentSubtotalMinor: 20000, commissionMinor: 2000, storeShareOwedMinor: 1000, storePaidDiscountMinor: 0 });
    expect(preview.totals).toMatchObject({ commissionOwedByVendorMinor: 2000, storeShareOwedMinor: 1000, dueFromVendorMinor: 3000 });
    const closed = expectData<any>(await api('post', admin, `/admin/settlement/vendor-branches/${v.branchId}/close`, { previewToken: preview.previewToken }), 201);
    const detail = expectData<any>(await api('get', admin, `/admin/settlements/vendor-periods/${closed.id}`));
    expect(detail.period ?? detail).toMatchObject({ dueMinor: 3000, storeShareOwedMinor: 1000 });
  });

  it('Buy 1 get 1 at 50%: the cheapest piece gets the discount, on its order line', async () => {
    const v = await vendor();
    const a = await s.product(v, { name: 'Big', priceMinor: 10000, inventoryMode: 'OPEN' });
    const b = await s.product(v, { name: 'Small', priceMinor: 6000, inventoryMode: 'OPEN' });
    const missing = await createOffer({ vendorBranchId: v.branchId, name: 'BOGO', mechanism: 'BUY_X_GET_Y', ...window() });
    expect(missing.body.error?.details?.code).toBe('MISSING_BUY_X_GET_Y_FIELDS');
    const offer = expectData<any>(await createOffer({ vendorBranchId: v.branchId, name: '2nd at half', mechanism: 'BUY_X_GET_Y', buyQuantity: 1, getQuantity: 1, getDiscountPercent: 50, fundedBy: 'HATLY', ...window() }), 201);
    const c = await s.customer();
    const one = await s.addToCart(c, a.id, 1);
    expect(one.groups[0].buyXGetYHints?.[0]).toMatchObject({ offerId: offer.id, piecesInBasket: 1, piecesToNextRound: 1 });
    const cart = await s.addToCart(c, b.id, 1);
    const smallLine = cart.groups[0].items.find((i: any) => i.productId === b.id);
    expect(smallLine).toMatchObject({ offerMechanism: 'BUY_X_GET_Y', offerDiscountAmountMinor: 3000 });
    const order = await s.checkout(c, home);
    expect(order.discountMinor).toBe(3000);
    const rows = await world.ds.query(`SELECT mechanism_snapshot, discount_applied_minor, order_item_id FROM offer_consumptions WHERE order_id = $1`, [order.id]);
    expect(rows).toEqual([expect.objectContaining({ mechanism_snapshot: 'BUY_X_GET_Y', discount_applied_minor: 3000 })]);
    expect(await hatlyEvent(order.id)).toEqual([3000]);
  });

  it('a store-paid Buy X get Y: the driver pays the store less; cancelling releases the store part', async () => {
    const v = await vendor();
    const a = await s.product(v, { name: 'Pizza', priceMinor: 10000, inventoryMode: 'OPEN' });
    expectData(await createOffer({ vendorBranchId: v.branchId, name: 'BOGO', mechanism: 'BUY_X_GET_Y', buyQuantity: 1, getQuantity: 1, getDiscountPercent: 100, ...window() }), 201);
    const c = await s.customer();
    await s.addToCart(c, a.id, 2);
    const order = await s.checkout(c, home);
    expect(order.discountMinor).toBe(10000);
    expect(Number((await segRow(order.id))[0].store_paid_discount_minor)).toBe(10000);
    expect(await hatlyEvent(order.id)).toEqual([]);
    expectData(await api('post', admin, `/admin/orders/${order.id}/cancel`, { reasonCode: 'OTHER' }), 201);
    expect(Number((await segRow(order.id))[0].store_paid_discount_minor)).toBe(0);
  });

  it('a Hatly deal a store shares: the store owes its share; cancelling gives back only Hatly\'s part', async () => {
    const v = await vendor();
    const p = await s.product(v, { priceMinor: 30000, inventoryMode: 'OPEN' });
    const promo = expectData<any>(
      await api('post', admin, '/admin/promotions', {
        name: 'Hatly 10%', kind: 'AUTOMATIC', target: 'ITEMS', discountType: 'PERCENTAGE', discountValue: 10, scopeType: 'ALL',
        startsAt: window().startAt, endsAt: window().endAt, stackable: true, storeShares: [{ vendorBranchId: v.branchId, sharePercent: 40 }],
      }),
      201,
    );
    expect(promo.storeShares).toEqual([{ vendorBranchId: v.branchId, sharePercent: 40 }]);
    const c = await s.customer();
    await s.addToCart(c, p.id, 1);
    const order = await s.checkout(c, home);
    expect(order.discountMinor).toBe(3000);
    const [seg] = await segRow(order.id);
    expect(Number(seg.store_share_owed_minor)).toBe(1200);
    expect(await hatlyEvent(order.id)).toEqual([1800]);
    const [red] = await world.ds.query(`SELECT store_share_minor FROM promotion_redemptions WHERE order_id = $1`, [order.id]);
    expect(Number(red.store_share_minor)).toBe(1200);

    expectData(await api('post', admin, `/admin/orders/${order.id}/cancel`, { reasonCode: 'OTHER', reasonText: 'test' }), 201);
    const restored = await world.ds.query(`SELECT amount_minor FROM financial_events WHERE order_id = $1 AND type = 'HATLY_FUNDED_OFFER_DISCOUNT_RESTORED'`, [order.id]);
    expect(restored.map((r: any) => Number(r.amount_minor))).toEqual([1800]);
  });

  it('a two-store order is picked up store by store; "on the way" only after the last store', async () => {
    const v1 = await vendor(30.421, 31.561);
    const v2 = await vendor(30.431, 31.571);
    const p1 = await s.product(v1, { priceMinor: 12000, inventoryMode: 'OPEN' });
    const p2 = await s.product(v2, { priceMinor: 8000, inventoryMode: 'OPEN' });
    const c = await s.customer();
    await s.addToCart(c, p1.id, 1);
    await s.addToCart(c, p2.id, 1);
    const order = await s.checkout(c, home);
    await s.driver({ lat: 30.42, lng: 31.56 });
    await s.vendorPrepares(v1, order.id);
    await s.vendorPrepares(v2, order.id);
    const d = await s.driverAssignedTo(order.id);
    const delivery = expectData<any[]>(await api('get', d, '/driver/deliveries')).find((x) => x.orderId === order.id);
    const [sA, sB] = delivery.segments;
    const first = expectData<any>(await api('post', d, `/driver/deliveries/${delivery.id}/segments/${sA.id}/picked-up`), 201);
    expect(first).toEqual({ orderStatus: 'ASSIGNED_TO_DRIVER', storesLeft: 1 });
    expect(expectData<any>(await api('post', d, `/driver/deliveries/${delivery.id}/segments/${sA.id}/picked-up`), 201).storesLeft).toBe(1); // a repeat is harmless
    expect((await api('patch', d, `/driver/deliveries/${delivery.id}/status`, { status: 'ON_THE_WAY' })).status).toBeGreaterThanOrEqual(400);
    const last = expectData<any>(await api('post', d, `/driver/deliveries/${delivery.id}/segments/${sB.id}/picked-up`), 201);
    expect(last).toEqual({ orderStatus: 'PICKED_UP', storesLeft: 0 });
    expectData(await api('patch', d, `/driver/deliveries/${delivery.id}/status`, { status: 'ON_THE_WAY' }));
    const segs = await segRow(order.id);
    expect(segs.every((x: any) => x.picked_up_at)).toBe(true);
    const view = expectData<any[]>(await api('get', d, '/driver/deliveries')).find((x) => x.orderId === order.id);
    expect(view.segments.every((x: any) => x.pickedUpAt)).toBe(true);
  });

  it('early dispatch: a store that is ready is picked up while the other store still prepares; the last one once the order is assigned', async () => {
    await s.setConfig('EARLY_DISPATCH_ENABLED', true);
    await s.setConfig('AUTOMATIC_DISPATCH_ENABLED', true);
    await s.setConfig('DISPATCH_ASSIGNMENT_LEAD_TIME_MINUTES', 10);
    try {
      const v1 = await vendor(30.421, 31.561);
      const v2 = await vendor(30.431, 31.571);
      const p1 = await s.product(v1, { priceMinor: 12000, inventoryMode: 'OPEN' });
      const p2 = await s.product(v2, { priceMinor: 8000, inventoryMode: 'OPEN' });
      const c = await s.customer();
      await s.addToCart(c, p1.id, 1);
      await s.addToCart(c, p2.id, 1);
      const order = await s.checkout(c, home);
      await s.driver({ lat: 30.42, lng: 31.56 });
      await s.vendorPrepares(v1, order.id);
      const v2view = expectData<any>(await api('get', v2.manager, `/vendor/orders/${order.id}`));
      for (const status of ['CONFIRMED', 'PREPARING']) expectData(await api('patch', v2.manager, `/vendor/orders/segments/${v2view.segments[0].id}/status`, { status }));
      await world.ds.query(`UPDATE order_vendor_segments SET expected_ready_at = now() + interval '5 minutes' WHERE order_id = $1 AND status = 'PREPARING'`, [order.id]);
      await world.app.get(AutomaticDispatchService).dispatchDueEarlyOrders();
      const d = await s.driverAssignedTo(order.id); // attached early, while store 2 prepares
      expect((await api('post', d, `/driver/deliveries/${(await world.ds.query('SELECT id FROM deliveries WHERE order_id = $1', [order.id]))[0].id}/acknowledge`)).status).toBeLessThan(300);
      const delivery = expectData<any[]>(await api('get', d, '/driver/deliveries')).find((x) => x.orderId === order.id);
      expect(['PENDING', 'CONFIRMED', 'PREPARING']).toContain(delivery.orderStatus);
      const ready = delivery.segments.find((x: any) => x.status === 'READY_FOR_PICKUP');
      const cooking = delivery.segments.find((x: any) => x.status !== 'READY_FOR_PICKUP');
      const early = expectData<any>(await api('post', d, `/driver/deliveries/${delivery.id}/segments/${ready.id}/picked-up`), 201);
      expect(early.storesLeft).toBe(1);
      const notReady = await api('post', d, `/driver/deliveries/${delivery.id}/segments/${cooking.id}/picked-up`);
      expect(notReady.body.error?.details?.code).toBe('INVALID_STATUS_FOR_PICKUP');
      expectData(await api('patch', v2.manager, `/vendor/orders/segments/${v2view.segments[0].id}/status`, { status: 'READY_FOR_PICKUP' }));
      const last = expectData<any>(await api('post', d, `/driver/deliveries/${delivery.id}/segments/${cooking.id}/picked-up`), 201);
      expect(last).toEqual({ orderStatus: 'PICKED_UP', storesLeft: 0 });
    } finally {
      await s.setConfig('EARLY_DISPATCH_ENABLED', false);
    }
  });

  it('store phones: saved per branch, WhatsApp marked, invalid numbers refused, shown on the admin order', async () => {
    const v = await vendor();
    const bad = await api('patch', admin, `/admin/vendor-branches/${v.branchId}`, { contactPhones: [{ number: 'abc', whatsapp: true }] });
    expect(bad.status).toBe(400);
    const saved = expectData<any>(
      await api('patch', admin, `/admin/vendor-branches/${v.branchId}`, { contactPhones: [{ number: '010 1234 5678', whatsapp: true, label: 'Manager' }, { number: '0225551234', whatsapp: false }] }),
    );
    expect(saved.contactPhones).toEqual([{ number: '01012345678', whatsapp: true, label: 'Manager' }, { number: '0225551234', whatsapp: false, label: null }]);
    const p = await s.product(v, { priceMinor: 5000, inventoryMode: 'OPEN' });
    const c = await s.customer();
    await s.addToCart(c, p.id, 1);
    const order = await s.checkout(c, home);
    const view = expectData<any>(await api('get', admin, `/admin/orders/${order.id}`));
    expect(view.segments[0].storeContact.phones[0]).toMatchObject({ number: '01012345678', whatsapp: true });
    expect(view.segments[0].payStoreMinor).toBe(5000);
  });
});
