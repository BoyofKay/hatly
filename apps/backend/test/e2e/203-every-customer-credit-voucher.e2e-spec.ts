/**
 * Owner 2026-12-21: a 100 EGP Hatly credit voucher for every customer, current and new, that lands in My vouchers by itself, pays the
 * delivery fee only (at most 20 EGP per order), one per customer and per phone; and one delivered order verifies the customer.
 */
import { bootWorld, World } from './support/world';
import { Actor, Scenario, VendorFixture, expectData } from './support/actors';

describe('E2E — every-customer delivery credit voucher, verification by a delivered order', () => {
  let world: World;
  let s: Scenario;
  let admin: Actor;
  let vendor: VendorFixture;
  let product: { id: string };
  let promo: any;
  const home = { lat: 30.425, lng: 31.565 };
  const day = 86_400_000;
  const dev = (d: string) => ({ 'x-hatly-device': d });
  const body = { deliveryAddress: { line1: 'Voucher St', latitude: home.lat, longitude: home.lng }, paymentMethod: 'COD' };
  const mine = async (c: Actor, d: string) => expectData<any[]>(await world.api('get', '/customer/vouchers', { token: c.accessToken, headers: dev(d) }));

  beforeAll(async () => {
    world = await bootWorld();
    s = new Scenario(world);
    await s.configureDeliveryPricing({ per100mMinor: 100, minimumMinor: 3500 });
    const area = await s.serviceArea({ radiusMeters: 50000 });
    vendor = await s.vendor({ name: 'Voucher Grill', serviceAreaId: area.id, lat: 30.421, lng: 31.561 });
    product = await s.product(vendor, { priceMinor: 10000, inventoryMode: 'OPEN' });
    admin = await s.superAdmin();
  });
  afterAll(async () => {
    try {
      expect(world.unhandledServerErrors()).toEqual([]);
    } finally {
      await world.close();
    }
  });

  it('is given to a current customer by itself, one per phone, and pays only the delivery fee, 20 EGP at most per order', async () => {
    const current = await s.customer('Old customer'); // an account made before the voucher
    await world.ds.query(`UPDATE users SET promo_verified_at = now() WHERE id = $1`, [current.id]);
    promo = expectData<any>(await world.api('post', '/admin/promotions', { token: admin.accessToken, body: {
      name: '100 EGP delivery credit', nameAr: 'رصيد توصيل 100', kind: 'VOUCHER', benefit: 'CREDIT', target: 'DELIVERY_FEE', discountType: 'FIXED',
      discountValue: 10000, maxDiscountMinor: 2000, scopeType: 'ALL', appliesHatlyService: false, appliesWasallyService: false, maxCodes: 50,
      autoIssue: 'ALL_CUSTOMERS', startsAt: new Date(Date.now() - day).toISOString(), endsAt: new Date(Date.now() + 6 * day).toISOString() } }), 201);
    expect(promo).toMatchObject({ autoIssue: 'ALL_CUSTOMERS', benefit: 'CREDIT', target: 'DELIVERY_FEE' });

    const list = await mine(current, 'a1b2c3d4e5f60701');
    expect(list).toEqual([expect.objectContaining({ benefit: 'CREDIT', creditLeftMinor: 10000 })]);
    const [code] = await world.ds.query(`SELECT expires_at FROM promotion_codes WHERE promotion_id = $1 AND assigned_customer_id = $2`, [promo.id, current.id]);
    expect(new Date(code.expires_at).getTime()).toBe(new Date(promo.endsAt).getTime()); // no valid days: until the deal ends
    expect(await mine(current, 'a1b2c3d4e5f60701')).toHaveLength(1); // opening again gives no second one

    // another account on the same phone gets none
    const second = await s.customer('Second account');
    expect(await mine(second, 'a1b2c3d4e5f60701')).toHaveLength(0);
    // owner 2026-12-22: an app that cannot say which phone it is (iPhone, older Android) still gets one, one per account
    const noPhone = await s.customer('No phone id');
    expect(expectData<any[]>(await world.api('get', '/customer/vouchers', { token: noPhone.accessToken }))).toHaveLength(1);
    expect(expectData<any[]>(await world.api('get', '/customer/vouchers', { token: noPhone.accessToken }))).toHaveLength(1);

    // checkout: the credit pays 20 EGP of the 35 EGP fee, nothing of the items
    await s.addToCart(current, product.id, 1);
    const q = expectData<any>(await world.api('post', '/checkout/quote', { token: current.accessToken, body, headers: dev('a1b2c3d4e5f60701') }), 201);
    expect(q.delivery.feeMinor).toBeGreaterThanOrEqual(3500);
    expect(q.summary.creditAppliedMinor).toBe(2000);
    const o = expectData<any>(await world.api('post', '/orders', { token: current.accessToken, body: { ...body, quoteToken: q.quoteToken }, headers: dev('a1b2c3d4e5f60701') }), 201);
    const [r] = await world.ds.query(`SELECT credit_amount_minor, amount_due_minor, total_minor FROM orders WHERE id = $1`, [o.id]);
    expect(Number(r.credit_amount_minor)).toBe(2000);
    expect(Number(r.amount_due_minor)).toBe(Number(r.total_minor) - 2000);
    expect((await mine(current, 'a1b2c3d4e5f60701'))[0].creditLeftMinor).toBe(8000);
  });

  it('a new sign-up gets it too and uses it without a verified phone (owner 2026-12-22); one delivered order still verifies the customer', async () => {
    const fresh = await s.customer('Street sign-up');
    await world.ds.query(`UPDATE users SET is_phone_verified = false, promo_verified_at = NULL WHERE id = $1`, [fresh.id]); // no SMS code yet
    expect(await mine(fresh, 'a1b2c3d4e5f60702')).toEqual([expect.objectContaining({ creditLeftMinor: 10000 })]);
    await s.addToCart(fresh, product.id, 1);
    const q = expectData<any>(await world.api('post', '/checkout/quote', { token: fresh.accessToken, body, headers: dev('a1b2c3d4e5f60702') }), 201);
    expect(q.summary.creditAppliedMinor).toBe(2000); // owner 2026-12-22: no verified phone needed
    const o = expectData<any>(await world.api('post', '/orders', { token: fresh.accessToken, body: { ...body, quoteToken: q.quoteToken }, headers: dev('a1b2c3d4e5f60702') }), 201);

    await s.driver({ lat: 30.42, lng: 31.56 });
    await s.vendorPrepares(vendor, o.id);
    const d = await s.driverAssignedTo(o.id);
    const delivery = expectData<any[]>(await world.api('get', '/driver/deliveries', { token: d.accessToken })).find((x) => x.orderId === o.id);
    const step = (status: string, extra: Record<string, unknown> = {}) =>
      world.api('patch', `/driver/deliveries/${delivery.id}/status`, { token: d.accessToken, body: { status, ...extra } });
    expectData(await step('PICKED_UP'));
    expectData(await step('ON_THE_WAY'));
    expectData(await step('DELIVERED', { proofPhotoUrl: await s.uploadFakePhoto(d.accessToken), recipientName: 'Customer' }));
    const [u] = await world.ds.query(`SELECT promo_verified_at, promo_verification_method FROM users WHERE id = $1`, [fresh.id]);
    expect(u.promo_verified_at).not.toBeNull();
    expect(u.promo_verification_method).toBe('HISTORY');

    await s.addToCart(fresh, product.id, 1);
    const q2 = expectData<any>(await world.api('post', '/checkout/quote', { token: fresh.accessToken, body, headers: dev('a1b2c3d4e5f60702') }), 201);
    expect(q2.summary.creditAppliedMinor).toBe(2000);
  });

  it('a customer who goes straight to checkout (from the push) gets it there and the order uses it — no hang', async () => {
    const c = await s.customer('Straight to checkout');
    const phone = 'a1b2c3d4e5f60703';
    // the phone is known from the app's session check, but no voucher screen was opened
    await world.api('get', '/auth/customer/me', { token: c.accessToken, headers: dev(phone) });
    await s.addToCart(c, product.id, 1);
    const q = expectData<any>(await world.api('post', '/checkout/quote', { token: c.accessToken, body, headers: dev(phone) }), 201);
    expect(q.summary.creditAppliedMinor).toBe(2000);
    const o = expectData<any>(await world.api('post', '/orders', { token: c.accessToken, body: { ...body, quoteToken: q.quoteToken }, headers: dev(phone) }), 201);
    const [r] = await world.ds.query(`SELECT credit_amount_minor FROM orders WHERE id = $1`, [o.id]);
    expect(Number(r.credit_amount_minor)).toBe(2000);
  });

  it('the rule can be switched off in Settings', async () => {
    await world.ds.query(`INSERT INTO business_config (key, value) VALUES ('PROMO_VERIFY_BY_DELIVERED_ORDER', 'false'::jsonb) ON CONFLICT (key) DO UPDATE SET value = 'false'::jsonb`);
    const svc = world.app.get(require('../../src/modules/promotions/promotions.service').PromotionsService);
    const c = await s.customer('Switch off');
    await world.ds.query(`UPDATE users SET is_phone_verified = false, promo_verified_at = NULL WHERE id = $1`, [c.id]);
    expect(await svc.verifyByDeliveredOrder(world.ds.manager, c.id)).toBe(false);
    await world.ds.query(`DELETE FROM business_config WHERE key = 'PROMO_VERIFY_BY_DELIVERED_ORDER'`);
    expect(await svc.verifyByDeliveredOrder(world.ds.manager, c.id)).toBe(true);
  });
});
