/**
 * Unique voucher codes and "deals for you" (owner decisions 2026-12-04, PD-020): the server generates a batch of unique codes for a
 * Voucher deal; a customer claims one (QR / flyer) and it becomes theirs — nobody else can use it; it is used once; a cancelled order gives
 * it back; staff can give a personal voucher; the checkout lists the customer's vouchers and "spend X more" deals.
 */
import { bootWorld, World } from './support/world';
import { Actor, Scenario, VendorFixture, expectData } from './support/actors';

describe('E2E — unique voucher codes and deals for you', () => {
  let world: World;
  let s: Scenario;
  let admin: Actor;
  let vendor: VendorFixture;
  let product: { id: string };
  let voucherPromo: any;
  const home = { lat: 30.425, lng: 31.565 };
  const day = 86_400_000;
  const body = (couponCode?: string) => ({ deliveryAddress: { line1: 'Voucher St', latitude: home.lat, longitude: home.lng }, paymentMethod: 'COD', ...(couponCode ? { couponCode } : {}) });
  const quote = async (c: Actor, couponCode?: string) => expectData<any>(await world.api('post', '/checkout/quote', { token: c.accessToken, body: body(couponCode) }), 201);
  const order = async (c: Actor, couponCode?: string) => {
    const q = await world.api('post', '/checkout/quote', { token: c.accessToken, body: body(couponCode) });
    return world.api('post', '/orders', { token: c.accessToken, body: { ...body(couponCode), quoteToken: q.body?.data?.quoteToken } });
  };

  beforeAll(async () => {
    world = await bootWorld();
    s = new Scenario(world);
    await s.configureDeliveryPricing({ per100mMinor: 1000, minimumMinor: 1500 });
    const area = await s.serviceArea({ radiusMeters: 50000 });
    vendor = await s.vendor({ name: 'Voucher Grill', serviceAreaId: area.id, lat: 30.421, lng: 31.561 });
    product = await s.product(vendor, { priceMinor: 20000, inventoryMode: 'OPEN' });
    admin = await s.superAdmin();
    voucherPromo = expectData<any>(await world.api('post', '/admin/promotions', {
      token: admin.accessToken,
      body: { name: 'Street voucher 30', nameAr: 'قسيمة 30', kind: 'VOUCHER', target: 'ITEMS', discountType: 'FIXED', discountValue: 3000, minSubtotalMinor: 15000, scopeType: 'ALL', stackable: true, maxCodes: 100,
        startsAt: new Date(Date.now() - day).toISOString(), endsAt: new Date(Date.now() + 30 * day).toISOString() },
    }), 201);
  });
  afterAll(async () => {
    await world.close();
  });

  it('a batch of unique codes: claimed by one customer, used once, given back on cancellation, never usable by another customer', async () => {
    const batch = expectData<any>(await world.api('post', `/admin/promotions/${voucherPromo.id}/batches`, { token: admin.accessToken, body: { label: 'Street event', quantity: 25, prefix: 'HTL' } }), 201);
    const codes = expectData<any[]>(await world.api('get', `/admin/promotions/batches/${batch.id}/codes`, { token: admin.accessToken }));
    expect(codes).toHaveLength(25);
    expect(new Set(codes.map((c) => c.code)).size).toBe(25);
    for (const c of codes) expect(c.code).toMatch(/^HTL-[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/);

    const a = await s.customer('Voucher A');
    const b = await s.customer('Voucher B');
    const code = codes[0].code;
    const claimed = expectData<any>(await world.api('post', '/customer/vouchers/claim', { token: a.accessToken, body: { code: code.toLowerCase() } }), 201);
    expect(claimed.code).toBe(code);
    expect(expectData<any[]>(await world.api('get', '/customer/vouchers', { token: a.accessToken })).map((v) => v.code)).toEqual([code]);
    expect(JSON.stringify((await world.api('post', '/customer/vouchers/claim', { token: b.accessToken, body: { code } })).body)).toContain('PROMO_CODE_NOT_YOURS');

    // checkout lists A's voucher; used with its code it discounts 30 EGP
    await s.addToCart(a, product.id, 1);
    const q = await quote(a);
    expect(q.deals.find((d: any) => d.kind === 'VOUCHER')).toMatchObject({ code, status: 'AVAILABLE' });
    const applied = await quote(a, code);
    expect(applied.coupon.status).toBe('APPLIED');
    expect(applied.savedMinor).toBeGreaterThanOrEqual(3000);
    const placed = expectData<any>(await order(a, code), 201);
    expect(expectData<any[]>(await world.api('get', '/customer/vouchers', { token: a.accessToken }))).toHaveLength(0); // used

    // cancelled: the voucher goes back to A
    expectData(await world.api('post', `/orders/${placed.id}/cancel`, { token: a.accessToken, body: {} }), 201);
    expect(expectData<any[]>(await world.api('get', '/customer/vouchers', { token: a.accessToken })).map((v) => v.code)).toEqual([code]);

    // B cannot use A's code at checkout either
    await s.addToCart(b, product.id, 1);
    expect((await quote(b, code)).coupon.reasonCode).toBe('PROMO_CODE_NOT_YOURS');

    // disabled batch: the code no longer works
    expectData(await world.api('post', `/admin/promotions/batches/${batch.id}/disable`, { token: admin.accessToken, body: { disabled: true } }), 201);
    await s.addToCart(a, product.id, 1); // the basket emptied when A ordered
    expect((await quote(a, code)).coupon.status).toBe('REJECTED');
  });

  it('staff give a personal voucher; the basket shows "spend X more" for a deal with a minimum', async () => {
    const c = await s.customer('Personal');
    expectData(await world.api('post', `/admin/promotions/${voucherPromo.id}/batches`, { token: admin.accessToken, body: { quantity: 1, customerId: c.id, label: 'Apology' } }), 201);
    const mine = expectData<any[]>(await world.api('get', '/customer/vouchers', { token: c.accessToken }));
    expect(mine).toHaveLength(1);
    const cheap = await s.product(vendor, { priceMinor: 5000, inventoryMode: 'OPEN' });
    await s.addToCart(c, cheap.id, 1);
    const deals = expectData<any[]>(await world.api('get', '/customer/deals', { token: c.accessToken }));
    expect(deals.find((d) => d.kind === 'VOUCHER')).toMatchObject({ status: 'NEEDS_MORE', shortByMinor: 10000 });
  });
});
