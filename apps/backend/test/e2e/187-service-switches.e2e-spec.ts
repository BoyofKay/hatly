/**
 * Owner 2026-12-10, over real HTTP against real PostgreSQL: Hatly Service ("هاتلي من مكان"), Wasaly ("وصّلي لمكان") and the store
 * bubble (custom items at a store) can each be switched off in Admin → Settings. The customer app reads the switches (public, three
 * booleans) to grey a closed service out; the server refuses adding it to the cart, quoting and ordering it — also for a cart filled
 * before the switch went off — and turning it back on restores everything.
 */
import { bootWorld, World } from './support/world';
import { Scenario, VendorFixture, expectData, withQuoteToken } from './support/actors';
import { boundary } from './support/external-boundary';

describe('E2E — customer service on/off switches', () => {
  let world: World;
  let s: Scenario;
  let address: Record<string, unknown>;
  let vendor: VendorFixture;
  const hatly = { adHocPlaceName: 'Pharmacy', adHocServiceType: 'BUY_FROM_PLACE', freeTextDescription: 'Panadol', quantity: 1 };
  const wasaly = { adHocPlaceName: "Mom's house", adHocServiceType: 'DELIVER_TO_PLACE', pickupLatitude: 30.35, pickupLongitude: 31.5, destinationLatitude: 30.36, destinationLongitude: 31.51, freeTextDescription: 'A key', quantity: 1 };

  const services = async () => expectData<any>(await world.api('get', '/app-updates/services'));
  const closed = (res: any, service: string) => {
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain('SERVICE_CLOSED');
    expect(JSON.stringify(res.body)).toContain(service);
  };
  /** The quote answers normally and reports the closed service as its blocker (like a closed store). */
  const quoteBlocked = async (token: string, service: string) => {
    const res = await world.api('post', '/checkout/quote', { token, body: { deliveryAddress: address, paymentMethod: 'COD' } });
    expect(res.status).toBe(201);
    expect(JSON.stringify(res.body)).toContain('SERVICE_CLOSED');
    expect(JSON.stringify(res.body)).toContain(service);
  };
  const withSwitchOff = async (key: string, fn: () => Promise<void>) => {
    await s.setConfig(key, false);
    try {
      await fn();
    } finally {
      await s.setConfig(key, true);
    }
  };

  beforeAll(async () => {
    world = await bootWorld();
    s = new Scenario(world);
    await s.configureDeliveryPricing();
    const area = await s.serviceArea({ radiusMeters: 50000 });
    address = { line1: 'Customer Home', latitude: 30.42, longitude: 31.56, deliveryZoneId: (await s.deliveryZone({ serviceAreaId: area.id, feeMinor: 1500 })).id };
    await s.setConfig('HATLY_SERVICE_DELIVERY_FEE_MULTIPLIER', 1.5);
    vendor = await s.vendor({ name: 'Switch Pharmacy', serviceAreaId: area.id, lat: 30.421, lng: 31.561 });
    await s.assignSector(vendor, (await s.sector('Switch Pharmacies', { customRequestsEnabled: true })).id);
  });
  beforeEach(() => boundary.reset());
  afterAll(async () => {
    try {
      expect(world.unhandledServerErrors()).toEqual([]);
    } finally {
      await world.close();
    }
  });

  it('the app reads the switches without signing in; unset = every service open', async () => {
    expect(await services()).toEqual({ hatlyService: true, wasaly: true, storeCustomRequests: true });
    await withSwitchOff('WASALY_SERVICE_ENABLED', async () => {
      expect(await services()).toEqual({ hatlyService: true, wasaly: false, storeCustomRequests: true });
    });
  });

  it('Hatly Service off: cannot be added to the cart; Wasaly and stores still work; back on, it works again', async () => {
    const c = await s.customer();
    await withSwitchOff('HATLY_SERVICE_ENABLED', async () => {
      closed(await world.api('post', '/cart/adhoc-items', { token: c.accessToken, body: hatly }), 'hatlyService');
      const other = await s.customer();
      expectData(await world.api('post', '/cart/adhoc-items', { token: other.accessToken, body: wasaly }), 201);
    });
    expectData(await world.api('post', '/cart/adhoc-items', { token: c.accessToken, body: hatly }), 201);
  });

  it('Wasaly off after the cart was filled: the quote and the order are refused and no order is created', async () => {
    const c = await s.customer();
    expectData(await world.api('post', '/cart/adhoc-items', { token: c.accessToken, body: wasaly }), 201);
    const body = await withQuoteToken(world, c.accessToken, { deliveryAddress: address, paymentMethod: 'COD' });
    await withSwitchOff('WASALY_SERVICE_ENABLED', async () => {
      await quoteBlocked(c.accessToken, 'wasaly');
      closed(await world.api('post', '/orders', { token: c.accessToken, body }), 'wasaly');
      closed(await world.api('post', '/cart/adhoc-items', { token: c.accessToken, body: wasaly }), 'wasaly');
    });
    expect(await world.ds.query('SELECT id FROM orders WHERE customer_id = $1', [c.id])).toEqual([]);
  });

  it('Hatly Service off after the cart was filled: adding to the same request, the quote and the order are refused', async () => {
    const c = await s.customer();
    expectData(await world.api('post', '/cart/adhoc-items', { token: c.accessToken, body: hatly }), 201);
    const body = await withQuoteToken(world, c.accessToken, { deliveryAddress: address, paymentMethod: 'COD' });
    await withSwitchOff('HATLY_SERVICE_ENABLED', async () => {
      closed(await world.api('post', '/cart/adhoc-items', { token: c.accessToken, body: { ...hatly, freeTextDescription: 'Vitamin C' } }), 'hatlyService');
      await quoteBlocked(c.accessToken, 'hatlyService');
      closed(await world.api('post', '/orders', { token: c.accessToken, body }), 'hatlyService');
    });
    expect(await world.ds.query('SELECT id FROM orders WHERE customer_id = $1', [c.id])).toEqual([]);
  });

  it('store bubble off: no custom item at a store and no order with one already in the cart; the store menu still sells', async () => {
    const c = await s.customer();
    expectData(await world.api('post', '/cart/vendor-custom-items', { token: c.accessToken, body: { vendorBranchId: vendor.branchId, freeTextDescription: 'Panadol Extra' } }), 201);
    await withSwitchOff('STORE_CUSTOM_REQUESTS_ENABLED', async () => {
      closed(await world.api('post', '/cart/vendor-custom-items', { token: c.accessToken, body: { vendorBranchId: vendor.branchId, freeTextDescription: 'More' } }), 'storeCustomRequests');
      await quoteBlocked(c.accessToken, 'storeCustomRequests');
      // A cart with only menu products is not affected.
      const other = await s.customer();
      const product = await s.product(vendor, { name: 'Vitamin C', priceMinor: 5000 });
      expectData(await world.api('post', '/cart/items', { token: other.accessToken, body: { productId: product.id, quantity: 1 } }), 201);
      const quote = await world.api('post', '/checkout/quote', { token: other.accessToken, body: { deliveryAddress: address, paymentMethod: 'COD' } });
      expect(quote.status).toBe(201);
      expect(JSON.stringify(quote.body)).not.toContain('SERVICE_CLOSED');
    });
  });

  it('only true or false is accepted', async () => {
    const admin = await s.superAdmin();
    const bad = await world.api('put', '/admin/business-config/WASALY_SERVICE_ENABLED', { token: admin.accessToken, body: { value: 'no' } });
    expect(bad.status).toBe(400);
    expect(await services()).toEqual({ hatlyService: true, wasaly: true, storeCustomRequests: true });
  });
});
