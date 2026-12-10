/**
 * Voucher history (owner 2026-12-10): `GET customer/vouchers/history` lists every voucher the customer ever took, newest first, 10 per
 * page with a cursor for the next 10, each with its status from the real ledgers — USED, PARTIALLY_USED, EXPIRED or AVAILABLE. Only the
 * customer's own vouchers; customers only. Real HTTP, real PostgreSQL.
 */
import { bootWorld, World } from './support/world';
import { Actor, Scenario, expectData } from './support/actors';

describe('E2E — voucher history', () => {
  let world: World;
  let s: Scenario;
  let admin: Actor;
  const day = 86_400_000;
  const home = { lat: 30.425, lng: 31.565 };

  beforeAll(async () => {
    world = await bootWorld();
    s = new Scenario(world);
    await s.configureDeliveryPricing();
    admin = await s.superAdmin();
  });
  afterAll(async () => {
    try {
      expect(world.unhandledServerErrors()).toEqual([]);
    } finally {
      await world.close();
    }
  });

  const promo = async (body: Record<string, unknown>) =>
    expectData<any>(await world.api('post', '/admin/promotions', {
      token: admin.accessToken,
      body: { kind: 'VOUCHER', target: 'ITEMS', discountType: 'FIXED', scopeType: 'ALL', maxCodes: 50, startsAt: new Date(Date.now() - day).toISOString(), endsAt: new Date(Date.now() + 30 * day).toISOString(), ...body },
    }), 201);
  const codesOf = async (promotionId: string, n: number) => {
    const batch = expectData<any>(await world.api('post', `/admin/promotions/${promotionId}/batches`, { token: admin.accessToken, body: { quantity: n, label: 'History' } }), 201);
    return expectData<any[]>(await world.api('get', `/admin/promotions/batches/${batch.id}/codes`, { token: admin.accessToken })).map((c) => c.code as string);
  };
  /** Gives the code to the customer as taken `minutesAgo` (direct: the claim rules are tested elsewhere). */
  const give = (code: string, customerId: string, minutesAgo: number, extra = '') =>
    world.ds.query(`UPDATE promotion_codes SET assigned_customer_id = $2, assigned_at = now() - ($3 || ' minutes')::interval ${extra} WHERE code = $1`, [code, customerId, String(minutesAgo)]);
  const spend = (code: string, customerId: string, minor: number) =>
    world.ds.query(`INSERT INTO hatly_credit_entries (customer_id, promotion_code_id, kind, amount_delta_minor) SELECT $2, id, 'SPEND', $3 FROM promotion_codes WHERE code = $1`, [code, customerId, -minor]);

  it('lists every voucher with its status, newest first, 10 at a time', async () => {
    const c = await s.customer('History customer');
    const discount = await promo({ name: 'Ten off', nameAr: 'خصم 10', discountValue: 1000 });
    const credit = await promo({ name: 'Credit 300', nameAr: 'رصيد 300', benefit: 'CREDIT', discountValue: 30000, voucherValidDays: 30 });
    const d = await codesOf(discount.id, 8);
    const k = await codesOf(credit.id, 4);

    // A real order of the customer, to mark a discount voucher as used on it.
    const v = await s.vendor({ name: 'History Store', serviceAreaId: (await s.serviceArea({ radiusMeters: 50000 })).id, lat: 30.421, lng: 31.561 });
    const p = await s.product(v, { priceMinor: 10000, inventoryMode: 'OPEN' });
    await s.addToCart(c, p.id, 1);
    const order = await s.checkout(c, home, 'COD');

    await give(d[0], c.id, 1, `, redeemed_order_id = '${order.id}', redeemed_at = now()`); // USED
    await give(d[1], c.id, 2, `, expires_at = now() - interval '1 day'`); // EXPIRED
    await give(d[2], c.id, 3); // AVAILABLE
    await give(k[0], c.id, 4, `, expires_at = now() + interval '10 days'`);
    await spend(k[0], c.id, 30000); // USED (spent to zero)
    await give(k[1], c.id, 5, `, expires_at = now() + interval '10 days'`);
    await spend(k[1], c.id, 10000); // PARTIALLY_USED
    await give(k[2], c.id, 6, `, expires_at = now() - interval '1 day'`);
    await spend(k[2], c.id, 5000); // EXPIRED, 50 EGP used before it expired
    await give(k[3], c.id, 7, `, expires_at = now() + interval '10 days'`); // AVAILABLE credit
    for (let i = 3; i < 8; i++) await give(d[i], c.id, 10); // five taken at the same moment: order by id breaks the tie

    const page1 = await world.api('get', '/customer/vouchers/history', { token: c.accessToken });
    const items1 = expectData<any[]>(page1);
    expect(items1).toHaveLength(10);
    expect(items1.slice(0, 7).map((x) => [x.code, x.status])).toEqual([
      [d[0], 'USED'], [d[1], 'EXPIRED'], [d[2], 'AVAILABLE'], [k[0], 'USED'], [k[1], 'PARTIALLY_USED'], [k[2], 'EXPIRED'], [k[3], 'AVAILABLE'],
    ]);
    expect(items1[0]).toMatchObject({ benefit: 'DISCOUNT', usedOnOrderNumber: order.orderNumber, nameAr: 'خصم 10' });
    expect(items1[0].usedAt).toBeTruthy();
    expect(items1[4]).toMatchObject({ benefit: 'CREDIT', creditUsedMinor: 10000, creditLeftMinor: 20000 });
    expect(items1[5]).toMatchObject({ creditUsedMinor: 5000, creditLeftMinor: 0 });
    expect(items1[6]).toMatchObject({ creditUsedMinor: 0, creditLeftMinor: 30000 });
    const cursor = page1.body.meta.nextCursor;
    expect(cursor).toBeTruthy();

    const page2 = await world.api('get', `/customer/vouchers/history?cursor=${encodeURIComponent(cursor)}`, { token: c.accessToken });
    const items2 = expectData<any[]>(page2);
    expect(items2).toHaveLength(2);
    expect(page2.body.meta.nextCursor).toBeNull();
    // Every voucher exactly once across the two pages, including the five taken at the same moment.
    const all = [...items1, ...items2].map((x) => x.code);
    expect(new Set(all).size).toBe(12);
    expect(all.sort()).toEqual([...d, ...k].sort());
  });

  it('shows only the caller’s own vouchers, refuses a bad cursor and non-customers', async () => {
    const other = await s.customer('Nobody gave me anything');
    const empty = await world.api('get', '/customer/vouchers/history', { token: other.accessToken });
    expect(expectData<any[]>(empty)).toEqual([]);
    expect(empty.body.meta.nextCursor).toBeNull();
    expect((await world.api('get', '/customer/vouchers/history?cursor=not-a-cursor', { token: other.accessToken })).status).toBe(400);
    expect((await world.api('get', '/customer/vouchers/history', { token: admin.accessToken })).status).toBe(403);
  });
});
