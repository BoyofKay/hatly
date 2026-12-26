/**
 * Insights (analytics plan phase 1, owner 2026-12-23): funnel, cohorts, weekday × hour heatmap with drivers on shift, zones, segments
 * and abandoned carts, from data Hatly already records. Read-only; money only with financial access.
 */
import { bootWorld, World } from './support/world';
import { Actor, Scenario, VendorFixture, expectData } from './support/actors';

describe('E2E — Insights dashboards', () => {
  let world: World;
  let s: Scenario;
  let admin: Actor;
  let vendor: VendorFixture;
  let product: { id: string };
  const home = { lat: 30.425, lng: 31.565 };
  const body = { deliveryAddress: { line1: 'Insights St', latitude: home.lat, longitude: home.lng }, paymentMethod: 'COD' };
  const get = (path: string, token = admin.accessToken) => world.api('get', path, { token });

  beforeAll(async () => {
    world = await bootWorld();
    s = new Scenario(world);
    await s.configureDeliveryPricing({ per100mMinor: 100, minimumMinor: 3500 });
    const area = await s.serviceArea({ radiusMeters: 50000 });
    vendor = await s.vendor({ name: 'Insights Grill', serviceAreaId: area.id, lat: 30.421, lng: 31.561 });
    product = await s.product(vendor, { priceMinor: 10000, inventoryMode: 'OPEN' });
    admin = await s.superAdmin();

    // one delivered order, one cancelled order, one abandoned cart
    const buyer = await s.customer('Insights buyer');
    await s.addToCart(buyer, product.id, 1);
    const q = expectData<any>(await world.api('post', '/checkout/quote', { token: buyer.accessToken, body }), 201);
    const o = expectData<any>(await world.api('post', '/orders', { token: buyer.accessToken, body: { ...body, quoteToken: q.quoteToken } }), 201);
    await s.driver({ lat: 30.42, lng: 31.56 });
    await s.vendorPrepares(vendor, o.id);
    const d = await s.driverAssignedTo(o.id);
    const delivery = expectData<any[]>(await world.api('get', '/driver/deliveries', { token: d.accessToken })).find((x) => x.orderId === o.id);
    const step = (status: string, extra: Record<string, unknown> = {}) => world.api('patch', `/driver/deliveries/${delivery.id}/status`, { token: d.accessToken, body: { status, ...extra } });
    expectData(await step('PICKED_UP'));
    expectData(await step('ON_THE_WAY'));
    expectData(await step('DELIVERED', { proofPhotoUrl: await s.uploadFakePhoto(d.accessToken), recipientName: 'Customer' }));

    const leaver = await s.customer('Insights leaver');
    await s.addToCart(leaver, product.id, 2);
    await world.ds.query(`UPDATE carts SET updated_at = now() - interval '2 days' WHERE customer_id = $1 AND status = 'ACTIVE'`, [leaver.id]);
  });
  afterAll(async () => {
    try {
      expect(world.unhandledServerErrors()).toEqual([]);
    } finally {
      await world.close();
    }
  });

  it('funnel: orders placed, accepted and delivered per service', async () => {
    const f = expectData<any>(await get('/admin/insights/funnel'));
    const all = f.services.find((x: any) => x.service === 'ALL');
    const store = f.services.find((x: any) => x.service === 'STORE');
    expect(all).toMatchObject({ placed: expect.any(Number), delivered: expect.any(Number) });
    expect(store.placed).toBeGreaterThanOrEqual(1);
    expect(store.accepted).toBeGreaterThanOrEqual(1);
    expect(store.delivered).toBeGreaterThanOrEqual(1);
    expect(f.carts.withItems).toBeGreaterThanOrEqual(1);
    expect((await get('/admin/insights/funnel?from=2026-01-01&to=2026-12-31')).status).toBe(400); // range capped
  });

  it('cohorts: this week has customers and no figures for weeks not over yet', async () => {
    const c = expectData<any[]>(await get('/admin/insights/cohorts?weeks=8'));
    const last = c[c.length - 1];
    expect(last.customers).toBeGreaterThanOrEqual(1);
    expect(last.week1Pct).toBeNull();
    expect((await get('/admin/insights/cohorts?weeks=99')).status).toBe(400);
  });

  it('heatmap: 7 × 24 cells with orders and drivers on shift', async () => {
    // a 3-hour shift 8 days ago (Cairo 10:00–13:00): that weekday shows 1 driver at 10, 11 and 12, none at 13
    const d = await s.driver({ lat: 30.42, lng: 31.56 });
    await world.ds.query(
      `INSERT INTO driver_shifts (driver_id, started_at, ended_at) VALUES ($1, (((now() AT TIME ZONE 'Africa/Cairo')::date - 8)::timestamp + interval '10 hours') AT TIME ZONE 'Africa/Cairo', (((now() AT TIME ZONE 'Africa/Cairo')::date - 8)::timestamp + interval '13 hours') AT TIME ZONE 'Africa/Cairo')`,
      [d.driverId],
    );
    const [{ dow }] = await world.ds.query(`SELECT extract(isodow FROM (now() AT TIME ZONE 'Africa/Cairo')::date - 8)::int AS dow`);
    const h = expectData<any>(await get('/admin/insights/heatmap'));
    const at = (hour: number) => h.cells.find((c: any) => c.weekday === dow && c.hour === hour).driversOnShift;
    expect(at(10)).toBeGreaterThanOrEqual(0.2); // averaged over the weeks in the range: at least 1 of ~5 such hours
    expect(at(12)).toBe(at(10));
    expect(h.cells).toHaveLength(168);
    expect(h.cells.reduce((t: number, c: any) => t + c.orders, 0)).toBeGreaterThanOrEqual(1);
    expect(h.cells[0]).toEqual(expect.objectContaining({ weekday: 1, hour: 0, driversOnShift: expect.any(Number) }));
  });

  it('zones, segments and abandoned carts', async () => {
    const z = expectData<any>(await get('/admin/insights/zones'));
    expect(z.zones.reduce((t: number, x: any) => t + x.orders, 0)).toBeGreaterThanOrEqual(1);
    const seg = expectData<any>(await get('/admin/insights/segments'));
    expect(seg.segments.map((x: any) => x.key)).toEqual(['NEW', 'LOYAL', 'ACTIVE', 'AT_RISK', 'LOST', 'NEVER_ORDERED']);
    expect(seg.segments.reduce((t: number, x: any) => t + x.customers, 0)).toBe(seg.total);
    const a = expectData<any>(await get('/admin/insights/abandoned-carts'));
    expect(a.carts).toBeGreaterThanOrEqual(1);
    expect(a.valueMinor).toBeGreaterThanOrEqual(20000);
    expect(a.stores[0]).toMatchObject({ carts: expect.any(Number) });
  });

  it('app versions: each customer counted once, at the latest build seen; never seen = unknown', async () => {
    const before = expectData<any>(await get('/admin/insights/app-versions'));
    const a = await s.customer('Version Android');
    const i = await s.customer('Version iPhone');
    await s.customer('Version unknown');
    await world.ds.query(
      `INSERT INTO app_events (occurred_at, session_id, customer_id, app, name) VALUES
         (now() - interval '40 days', gen_random_uuid(), $1, 'customer-android/9075', 'app_open'),
         (now(), gen_random_uuid(), $1, 'customer-android/9076', 'app_open'),
         (now(), gen_random_uuid(), $2, 'customer-ios/9072', 'app_open')`,
      [a.id, i.id],
    );
    const v = expectData<any>(await get('/admin/insights/app-versions'));
    expect(v.total).toBe(before.total + 3);
    expect(v.unknown).toBe(before.unknown + 1);
    expect(v.android.find((x: any) => x.build === 9076)).toEqual({ build: 9076, customers: 1, active30d: 1 });
    expect(v.android.find((x: any) => x.build === 9075)).toBeUndefined();
    expect(v.ios.find((x: any) => x.build === 9072)).toEqual({ build: 9072, customers: 1, active30d: 1 });
    expect(v.android.concat(v.ios).reduce((t: number, x: any) => t + x.customers, 0) + v.unknown).toBe(v.total);
    expect((await get('/admin/insights/app-versions', a.accessToken)).status).toBe(403);
  });

  it('a customer cannot open Insights', async () => {
    const c = await s.customer('Curious customer');
    expect((await get('/admin/insights/segments', c.accessToken)).status).toBe(403);
  });
});
