/**
 * Owner decision 2026-12-14 (PD-046), over real HTTP: Operations set how many places a Hatly request covers, with the price.
 *  - Each place after the first adds the "Additional vendor delivery fee" (REGISTERED_VENDOR_ADDITIONAL_VENDOR_FEE_MINOR) to the
 *    delivery fee and the total; the customer and the admin see the count and the extra charge; the extra goes to the driver.
 *  - The count is set once, with the price (the price is final). Not allowed on a store's custom request.
 */
import { bootWorld, World } from './support/world';
import { Scenario, Actor, expectData, withQuoteToken } from './support/actors';
import { splitDriverCompensation } from '../../src/modules/finance/driver-compensation-split';

describe('E2E — PD-046 Hatly request: number of places', () => {
  let world: World;
  let s: Scenario;
  let superAdmin: Actor;
  let serviceAddress: Record<string, unknown>;
  let area: { id: string };
  const EXTRA_FEE = 500;
  const hatlyItem = { adHocPlaceName: 'Corner Pharmacy', adHocServiceType: 'BUY_FROM_PLACE', freeTextDescription: 'Panadol + bread', quantity: 1 };

  const orderRow = async (id: string) => (await world.ds.query('SELECT * FROM orders WHERE id = $1', [id]))[0];
  const details = async (c: Actor, id: string) => expectData<any>(await world.api('get', `/orders/${id}`, { token: c.accessToken }));
  const price = (itemId: string, amountMinor: number, places?: number) =>
    world.api('post', `/admin/orders/items/${itemId}/confirm-price`, { token: superAdmin.accessToken, body: places == null ? { amountMinor } : { amountMinor, places } });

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
    await s.setConfig('REGISTERED_VENDOR_ADDITIONAL_VENDOR_FEE_MINOR', EXTRA_FEE);
    // PD-046: the customer picks no From place — the fee is from the Hatly default start
    await s.setConfig('HATLY_SERVICE_DEFAULT_PICKUP_LOCATION', { latitude: 30.41, longitude: 31.55, label: 'Hatly start' });
  });
  afterAll(async () => {
    try {
      expect(world.unhandledServerErrors()).toEqual([]);
    } finally {
      await world.close();
    }
  });

  it('3 places add 2 × the extra-store fee to the delivery fee and the total; shown to customer and admin; the driver gets it', async () => {
    const { c, orderId, itemId } = await hatlyOrder();
    const before = await orderRow(orderId);
    const fee = Number(before.delivery_fee_minor);
    expect((await details(c, orderId)).hatlyPlaces).toBeNull();

    expectData(await price(itemId, 5000, 3), 201);
    const row = await orderRow(orderId);
    expect(Number(row.delivery_fee_minor)).toBe(fee + 2 * EXTRA_FEE);
    expect(Number(row.total_minor)).toBe(5000 + fee + 2 * EXTRA_FEE);
    expect(Number(row.amount_due_minor)).toBe(5000 + fee + 2 * EXTRA_FEE); // cash on delivery: the driver collects it all
    expect(row.delivery_fee_breakdown_snapshot.extraStops).toMatchObject({ places: 3, feeMinorUsed: EXTRA_FEE, chargeMinor: 2 * EXTRA_FEE, setByUserId: expect.any(String) });
    expect((await details(c, orderId)).hatlyPlaces).toEqual({ places: 3, extraPlaceFeeMinor: EXTRA_FEE, extraChargeMinor: 2 * EXTRA_FEE });
    // the same delivery-fee breakdown as a store order: trip fee + extra places (2)
    expect((await details(c, orderId)).deliveryBreakdown).toMatchObject({ baseFeeMinor: fee, additionalVendorFeeMinor: EXTRA_FEE, additionalVendorChargeMinor: 2 * EXTRA_FEE, vendorCount: 3, frozenTotalFeeMinor: fee + 2 * EXTRA_FEE, additionalKind: 'PLACES' });

    const admin = expectData<any>(await world.api('get', `/admin/orders/${orderId}`, { token: superAdmin.accessToken }));
    const calc = admin.segments[0].hatlyService.feeCalculation;
    expect(calc).toMatchObject({ places: 3, extraPlaceFeeMinorUsed: EXTRA_FEE, extraPlacesChargeMinor: 2 * EXTRA_FEE });

    const split = splitDriverCompensation(Number(row.delivery_fee_minor), row.delivery_fee_breakdown_snapshot);
    const base = Number(row.delivery_fee_breakdown_snapshot.baseFeeMinor);
    expect(split.driverCompensationMinor).toBe(Math.min(Number(row.delivery_fee_minor), base + 2 * EXTRA_FEE));
  });

  it('the count is set once, with the price: a later confirm cannot change it', async () => {
    const { c, orderId, itemId } = await hatlyOrder();
    const fee = Number((await orderRow(orderId)).delivery_fee_minor);
    expectData(await price(itemId, 5000, 2), 201);
    expect(Number((await orderRow(orderId)).delivery_fee_minor)).toBe(fee + EXTRA_FEE);
    expect((await price(itemId, 6000, 4)).status).toBe(409); // the price is final once recorded
    expect(Number((await orderRow(orderId)).delivery_fee_minor)).toBe(fee + EXTRA_FEE);
    expect((await details(c, orderId)).hatlyPlaces).toEqual({ places: 2, extraPlaceFeeMinor: EXTRA_FEE, extraChargeMinor: EXTRA_FEE });
  });

  it('a request with several items: the count is set once; a later item cannot wipe or change it', async () => {
    const c = await s.customer();
    expectData(await world.api('post', '/cart/adhoc-items', { token: c.accessToken, body: hatlyItem }), 201);
    const cart = expectData<any>(await world.api('get', '/cart', { token: c.accessToken }));
    expectData(await world.api('post', '/cart/adhoc-items', { token: c.accessToken, body: { cartVendorGroupId: cart.groups[0].id, freeTextDescription: 'Bread', quantity: 1 } }), 201);
    const res = await world.api('post', '/orders', { token: c.accessToken, body: await withQuoteToken(world, c.accessToken, { deliveryAddress: serviceAddress, paymentMethod: 'COD' }) });
    expect(res.status).toBe(201);
    const orderId = res.body.data.id as string;
    const [itemId, secondId] = (await details(c, orderId)).segments[0].items.map((i: any) => i.id as string);
    const second = { id: secondId };
    const fee = Number((await orderRow(orderId)).delivery_fee_minor);
    expectData(await price(itemId, 5000, 3), 201);
    expect((await price(second.id, 1000, 1)).body.error?.details?.code).toBe('HATLY_PLACES_ALREADY_SET');
    expectData(await price(second.id, 1000), 201); // no count: keeps the 3 places
    expect(Number((await orderRow(orderId)).delivery_fee_minor)).toBe(fee + 2 * EXTRA_FEE);
    expect((await details(c, orderId)).hatlyPlaces.places).toBe(3);
    // a repeat of the same price with another count is refused, not silently ignored
    expect((await price(itemId, 5000, 2)).status).toBe(409);
    expect(expectData<any>(await price(itemId, 5000, 3)).alreadyApplied).toBe(true);
  });

  it('a price without a count leaves the fee unchanged; a bad count is refused', async () => {
    const { orderId, itemId } = await hatlyOrder();
    const fee = Number((await orderRow(orderId)).delivery_fee_minor);
    expect((await price(itemId, 5000, 0)).status).toBe(400);
    expect((await price(itemId, 5000, 11)).status).toBe(400);
    expectData(await price(itemId, 5000), 201);
    expect(Number((await orderRow(orderId)).delivery_fee_minor)).toBe(fee);
  });

  it('a store custom request cannot carry a number of places', async () => {
    const vendor = await s.vendor({ name: 'PD046 Vendor', serviceAreaId: area.id, lat: 30.421, lng: 31.561 });
    await s.assignSector(vendor, (await s.sector('PD046 Pharmacy', { customRequestsEnabled: true })).id);
    const c = await s.customer();
    expectData(await world.api('post', '/cart/vendor-custom-items', { token: c.accessToken, body: { vendorBranchId: vendor.branchId, freeTextDescription: 'Panadol Extra' } }), 201);
    const order = await s.checkout(c, { lat: 30.425, lng: 31.565 });
    const itemId = (await details(c, order.id)).segments[0].items[0].id;
    const res = await price(itemId, 4000, 2);
    expect(res.status).toBe(400);
    expect(res.body.error.details.code).toBe('HATLY_PLACES_NOT_ALLOWED');
  });

  it('on its own: a request delivered without a price (switch OFF) still charges its extra places; the driver collects them', async () => {
    await s.setConfig('PRICE_CONFIRMATION_REQUIRED', false);
    try {
      const { orderId, itemId } = await hatlyOrder();
      const fee = Number((await orderRow(orderId)).delivery_fee_minor);
      const setPlaces = (places: number) => world.api('post', `/admin/orders/items/${itemId}/hatly-places`, { token: superAdmin.accessToken, body: { places } });
      expect((await setPlaces(0)).status).toBe(400); // 1 to 10
      expectData(await setPlaces(3), 201);
      const row = await orderRow(orderId);
      expect(Number(row.delivery_fee_minor)).toBe(fee + 2 * EXTRA_FEE);
      expect((await setPlaces(4)).body.error.details.code).toBe('HATLY_PLACES_ALREADY_SET');
      const driver = await s.driver({ lat: 30.4215, lng: 31.5615 });
      expectData(await world.api('post', `/admin/orders/${orderId}/assign-driver`, { token: superAdmin.accessToken, body: { driverId: driver.driverId } }), 201);
      const delivery = expectData<any[]>(await world.api('get', '/driver/deliveries', { token: driver.accessToken })).find((d) => d.orderId === orderId);
      expect(delivery.collectFromCustomerMinor).toBe(fee + 2 * EXTRA_FEE);
      // switch OFF too: once a price was given to the customer, places can no longer be added on their own
      const priced = await hatlyOrder();
      expectData(await price(priced.itemId, 4000), 201);
      expect((await world.api('post', `/admin/orders/items/${priced.itemId}/hatly-places`, { token: superAdmin.accessToken, body: { places: 2 } })).body.error.details.code).toBe('HATLY_PLACES_AFTER_PRICE');
      const move = (body: Record<string, unknown>) => world.api('patch', `/driver/deliveries/${delivery.id}/status`, { token: driver.accessToken, body });
      for (const status of ['PICKED_UP', 'ON_THE_WAY']) expectData(await move({ status }));
      expectData(await move({ status: 'DELIVERED', proofPhotoUrl: await s.uploadFakePhoto(driver.accessToken), recipientName: 'Customer' }));
      const done = await orderRow(orderId);
      expect(Number(done.total_minor)).toBe(fee + 2 * EXTRA_FEE);
      expect(Number(done.amount_due_minor)).toBe(fee + 2 * EXTRA_FEE);
    } finally {
      await s.setConfig('PRICE_CONFIRMATION_REQUIRED', true);
    }
  });

  it('on its own: 1 confirms one place (no extra) and is final; the customer sees the same fee breakdown', async () => {
    const { orderId, itemId, c } = await hatlyOrder();
    const fee = Number((await orderRow(orderId)).delivery_fee_minor);
    const setPlaces = (places: number) => world.api('post', `/admin/orders/items/${itemId}/hatly-places`, { token: superAdmin.accessToken, body: { places } });
    expectData(await setPlaces(1), 201);
    expect(Number((await orderRow(orderId)).delivery_fee_minor)).toBe(fee);
    expect((await setPlaces(2)).body.error.details.code).toBe('HATLY_PLACES_ALREADY_SET');
    const view = await details(c, orderId);
    expect(view.hatlyPlaces).toBeNull();
    expect(view.deliveryBreakdown).toMatchObject({ baseFeeMinor: fee, additionalVendorChargeMinor: 0, vendorCount: 1, additionalKind: 'PLACES' });
  });

  it('on its own: before the price it is allowed; once a price was recorded it is refused', async () => {
    const a = await hatlyOrder();
    expectData(await world.api('post', `/admin/orders/items/${a.itemId}/hatly-places`, { token: superAdmin.accessToken, body: { places: 2 } }), 201);
    expectData(await price(a.itemId, 5000), 201); // the price comes with the 2 places already in the total
    expect(Number((await orderRow(a.orderId)).total_minor)).toBe(5000 + Number((await orderRow(a.orderId)).delivery_fee_minor));
    const b = await hatlyOrder();
    expectData(await price(b.itemId, 5000), 201);
    const res = await world.api('post', `/admin/orders/items/${b.itemId}/hatly-places`, { token: superAdmin.accessToken, body: { places: 2 } });
    expect(res.status).toBe(409);
    expect(res.body.error.details.code).toBe('HATLY_PLACES_AFTER_PRICE');
  });
});
