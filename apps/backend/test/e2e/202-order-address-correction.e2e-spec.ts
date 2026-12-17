/**
 * PD-051 (owner 2026-12-17), over real HTTP and a real database: Operations with CORRECT_ORDER_ADDRESS correct the delivery address of
 * an order before pickup. The delivery fee is recalculated for the new neighborhood ("System recalculates"), the delivery deal is decided
 * again (eligibility included), the money follows (cash due, wallet refund), and the customer accepts the new total or is told,
 * following the price acceptance switch. A decline cancels the whole order.
 */
import { randomUUID } from 'crypto';
import { bootWorld, World } from './support/world';
import { Actor, Scenario, VendorFixture, expectData, withQuoteToken } from './support/actors';
import { Permission } from '../../src/modules/permissions/permission.enum';

describe('E2E — order address correction (PD-051)', () => {
  let world: World;
  let s: Scenario;
  let admin: Actor;
  let vendor: VendorFixture;
  let product: { id: string };
  const tag = randomUUID().slice(0, 6);
  const P = { lat: 30.6, lng: 31.95 };
  const north = (m: number) => ({ latitude: P.lat + m / 111_195, longitude: P.lng });
  let station: string;
  let kafr: string;
  const day = 86_400_000;
  let seed = 0;

  beforeAll(async () => {
    world = await bootWorld();
    s = new Scenario(world);
    admin = await s.superAdmin();
    await s.configureDeliveryPricing({ per100mMinor: 100, minimumMinor: 500 });
    await s.setConfig('AUTOMATIC_DISPATCH_ENABLED', false);
    const area = await s.serviceArea({ lat: P.lat, lng: P.lng, radiusMeters: 9000 });
    vendor = await s.vendor({ name: `Fix Store ${tag}`, serviceAreaId: area.id, lat: P.lat - 0.005, lng: P.lng });
    product = await s.product(vendor, { priceMinor: 10000, inventoryMode: 'OPEN' });
    await s.deliveryZone({ serviceAreaId: area.id });
    const town = expectData<any[]>(await world.api('post', '/admin/delivery-zones/group/save', {
      token: admin.accessToken,
      body: {
        serviceAreaId: area.id, zoneName: `Fix Town ${tag}`, zoneNameAr: `مدينة التصحيح ${tag}`, displayOrder: 1, isActive: true, areaType: 'TOWN',
        neighborhoods: [{ name: `Station ${tag}`, nameAr: `المحطة ${tag}`, deliveryFeeMinor: 2000, isActive: true, centerLatitude: north(0).latitude, centerLongitude: north(0).longitude }],
      },
    }), 201);
    station = town[0].id;
    const village = expectData<any[]>(await world.api('post', '/admin/delivery-zones/group/save', {
      token: admin.accessToken,
      body: {
        serviceAreaId: area.id, zoneName: `Kafr Fix ${tag}`, zoneNameAr: `كفر التصحيح ${tag}`, displayOrder: 2, isActive: true, areaType: 'VILLAGE',
        neighborhoods: [{ name: `Kafr Fix ${tag}`, nameAr: `كفر التصحيح ${tag}`, deliveryFeeMinor: 3800, isActive: true, centerLatitude: north(4000).latitude, centerLongitude: north(4000).longitude }],
      },
    }), 201);
    kafr = village[0].id;
  });
  afterAll(async () => {
    try {
      expect(world.unhandledServerErrors()).toEqual([]);
    } finally {
      await world.close();
    }
  });

  const order = async (c: Actor, zoneId: string, paymentMethod = 'COD', extra: Record<string, unknown> = {}) => {
    const addr = expectData<any>(await world.api('post', '/addresses', { token: c.accessToken, body: { mode: 'MANUAL', line1: 'شارع التجربة', deliveryZoneId: zoneId } }), 201);
    await s.addToCart(c, product.id, 1);
    return expectData<any>(await world.api('post', '/orders', { token: c.accessToken, body: await withQuoteToken(world, c.accessToken, { addressId: addr.id, paymentMethod, ...extra }) }), 201);
  };
  const row = async (id: string) => (await world.ds.query(
    `SELECT delivery_fee_minor::int AS fee, delivery_fee_discount_minor::int AS disc, total_minor::int AS total, amount_due_minor::int AS due, status,
            requires_price_confirmation AS rpc, price_confirmed_at, address_correction_awaiting AS awaiting, delivery_address_snapshot AS addr
       FROM orders WHERE id = $1`, [id]))[0];
  const correct = (id: string, zoneId: string, token = admin.accessToken, path = 'address-correction') =>
    world.api('post', `/admin/orders/${id}/${path}`, { token, body: { deliveryZoneId: zoneId, line1: 'كفر التصحيح بجوار المسجد', reason: 'Customer lives in the village' } });

  it('recalculates the fee for the new neighborhood; preview saves nothing; the customer must accept; only with the permission', async () => {
    const c = await s.customer('Fix COD');
    const o = await order(c, station);
    const before = await row(o.id);

    const noPerm = await s.admin([Permission.VIEW_ORDERS, Permission.MANAGE_ORDER_ISSUES]);
    expect((await correct(o.id, kafr, noPerm.accessToken)).status).toBe(403);
    expect((await world.api('get', '/admin/orders/address-correction/zones', { token: noPerm.accessToken })).status).toBe(403);
    const zones = expectData<any[]>(await world.api('get', '/admin/orders/address-correction/zones', { token: admin.accessToken }));
    expect(zones.map((z) => z.id)).toEqual(expect.arrayContaining([station, kafr]));

    const preview = expectData<any>(await correct(o.id, kafr, admin.accessToken, 'address-correction/preview'), 201);
    expect(preview.correctionId).toBeNull();
    expect(preview.newFeeMinor).toBeGreaterThan(preview.oldFeeMinor);
    expect(await row(o.id)).toEqual(before); // nothing saved

    // Saving re-checks what the preview showed: a different amount is refused and nothing is saved.
    const stale = await world.api('post', `/admin/orders/${o.id}/address-correction`, {
      token: admin.accessToken,
      body: { deliveryZoneId: kafr, line1: 'كفر التصحيح بجوار المسجد', reason: 'Customer lives in the village', expectedNewNetFeeMinor: preview.newNetFeeMinor + 100, expectedNewTotalMinor: preview.newTotalMinor },
    });
    expect(stale.status).toBe(409);
    expect(stale.body.error.details.code).toBe('ADDRESS_CORRECTION_CHANGED');
    expect(await row(o.id)).toEqual(before);

    const done = expectData<any>(await world.api('post', `/admin/orders/${o.id}/address-correction`, {
      token: admin.accessToken,
      body: { deliveryZoneId: kafr, line1: 'كفر التصحيح بجوار المسجد', reason: 'Customer lives in the village', expectedNewNetFeeMinor: preview.newNetFeeMinor, expectedNewTotalMinor: preview.newTotalMinor },
    }), 201);
    expect(done.correctionId).toBeTruthy();
    // The same address again changes nothing and is refused.
    const again = await correct(o.id, kafr);
    expect(again.status).toBe(409);
    expect(again.body.error.details.code).toBe('ADDRESS_CORRECTION_UNCHANGED');
    expect(done.customerStep).toBe('ACCEPT');
    const delta = done.newNetFeeMinor - done.oldNetFeeMinor;
    expect(delta).toBeGreaterThan(0);
    expect(done.extraCashMinor).toBe(delta);
    const after = await row(o.id);
    expect(after.fee).toBe(done.newNetFeeMinor);
    expect(after.total).toBe(before.total + delta);
    expect(after.due).toBe(before.due + delta);
    expect(after.addr.deliveryZoneId).toBe(kafr);
    expect(after.addr.line1).toBe('كفر التصحيح بجوار المسجد');
    expect(after.rpc).toBe(true);
    expect(after.awaiting).toBe(true);

    const mine = expectData<any>(await world.api('get', `/orders/${o.id}`, { token: c.accessToken }));
    expect(mine.priceConfirmation).toMatchObject({ status: 'AWAITING_CUSTOMER', declineCancels: 'ORDER' });
    expectData(await world.api('post', `/orders/${o.id}/price/accept`, { token: c.accessToken }), 201);
    expect((await row(o.id)).awaiting).toBe(false);

    const history = expectData<any[]>(await world.api('get', `/admin/orders/${o.id}/address-corrections`, { token: admin.accessToken }));
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ reason: 'Customer lives in the village', customerStep: 'ACCEPT', newZone: { id: kafr } });
  });

  it('a declined new total cancels the whole order', async () => {
    const c = await s.customer('Fix decline');
    const o = await order(c, station);
    expectData(await correct(o.id, kafr), 201);
    expectData(await world.api('post', `/orders/${o.id}/price/decline`, { token: c.accessToken }), 201);
    expect((await row(o.id)).status).toBe('CANCELLED');
  });

  it('a delivery deal limited to the old neighborhood no longer applies; with acceptance off the customer is only told', async () => {
    await s.setConfig('PRICE_CONFIRMATION_REQUIRED', false);
    const name = `FIX10-${tag}`;
    const promo = expectData<any>(await world.api('post', '/admin/promotions', {
      token: admin.accessToken,
      body: {
        name, nameAr: name, kind: 'AUTOMATIC', target: 'DELIVERY_FEE', discountType: 'FIXED_FEE', discountValue: 300, scopeType: 'ALL', zoneIds: [station],
        startsAt: new Date(Date.now() - day).toISOString(), endsAt: new Date(Date.now() + 30 * day).toISOString(),
      },
    }), 201);
    try {
      const c = await s.customer('Fix deal');
      const o = await order(c, station);
      expect((await row(o.id)).fee).toBe(300);
      const done = expectData<any>(await correct(o.id, kafr), 201);
      expect(done.newFeeDiscountMinor).toBe(0);
      expect(done.customerStep).toBe('NOTICE');
      const after = await row(o.id);
      expect(after.disc).toBe(0);
      expect(after.fee).toBe(done.newFeeMinor);
      expect(after.rpc).toBe(false);
      const [r] = await world.ds.query(`SELECT count(*) FILTER (WHERE reversed_at IS NULL)::int AS live, count(*)::int AS all FROM promotion_redemptions WHERE order_id = $1`, [o.id]);
      expect(r).toEqual({ live: 0, all: 1 });
    } finally {
      await world.api('patch', `/admin/promotions/${promo.id}/active`, { token: admin.accessToken, body: { active: false } });
      await world.ds.query(`UPDATE promotions SET is_active = false WHERE id = $1`, [promo.id]);
      await s.setConfig('PRICE_CONFIRMATION_REQUIRED', true);
    }
  });

  it('wallet-paid: a lower fee is refunded to the wallet; a higher fee is refused (paid in full in advance)', async () => {
    const c = await s.customer('Fix wallet');
    await world.ds.query(`INSERT INTO wallet_transactions (customer_id, amount_delta_minor, type, idempotency_key, reason) VALUES ($1, 50000, 'ADMIN_CREDIT', $2, 'e2e')`, [c.id, `e2e-fix-${tag}-${seed++}`]);
    const o = await order(c, kafr, 'WALLET');
    const before = await row(o.id);
    const balance = async () => Number((await world.ds.query(`SELECT coalesce(sum(amount_delta_minor), 0)::int AS b FROM wallet_transactions WHERE customer_id = $1`, [c.id]))[0].b);
    const b0 = await balance();
    const done = expectData<any>(await correct(o.id, station), 201);
    const drop = done.oldNetFeeMinor - done.newNetFeeMinor;
    expect(drop).toBeGreaterThan(0);
    expect(done.refundedMinor).toBe(drop);
    expect(done.customerStep).toBe('NOTICE'); // a lower total is only told, never something to accept
    expect(await balance()).toBe(b0 + drop);
    expect((await row(o.id)).total).toBe(before.total - drop);

    const up = await correct(o.id, kafr);
    expect(up.status).toBe(409);
    expect(up.body.error?.details?.code ?? up.body.details?.code).toBe('ADDRESS_CORRECTION_PREPAID_INCREASE');
  });

  it('a Hatly request: the route end at the customer moves to the new neighborhood and its fee is recalculated; the price is still to come', async () => {
    const c = await s.customer('Fix Hatly');
    const addr = expectData<any>(await world.api('post', '/addresses', { token: c.accessToken, body: { mode: 'MANUAL', line1: 'شارع التجربة', deliveryZoneId: station } }), 201);
    expectData(await world.api('post', '/cart/adhoc-items', { token: c.accessToken, body: { adHocPlaceName: 'Pharmacy', adHocServiceType: 'BUY_FROM_PLACE', freeTextDescription: 'Panadol', quantity: 1, pickupLatitude: P.lat - 0.004, pickupLongitude: P.lng } }), 201);
    const o = expectData<any>(await world.api('post', '/orders', { token: c.accessToken, body: await withQuoteToken(world, c.accessToken, { addressId: addr.id, paymentMethod: 'COD' }) }), 201);
    const before = await row(o.id);
    const done = expectData<any>(await correct(o.id, kafr), 201);
    expect(done.newFeeMinor).toBeGreaterThan(done.oldFeeMinor);
    expect(done.customerStep).toBe('NONE'); // the request's price is still to come; the customer accepts the whole total then
    const after = await row(o.id);
    expect(after.fee).toBeGreaterThan(before.fee);
    const [seg] = await world.ds.query(`SELECT ad_hoc_destination_latitude_snapshot AS lat FROM order_vendor_segments WHERE order_id = $1`, [o.id]);
    expect(Math.abs(Number(seg.lat) - north(4000).latitude)).toBeLessThan(0.0005);
  });
});

