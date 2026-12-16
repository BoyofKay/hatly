/**
 * PD-050 (owner 2026-12-16, order HT-100217), over real HTTP and a real database: a new order keeps which customer app placed it and
 * flags an address that may not match the neighborhood it was priced on (a village named on a town address, a pin far from the chosen
 * neighborhood, a pin never checked, an old app). A flag only: the order is placed and priced exactly as before. The admin order view
 * shows the flags and the Operations board marks the order "check the address".
 */
import { randomUUID } from 'crypto';
import { bootWorld, World } from './support/world';
import { Actor, Scenario, VendorFixture, expectData, withQuoteToken } from './support/actors';

describe('E2E — order address check (PD-050)', () => {
  let world: World;
  let s: Scenario;
  let admin: Actor;
  let vendor: VendorFixture;
  let product: { id: string };
  const tag = randomUUID().slice(0, 6);
  const P = { lat: 30.6, lng: 31.95 };
  const north = (m: number) => ({ latitude: P.lat + m / 111_195, longitude: P.lng });
  let station: string;

  beforeAll(async () => {
    world = await bootWorld();
    s = new Scenario(world);
    admin = await s.superAdmin();
    await s.configureDeliveryPricing({ per100mMinor: 100, minimumMinor: 500 });
    const area = await s.serviceArea({ lat: P.lat, lng: P.lng, radiusMeters: 9000 });
    vendor = await s.vendor({ name: `Check Store ${tag}`, serviceAreaId: area.id, lat: P.lat - 0.01, lng: P.lng });
    product = await s.product(vendor, { priceMinor: 10000, inventoryMode: 'OPEN' });
    await s.deliveryZone({ serviceAreaId: area.id });
    const town = expectData<any[]>(await world.api('post', '/admin/delivery-zones/group/save', {
      token: admin.accessToken,
      body: {
        serviceAreaId: area.id, zoneName: `Check Town ${tag}`, zoneNameAr: `مدينة الفحص ${tag}`, displayOrder: 1, isActive: true, areaType: 'TOWN',
        neighborhoods: [
          { name: `Station ${tag}`, nameAr: `المحطة ${tag}`, deliveryFeeMinor: 2000, isActive: true, centerLatitude: north(0).latitude, centerLongitude: north(0).longitude },
          { name: `Downtown ${tag}`, nameAr: `وسط البلد ${tag}`, deliveryFeeMinor: 1500, isActive: true, centerLatitude: north(700).latitude, centerLongitude: north(700).longitude },
        ],
      },
    }), 201);
    station = town.find((z) => z.name.startsWith('Station'))!.id;
    expectData<any[]>(await world.api('post', '/admin/delivery-zones/group/save', {
      token: admin.accessToken,
      body: {
        serviceAreaId: area.id, zoneName: `Kafr Test ${tag}`, zoneNameAr: `كفر التجربة ${tag}`, displayOrder: 2, isActive: true, areaType: 'VILLAGE',
        neighborhoods: [{ name: `Kafr Test ${tag}`, nameAr: `كفر التجربة ${tag}`, deliveryFeeMinor: 3800, isActive: true, centerLatitude: north(4000).latitude, centerLongitude: north(4000).longitude }],
      },
    }), 201);
  });
  afterAll(async () => {
    try {
      expect(world.unhandledServerErrors()).toEqual([]);
    } finally {
      await world.close();
    }
  });

  const placeOrder = async (c: Actor, addressId: string, app?: string) => {
    await s.addToCart(c, product.id, 1);
    return world.api('post', '/orders', {
      token: c.accessToken,
      headers: app ? { 'x-hatly-app': app } : {},
      body: await withQuoteToken(world, c.accessToken, { addressId, paymentMethod: 'COD' }),
    });
  };
  const adminView = async (orderId: string) => expectData<any>(await world.api('get', `/admin/orders/${orderId}`, { token: admin.accessToken }));
  const boardRow = async (orderId: string) => {
    const board = expectData<any>(await world.api('get', '/admin/operations/board', { token: admin.accessToken }));
    return board.items.find((i: any) => i.id === orderId);
  };

  it('order HT-100217 again: a village typed on a town neighborhood, an unchecked pin on the town centre, an old app — placed, priced as before, flagged', async () => {
    const c = await s.customer('Address check');
    // An app older than the pin check: the pin is saved without a decision (never checked).
    const addr = expectData<any>(await world.api('post', '/addresses', {
      token: c.accessToken,
      body: { mode: 'MANUAL', line1: `كفر التجربة ${tag} بجوار المسجد`, deliveryZoneId: station, ...north(700) },
    }), 201);
    const res = await placeOrder(c, addr.id);
    expect(res.status).toBe(201);
    const view = await adminView(res.body.data.id);
    expect(view.clientApp).toBeNull();
    expect(view.addressCheck.flags).toEqual(['TEXT_NAMES_OTHER_PLACE', 'PIN_FAR', 'PIN_NOT_CHECKED', 'OLD_APP']);
    expect(view.addressCheck.review).toBe(true);
    expect(view.addressCheck.placesNamed[0]).toMatchObject({ areaType: 'VILLAGE', deliveryFeeMinor: 3800 });
    expect(view.addressCheck.chosen.id).toBe(station);
    expect((await boardRow(res.body.data.id)).addressReview).toBe(true);
  });

  it('a matching address from a current app: the app is recorded and nothing is flagged', async () => {
    const c = await s.customer('Address fine');
    const addr = expectData<any>(await world.api('post', '/addresses', {
      token: c.accessToken,
      body: { mode: 'MANUAL', line1: 'شارع 10', deliveryZoneId: station, ...north(50), pinDecision: 'CHECK' },
    }), 201);
    const res = await placeOrder(c, addr.id, 'customer-android/68');
    expect(res.status).toBe(201);
    const view = await adminView(res.body.data.id);
    expect(view.clientApp).toBe('customer-android/68');
    expect(view.addressCheck).toMatchObject({ flags: [], review: false });
    expect((await boardRow(res.body.data.id)).addressReview).toBe(false);
  });
});
