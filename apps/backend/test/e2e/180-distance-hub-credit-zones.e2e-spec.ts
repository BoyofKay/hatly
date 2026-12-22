/**
 * PD-024 (owner decisions 2026-12-05), over real HTTP and a real database:
 *  A — the service area hub: a store far from it adds the far-store surcharge to the delivery fee (frozen on the order).
 *  B — "Hatly credit" vouchers: claimed into My vouchers, the credit pays the order total (delivery included) before cash, is spent over
 *      several orders, and a cancelled order gives it back; a typed credit code at checkout is explained, not applied.
 *  C — deals limited to delivery zones: only an address in the chosen village (or anywhere in the chosen whole zone) gets them.
 */
import { bootWorld, World } from './support/world';
import { Actor, Scenario, VendorFixture, expectData } from './support/actors';

describe('E2E — distance fee hub, Hatly credit, zone-limited deals (PD-024)', () => {
  let world: World;
  let s: Scenario;
  let admin: Actor;
  let vendor: VendorFixture;
  let product: { id: string };
  let area: { id: string };
  const home = { lat: 30.425, lng: 31.565 };
  const day = 86_400_000;
  const body = (extra: Record<string, unknown> = {}) => ({ deliveryAddress: { line1: 'Credit St', latitude: home.lat, longitude: home.lng }, paymentMethod: 'COD', ...extra });
  const quote = async (c: Actor, extra: Record<string, unknown> = {}) => expectData<any>(await world.api('post', '/checkout/quote', { token: c.accessToken, body: body(extra) }), 201);
  const order = async (c: Actor, extra: Record<string, unknown> = {}) => {
    const q = await world.api('post', '/checkout/quote', { token: c.accessToken, body: body(extra) });
    return world.api('post', '/orders', { token: c.accessToken, body: { ...body(extra), quoteToken: q.body?.data?.quoteToken } });
  };
  const verified = async (c: Actor) => world.ds.query(`UPDATE users SET promo_verified_at = now() WHERE id = $1`, [c.id]);

  beforeAll(async () => {
    world = await bootWorld();
    s = new Scenario(world);
    await s.configureDeliveryPricing({ per100mMinor: 100, minimumMinor: 1500 });
    area = await s.serviceArea({ radiusMeters: 50000 });
    vendor = await s.vendor({ name: 'Credit Grill', serviceAreaId: area.id, lat: 30.421, lng: 31.561 });
    product = await s.product(vendor, { priceMinor: 20000, inventoryMode: 'OPEN' });
    admin = await s.superAdmin();
  });
  afterAll(async () => {
    try {
      expect(world.unhandledServerErrors()).toEqual([]);
    } finally {
      await world.close();
    }
  });

  it('A: the hub is set on the service area; a store beyond the free radius adds the surcharge, frozen on the order', async () => {
    const c = await s.customer('Hub customer');
    await s.addToCart(c, product.id, 1);
    const before = await quote(c);
    expect(before.delivery.farStoreSurchargeMinor).toBe(0);

    // hub ~5.5 km south of the store, 2 km free, 3 EGP per km
    const saved = expectData<any>(await world.api('patch', `/admin/service-areas/${area.id}`, {
      token: admin.accessToken, body: { hubLatitude: 30.371, hubLongitude: 31.561, hubFreeRadiusMeters: 2000, farStoreSurchargePerKmMinor: 300 },
    }));
    expect(saved).toMatchObject({ hubLatitude: 30.371, hubFreeRadiusMeters: 2000, farStoreSurchargePerKmMinor: 300 });
    expect((await world.api('patch', `/admin/service-areas/${area.id}`, { token: admin.accessToken, body: { hubLatitude: 30.3 } })).status).toBe(400);

    const after = await quote(c);
    expect(after.delivery.farStoreSurchargeMinor).toBeGreaterThan(0);
    expect(after.delivery.feeMinor).toBe(before.delivery.feeMinor + after.delivery.farStoreSurchargeMinor);
    const placed = expectData<any>(await order(c), 201);
    const [o] = await world.ds.query(`SELECT delivery_fee_minor, delivery_fee_breakdown_snapshot AS b FROM orders WHERE id = $1`, [placed.id]);
    expect(o.b.farStoreSurcharge).toMatchObject({ serviceAreaId: area.id, freeRadiusMetersUsed: 2000, perKmMinorUsed: 300 });
    expect(Number(o.delivery_fee_minor)).toBe(after.delivery.feeMinor);

    // switched off again for the next tests
    expectData(await world.api('patch', `/admin/service-areas/${area.id}`, { token: admin.accessToken, body: { farStoreSurchargePerKmMinor: 0 } }));
  });

  it('B: Hatly credit pays the total before cash, over several orders, comes back on cancel, and is not a checkout code', async () => {
    const refused = await world.api('post', '/admin/promotions', { token: admin.accessToken, body: {
      name: 'Credit 300', kind: 'VOUCHER', benefit: 'CREDIT', target: 'ITEMS', discountType: 'FIXED', discountValue: 30000, scopeType: 'ALL', maxCodes: 10,
      startsAt: new Date(Date.now() - day).toISOString(), endsAt: new Date(Date.now() + 30 * day).toISOString() } });
    expect(JSON.stringify(refused.body)).toContain('PROMO_CREDIT_DAYS_REQUIRED');
    const promo = expectData<any>(await world.api('post', '/admin/promotions', { token: admin.accessToken, body: {
      name: 'Credit 300', nameAr: 'رصيد 300', kind: 'VOUCHER', benefit: 'CREDIT', target: 'ITEMS', discountType: 'FIXED', discountValue: 30000, scopeType: 'ALL', maxCodes: 10,
      voucherValidDays: 30, startsAt: new Date(Date.now() - day).toISOString(), endsAt: new Date(Date.now() + 30 * day).toISOString() } }), 201);
    expect(promo.benefit).toBe('CREDIT');

    const c = await s.customer('Credit customer');
    await verified(c);
    const batch = expectData<any>(await world.api('post', `/admin/promotions/${promo.id}/batches`, { token: admin.accessToken, body: { quantity: 1, label: 'Gift' } }), 201);
    const [{ code }] = expectData<any[]>(await world.api('get', `/admin/promotions/batches/${batch.id}/codes`, { token: admin.accessToken }));

    // typed at checkout: explained, not applied
    await s.addToCart(c, product.id, 1);
    expect((await quote(c, { couponCode: code })).coupon.reasonCode).toBe('PROMO_CREDIT_USE_MY_VOUCHERS');

    expectData(await world.api('post', '/customer/vouchers/claim', { token: c.accessToken, body: { code } }), 201);
    const mine = expectData<any[]>(await world.api('get', '/customer/vouchers', { token: c.accessToken }));
    expect(mine).toEqual([expect.objectContaining({ code, benefit: 'CREDIT', creditLeftMinor: 30000 })]);

    // order 1: total ~200 + fee → fully paid by credit, nothing to collect
    const q1 = await quote(c);
    expect(q1.summary.creditAppliedMinor).toBe(q1.summary.totalMinor);
    expect(q1.summary.amountDueMinor).toBe(0);
    const o1 = expectData<any>(await order(c), 201);
    const [r1] = await world.ds.query(`SELECT total_minor, credit_amount_minor, amount_due_minor FROM orders WHERE id = $1`, [o1.id]);
    expect(Number(r1.credit_amount_minor)).toBe(Number(r1.total_minor));
    expect(Number(r1.amount_due_minor)).toBe(0);
    const left1 = 30000 - Number(r1.total_minor);
    expect(expectData<any[]>(await world.api('get', '/customer/vouchers', { token: c.accessToken }))[0].creditLeftMinor).toBe(left1);

    // order 2: the rest of the credit, the remainder in cash
    await s.addToCart(c, product.id, 1);
    const o2 = expectData<any>(await order(c), 201);
    const [r2] = await world.ds.query(`SELECT total_minor, credit_amount_minor, amount_due_minor FROM orders WHERE id = $1`, [o2.id]);
    expect(Number(r2.credit_amount_minor)).toBe(left1);
    expect(Number(r2.amount_due_minor)).toBe(Number(r2.total_minor) - left1);
    expect(expectData<any[]>(await world.api('get', '/customer/vouchers', { token: c.accessToken }))).toHaveLength(0); // used up

    // order 2 cancelled: its credit comes back
    expectData(await world.api('post', `/orders/${o2.id}/cancel`, { token: c.accessToken, body: {} }), 201);
    expect(expectData<any[]>(await world.api('get', '/customer/vouchers', { token: c.accessToken }))[0].creditLeftMinor).toBe(left1);
    // a second cancel call changes nothing (idempotent)
    await world.api('post', `/orders/${o2.id}/cancel`, { token: c.accessToken, body: {} });
    expect(expectData<any[]>(await world.api('get', '/customer/vouchers', { token: c.accessToken }))[0].creditLeftMinor).toBe(left1);

    // the Offers results and the code list count the credit spent (it is not a promotion_redemptions row)
    const board = expectData<any[]>(await world.api('get', '/admin/promotions/board', { token: admin.accessToken }));
    expect(board.find((r) => r.id === promo.id)).toMatchObject({
      benefit: 'CREDIT', usesCount: 1, ordersKept: 1, ordersCancelled: 1, customers: 1, codesUsed: 1, discountGivenMinor: Number(r1.total_minor),
    });
    const codes = expectData<any[]>(await world.api('get', `/admin/promotions/${promo.id}/codes`, { token: admin.accessToken }));
    expect(codes.find((x) => x.code === code)).toMatchObject({ status: 'USED', creditSpentMinor: Number(r1.total_minor), creditLeftMinor: left1 });

    // 2026-12-05: a paused credit deal freezes the credit (not listed, does not pay); running again brings it back
    expectData(await world.api('patch', `/admin/promotions/${promo.id}/active`, { token: admin.accessToken, body: { active: false } }));
    expect(expectData<any[]>(await world.api('get', '/customer/vouchers', { token: c.accessToken }))).toHaveLength(0);
    await s.addToCart(c, product.id, 1);
    expect((await quote(c)).summary.creditAppliedMinor).toBe(0);
    expectData(await world.api('patch', `/admin/promotions/${promo.id}/active`, { token: admin.accessToken, body: { active: true } }));
    expect((await quote(c)).summary.creditAppliedMinor).toBe(left1);
    // credit counts against the deal budget: only what is left of it pays
    await world.ds.query(`UPDATE promotions SET budget_cap_minor = $2 WHERE id = $1`, [promo.id, Number(r1.total_minor) + 1000]);
    expect((await quote(c)).summary.creditAppliedMinor).toBe(1000);
    const listed = expectData<any[]>(await world.api('get', '/admin/promotions', { token: admin.accessToken })).find((x) => x.id === promo.id);
    expect(listed).toMatchObject({ creditSpentMinor: Number(r1.total_minor), budgetLeftMinor: 1000 });

    // owner 2026-12-22: an unverified customer's credit pays too (vouchers need no verified phone)
    const u = await s.customer('Unverified credit');
    await world.ds.query(`UPDATE users SET is_phone_verified = false, promo_verified_at = NULL WHERE id = $1`, [u.id]);
    const b2 = expectData<any>(await world.api('post', `/admin/promotions/${promo.id}/batches`, { token: admin.accessToken, body: { quantity: 1, customerId: u.id } }), 201);
    expect(b2.id).toBeTruthy();
    await s.addToCart(u, product.id, 1);
    const qu = await quote(u);
    expect(qu.summary.creditAppliedMinor).toBeGreaterThan(0);
    expect(qu.credit.blocked).toEqual([]);

    // owner QA 2026-12-11: on an order kind credit never pays (pickup), the credit held is still reported, with the reason
    await world.api('patch', '/cart/fulfillment-type', { token: u.accessToken, body: { fulfillmentType: 'PICKUP' } });
    const qp = await quote(u);
    expect(qp.summary?.creditAppliedMinor ?? 0).toBe(0);
    expect(qp.credit).toMatchObject({ appliedMinor: 0 });
    expect(qp.credit.balanceMinor).toBeGreaterThan(0);
    expect(qp.credit.blocked[0].reason).toBe('PROMO_CREDIT_NOT_FOR_ORDER');
  });

  it('C: a deal for chosen villages / a whole zone applies only to addresses there', async () => {
    const [z1] = await world.ds.query(
      `INSERT INTO delivery_zones (service_area_id, name, name_ar, city, city_ar, governorate, governorate_ar, zone_name, zone_name_ar, delivery_fee_minor, is_active, representative_latitude, representative_longitude)
       VALUES ($1, 'Village One', 'القرية ١', 'Belbeis', 'بلبيس', 'Sharqia', 'الشرقية', 'North', 'الشمال', 1500, true, 30.43, 31.57) RETURNING id`,
      [area.id],
    );
    const [z2] = await world.ds.query(
      `INSERT INTO delivery_zones (service_area_id, name, name_ar, city, city_ar, governorate, governorate_ar, zone_name, zone_name_ar, delivery_fee_minor, is_active)
       VALUES ($1, 'Village Two', 'القرية ٢', 'Belbeis', 'بلبيس', 'Sharqia', 'الشرقية', 'South', 'الجنوب', 1500, true) RETURNING id`,
      [area.id],
    );
    const deal = (extra: Record<string, unknown>) => ({ name: 'Zone deal', kind: 'CODE', target: 'ITEMS', discountType: 'FIXED', discountValue: 1000, scopeType: 'ALL', stackable: true,
      startsAt: new Date(Date.now() - day).toISOString(), endsAt: new Date(Date.now() + 30 * day).toISOString(), ...extra });
    expectData(await world.api('post', '/admin/promotions', { token: admin.accessToken, body: deal({ code: 'NORTH1', zones: [{ serviceAreaId: area.id, zoneNameAr: 'الشمال' }] }) }), 201);
    const v = expectData<any>(await world.api('post', '/admin/promotions', { token: admin.accessToken, body: deal({ code: 'VILL22', zoneIds: [z2.id] }) }), 201);
    expect(v.zoneIds).toEqual([z2.id]);

    const c = await s.customer('Zone customer');
    await s.addToCart(c, product.id, 1);
    const manualIn = (zoneId: string, code: string) => quote(c, { couponCode: code, deliveryAddress: { line1: 'Zone St', mode: 'MANUAL', deliveryZoneId: zoneId } });
    expect((await manualIn(z1.id, 'NORTH1')).coupon.status).toBe('APPLIED');
    expect((await manualIn(z2.id, 'NORTH1')).coupon.reasonCode).toBe('PROMO_NOT_IN_ZONE');
    expect((await manualIn(z2.id, 'VILL22')).coupon.status).toBe('APPLIED');
    expect((await manualIn(z1.id, 'VILL22')).coupon.reasonCode).toBe('PROMO_NOT_IN_ZONE');

    // a manual address is priced from its village centre point (z1), or by the zone fee when the village has none (z2)
    const q1 = await manualIn(z1.id, 'NORTH1');
    expect(q1.delivery).toMatchObject({ pricingSource: 'DISTANCE', customerPointSource: 'ZONE_CENTER' });
    const q2 = await manualIn(z2.id, 'VILL22');
    expect(q2.delivery).toMatchObject({ pricingSource: 'DELIVERY_ZONE', feeMinor: 1500 });
  });
});
