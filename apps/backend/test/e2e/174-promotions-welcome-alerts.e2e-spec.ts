/**
 * Promotions phase 3 (owner decisions 2026-12-04, PD-020): welcome vouchers for the first N verified new customers (given when Operations
 * verify the sign-up, one per phone, valid N days, capped at a share of the order), promotion fraud alerts, and the campaign board.
 */
import { bootWorld, World } from './support/world';
import { Actor, Scenario, VendorFixture, expectData } from './support/actors';

describe('E2E — welcome vouchers, promo alerts and the campaign board', () => {
  let world: World;
  let s: Scenario;
  let ops: Actor;
  let vendor: VendorFixture;
  let product: { id: string };
  const home = { lat: 30.425, lng: 31.565 };
  const day = 86_400_000;
  const body = (couponCode?: string) => ({ deliveryAddress: { line1: 'Welcome St', latitude: home.lat, longitude: home.lng }, paymentMethod: 'COD', ...(couponCode ? { couponCode } : {}) });
  const headers = (device?: string) => (device ? { 'x-hatly-device': device } : undefined);
  const quote = async (c: Actor, device: string, couponCode?: string) =>
    expectData<any>(await world.api('post', '/checkout/quote', { token: c.accessToken, body: body(couponCode), headers: headers(device) }), 201);
  const order = async (c: Actor, device: string, couponCode?: string) => {
    const q = await world.api('post', '/checkout/quote', { token: c.accessToken, body: body(couponCode), headers: headers(device) });
    return world.api('post', '/orders', { token: c.accessToken, body: { ...body(couponCode), quoteToken: q.body?.data?.quoteToken }, headers: headers(device) });
  };
  const verify = (c: Actor) => world.api('post', `/admin/customers/${c.id}/promo-verification`, { token: ops.accessToken, body: { verified: true, method: 'FIELD_SALES' } });
  const unverified = async (name: string) => {
    const c = await s.customer(name);
    await world.ds.query(`UPDATE users SET is_phone_verified = false WHERE id = $1`, [c.id]);
    return c;
  };
  /** The customer opens the app on this phone (the app's session check records the phone). */
  const seenOn = (c: Actor, device: string) => world.api('get', '/auth/customer/me', { token: c.accessToken, headers: headers(device) });

  beforeAll(async () => {
    world = await bootWorld();
    s = new Scenario(world);
    await s.configureDeliveryPricing({ per100mMinor: 1000, minimumMinor: 1500 });
    const area = await s.serviceArea({ radiusMeters: 50000 });
    vendor = await s.vendor({ name: 'Welcome Grill', serviceAreaId: area.id, lat: 30.421, lng: 31.561 });
    product = await s.product(vendor, { priceMinor: 20000, inventoryMode: 'OPEN' });
    ops = await s.superAdmin();
  });
  afterAll(async () => {
    await world.close();
  });

  it('the first N verified new customers get a welcome voucher: one per phone, valid N days, at most a share of the order', async () => {
    const promo = expectData<any>(await world.api('post', '/admin/promotions', {
      token: ops.accessToken,
      body: { name: 'Welcome 100', nameAr: 'هدية الترحيب 100', kind: 'VOUCHER', target: 'ITEMS', discountType: 'FIXED', discountValue: 10000, minSubtotalMinor: 15000,
        scopeType: 'ALL', stackable: true, autoIssue: 'ON_VERIFICATION', voucherValidDays: 14, maxOrderSharePercent: 30, maxCodes: 2,
        startsAt: new Date(Date.now() - day).toISOString(), endsAt: new Date(Date.now() + 60 * day).toISOString() },
    }), 201);
    expect(promo).toMatchObject({ autoIssue: 'ON_VERIFICATION', maxOrderSharePercent: 30 });
    // the quota: 2 codes = the first 2 verified sign-ups
    const batch = expectData<any>(await world.api('post', `/admin/promotions/${promo.id}/batches`, { token: ops.accessToken, body: { quantity: 2, prefix: 'WEL', label: 'Welcome 200' } }), 201);
    const spare = expectData<any[]>(await world.api('get', `/admin/promotions/batches/${batch.id}/codes`, { token: ops.accessToken }));

    // a spare welcome code cannot be taken by typing it
    const sneaky = await s.customer('Sneaky');
    expect(JSON.stringify((await world.api('post', '/customer/vouchers/claim', { token: sneaky.accessToken, body: { code: spare[0].code } })).body)).toContain('PROMO_NOT_FOUND');

    const a = await unverified('Welcome A');
    await seenOn(a, 'phone-welcome-a');
    const va = expectData<any>(await verify(a), 201);
    expect(va.welcomeVouchers).toHaveLength(1);
    const mine = expectData<any[]>(await world.api('get', '/customer/vouchers', { token: a.accessToken }));
    expect(mine).toHaveLength(1);
    const validDays = (new Date(mine[0].endsAt).getTime() - Date.now()) / day;
    expect(validDays).toBeGreaterThan(13.9);
    expect(validDays).toBeLessThan(14.1);
    // verifying again gives nothing more
    expect(expectData<any>(await verify(a), 201).welcomeVouchers).toHaveLength(0);

    // a second account on the same phone gets none
    const a2 = await unverified('Welcome A second SIM');
    await seenOn(a2, 'phone-welcome-a');
    expect(expectData<any>(await verify(a2), 201).welcomeVouchers).toHaveLength(0);

    // used at checkout: 100 EGP voucher, capped at 30% of a 200 EGP basket = 60 EGP
    await s.addToCart(a, product.id, 1);
    const q = await quote(a, 'phone-welcome-a', va.welcomeVouchers[0]);
    expect(q.coupon.status).toBe('APPLIED');
    expect(q.promotions.find((p: any) => p.name === 'Welcome 100')?.discountMinor).toBe(6000);
    expectData(await order(a, 'phone-welcome-a', va.welcomeVouchers[0]), 201);

    // a spare welcome code typed at checkout is not a valid code
    const left = spare.map((c) => c.code).find((c) => c !== va.welcomeVouchers[0])!;
    const typer = await s.customer('Typer');
    await s.addToCart(typer, product.id, 1);
    expect((await quote(typer, 'phone-typer', left)).coupon.status).toBe('REJECTED');

    // A also uses a second phone; a new account on that second phone gets none (the spare code stays for the next real newcomer)
    await seenOn(a, 'phone-welcome-a-second');
    const d = await unverified('Welcome D on A second phone');
    await seenOn(d, 'phone-welcome-a-second');
    expect(expectData<any>(await verify(d), 201).welcomeVouchers).toHaveLength(0);

    // B takes the last code; C (verified after the quota ran out) gets none
    const b = await unverified('Welcome B');
    await seenOn(b, 'phone-welcome-b');
    expect(expectData<any>(await verify(b), 201).welcomeVouchers).toHaveLength(1);
    const c = await unverified('Welcome C');
    await seenOn(c, 'phone-welcome-c');
    expect(expectData<any>(await verify(c), 201).welcomeVouchers).toHaveLength(0);

    // an expired welcome voucher disappears and no longer works
    await world.ds.query(`UPDATE promotion_codes SET expires_at = now() - interval '1 minute' WHERE assigned_customer_id = $1`, [b.id]);
    expect(expectData<any[]>(await world.api('get', '/customer/vouchers', { token: b.accessToken }))).toHaveLength(0);

    // the campaign board shows the result
    const board = expectData<any[]>(await world.api('get', '/admin/promotions/board', { token: ops.accessToken }));
    expect(board.find((r) => r.id === promo.id)).toMatchObject({ codesTotal: 2, codesGiven: 2, codesUsed: 1, ordersKept: 1, customers: 1, discountGivenMinor: 6000 });
  });

  it('alerts: a phone with 3+ accounts, repeated wrong codes, a campaign at 80% of its budget, orders with deals cancelled again and again', async () => {
    // one phone, three accounts
    for (const n of ['Shared 1', 'Shared 2', 'Shared 3']) await seenOn(await s.customer(n), 'phone-shared-xyz');

    // wrong codes until the hourly limit
    const guesser = await s.customer('Guesser');
    for (let i = 0; i < 10; i++) await world.api('post', '/customer/vouchers/claim', { token: guesser.accessToken, body: { code: `HTL-ZZZZ-${String(i).padStart(4, '2')}` }, headers: headers('phone-guess') });

    // a campaign with a 300 EGP budget, 10% off 200 EGP orders (20 EGP each) — reaching 240 EGP raises the alert; cancelled 3 times
    const burn = expectData<any>(await world.api('post', '/admin/promotions', {
      token: ops.accessToken,
      body: { name: 'Burn test', kind: 'AUTOMATIC', target: 'ITEMS', discountType: 'PERCENTAGE', discountValue: 10, scopeType: 'ALL', stackable: true, budgetCapMinor: 2500,
        startsAt: new Date(Date.now() - day).toISOString(), endsAt: new Date(Date.now() + day).toISOString() },
    }), 201);
    const canceller = await s.customer('Canceller');
    for (let i = 0; i < 3; i++) {
      await s.addToCart(canceller, product.id, 1);
      const placed = expectData<any>(await order(canceller, 'phone-cancel'), 201);
      expectData(await world.api('post', `/orders/${placed.id}/cancel`, { token: canceller.accessToken, body: {} }), 201);
    }

    const r = await world.api('get', '/admin/promotions/alerts', { token: ops.accessToken });
    const alerts = expectData<any[]>(r);
    const kinds = alerts.map((x) => x.kind);
    expect(kinds).toEqual(expect.arrayContaining(['SHARED_DEVICE', 'CODE_GUESSING', 'BUDGET_BURN', 'USE_THEN_CANCEL']));
    expect(alerts.find((x) => x.kind === 'SHARED_DEVICE').details.accountsOnThisPhone).toBeGreaterThanOrEqual(3);
    expect(alerts.find((x) => x.kind === 'BUDGET_BURN').promotionId).toBe(burn.id);
    expect(alerts.find((x) => x.kind === 'USE_THEN_CANCEL').customerId).toBe(canceller.id);
    expect(r.body.meta.open).toBeGreaterThanOrEqual(4);

    // staff close one
    const one = alerts.find((x) => x.kind === 'USE_THEN_CANCEL');
    expectData(await world.api('post', `/admin/promotions/alerts/${one.id}/resolve`, { token: ops.accessToken, body: { status: 'DISMISSED', note: 'Called the customer: test orders.' } }), 201);
    const after = expectData<any[]>(await world.api('get', '/admin/promotions/alerts', { token: ops.accessToken }));
    expect(after.some((x) => x.id === one.id)).toBe(false);
    expect(expectData<any[]>(await world.api('get', '/admin/promotions/alerts?status=DISMISSED', { token: ops.accessToken })).find((x) => x.id === one.id)?.note).toContain('Called');
  });
  it('PD-022 C: a welcome-pool code shown on screen follows the same rules — one per customer (also when typed at checkout), new customers only', async () => {
    const promo = expectData<any>(await world.api('post', '/admin/promotions', {
      token: ops.accessToken,
      body: { name: 'Welcome street', nameAr: 'ترحيب الشارع', kind: 'VOUCHER', target: 'ITEMS', discountType: 'FIXED', discountValue: 2000, scopeType: 'ALL', stackable: true,
        autoIssue: 'ON_VERIFICATION', maxCodes: 5, startsAt: new Date(Date.now() - day).toISOString(), endsAt: new Date(Date.now() + 30 * day).toISOString() },
    }), 201);
    const show = async () => expectData<any>(await world.api('post', `/admin/promotions/${promo.id}/next-qr`, { token: ops.accessToken, body: {} }), 201);

    // X got the welcome voucher automatically; a shown code of the same pool typed at checkout is refused (no second voucher of the deal)
    const x = await unverified('Welcome street X');
    await seenOn(x, 'phone-street-x');
    expect(expectData<any>(await verify(x), 201).welcomeVouchers).toHaveLength(1);
    const shown = await show();
    await s.addToCart(x, product.id, 1);
    const q = await quote(x, 'phone-street-x', shown.code);
    expect(q.coupon.status).toBe('REJECTED');
    expect(JSON.stringify(q.coupon)).toContain('PROMO_ALREADY_HAVE');
    expect(JSON.stringify((await world.api('post', '/customer/vouchers/claim', { token: x.accessToken, body: { code: shown.code } })).body)).toContain('PROMO_ALREADY_HAVE');

    // a customer who already had a delivered order cannot take a welcome code shown on screen
    const regular = await s.customer('Regular customer');
    await seenOn(regular, 'phone-street-regular');
    await s.addToCart(regular, product.id, 1);
    const placed = expectData<any>(await order(regular, 'phone-street-regular'), 201);
    await world.ds.query(`UPDATE orders SET status = 'DELIVERED' WHERE id = $1`, [placed.id ?? placed.order?.id ?? placed.orders?.[0]?.id]);
    expect(JSON.stringify((await world.api('post', '/customer/vouchers/claim', { token: regular.accessToken, body: { code: shown.code } })).body)).toContain('PROMO_NEW_CUSTOMERS_ONLY');

    // a new customer takes it
    const fresh = await s.customer('Street newcomer');
    expectData(await world.api('post', '/customer/vouchers/claim', { token: fresh.accessToken, body: { code: shown.code } }), 201);
  });
});
