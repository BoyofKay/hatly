/**
 * Owner decision 2026-12-13 (PD-039), over real HTTP: Operations create External orders (a store needs a Hatly driver) and Direct orders
 * (a customer ordered by phone / WhatsApp) in the admin panel. They are ordinary orders of one of two system customers: automatic /
 * manual dispatch, the driver app, cash collection and settlement are unchanged.
 *  - EXTERNAL: delivery fee only (the goods money stays between the store and the driver); no Wasaly pickup photo.
 *  - DIRECT: the phone is required; unpriced goods priced by Operations under the price switch (Operations accept for the customer).
 *  - A separate permission; the system customers never appear as customers.
 */
import { bootWorld, World } from './support/world';
import { Scenario, Actor, expectData } from './support/actors';
import { Permission } from '../../src/modules/permissions/permission.enum';
import { DIRECT_ORDERS_CUSTOMER_ID, EXTERNAL_ORDERS_CUSTOMER_ID } from '../../src/modules/admin-platform/orders/external-orders.service';
import { AutomaticDispatchService } from '../../src/modules/delivery/automatic-dispatch.service';

describe('E2E — PD-039 External and Direct orders', () => {
  let world: World;
  let s: Scenario;
  let superAdmin: Actor;
  let zoneId: string;

  const orderRow = async (id: string) => (await world.ds.query('SELECT * FROM orders WHERE id = $1', [id]))[0];
  const create = (token: string, body: Record<string, unknown>) => world.api('post', '/admin/external-orders', { token, body });
  const base = () => ({
    pickup: { text: 'Shop on Main St', latitude: 30.3, longitude: 31.45 },
    dropoff: { text: 'Building 5, 2nd floor', latitude: 30.42, longitude: 31.56, deliveryZoneId: zoneId },
    description: 'One bag, already paid to the shop',
  });

  beforeAll(async () => {
    world = await bootWorld();
    s = new Scenario(world);
    await s.configureDeliveryPricing();
    const area = await s.serviceArea({ radiusMeters: 50000 });
    superAdmin = await s.superAdmin();
    zoneId = (await s.deliveryZone({ serviceAreaId: area.id, feeMinor: 1500 })).id;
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

  it('needs its own permission; the form lists the active neighbourhoods', async () => {
    const ops = await s.admin([Permission.VIEW_ORDERS, Permission.MANAGE_ORDER_ISSUES]);
    expect((await create(ops.accessToken, { kind: 'EXTERNAL', ...base() })).status).toBe(403);
    const allowed = await s.admin([Permission.MANAGE_EXTERNAL_ORDERS]);
    const options = expectData<any>(await world.api('get', '/admin/external-orders/form-options', { token: allowed.accessToken }));
    expect(options.zones.map((z: any) => z.id)).toContain(zoneId);
    expectData(await create(allowed.accessToken, { kind: 'EXTERNAL', ...base() }), 201);
  });

  it('EXTERNAL: the driver collects the delivery fee only, sees the label and the real contact, and picks up without a Wasaly photo', async () => {
    const res = expectData<any>(await create(superAdmin.accessToken, { kind: 'EXTERNAL', contactName: 'Mona', contactPhone: '0100 123 4567', ...base() }), 201);
    expect(res.deliveryFeeMinor).toBeGreaterThan(0);
    const row = await orderRow(res.orderId);
    expect(row).toMatchObject({ external_kind: 'EXTERNAL', customer_id: EXTERNAL_ORDERS_CUSTOMER_ID, status: 'READY_FOR_PICKUP', payment_method: 'COD', external_contact_phone: '01001234567' });
    expect(Number(row.total_minor)).toBe(res.deliveryFeeMinor);
    expect(Number(row.amount_due_minor)).toBe(res.deliveryFeeMinor);

    const detail = expectData<any>(await world.api('get', `/admin/orders/${res.orderId}`, { token: superAdmin.accessToken }));
    expect(detail.externalKind).toBe('EXTERNAL');
    const list = expectData<any>(await world.api('get', '/admin/orders', { token: superAdmin.accessToken, query: { externalKind: 'EXTERNAL' } }));
    expect((list.data ?? list).map((o: any) => o.id)).toContain(res.orderId);

    const driver = await s.driver({ lat: 30.3001, lng: 31.4501 });
    expectData(await world.api('post', `/admin/orders/${res.orderId}/assign-driver`, { token: superAdmin.accessToken, body: { driverId: driver.driverId } }), 201);
    const delivery = expectData<any[]>(await world.api('get', '/driver/deliveries', { token: driver.accessToken })).find((d) => d.orderId === res.orderId);
    expect(delivery).toMatchObject({ externalKind: 'EXTERNAL', customerName: 'Mona', customerPhone: '01001234567', collectFromCustomerMinor: res.deliveryFeeMinor, payStoresTotalMinor: 0 });
    expect(delivery.segments[0].pickupPhotoRequired).toBe(false);
    expectData(await world.api('patch', `/driver/deliveries/${delivery.id}/status`, { token: driver.accessToken, body: { status: 'PICKED_UP' } }));
  });

  it('DIRECT: the phone is required; priced by Operations, accepted for the customer, then the driver collects goods + fee', async () => {
    const noPhone = await create(superAdmin.accessToken, { kind: 'DIRECT', ...base() });
    expect(noPhone.status).toBe(400);
    expect(noPhone.body.error.details.code).toBe('PHONE_REQUIRED');
    const res = expectData<any>(await create(superAdmin.accessToken, { kind: 'DIRECT', contactName: 'Ahmed', contactPhone: '01112223334', ...base() }), 201);
    const row = await orderRow(res.orderId);
    expect(row).toMatchObject({ external_kind: 'DIRECT', customer_id: DIRECT_ORDERS_CUSTOMER_ID, has_pending_ad_hoc_pricing: true, requires_price_confirmation: true, total_minor: null });

    const driver = await s.driver({ lat: 30.3002, lng: 31.4502 });
    expectData(await world.api('post', `/admin/orders/${res.orderId}/assign-driver`, { token: superAdmin.accessToken, body: { driverId: driver.driverId } }), 201);
    const delivery = expectData<any[]>(await world.api('get', '/driver/deliveries', { token: driver.accessToken })).find((d) => d.orderId === res.orderId);
    const pickup = () => world.api('patch', `/driver/deliveries/${delivery.id}/status`, { token: driver.accessToken, body: { status: 'PICKED_UP' } });
    expect((await pickup()).body.error.details.code).toBe('PRICE_NOT_ENTERED');

    const itemId = (await world.ds.query(`SELECT i.id FROM order_items i JOIN order_vendor_segments g ON g.id = i.order_vendor_segment_id WHERE g.order_id = $1`, [res.orderId]))[0].id;
    expectData(await world.api('post', `/admin/orders/items/${itemId}/confirm-price`, { token: superAdmin.accessToken, body: { amountMinor: 8000 } }), 201);
    expect((await pickup()).body.error.details.code).toBe('PRICE_NOT_CONFIRMED');
    expectData(await world.api('post', `/admin/orders/${res.orderId}/price/accept-for-customer`, { token: superAdmin.accessToken, body: {} }), 201);
    expectData(await pickup());
    const after = await orderRow(res.orderId);
    expect(Number(after.amount_due_minor)).toBe(8000 + res.deliveryFeeMinor);
    // The driver bought the goods with their own money: Hatly owes it back (as for a Hatly request).
    expect(await world.ds.query(`SELECT 1 FROM financial_events WHERE order_id = $1 AND type = 'DRIVER_REIMBURSEMENT_OWED'`, [res.orderId])).toHaveLength(1);
  });

  it('owner 2026-12-13 (HT-100168): an External order WITHOUT a drop-off pin is offered to a driver automatically, starting at the pickup', async () => {
    await world.ds.query('UPDATE drivers SET is_online = false, is_available = false');
    const driver = await s.driver({ lat: 30.3003, lng: 31.4503 });
    // The drop-off is priced from the neighbourhood's centre point (no pin) — exactly the HT-100168 case.
    await world.ds.query('UPDATE delivery_zones SET representative_latitude = 30.42, representative_longitude = 31.56 WHERE id = $1', [zoneId]);
    const { dropoff, ...rest } = base();
    const res = expectData<any>(await create(superAdmin.accessToken, { kind: 'EXTERNAL', ...rest, dropoff: { text: dropoff.text, deliveryZoneId: zoneId } }), 201);
    await s.setConfig('AUTOMATIC_DISPATCH_ENABLED', true);
    try {
      await world.app.get(AutomaticDispatchService).attemptAutomaticDispatch(res.orderId);
    } finally {
      await s.setConfig('AUTOMATIC_DISPATCH_ENABLED', false);
    }
    const [carrier] = await world.ds.query('SELECT driver_id FROM deliveries WHERE order_id = $1 AND deleted_at IS NULL', [res.orderId]);
    expect(carrier?.driver_id).toBe(driver.driverId);
    expect(await world.ds.query(`SELECT id FROM dispatch_alerts WHERE order_id = $1 AND reason = 'NO_ELIGIBLE_DRIVER' AND resolved_at IS NULL`, [res.orderId])).toHaveLength(0);
  });

  it('PD-042: the written drop-off address is optional — the driver sees the neighbourhood name instead', async () => {
    const { dropoff, ...rest } = base();
    const res = expectData<any>(await create(superAdmin.accessToken, { kind: 'EXTERNAL', ...rest, dropoff: { latitude: dropoff.latitude, longitude: dropoff.longitude, deliveryZoneId: zoneId } }), 201);
    const [zone] = await world.ds.query('SELECT name_ar, zone_name_ar FROM delivery_zones WHERE id = $1', [zoneId]);
    const row = await orderRow(res.orderId);
    expect(row.delivery_address_snapshot.line1).toContain(zone.name_ar);
    expect(row.external_details.dropoff.text).toContain(zone.name_ar);
  });

  it('owner 2026-12-13: a Direct order can start at a registered store; the driver sees the store and the neighbourhood in both languages', async () => {
    const area = (await world.ds.query('SELECT service_area_id FROM delivery_zones WHERE id = $1', [zoneId]))[0].service_area_id;
    const vendor = await s.vendor({ name: 'Direct Source', serviceAreaId: area, lat: 30.31, lng: 31.46 });
    // the branch has its own English name (different from the store's) — the order saves the branch name; both languages still follow the store
    await world.ds.query("UPDATE vendor_branches SET name = 'Direct Source - Main', name_ar = 'مصدر مباشر' WHERE id = $1", [vendor.branchId]);
    const { pickup, ...rest } = base();
    const res = expectData<any>(await create(superAdmin.accessToken, { kind: 'DIRECT', contactPhone: '01001112223', ...rest, pickup: { vendorBranchId: vendor.branchId } }), 201);
    const row = await orderRow(res.orderId);
    expect(row.external_details.pickup.vendorBranchId).toBe(vendor.branchId);
    expect(row.price_acknowledgement_only || row.requires_price_confirmation).toBe(true); // Direct follows the price switch
    const driver = await s.driver({ lat: 30.3101, lng: 31.4601 });
    expectData(await world.api('post', `/admin/orders/${res.orderId}/assign-driver`, { token: superAdmin.accessToken, body: { driverId: driver.driverId } }), 201);
    const delivery = expectData<any[]>(await world.api('get', '/driver/deliveries', { token: driver.accessToken })).find((d) => d.orderId === res.orderId);
    expect(delivery.segments[0].items[0].freeTextDescriptionSnapshot).toBe('One bag, already paid to the shop');
    expect(delivery.segments[0].items[0].productNameArSnapshot).toBe('طلب مباشر');
    const zone = delivery.deliveryAddress.deliveryZone;
    expect(zone.name).toBeTruthy();
    expect(zone.nameAr).toBeTruthy();
    // owner 2026-12-13 (QA): names in each language — the store's Arabic name, the neighbourhood's English name
    expect(delivery.segments[0].vendorBranchNameAr).toBe('مصدر مباشر');
    expect(delivery.serviceRoute.origin.labelAr).toBe('مصدر مباشر');
    expect(delivery.serviceRoute.origin.label).toBe('Direct Source');
    expect(delivery.serviceRoute.destination.label).toBe('Building 5, 2nd floor'); // typed text is kept as typed
    const admin = expectData<any>(await world.api('get', `/admin/orders/${res.orderId}`, { token: superAdmin.accessToken }));
    expect(admin.externalDetails.pickup).toMatchObject({ text: 'Direct Source', textAr: 'مصدر مباشر' });
    expect(admin.externalDetails.dropoff.text).toBe('Building 5, 2nd floor'); // typed text is kept as typed

    // no written address: the driver gets no Arabic text as the "address line" in English, only the neighbourhood by language
    const { dropoff, ...noText } = base();
    await world.ds.query('UPDATE drivers SET capacity_override = 2, is_available = true WHERE id = $1', [driver.driverId]);
    const res2 = expectData<any>(await create(superAdmin.accessToken, { kind: 'EXTERNAL', ...noText, dropoff: { latitude: dropoff.latitude, longitude: dropoff.longitude, deliveryZoneId: zoneId } }), 201);
    expectData(await world.api('post', `/admin/orders/${res2.orderId}/assign-driver`, { token: superAdmin.accessToken, body: { driverId: driver.driverId } }), 201);
    const d2 = expectData<any[]>(await world.api('get', '/driver/deliveries', { token: driver.accessToken })).find((d) => d.orderId === res2.orderId);
    expect(d2.deliveryAddress.line1).toBe('');
    expect(d2.serviceRoute.destination.label).toContain(zone.name);
    expect(d2.serviceRoute.destination.labelAr).toContain(zone.nameAr);
    const admin2 = expectData<any>(await world.api('get', `/admin/orders/${res2.orderId}`, { token: superAdmin.accessToken }));
    expect(admin2.externalDetails.dropoff.text).toContain(zone.name);
    expect(admin2.externalDetails.dropoff.textAr).toContain(zone.nameAr);
  });

  it('validation: drop-off neighbourhood and description are required; pickup and drop-off cannot be the same place', async () => {
    const noZone = await create(superAdmin.accessToken, { kind: 'EXTERNAL', ...base(), dropoff: { text: 'x', latitude: 30.42, longitude: 31.56 } });
    expect(noZone.body.error.details.code).toBe('ZONE_REQUIRED');
    const noText = await create(superAdmin.accessToken, { kind: 'EXTERNAL', ...base(), description: ' ' });
    expect(noText.body.error.details.code).toBe('DESCRIPTION_REQUIRED');
    const same = await create(superAdmin.accessToken, { kind: 'EXTERNAL', ...base(), pickup: { text: 'here', latitude: 30.42, longitude: 31.56 } });
    expect(same.body.error.details.code).toBe('ROUTE_SAME_POINT');
  });

  it('edit before pickup and cancel with the same permission; the system customers are never listed as customers', async () => {
    const res = expectData<any>(await create(superAdmin.accessToken, { kind: 'EXTERNAL', ...base() }), 201);
    expectData(await world.api('patch', `/admin/external-orders/${res.orderId}`, { token: superAdmin.accessToken, body: { contactName: 'Sara', description: 'Two bags' } }));
    expect((await orderRow(res.orderId)).external_contact_name).toBe('Sara');
    expectData(await world.api('post', `/admin/external-orders/${res.orderId}/cancel`, { token: superAdmin.accessToken, body: { reasonCode: 'CUSTOMER_REQUEST' } }), 201);
    expect((await orderRow(res.orderId)).status).toBe('CANCELLED');

    const customers = expectData<any>(await world.api('get', '/admin/customers', { token: superAdmin.accessToken, query: { limit: 100 } }));
    const ids = (customers.data ?? customers.items ?? customers).map((c: any) => c.id);
    expect(ids).not.toContain(EXTERNAL_ORDERS_CUSTOMER_ID);
    expect(ids).not.toContain(DIRECT_ORDERS_CUSTOMER_ID);
    // The system accounts cannot sign in.
    const [u] = await world.ds.query(`SELECT is_active, password_hash, is_system_account FROM users WHERE id = $1`, [EXTERNAL_ORDERS_CUSTOMER_ID]);
    expect(u).toMatchObject({ is_active: false, password_hash: null, is_system_account: true });
  });
});
