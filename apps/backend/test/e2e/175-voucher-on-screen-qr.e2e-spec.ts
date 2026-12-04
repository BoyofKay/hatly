/**
 * Vouchers shown on screen (owner decision 2026-12-04, round 2): no printed sheets. Admin presses "Show next QR", one new code is shown,
 * the customer scans it and it becomes theirs; the screen sees it as claimed. An unscanned code is switched off when the screen moves on.
 * The promotion's voucher limit caps how many are given; a welcome voucher with a limit makes its codes as new customers are verified.
 */
import { bootWorld, World } from './support/world';
import { Actor, Scenario, expectData } from './support/actors';

describe('E2E — vouchers shown as a QR on the Admin screen', () => {
  let world: World;
  let s: Scenario;
  let ops: Actor;
  const day = 86_400_000;
  const voucher = (extra: Record<string, unknown>) => ({
    name: 'Street QR', nameAr: 'قسيمة الشارع', kind: 'VOUCHER', target: 'ITEMS', discountType: 'FIXED', discountValue: 3000, scopeType: 'ALL', stackable: true,
    startsAt: new Date(Date.now() - day).toISOString(), endsAt: new Date(Date.now() + 30 * day).toISOString(), ...extra,
  });

  beforeAll(async () => {
    world = await bootWorld();
    s = new Scenario(world);
    ops = await s.superAdmin();
  });
  afterAll(async () => {
    await world.close();
  });

  it('shows one code at a time, sees it claimed, switches off a skipped one and stops at the limit', async () => {
    const promo = expectData<any>(await world.api('post', '/admin/promotions', { token: ops.accessToken, body: voucher({ maxCodes: 2 }) }), 201);
    expect(promo.maxCodes).toBe(2);
    const next = (skipCodeId?: string) => world.api('post', `/admin/promotions/${promo.id}/next-qr`, { token: ops.accessToken, body: { skipCodeId } });

    const first = expectData<any>(await next(), 201);
    expect(first.code).toMatch(/^HTL-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(first).toMatchObject({ made: 1, maxCodes: 2 });
    expect(expectData<any>(await world.api('get', `/admin/promotions/codes/${first.id}`, { token: ops.accessToken }))).toMatchObject({ claimed: false });

    // the customer scans it
    const c = await s.customer('Scanner');
    expectData(await world.api('post', '/customer/vouchers/claim', { token: c.accessToken, body: { code: first.code } }), 201);
    expect(expectData<any>(await world.api('get', `/admin/promotions/codes/${first.id}`, { token: ops.accessToken }))).toMatchObject({ claimed: true, customerName: 'Scanner' });

    // next code, nobody scans it, the screen moves on: it is switched off and its place is freed
    const second = expectData<any>(await next(first.id), 201); // a claimed code is left as it is
    const third = expectData<any>(await next(second.id), 201);
    expect(third.made).toBe(2);
    const late = await s.customer('Late photo');
    expect(JSON.stringify((await world.api('post', '/customer/vouchers/claim', { token: late.accessToken, body: { code: second.code } })).body)).toContain('PROMO_NOT_ACTIVE');

    // the third one is scanned; the limit (2) is reached
    expectData(await world.api('post', '/customer/vouchers/claim', { token: late.accessToken, body: { code: third.code } }), 201);
    expect(JSON.stringify((await next()).body)).toContain('PROMO_CODES_LIMIT');

    const list = expectData<any[]>(await world.api('get', `/admin/promotions/${promo.id}/codes`, { token: ops.accessToken }));
    expect(list.map((x) => x.status).sort()).toEqual(['CLAIMED', 'CLAIMED', 'WITHDRAWN']);
    expect(list.find((x) => x.code === first.code)?.shownBy).toBeTruthy();

    // closing the screen withdraws an unscanned code
    const more = expectData<any>(await world.api('post', '/admin/promotions', { token: ops.accessToken, body: voucher({ name: 'Pool of 5', maxCodes: 5 }) }), 201);
    const shown = expectData<any>(await world.api('post', `/admin/promotions/${more.id}/next-qr`, { token: ops.accessToken, body: {} }), 201);
    expectData(await world.api('post', `/admin/promotions/${more.id}/codes/${shown.id}/withdraw`, { token: ops.accessToken, body: {} }), 201);
    expect(expectData<any>(await world.api('get', `/admin/promotions/codes/${shown.id}`, { token: ops.accessToken }))).toMatchObject({ withdrawn: true });
  });

  it('a voucher pool needs its size; a welcome pool also gives codes on screen, from the same pool (PD-022 C)', async () => {
    const noLimit = await world.api('post', '/admin/promotions', { token: ops.accessToken, body: voucher({ name: 'Welcome', autoIssue: 'ON_VERIFICATION' }) });
    expect(JSON.stringify(noLimit.body)).toContain('PROMO_WELCOME_LIMIT_REQUIRED');
    const noSize = await world.api('post', '/admin/promotions', { token: ops.accessToken, body: voucher({ name: 'No size' }) });
    expect(JSON.stringify(noSize.body)).toContain('PROMO_POOL_SIZE_REQUIRED');
    const promo = expectData<any>(await world.api('post', '/admin/promotions', { token: ops.accessToken, body: voucher({ name: 'Welcome', autoIssue: 'ON_VERIFICATION', maxCodes: 2, voucherValidDays: 7 }) }), 201);
    // Marketing shows the next code of the welcome pool; the customer scans it in the app and it is theirs
    const shown = expectData<any>(await world.api('post', `/admin/promotions/${promo.id}/next-qr`, { token: ops.accessToken, body: {} }), 201);
    expect(shown).toMatchObject({ made: 1, maxCodes: 2 });
    const street = await s.customer('Street newcomer');
    expectData(await world.api('post', '/customer/vouchers/claim', { token: street.accessToken, body: { code: shown.code } }), 201);
    // a shown code still on screen is never handed to someone verified meanwhile
    const onScreen = expectData<any>(await world.api('post', `/admin/promotions/${promo.id}/next-qr`, { token: ops.accessToken, body: {} }), 201);
    expect(onScreen.made).toBe(2);
    expect(JSON.stringify((await world.api('post', `/admin/promotions/${promo.id}/batches`, { token: ops.accessToken, body: { quantity: 1 } })).body)).toContain('PROMO_CODES_LIMIT');
    expectData(await world.api('post', `/admin/promotions/${promo.id}/codes/${onScreen.id}/withdraw`, { token: ops.accessToken, body: {} }), 201);

    const verifyNew = async (name: string, device: string) => {
      const c = await s.customer(name);
      await world.ds.query(`UPDATE users SET is_phone_verified = false WHERE id = $1`, [c.id]);
      await world.api('get', '/auth/customer/me', { token: c.accessToken, headers: { 'x-hatly-device': device } });
      return expectData<any>(await world.api('post', `/admin/customers/${c.id}/promo-verification`, { token: ops.accessToken, body: { verified: true, method: 'OPS_CALL' } }), 201);
    };
    // 1 of 2 went on screen: one place is left for the automatic channel
    const first = (await verifyNew('First newcomer', 'phone-n1')).welcomeVouchers;
    expect(first).toHaveLength(1);
    expect(first[0]).not.toBe(onScreen.code);
    expect((await verifyNew('Second newcomer', 'phone-n2')).welcomeVouchers).toHaveLength(0);
    expect(JSON.stringify((await world.api('post', `/admin/promotions/${promo.id}/next-qr`, { token: ops.accessToken, body: {} })).body)).toContain('PROMO_CODES_LIMIT');
  });

  it('a shown QR works only for a while; its "valid N days" starts when the customer takes it', async () => {
    const promo = expectData<any>(await world.api('post', '/admin/promotions', { token: ops.accessToken, body: voucher({ name: 'Timed QR', maxCodes: 1, voucherValidDays: 7 }) }), 201);
    const next = () => world.api('post', `/admin/promotions/${promo.id}/next-qr`, { token: ops.accessToken, body: {} });
    const stale = expectData<any>(await next(), 201);
    // the screen never got to switch it off (laptop closed) and 20 minutes passed
    await world.ds.query(`UPDATE promotion_codes SET shown_at = now() - interval '20 minutes' WHERE id = $1`, [stale.id]);
    expect(expectData<any>(await world.api('get', `/admin/promotions/codes/${stale.id}`, { token: ops.accessToken }))).toMatchObject({ withdrawn: true, timedOut: true });
    const photo = await s.customer('Photo later');
    expect(JSON.stringify((await world.api('post', '/customer/vouchers/claim', { token: photo.accessToken, body: { code: stale.code } })).body)).toContain('PROMO_QR_EXPIRED');
    // it no longer holds the only place: a new QR can be shown
    const fresh = expectData<any>(await next(), 201);
    const c = await s.customer('On time');
    expectData(await world.api('post', '/customer/vouchers/claim', { token: c.accessToken, body: { code: fresh.code } }), 201);
    const [row] = await world.ds.query(`SELECT expires_at - assigned_at AS valid FROM promotion_codes WHERE id = $1`, [fresh.id]);
    expect(row.valid.days).toBe(7);
  });

  it('a voucher QR cannot be used twice: not the same code by someone else, not a second code of the same deal by the same customer', async () => {
    const promo = expectData<any>(await world.api('post', '/admin/promotions', { token: ops.accessToken, body: voucher({ name: 'Once each', maxCodes: 10 }) }), 201);
    const next = async () => expectData<any>(await world.api('post', `/admin/promotions/${promo.id}/next-qr`, { token: ops.accessToken, body: {} }), 201);
    const claim = (token: string, code: string) => world.api('post', '/customer/vouchers/claim', { token, body: { code } });
    const a = await next();
    const amira = await s.customer('Amira');
    expectData(await claim(amira.accessToken, a.code), 201);
    expectData(await claim(amira.accessToken, a.code), 201); // scanning her own QR again just shows it
    const other = await s.customer('Other');
    expect(JSON.stringify((await claim(other.accessToken, a.code)).body)).toContain('PROMO_CODE_NOT_YOURS');
    const b = await next();
    expect(JSON.stringify((await claim(amira.accessToken, b.code)).body)).toContain('PROMO_ALREADY_HAVE');
    expectData(await claim(other.accessToken, b.code), 201); // the second QR still works for someone else
  });
});
