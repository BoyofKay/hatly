/**
 * PD-035 (owner decisions 2026-12-12), over real HTTP and a real database — the address pin check:
 *  - a delivery zone is TOWN or VILLAGE (set on the zone, stored on every neighborhood);
 *  - POST /addresses/pin-check suggests the nearest neighborhood and says whether the pin agrees with the chosen one;
 *  - saving with CHECK refuses a disagreeing pin (409 with the suggestion); KEEP confirms it; an older app (no decision) does not;
 *  - the address list asks about an unconfirmed, disagreeing pin; "keep" at checkout confirms it;
 *  - a store order is priced from a confirmed pin, otherwise from the neighborhood centre;
 *  - the five Address check settings are validated and change the result.
 */
import { randomUUID } from 'crypto';
import { bootWorld, World } from './support/world';
import { Actor, Scenario, VendorFixture, expectData } from './support/actors';

describe('E2E — address pin check (PD-035)', () => {
  let world: World;
  let s: Scenario;
  let admin: Actor;
  let area: { id: string };
  let vendor: VendorFixture;
  let product: { id: string };
  const tag = randomUUID().slice(0, 6);
  // A place of its own (no other test's zones nearby); ~111 m per 0.001° of latitude.
  const P = { lat: 30.2, lng: 31.85 };
  const north = (m: number) => ({ latitude: P.lat + m / 111_195, longitude: P.lng });
  let zoneA: string;
  let zoneB: string;

  beforeAll(async () => {
    world = await bootWorld();
    s = new Scenario(world);
    admin = await s.superAdmin();
    await s.configureDeliveryPricing({ per100mMinor: 100, minimumMinor: 500 });
    area = await s.serviceArea({ lat: P.lat, lng: P.lng, radiusMeters: 8000 });
    vendor = await s.vendor({ name: `Pin Store ${tag}`, serviceAreaId: area.id, lat: P.lat - 0.02, lng: P.lng });
    product = await s.product(vendor, { priceMinor: 10000, inventoryMode: 'OPEN' });
    await s.deliveryZone({ serviceAreaId: area.id }); // gives the service area its governorate / city (no centre: never suggested)
    const saved = expectData<any[]>(await world.api('post', '/admin/delivery-zones/group/save', {
      token: admin.accessToken,
      body: {
        serviceAreaId: area.id, zoneName: `Pin Town ${tag}`, zoneNameAr: `مدينة الدبوس ${tag}`, displayOrder: 1, isActive: true, areaType: 'TOWN',
        neighborhoods: [
          { name: `A ${tag}`, nameAr: `أ ${tag}`, deliveryFeeMinor: 1500, isActive: true, centerLatitude: north(0).latitude, centerLongitude: north(0).longitude },
          { name: `B ${tag}`, nameAr: `ب ${tag}`, deliveryFeeMinor: 1500, isActive: true, centerLatitude: north(500).latitude, centerLongitude: north(500).longitude },
        ],
      },
    }), 201);
    zoneA = saved.find((z) => z.name.startsWith('A '))!.id;
    zoneB = saved.find((z) => z.name.startsWith('B '))!.id;
    expect(saved.every((z) => z.areaType === 'TOWN')).toBe(true);
  });
  afterAll(async () => {
    try {
      expect(world.unhandledServerErrors()).toEqual([]);
    } finally {
      await world.close();
    }
  });

  const create = (c: Actor, pin: { latitude: number; longitude: number }, extra: Record<string, unknown> = {}) =>
    world.api('post', '/addresses', { token: c.accessToken, body: { mode: 'MANUAL', line1: 'Pin street', deliveryZoneId: zoneA, ...pin, ...extra } });
  const quote = async (c: Actor, addressId: string) =>
    expectData<any>(await world.api('post', '/checkout/quote', { token: c.accessToken, body: { addressId, paymentMethod: 'COD' } }), 201);

  it('pin-check: the nearest neighborhood, and the check against the chosen one', async () => {
    const c = await s.customer('Pin check');
    const r = expectData<any>(await world.api('post', '/addresses/pin-check', { token: c.accessToken, body: { ...north(400), deliveryZoneId: zoneA } }), 201);
    expect(r.nearestZone).toMatchObject({ id: zoneB, distanceMeters: 100 });
    expect(r.check).toMatchObject({ status: 'MISMATCH', ownDistanceMeters: 400, suggestedZone: { id: zoneB } });
    const ok = expectData<any>(await world.api('post', '/addresses/pin-check', { token: c.accessToken, body: { ...north(100), deliveryZoneId: zoneA } }), 201);
    expect(ok.check.status).toBe('OK');
    expect((await world.api('post', '/addresses/pin-check', { token: c.accessToken, body: { latitude: 99, longitude: 31 } })).status).toBe(400);
    expect((await world.api('post', '/addresses/pin-check', { body: north(100) })).status).toBe(401);
  });

  it('CHECK refuses a disagreeing pin; KEEP and the suggested switch confirm; the order is priced from the confirmed pin', async () => {
    const c = await s.customer('Pin keep');
    const refused = await create(c, north(400), { pinDecision: 'CHECK' });
    expect(refused.status).toBe(409);
    expect(JSON.stringify(refused.body)).toContain('PIN_NEIGHBORHOOD_MISMATCH');
    expect(refused.body.error?.details?.suggestedZone?.id ?? refused.body.details?.suggestedZone?.id).toBe(zoneB);
    expect(expectData<any[]>(await world.api('get', '/addresses', { token: c.accessToken }))).toHaveLength(0);

    const kept = expectData<any>(await create(c, north(400), { pinDecision: 'KEEP' }), 201);
    expect(kept.pinConfirmed).toBe(true);
    const switched = expectData<any>(await create(c, north(400), { deliveryZoneId: zoneB, pinDecision: 'CHECK' }), 201);
    expect(switched).toMatchObject({ pinConfirmed: true, deliveryZoneId: zoneB });

    await s.addToCart(c, product.id, 1);
    expect((await quote(c, kept.id)).delivery.customerPointSource).toBe('PIN');
  });

  it('an older app (no decision): the pin does not price; the list asks once; "keep" then prices from the pin', async () => {
    const c = await s.customer('Pin old app');
    const old = expectData<any>(await create(c, north(400)), 201);
    expect(old.pinConfirmed).toBe(false);
    expect(old.routePoint).toMatchObject({ fromPin: true }); // the driver still goes to the pin
    const [listed] = expectData<any[]>(await world.api('get', '/addresses', { token: c.accessToken }));
    expect(listed.pinCheck).toMatchObject({ status: 'MISMATCH', suggestedZone: { id: zoneB } });

    await s.addToCart(c, product.id, 1);
    expect((await quote(c, old.id)).delivery.customerPointSource).toBe('ZONE_CENTER');

    const keptNow = expectData<any>(await world.api('patch', `/addresses/${old.id}`, { token: c.accessToken, body: { pinDecision: 'KEEP' } }));
    expect(keptNow.pinConfirmed).toBe(true);
    const [again] = expectData<any[]>(await world.api('get', '/addresses', { token: c.accessToken }));
    expect(again.pinCheck).toBeNull();
    expect((await quote(c, old.id)).delivery.customerPointSource).toBe('PIN');

    // moving the pin from an older app stops it pricing again
    const moved = expectData<any>(await world.api('patch', `/addresses/${old.id}`, { token: c.accessToken, body: north(420) }));
    expect(moved.pinConfirmed).toBe(false);

    // so does changing only the neighborhood from an older app (the kept pin was kept for the old one)
    expectData(await world.api('patch', `/addresses/${old.id}`, { token: c.accessToken, body: { pinDecision: 'KEEP' } }));
    const rezoned = expectData<any>(await world.api('patch', `/addresses/${old.id}`, { token: c.accessToken, body: { deliveryZoneId: zoneB } }));
    expect(rezoned).toMatchObject({ deliveryZoneId: zoneB, pinConfirmed: false });
  });

  it('the Address check settings are validated and used; the zone type can be switched', async () => {
    const c = await s.customer('Pin settings');
    const set = (key: string, value: unknown) => world.api('put', `/admin/business-config/${key}`, { token: admin.accessToken, body: { value } });
    expect((await set('ADDRESS_CHECK_TOWN_FAR_METERS', -1)).status).toBe(400);
    expect((await set('ADDRESS_CHECK_TOWN_FAR_METERS', 450)).status).toBeLessThan(300);
    try {
      const r = expectData<any>(await world.api('post', '/addresses/pin-check', { token: c.accessToken, body: { ...north(400), deliveryZoneId: zoneA } }), 201);
      expect(r.check.status).toBe('OK');
    } finally {
      await world.api('delete', '/admin/business-config/ADDRESS_CHECK_TOWN_FAR_METERS', { token: admin.accessToken });
    }

    // As a VILLAGE zone, 400 m from its own centre is fine.
    const rows = expectData<any[]>(await world.api('post', '/admin/delivery-zones/group/save', {
      token: admin.accessToken,
      body: {
        originalServiceAreaId: area.id, originalZoneName: `Pin Town ${tag}`, originalZoneNameAr: `مدينة الدبوس ${tag}`,
        serviceAreaId: area.id, zoneName: `Pin Town ${tag}`, zoneNameAr: `مدينة الدبوس ${tag}`, displayOrder: 1, isActive: true, areaType: 'VILLAGE',
        neighborhoods: [
          { id: zoneA, name: `A ${tag}`, nameAr: `أ ${tag}`, deliveryFeeMinor: 1500, isActive: true },
          { id: zoneB, name: `B ${tag}`, nameAr: `ب ${tag}`, deliveryFeeMinor: 1500, isActive: true },
        ],
      },
    }), 201);
    expect(rows.every((z) => z.areaType === 'VILLAGE')).toBe(true);
    const v = expectData<any>(await world.api('post', '/addresses/pin-check', { token: c.accessToken, body: { ...north(400), deliveryZoneId: zoneA } }), 201);
    expect(v.check.status).toBe('OK');
  });
});
