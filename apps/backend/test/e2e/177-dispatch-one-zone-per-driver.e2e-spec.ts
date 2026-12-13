/**
 * PD-021 D (owner decisions 2026-12-04), over real HTTP and a real database:
 *  - with "one delivery zone per driver" on, a driver carrying an order is not given an order for another delivery zone automatically;
 *  - the same parent zone (two areas of "Belbeis") combines; a drop-off on the way (within 1.5 km of detour) combines;
 *  - Operations assigning by hand get a ZONE_MIX warning and may confirm; they may also go past a driver's capacity (6/5).
 *  - Off (the default), nothing changes.
 */
import { bootWorld, World } from './support/world';
import { Scenario, Actor, VendorFixture, expectData } from './support/actors';
import { AutomaticDispatchService } from '../../src/modules/delivery/automatic-dispatch.service';

describe('E2E — dispatch: one delivery zone per driver (PD-021 D)', () => {
  let world: World;
  let s: Scenario;
  let superAdmin: Actor;
  let vendor: VendorFixture;
  let product: { id: string };
  let belbeisA: string;
  let belbeisB: string;
  let otherZone: string;
  const store = { lat: 30.421, lng: 31.561 };
  const farOut = { lat: 30.47, lng: 31.62 }; // ~7.6 km from the store
  const halfway = { lat: 30.4455, lng: 31.5905 }; // on the straight line store → farOut
  const elsewhere = { lat: 30.38, lng: 31.5 }; // the other side of the store
  const dispatch = () => world.app.get(AutomaticDispatchService);
  const carrierOf = async (orderId: string) => (await world.ds.query('SELECT driver_id FROM deliveries WHERE order_id = $1 AND deleted_at IS NULL', [orderId]))[0]?.driver_id ?? null;
  const readyOrder = async (at: { lat: number; lng: number }, zoneId: string | null) => {
    const order = await s.simpleOrder(await s.customer(), vendor, product.id, at);
    if (zoneId) {
      await world.ds.query(`UPDATE orders SET delivery_address_snapshot = delivery_address_snapshot || jsonb_build_object('deliveryZoneId', $2::text) WHERE id = $1`, [order.id, zoneId]);
    }
    await s.vendorPrepares(vendor, order.id);
    return order as { id: string; orderNumber: string };
  };
  const assign = (orderId: string, body: Record<string, unknown>) => world.api('post', `/admin/orders/${orderId}/assign-driver`, { token: superAdmin.accessToken, body });
  /** One driver carrying one order (capacity 5), the only driver online. */
  const carrying = async (at: { lat: number; lng: number }, zoneId: string | null) => {
    const driver = await s.driver({ lat: store.lat + 0.001, lng: store.lng });
    await world.ds.query(`UPDATE drivers SET capacity_override = 5 WHERE id = $1`, [driver.driverId]);
    const first = await readyOrder(at, zoneId);
    expectData(await assign(first.id, { driverId: driver.driverId }), 201);
    return { driver, first };
  };

  beforeAll(async () => {
    world = await bootWorld();
    s = new Scenario(world);
    await s.configureDeliveryPricing();
    const area = await s.serviceArea({ radiusMeters: 50000 });
    vendor = await s.vendor({ name: 'Zone Rule Vendor', serviceAreaId: area.id, ...store });
    product = await s.product(vendor, { priceMinor: 10000, inventoryMode: 'OPEN' });
    superAdmin = await s.superAdmin();
    // Two areas of the same parent zone ("Belbeis Zone", the fixture's parent) and one area of another parent zone.
    belbeisA = (await s.deliveryZone({ serviceAreaId: area.id })).id;
    belbeisB = (await s.deliveryZone({ serviceAreaId: area.id })).id;
    otherZone = (await s.deliveryZone({ serviceAreaId: area.id })).id;
    await world.ds.query(`UPDATE delivery_zones SET zone_name = 'Minya El Qamh', zone_name_ar = 'منيا القمح' WHERE id = $1`, [otherZone]);
  });
  beforeEach(async () => {
    await s.setConfig('AUTOMATIC_DISPATCH_ENABLED', false);
    await s.setConfig('DISPATCH_ONE_ZONE_PER_DRIVER', true);
    await world.ds.query('UPDATE drivers SET is_online = false, is_available = false');
  });
  afterAll(async () => {
    // The e2e database is shared by every suite: leave the dispatch settings as the other suites expect them.
    await s.setConfig('DISPATCH_ONE_ZONE_PER_DRIVER', false);
    await s.setConfig('AUTOMATIC_DISPATCH_ENABLED', false);
    try {
      expect(world.unhandledServerErrors()).toEqual([]);
    } finally {
      await world.close();
    }
  });

  it('another delivery zone, not on the way → not given automatically; with the setting off it is', async () => {
    const { driver } = await carrying(farOut, belbeisA);
    const second = await readyOrder(elsewhere, otherZone);
    await s.setConfig('AUTOMATIC_DISPATCH_ENABLED', true);
    await dispatch().attemptAutomaticDispatch(second.id);
    expect(await carrierOf(second.id)).toBeNull();

    await s.setConfig('DISPATCH_ONE_ZONE_PER_DRIVER', false);
    await dispatch().attemptAutomaticDispatch(second.id);
    expect(await carrierOf(second.id)).toBe(driver.driverId);
  });

  it('two areas of the same parent zone combine', async () => {
    const { driver } = await carrying(farOut, belbeisA);
    const second = await readyOrder(elsewhere, belbeisB);
    await s.setConfig('AUTOMATIC_DISPATCH_ENABLED', true);
    await dispatch().attemptAutomaticDispatch(second.id);
    expect(await carrierOf(second.id)).toBe(driver.driverId);
  });

  it('a drop-off on the way combines even in another zone or with no zone (map pin); 0 m limit refuses it', async () => {
    const { driver } = await carrying(farOut, belbeisA);
    const second = await readyOrder(halfway, null);
    await s.setConfig('DISPATCH_ON_THE_WAY_METERS', 0);
    await s.setConfig('AUTOMATIC_DISPATCH_ENABLED', true);
    await dispatch().attemptAutomaticDispatch(second.id);
    expect(await carrierOf(second.id)).toBeNull();

    await s.setConfig('DISPATCH_ON_THE_WAY_METERS', 1500);
    await dispatch().attemptAutomaticDispatch(second.id);
    expect(await carrierOf(second.id)).toBe(driver.driverId);
  });

  it('Operations by hand: ZONE_MIX warning with the order concerned, then "assign anyway"', async () => {
    const { driver, first } = await carrying(farOut, belbeisA);
    const second = await readyOrder(elsewhere, otherZone);
    const refused = await assign(second.id, { driverId: driver.driverId });
    expect(refused.status).toBe(409);
    expect(refused.body.details ?? refused.body.error?.details).toMatchObject({ reason: 'ZONE_MIX', conflicts: [expect.objectContaining({ orderNumber: first.orderNumber, zoneName: 'Belbeis Zone' })] });
    expect(await carrierOf(second.id)).toBeNull();

    expectData(await assign(second.id, { driverId: driver.driverId, overrideZoneRule: true }), 201);
    expect(await carrierOf(second.id)).toBe(driver.driverId);
  });

  it('Operations may go past capacity (2/1): refused with AT_CAPACITY first, then allowed with overrideCapacity; automatic dispatch still skips the driver', async () => {
    await s.setConfig('DISPATCH_ONE_ZONE_PER_DRIVER', false);
    const { driver } = await carrying(farOut, belbeisA);
    await world.ds.query(`UPDATE drivers SET capacity_override = 1, is_available = false WHERE id = $1`, [driver.driverId]);
    const second = await readyOrder(elsewhere, otherZone);
    const refused = await assign(second.id, { driverId: driver.driverId });
    expect(refused.status).toBe(409);
    expect(refused.body.details ?? refused.body.error?.details).toMatchObject({ reason: 'AT_CAPACITY', active: 1, capacity: 1 });

    expectData(await assign(second.id, { driverId: driver.driverId, overrideCapacity: true }), 201);
    expect(await carrierOf(second.id)).toBe(driver.driverId);
    const [row] = await world.ds.query(`SELECT is_available FROM drivers WHERE id = $1`, [driver.driverId]);
    expect(row.is_available).toBe(false);

    const third = await readyOrder(halfway, belbeisA);
    await s.setConfig('AUTOMATIC_DISPATCH_ENABLED', true);
    await dispatch().attemptAutomaticDispatch(third.id);
    expect(await carrierOf(third.id)).toBeNull();
  });

  it('live fleet: each online driver shows the current order and its delivery zone (owner 2026-12-13)', async () => {
    const { driver, first } = await carrying(farOut, otherZone);
    await world.ds.query(
      `UPDATE orders SET delivery_address_snapshot = delivery_address_snapshot || jsonb_build_object('deliveryZone',
         jsonb_build_object('id', $2::text, 'name', 'Kafr Test', 'nameAr', 'كفر تست', 'zoneName', 'Minya El Qamh', 'zoneNameAr', 'منيا القمح',
           'city', 'Belbeis', 'cityAr', 'بلبيس', 'governorate', 'Sharqia', 'governorateAr', 'الشرقية')) WHERE id = $1`,
      [first.id, otherZone],
    );
    const idle = await s.driver({ lat: store.lat, lng: store.lng });
    const rows = expectData<any[]>(await world.api('get', '/admin/fleet/live', { token: superAdmin.accessToken }));
    const busy = rows.find((r) => r.id === driver.driverId);
    expect(busy.activeOrder).toBe(first.orderNumber);
    expect(busy.activeOrderZone).toEqual({ name: 'Kafr Test', nameAr: 'كفر تست', zoneName: 'Minya El Qamh', zoneNameAr: 'منيا القمح' });
    expect(rows.find((r) => r.id === idle.driverId)).toMatchObject({ activeOrder: null, activeOrderZone: null });
  });

  it('settings are validated: a negative limit or a non-boolean switch is refused', async () => {
    const bad1 = await world.api('put', '/admin/business-config/DISPATCH_ON_THE_WAY_METERS', { token: superAdmin.accessToken, body: { value: -5 } });
    const bad2 = await world.api('put', '/admin/business-config/DISPATCH_ONE_ZONE_PER_DRIVER', { token: superAdmin.accessToken, body: { value: 'yes' } });
    expect(bad1.status).toBe(400);
    expect(bad2.status).toBe(400);
  });
});
