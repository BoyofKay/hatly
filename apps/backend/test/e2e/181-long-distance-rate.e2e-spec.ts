/**
 * PD-026 (owner decision 2026-12-06), over real HTTP and a real database: a lower price per 100 m beyond "full rate up to" (blank =
 * 3 km), an optional maximum distance fee, both clearable; and the zones map's per-village distance / fee estimate from the hub.
 */
import { bootWorld, World } from './support/world';
import { Actor, Scenario, VendorFixture, expectData } from './support/actors';

const LONG = 'REGISTERED_VENDOR_LONG_DISTANCE_PRICE_PER_100M_MINOR';
const FROM = 'REGISTERED_VENDOR_LONG_DISTANCE_FROM_METERS';
const MAX = 'REGISTERED_VENDOR_MAXIMUM_DELIVERY_FEE_MINOR';

describe('E2E — long-distance rate, maximum fee and zones map estimates (PD-026)', () => {
  let world: World;
  let s: Scenario;
  let admin: Actor;
  let vendor: VendorFixture;
  let product: { id: string };
  let area: { id: string; lat: number; lng: number };
  // About 6 km (× 1.3 ≈ 7.8 km of road) north of the store.
  const far = { lat: 30.475, lng: 31.561 };
  const set = (key: string, value: unknown) => world.api('put', `/admin/business-config/${key}`, { token: admin.accessToken, body: { value } });
  const clear = (key: string) => world.api('delete', `/admin/business-config/${key}`, { token: admin.accessToken });
  const quote = async (c: Actor) =>
    expectData<any>(await world.api('post', '/checkout/quote', { token: c.accessToken, body: { deliveryAddress: { line1: 'Far St', latitude: far.lat, longitude: far.lng }, paymentMethod: 'COD' } }), 201).delivery;

  beforeAll(async () => {
    world = await bootWorld();
    s = new Scenario(world);
    await s.configureDeliveryPricing({ per100mMinor: 100, minimumMinor: 1500 });
    area = await s.serviceArea({ radiusMeters: 50000 });
    vendor = await s.vendor({ name: 'Far Grill', serviceAreaId: area.id, lat: 30.421, lng: 31.561 });
    product = await s.product(vendor, { priceMinor: 20000, inventoryMode: 'OPEN' });
    admin = await s.superAdmin();
  });
  afterAll(async () => {
    try {
      for (const k of [LONG, FROM, MAX]) await clear(k);
      expect(world.unhandledServerErrors()).toEqual([]);
    } finally {
      await world.close();
    }
  });

  it('prices beyond 3 km at the long-distance rate, caps at the maximum, and returns to one rate when cleared', async () => {
    const c = await s.customer('Far customer');
    await s.addToCart(c, product.id, 1);
    const plain = await quote(c);
    const d: number = plain.distanceMeters;
    expect(d).toBeGreaterThan(3000);
    expect(plain.baseFeeMinor).toBe(d); // 1.00 EGP per 100 m = 100 piastres per 100 m

    expectData(await set(LONG, 40));
    const tiered = await quote(c);
    expect(tiered.baseFeeMinor).toBe(3000 + ((d - 3000) / 100) * 40); // blank "full rate up to" = 3 km

    expectData(await set(FROM, 5000));
    expect((await quote(c)).baseFeeMinor).toBe(5000 + ((d - 5000) / 100) * 40);

    expectData(await set(MAX, 4000));
    expect((await quote(c)).baseFeeMinor).toBe(4000);

    for (const k of [MAX, FROM, LONG]) expectData(await clear(k));
    expect((await quote(c)).baseFeeMinor).toBe(d);
  });

  it('refuses values of the wrong shape', async () => {
    expect((await set(FROM, 3050)).status).toBe(400);
    expect((await set(FROM, 0)).status).toBe(400);
    expect((await set(MAX, 0)).status).toBe(400);
    expect((await set(LONG, -1)).status).toBe(400);
    expect((await set(LONG, 0)).status).toBe(400);
    expect((await set(MAX, 1000)).status).toBe(400); // below the 15 EGP minimum
  });

  it('zones map: each centre point gets its distance and fee from the hub (store at the hub); none without a hub', async () => {
    const zone = expectData<any>(await world.api('post', '/admin/delivery-zones', {
      token: admin.accessToken,
      body: {
        serviceAreaId: area.id, governorate: 'Sharqia', governorateAr: 'الشرقية', city: 'Belbeis', cityAr: 'بلبيس',
        zoneName: 'Estimate Zone', zoneNameAr: 'منطقة التقدير', name: 'Estimate Village', nameAr: 'قرية التقدير',
        deliveryFeeMinor: 1500, representativeLatitude: far.lat, representativeLongitude: far.lng,
      },
    }), 201);
    const list = async () => expectData<any[]>(await world.api('get', '/admin/delivery-zones/fee-estimates', { token: admin.accessToken }));
    expect((await list()).find((e) => e.zoneId === zone.id)).toBeUndefined(); // the area has no hub yet

    expectData(await world.api('patch', `/admin/service-areas/${area.id}`, { token: admin.accessToken, body: { hubLatitude: 30.421, hubLongitude: 31.561, hubFreeRadiusMeters: 750, farStoreSurchargePerKmMinor: 500 } }));
    expectData(await set(LONG, 40));
    const e = (await list()).find((x) => x.zoneId === zone.id);
    expect(e.roadMeters % 100).toBe(0);
    expect(e.feeMinor).toBe(3000 + ((e.roadMeters - 3000) / 100) * 40);
    expectData(await clear(LONG));

    const customer = await s.customer('Not an admin');
    expect((await world.api('get', '/admin/delivery-zones/fee-estimates', { token: customer.accessToken })).status).toBe(403);
  });

  it('zones map: the long-distance circle follows the settings (none while the rate is unset)', async () => {
    const circle = async () => expectData<any>(await world.api('get', '/admin/delivery-zones/long-distance-circle', { token: admin.accessToken }));
    expect(await circle()).toBeNull();
    expectData(await set(LONG, 40));
    expect(await circle()).toEqual({ fromRoadMeters: 3000, straightRadiusMeters: 2308, pricePer100mMinor: 40 }); // 3 km road ÷ 1.3
    expectData(await set(FROM, 5000));
    expect((await circle()).straightRadiusMeters).toBe(3846);
    for (const k of [FROM, LONG]) expectData(await clear(k));
    const customer = await s.customer('Circle viewer');
    expect((await world.api('get', '/admin/delivery-zones/long-distance-circle', { token: customer.accessToken })).status).toBe(403);
  });
});
