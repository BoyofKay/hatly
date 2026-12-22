/**
 * Owner 2026-12-22: a voucher with "Announce to customers" ticked tells every customer who gets it, once: a message in the app (opened
 * by itself as a popup with a "My vouchers" button) and a push, held between 22:00 and 08:00 Cairo, not counted in the daily broadcast
 * limit. Every-customer vouchers reach all customers, current and new; any other voucher (welcome vouchers too) reaches its holders.
 */
import { bootWorld, World } from './support/world';
import { Actor, Scenario, expectData } from './support/actors';
import { MarketingService } from '../../src/modules/admin-platform/marketing/marketing.service';

describe('E2E — voucher announcements (message popup + push)', () => {
  let world: World;
  let s: Scenario;
  let admin: Actor;
  const day = 86_400_000;
  const quiet = process.env.BROADCAST_QUIET_HOURS;
  const text = {
    announceTitleEn: 'A gift for you', announceTitleAr: 'هدية ليك',
    announceBodyEn: '100 EGP off delivery fees. Find it in My vouchers.', announceBodyAr: 'خصم 100 جنيه على التوصيل. تلاقيه في قسائمي.',
  };
  const voucher = (extra: Record<string, unknown>) => ({
    name: 'Street launch', nameAr: 'إطلاق', kind: 'VOUCHER', benefit: 'CREDIT', target: 'DELIVERY_FEE', discountType: 'FIXED', discountValue: 10000,
    maxDiscountMinor: 2000, scopeType: 'ALL', appliesHatlyService: false, appliesWasallyService: false, maxCodes: 500, voucherValidDays: 7,
    startsAt: new Date(Date.now() - day).toISOString(), endsAt: new Date(Date.now() + 5 * day).toISOString(), ...extra,
  });
  const messages = (customerId: string, promotionId: string) =>
    world.ds.query(`SELECT id, deep_link, pushed_at, read_at FROM customer_inbox_messages WHERE customer_user_id = $1 AND promotion_id = $2`, [customerId, promotionId]);
  const pushes = (customerId: string, promotionId: string) =>
    world.ds.query(`SELECT id FROM notification_outbox WHERE recipient_user_id = $1 AND event_key = $2`, [customerId, `voucher-announce:${promotionId}`]);

  beforeAll(async () => {
    world = await bootWorld();
    s = new Scenario(world);
    admin = await s.superAdmin();
  });
  afterAll(async () => {
    if (quiet === undefined) delete process.env.BROADCAST_QUIET_HOURS; else process.env.BROADCAST_QUIET_HOURS = quiet;
    try {
      expect(world.unhandledServerErrors()).toEqual([]);
    } finally {
      await world.close();
    }
  });

  it('needs its texts, and is for vouchers only', async () => {
    const r = await world.api('post', '/admin/promotions', { token: admin.accessToken, body: voucher({ autoIssue: 'ALL_CUSTOMERS', announce: true }) });
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.body)).toContain('PROMO_ANNOUNCE_TEXT_REQUIRED');
    const c = await world.api('post', '/admin/promotions', { token: admin.accessToken, body: {
      ...voucher({}), kind: 'CODE', code: 'ANNOUNCE1', benefit: 'DISCOUNT', maxCodes: undefined, voucherValidDays: undefined, announce: true, ...text } });
    expect(c.status).toBe(400);
    expect(JSON.stringify(c.body)).toContain('PROMO_ANNOUNCE_KIND');
  });

  const dev = (d: string) => ({ 'x-hatly-device': d });

  it('an every-customer voucher is announced only to customers who got it, once, as they get it; the push waits outside the quiet hours', async () => {
    const getter = await s.customer('Opened the app');
    const other = await s.customer('Did not open the app');
    const promo = expectData<any>(await world.api('post', '/admin/promotions', { token: admin.accessToken, body: voucher({ autoIssue: 'ALL_CUSTOMERS', announce: true, ...text }) }), 201);
    expect(promo).toMatchObject({ announce: true, ...text });
    const marketing = world.app.get(MarketingService);

    process.env.BROADCAST_QUIET_HOURS = '00:00-24:00'; // always quiet: messages yes, pushes not yet
    await marketing.announceVouchers();
    expect(await messages(getter.id, promo.id)).toHaveLength(0); // nobody holds one yet: nobody is told
    expect(expectData<any[]>(await world.api('get', '/customer/vouchers', { token: getter.accessToken, headers: dev('a1b2c3d4e5f60801') }))).toHaveLength(1);
    const [m] = await messages(getter.id, promo.id); // written with the voucher, before any worker pass
    expect(m).toMatchObject({ deep_link: 'vouchers', pushed_at: null });
    await marketing.announceVouchers();
    expect(await pushes(getter.id, promo.id)).toHaveLength(0);
    const inbox = expectData<any>(await world.api('get', '/customer/inbox', { token: getter.accessToken }));
    expect(inbox).toEqual(expect.arrayContaining([expect.objectContaining({ id: m.id, deepLink: 'vouchers', titleAr: text.announceTitleAr, read: false })]));

    process.env.BROADCAST_QUIET_HOURS = '00:00-00:00'; // never quiet
    await marketing.announceVouchers();
    await marketing.announceVouchers(); // a second pass sends nothing twice
    expect(await messages(getter.id, promo.id)).toHaveLength(1);
    expect(await pushes(getter.id, promo.id)).toHaveLength(1);
    expect(await messages(other.id, promo.id)).toHaveLength(0);
    // not a broadcast: the daily broadcast limit is untouched
    const [{ n }] = await world.ds.query(`SELECT count(*)::int AS n FROM customer_inbox_messages WHERE customer_user_id = $1 AND broadcast_id IS NOT NULL`, [getter.id]);
    expect(n).toBe(0);
  });

  it('a message already opened in the app gets no push; a paused voucher no longer pops up', async () => {
    process.env.BROADCAST_QUIET_HOURS = '00:00-24:00';
    const seen = await s.customer('Opened it at night');
    const unopened = await s.customer('Not opened yet');
    const promo = expectData<any>(await world.api('post', '/admin/promotions', { token: admin.accessToken, body: voucher({ autoIssue: 'ALL_CUSTOMERS', announce: true, ...text }) }), 201);
    const marketing = world.app.get(MarketingService);
    await world.api('get', '/customer/vouchers', { token: seen.accessToken, headers: dev('a1b2c3d4e5f60802') });
    await world.api('get', '/customer/vouchers', { token: unopened.accessToken, headers: dev('a1b2c3d4e5f60803') });
    const [m] = await messages(seen.id, promo.id);
    expectData(await world.api('post', `/customer/inbox/${m.id}/read`, { token: seen.accessToken }));
    process.env.BROADCAST_QUIET_HOURS = '00:00-00:00';
    await marketing.announceVouchers();
    expect(await pushes(seen.id, promo.id)).toHaveLength(0);
    expect((await messages(seen.id, promo.id))[0].pushed_at).not.toBeNull();
    expect(await pushes(unopened.id, promo.id)).toHaveLength(1);
    expect((await messages(unopened.id, promo.id))[0].read_at).toBeNull();
    await world.ds.query(`UPDATE promotions SET is_active = false WHERE id = $1`, [promo.id]);
    await marketing.announceVouchers();
    expect((await messages(unopened.id, promo.id))[0].read_at).not.toBeNull();
  });

  it('any other voucher (a welcome voucher) is announced to the customers holding one; without the tick box nobody is told', async () => {
    process.env.BROADCAST_QUIET_HOURS = '00:00-00:00';
    const holder = await s.customer('Welcome holder');
    const other = await s.customer('No voucher');
    const welcome = expectData<any>(await world.api('post', '/admin/promotions', { token: admin.accessToken, body: voucher({ autoIssue: 'ON_VERIFICATION', announce: true, ...text }) }), 201);
    const silent = expectData<any>(await world.api('post', '/admin/promotions', { token: admin.accessToken, body: voucher({ autoIssue: 'ALL_CUSTOMERS' }) }), 201);
    await world.ds.query(`INSERT INTO promotion_codes (promotion_id, code, assigned_customer_id, expires_at) VALUES ($1, 'WELC-TEST-0001', $2, now() + interval '7 days')`, [welcome.id, holder.id]);
    const marketing = world.app.get(MarketingService);
    await marketing.announceVouchers();
    expect(await messages(holder.id, welcome.id)).toHaveLength(1);
    expect(await pushes(holder.id, welcome.id)).toHaveLength(1);
    expect(await messages(other.id, welcome.id)).toHaveLength(0);
    expect(await messages(holder.id, silent.id)).toHaveLength(0);
  });

  it('an every-customer voucher is given at once to every customer, and they are told without opening the app; one per phone where known', async () => {
    process.env.BROADCAST_QUIET_HOURS = '00:00-00:00';
    const known = await s.customer('Phone known');
    const sharedPhone = await s.customer('Second account, same phone');
    const unknown = await s.customer('iPhone, phone unknown');
    await world.ds.query(`INSERT INTO customer_devices (user_id, device_hash) VALUES ($1, 'hash-known-phone-0001'), ($2, 'hash-known-phone-0001')`, [known.id, sharedPhone.id]);
    const promo = expectData<any>(await world.api('post', '/admin/promotions', { token: admin.accessToken, body: voucher({ autoIssue: 'ALL_CUSTOMERS', announce: true, ...text }) }), 201);
    await world.app.get(MarketingService).tick();
    const holders = await world.ds.query(`SELECT assigned_customer_id AS id FROM promotion_codes WHERE promotion_id = $1 AND assigned_customer_id = ANY($2::uuid[])`, [promo.id, [known.id, sharedPhone.id, unknown.id]]);
    expect(holders).toHaveLength(2); // one per known phone (one of the two accounts), and the unidentified phone too (owner 2026-12-22)
    expect(holders.map((h: any) => h.id)).toContain(unknown.id);
    const holder = holders.map((h: any) => h.id).find((id: string) => id !== unknown.id);
    expect([known.id, sharedPhone.id]).toContain(holder);
    for (const id of [holder, unknown.id]) {
      expect(await messages(id, promo.id)).toHaveLength(1);
      expect(await pushes(id, promo.id)).toHaveLength(1);
    }
  });
});
