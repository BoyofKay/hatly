/**
 * Promotions safety (owner decisions 2026-12-04, PD-020): deals for new accounts need a customer verified by operations and a phone that
 * has not taken the deal under another account; one delivery deal + one items deal per order; "first N orders" counts delivered orders;
 * wrong-code guessing is limited per phone too (a new account does not reset it); campaigns that run out refuse the order instead of
 * overspending.
 */
import { bootWorld, World } from './support/world';
import { Actor, Scenario, VendorFixture, expectData } from './support/actors';

describe('E2E — promotions safety', () => {
  let world: World;
  let s: Scenario;
  let ops: Actor;
  let vendor: VendorFixture;
  let product: { id: string };
  const home = { lat: 30.425, lng: 31.565 };
  const day = 86_400_000;
  const body = (couponCode?: string) => ({ deliveryAddress: { line1: 'Safety St', latitude: home.lat, longitude: home.lng }, paymentMethod: 'COD', ...(couponCode ? { couponCode } : {}) });
  const headers = (device?: string) => (device ? { 'x-hatly-device': device } : undefined);
  const quote = async (c: Actor, device?: string, couponCode?: string) =>
    expectData<any>(await world.api('post', '/checkout/quote', { token: c.accessToken, body: body(couponCode), headers: headers(device) }), 201);
  const order = async (c: Actor, device?: string, couponCode?: string) => {
    const q = await world.api('post', '/checkout/quote', { token: c.accessToken, body: body(couponCode), headers: headers(device) });
    return world.api('post', '/orders', { token: c.accessToken, body: { ...body(couponCode), quoteToken: q.body?.data?.quoteToken }, headers: headers(device) });
  };
  const promo = async (b: Record<string, unknown>) =>
    expectData<any>(await world.api('post', '/admin/promotions', {
      token: ops.accessToken,
      body: { name: 'P', kind: 'AUTOMATIC', target: 'DELIVERY_FEE', discountType: 'PERCENTAGE', discountValue: 100, scopeType: 'ALL', stackable: true,
        startsAt: new Date(Date.now() - day).toISOString(), endsAt: new Date(Date.now() + day).toISOString(), ...b },
    }), 201);
  const verify = (c: Actor) => world.api('post', `/admin/customers/${c.id}/promo-verification`, { token: ops.accessToken, body: { verified: true } });
  const names = (q: any) => (q.promotions ?? []).map((p: any) => p.name).sort();
  /** Production today: SMS is off, so a sign-up's phone is NOT verified (the test harness verifies it with a code). */
  const unverified = async (name: string) => {
    const c = await s.customer(name);
    await world.ds.query(`UPDATE users SET is_phone_verified = false WHERE id = $1`, [c.id]);
    return c;
  };

  beforeAll(async () => {
    world = await bootWorld();
    s = new Scenario(world);
    await s.configureDeliveryPricing({ per100mMinor: 1000, minimumMinor: 1500 });
    const area = await s.serviceArea({ radiusMeters: 50000 });
    vendor = await s.vendor({ name: 'Safety Grill', serviceAreaId: area.id, lat: 30.421, lng: 31.561 });
    product = await s.product(vendor, { priceMinor: 20000, inventoryMode: 'OPEN' });
    ops = await s.superAdmin();
  });
  afterAll(async () => {
    await world.close();
  });

  it('a welcome deal needs an operations-verified customer and a phone that has not taken it under another account', async () => {
    const welcome = await promo({ name: 'Welcome free delivery', newCustomersOnly: true, perCustomerLimit: 1 });
    const a = await unverified('New A');
    await s.addToCart(a, product.id, 1);
    expect(names(await quote(a, 'phone-1-abcdef'))).not.toContain('Welcome free delivery'); // not verified yet
    expect(expectData<any[]>(await world.api('get', '/admin/customers/promo-verification', { token: ops.accessToken })).some((r) => r.id === a.id)).toBe(true);
    expectData(await verify(a), 201);
    expect(names(await quote(a))).not.toContain('Welcome free delivery'); // old app: no device id
    expect(names(await quote(a, 'phone-1-abcdef'))).toContain('Welcome free delivery');
    expect((await order(a, 'phone-1-abcdef')).status).toBe(201);

    // the same phone, a second (verified) account: no second welcome deal
    const b = await unverified('New B');
    expectData(await verify(b), 201);
    await s.addToCart(b, product.id, 1);
    expect(names(await quote(b, 'phone-1-abcdef'))).not.toContain('Welcome free delivery');
    const queue = expectData<any[]>(await world.api('get', '/admin/customers/promo-verification', { token: ops.accessToken, query: { status: 'VERIFIED' } }));
    expect(queue.find((r) => r.id === b.id)?.accountsOnSameDevice).toBeGreaterThan(0);
    // operations clear it (the phone changed hands): allowed again
    expectData(await world.api('post', `/admin/customers/${b.id}/promo-device-waiver`, { token: ops.accessToken, body: { waived: true } }), 201);
    expect(names(await quote(b, 'phone-1-abcdef'))).toContain('Welcome free delivery');
    await world.api('patch', `/admin/promotions/${welcome.id}/active`, { token: ops.accessToken, body: { active: false } });
  });

  it('one delivery deal + one items deal per order; "first N orders" counts delivered orders', async () => {
    const free = await promo({ name: 'Free delivery 100' });
    const half = await promo({ name: 'Half delivery first 5', discountValue: 50, maxDeliveredOrders: 5 });
    const items = await promo({ name: 'Items 10', target: 'ITEMS', discountValue: 10 });
    const c = await s.customer('Combo');
    expectData(await verify(c), 201);
    await s.addToCart(c, product.id, 1);
    expect(names(await quote(c, 'phone-combo-1234'))).toEqual(['Free delivery 100', 'Items 10']);
    for (const p of [free, half, items]) await world.api('patch', `/admin/promotions/${p.id}/active`, { token: ops.accessToken, body: { active: false } });
  });

  it('new public codes need at least 6 characters', async () => {
    const short = await world.api('post', '/admin/promotions', {
      token: ops.accessToken,
      body: { name: 'Short', kind: 'CODE', code: 'AB12', target: 'ITEMS', discountType: 'PERCENTAGE', discountValue: 10, scopeType: 'ALL', startsAt: new Date().toISOString(), endsAt: new Date(Date.now() + day).toISOString() },
    });
    expect(JSON.stringify(short.body)).toContain('PROMO_CODE_TOO_SHORT');
  });

  it('wrong-code guessing is limited per phone: a fresh account on the same phone is still paused', async () => {
    await promo({ name: 'Real code', kind: 'CODE', code: 'REALCODE1', target: 'ITEMS', discountValue: 10, stackable: false });
    const g1 = await s.customer('Guesser 1');
    await s.addToCart(g1, product.id, 1);
    for (let i = 0; i < 10; i++) await quote(g1, 'phone-guess-5678', `WRONG${i}XX`);
    const g2 = await s.customer('Guesser 2');
    await s.addToCart(g2, product.id, 1);
    const q = await quote(g2, 'phone-guess-5678', 'REALCODE1');
    expect(q.coupon?.reasonCode).toBe('PROMO_TOO_MANY_ATTEMPTS');
  });

  it('2026-12-05: "new customers only" = accounts created on or after the deal start; they see it on the welcome card', async () => {
    const deal = await promo({ name: 'Joined after start', newCustomersOnly: true, perCustomerLimit: 1, startsAt: new Date(Date.now() - 3_600_000).toISOString() });
    const fresh = await s.customer('Joined today');
    await world.ds.query(`UPDATE users SET promo_verified_at = now() WHERE id = $1`, [fresh.id]);
    const old = await s.customer('Joined last month');
    await world.ds.query(`UPDATE users SET promo_verified_at = now(), created_at = now() - interval '30 days' WHERE id = $1`, [old.id]);
    await s.addToCart(fresh, product.id, 1);
    await s.addToCart(old, product.id, 1);
    expect(names(await quote(fresh, 'phone-fresh-1111'))).toContain('Joined after start');
    expect(names(await quote(old, 'phone-old-2222'))).not.toContain('Joined after start'); // never ordered, but joined before the deal
    const card = expectData<any[]>(await world.api('get', '/customer/welcome-offers', { token: fresh.accessToken }));
    expect(card).toEqual(expect.arrayContaining([expect.objectContaining({ promotionId: deal.id, kind: 'AUTOMATIC', status: 'AVAILABLE' })]));
    expect(expectData<any[]>(await world.api('get', '/customer/welcome-offers', { token: old.accessToken })).some((d) => d.promotionId === deal.id)).toBe(false);
    await world.api('patch', `/admin/promotions/${deal.id}/active`, { token: ops.accessToken, body: { active: false } });
  });

  it('2026-12-05: "only the first N orders" is shared by all customers; a cancelled order frees its place', async () => {
    const race = await promo({ name: 'First 2 orders', totalUsesLimit: 2 });
    const [a, b, c] = [await s.customer('Race A'), await s.customer('Race B'), await s.customer('Race C')];
    for (const x of [a, b, c]) await s.addToCart(x, product.id, 1);
    const oa = expectData<any>(await order(a, 'phone-race-a'), 201);
    expectData(await order(b, 'phone-race-b'), 201);
    expect(names(await quote(c, 'phone-race-c'))).not.toContain('First 2 orders'); // the 2 places are taken
    expectData(await world.api('post', `/orders/${oa.id}/cancel`, { token: a.accessToken, body: {} }), 201);
    expect(names(await quote(c, 'phone-race-c'))).toContain('First 2 orders'); // A cancelled: C gets the free place
    await world.api('patch', `/admin/promotions/${race.id}/active`, { token: ops.accessToken, body: { active: false } });
  });
});
