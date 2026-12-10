/**
 * F-07 (owner 2026-12-10): Operations record a failed delivery for the driver from the Admin panel — `POST admin/orders/:id/failed-delivery`.
 * Same state machine as the driver (reason + failedAt, driver released, OPS_FAILED_DELIVERY alert), same controlled reasons, no money moved;
 * MANAGE_ORDER_ISSUES only; only once the goods are with the driver. Real HTTP, real PostgreSQL.
 */
import { bootWorld, World } from './support/world';
import { Scenario, Actor, VendorFixture, expectData } from './support/actors';
import { Permission } from '../../src/modules/permissions/permission.enum';

describe('E2E — Operations record a failed delivery (F-07)', () => {
  let world: World;
  let s: Scenario;
  let issues: Actor;
  let viewer: Actor;
  let v: VendorFixture;
  let p: { id: string };
  const home = { lat: 30.425, lng: 31.565 };

  beforeAll(async () => {
    world = await bootWorld();
    s = new Scenario(world);
    await s.configureDeliveryPricing();
    const area = await s.serviceArea({ radiusMeters: 50000 });
    await s.superAdmin();
    issues = await s.admin([Permission.VIEW_ORDERS, Permission.MANAGE_ORDER_ISSUES], 'F Issues');
    viewer = await s.admin([Permission.VIEW_ORDERS, Permission.MANAGE_ORDER_FULFILMENT], 'F Fulfilment only');
    v = await s.vendor({ name: 'F Store', serviceAreaId: area.id, lat: 30.421, lng: 31.561, commissionBasisPoints: 1000 });
    p = await s.product(v, { priceMinor: 10000, inventoryMode: 'OPEN' });
    await s.setConfig('AUTOMATIC_DISPATCH_ENABLED', true);
  });
  afterAll(async () => {
    try {
      expect(world.unhandledServerErrors()).toEqual([]);
    } finally {
      await world.close();
    }
  });

  const pickedUpOrder = async (driverName: string) => {
    await s.driver({ lat: 30.422, lng: 31.562, fullName: driverName });
    const c = await s.customer();
    await s.addToCart(c, p.id, 1, {});
    const o = await s.checkout(c, home, 'COD');
    await s.vendorPrepares(v, o.id);
    const driver = await s.driverAssignedTo(o.id);
    const delivery = expectData<any[]>(await world.api('get', '/driver/deliveries', { token: driver.accessToken })).find((d) => d.orderId === o.id);
    expectData(await world.api('patch', `/driver/deliveries/${delivery.id}/status`, { token: driver.accessToken, body: { status: 'PICKED_UP' } }));
    return { o, driver };
  };
  const fail = (a: Actor, orderId: string, body: Record<string, unknown>) => world.api('post', `/admin/orders/${orderId}/failed-delivery`, { token: a.accessToken, body });

  it('records the failure like the driver would: reason + note, failedAt, driver freed, Operations alerted, no money moved, audited', async () => {
    const { o, driver } = await pickedUpOrder('F Driver One');
    const caps = expectData<any>(await world.api('get', `/admin/orders/${o.id}/capabilities`, { token: issues.accessToken }));
    expect(caps.adminCanFailDelivery).toBe(true);

    const res = expectData<any>(await fail(issues, o.id, { reasonCode: 'CUSTOMER_UNREACHABLE', note: 'Phone off, waited 10 minutes' }), 201);
    expect(res).toMatchObject({ status: 'FAILED_DELIVERY', failureReason: 'CUSTOMER_UNREACHABLE: Phone off, waited 10 minutes' });
    expect(res.failedAt).toBeTruthy();

    const [d] = await world.ds.query(`SELECT is_available FROM drivers WHERE id = $1`, [driver.driverId]);
    expect(d.is_available).toBe(true);
    const alerts = await world.ds.query(`SELECT 1 FROM staff_notifications WHERE order_id = $1 AND category = 'OPS_FAILED_DELIVERY'`, [o.id]);
    expect(alerts.length).toBeGreaterThan(0);
    const [{ n }] = await world.ds.query(`SELECT count(*)::int AS n FROM financial_events WHERE order_id = $1 AND type LIKE '%REFUND%'`, [o.id]);
    expect(n).toBe(0);
    const audit = await world.ds.query(`SELECT 1 FROM admin_audit_logs WHERE action = 'order.admin_failed_delivery' AND target_id = $1`, [o.id]);
    expect(audit).toHaveLength(1);
    // It now waits on the Failed Deliveries page like any driver-reported failure.
    const queue = expectData<any[]>(await world.api('get', '/admin/orders/failed-deliveries', { token: issues.accessToken }));
    expect(queue.some((r: any) => (r.orderId ?? r.id) === o.id)).toBe(true);

    // Once failed, a second attempt is a state conflict.
    expect((await fail(issues, o.id, { reasonCode: 'CUSTOMER_UNREACHABLE' })).status).toBe(409);
  });

  it('refuses an unknown reason, "Other" without a note, a caller without MANAGE_ORDER_ISSUES, and an order not yet picked up', async () => {
    const { o } = await pickedUpOrder('F Driver Two');
    expect((await fail(issues, o.id, { reasonCode: 'because' })).status).toBe(400);
    expect((await fail(issues, o.id, { reasonCode: 'OTHER' })).status).toBe(400);
    expect((await fail(viewer, o.id, { reasonCode: 'CUSTOMER_REFUSED' })).status).toBe(403);
    expect((await world.ds.query(`SELECT status FROM orders WHERE id = $1`, [o.id]))[0].status).toBe('PICKED_UP');

    const c = await s.customer();
    await s.addToCart(c, p.id, 1, {});
    const fresh = await s.checkout(c, home, 'COD');
    expect((await fail(issues, fresh.id, { reasonCode: 'CUSTOMER_REFUSED' })).status).toBe(409);
  });
});
