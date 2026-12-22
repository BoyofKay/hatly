import { decide, evaluate, isNewAccountDeal, PromotionContext, PromotionRule, splitAcrossGroups } from './promotion-engine';

const now = new Date('2026-12-01T12:00:00Z');
const rule = (over: Partial<PromotionRule> = {}): PromotionRule => ({
  id: 'p1', name: 'P', nameAr: null, kind: 'CODE', code: 'SAVE10', target: 'ITEMS', discountType: 'PERCENTAGE', discountValue: 10,
  maxDiscountMinor: null, minSubtotalMinor: null, scopeType: 'ALL', scopeIds: [], startsAt: new Date('2026-11-01'), endsAt: new Date('2027-01-01'),
  isActive: true, perCustomerLimit: null, totalUsesLimit: null, budgetCapMinor: null, newCustomersOnly: false, stackable: true, feeBearer: 'HATLY', maxDeliveredOrders: null,
  usesCount: 0, discountGivenMinor: 0, ...over,
});
const ctx = (over: Partial<PromotionContext> = {}): PromotionContext => ({
  now, groups: [{ vendorBranchId: 'b1', sectorId: 's1', subtotalMinor: 20000 }], deliveryFeeMinor: 1500, existingStoreDiscountMinor: 0,
  joinedAt: null, customerUses: {}, ...over,
});

describe('promotion engine', () => {
  it('percentage, fixed, cap, minimum spend', () => {
    expect(evaluate(rule(), ctx())).toEqual({ discountMinor: 2000 });
    expect(evaluate(rule({ maxDiscountMinor: 1500 }), ctx())).toEqual({ discountMinor: 1500 });
    expect(evaluate(rule({ discountType: 'FIXED', discountValue: 5000 }), ctx())).toEqual({ discountMinor: 5000 });
    expect(evaluate(rule({ minSubtotalMinor: 25000 }), ctx())).toEqual({ reason: 'PROMO_MIN_SUBTOTAL', shortByMinor: 5000 });
  });

  it('dates, active flag, usage, budget, per-customer, new customers', () => {
    expect(evaluate(rule({ isActive: false }), ctx())).toEqual({ reason: 'PROMO_NOT_ACTIVE' });
    expect(evaluate(rule({ endsAt: new Date('2026-11-30') }), ctx())).toEqual({ reason: 'PROMO_EXPIRED' });
    expect(evaluate(rule({ startsAt: new Date('2026-12-02') }), ctx())).toEqual({ reason: 'PROMO_NOT_STARTED' });
    expect(evaluate(rule({ totalUsesLimit: 3, usesCount: 3 }), ctx())).toEqual({ reason: 'PROMO_USAGE_LIMIT' });
    expect(evaluate(rule({ budgetCapMinor: 10000, discountGivenMinor: 10000 }), ctx())).toEqual({ reason: 'PROMO_BUDGET_EXHAUSTED' });
    expect(evaluate(rule({ budgetCapMinor: 10000, discountGivenMinor: 9500 }), ctx())).toEqual({ discountMinor: 500 }); // never above the budget left
    expect(evaluate(rule({ perCustomerLimit: 1 }), ctx({ customerUses: { p1: 1 } }))).toEqual({ reason: 'PROMO_CUSTOMER_LIMIT' });
    expect(evaluate(rule({ newCustomersOnly: true }), ctx())).toEqual({ reason: 'PROMO_NEW_CUSTOMERS_ONLY' });
    expect(evaluate(rule({ newCustomersOnly: true }), ctx({ joinedAt: new Date('2100-01-01'), promoVerified: true, hasDevice: true }))).toEqual({ discountMinor: 2000 });
  });

  it('scope: branches / sectors; only the in-scope part is discounted', () => {
    const two = ctx({ groups: [{ vendorBranchId: 'b1', sectorId: 's1', subtotalMinor: 20000 }, { vendorBranchId: 'b2', sectorId: 's2', subtotalMinor: 10000 }] });
    expect(evaluate(rule({ scopeType: 'BRANCHES', scopeIds: ['b2'] }), two)).toEqual({ discountMinor: 1000 });
    expect(evaluate(rule({ scopeType: 'SECTORS', scopeIds: ['s9'] }), two)).toEqual({ reason: 'PROMO_NOT_IN_SCOPE' });
  });

  it('delivery fee: % off, fixed off, set fee; pending item prices block item promotions only', () => {
    const fee = (o: Partial<PromotionRule>) => rule({ target: 'DELIVERY_FEE', ...o });
    expect(evaluate(fee({ discountValue: 50 }), ctx())).toEqual({ discountMinor: 750 });
    expect(evaluate(fee({ discountType: 'FIXED', discountValue: 5000 }), ctx())).toEqual({ discountMinor: 1500 }); // never below 0
    expect(evaluate(fee({ discountType: 'FIXED_FEE', discountValue: 1000 }), ctx())).toEqual({ discountMinor: 500 });
    expect(evaluate(fee({ discountType: 'FIXED_FEE', discountValue: 2000 }), ctx())).toEqual({ reason: 'PROMO_NOTHING_TO_DISCOUNT' });
    const pending = ctx({ groups: [{ vendorBranchId: null, sectorId: null, subtotalMinor: null }] });
    expect(evaluate(fee({ discountValue: 100 }), pending)).toEqual({ discountMinor: 1500 });
    expect(evaluate(rule(), pending)).toEqual({ reason: 'PROMO_PRICE_PENDING' });
    expect(evaluate(fee({}), ctx({ deliveryFeeMinor: null }))).toEqual({ reason: 'PROMO_NOTHING_TO_DISCOUNT' });
  });

  it('stacking: stackable ones combine; a non-stackable applies alone and only if better; never with a store discount', () => {
    const campaign = rule({ id: 'c', kind: 'AUTOMATIC', code: null, target: 'DELIVERY_FEE', discountType: 'FIXED_FEE', discountValue: 0, stackable: true, feeBearer: 'DRIVER' });
    const code = rule({ id: 'k', stackable: true });
    let d = decide([campaign, code], ctx(), 'save10');
    expect(d.itemsDiscountMinor).toBe(2000);
    expect(d.deliveryFeeDiscountMinor).toBe(1500);
    expect(d.deliveryFeeBearer).toBe('DRIVER');
    expect(d.code).toEqual({ code: 'SAVE10', status: 'APPLIED' });

    const lonely = rule({ id: 'k', stackable: false, discountValue: 5 }); // 1000 alone < 1500 + 0 of the campaign
    d = decide([campaign, lonely], ctx(), 'SAVE10');
    expect(d.applied.map((a) => a.promotionId)).toEqual(['c']);
    expect(d.code).toEqual({ code: 'SAVE10', status: 'REJECTED', reason: 'PROMO_NOT_COMBINABLE' });

    const big = rule({ id: 'k', stackable: false, discountValue: 50 }); // 10000 alone beats the campaign
    d = decide([campaign, big], ctx(), 'SAVE10');
    expect(d.applied.map((a) => a.promotionId)).toEqual(['k']);
    expect(d.deliveryFeeDiscountMinor).toBe(0);

    d = decide([big], ctx({ existingStoreDiscountMinor: 500 }), 'SAVE10'); // a store offer is already on the order
    expect(d.code?.reason).toBe('PROMO_NOT_COMBINABLE');
    expect(d.itemsDiscountMinor).toBe(0);
  });

  it('a code that does not apply says why; items never go below zero with store discounts', () => {
    const d = decide([rule({ minSubtotalMinor: 50000 })], ctx(), 'save10');
    expect(d.code).toEqual({ code: 'SAVE10', status: 'REJECTED', reason: 'PROMO_MIN_SUBTOTAL', minSubtotalMinor: 50000 });
    const capped = decide([rule({ discountType: 'FIXED', discountValue: 19000 })], ctx({ existingStoreDiscountMinor: 5000, groups: [{ vendorBranchId: 'b1', sectorId: 's1', subtotalMinor: 15000 }] }), 'SAVE10');
    expect(capped.itemsDiscountMinor).toBe(15000);
    expect(decide([], ctx(), 'nope').code).toBeNull(); // not a Hatly promotion: the store-coupon path handles it
  });
});

describe('owner decisions 2026-12-04 — safety and one deal of each kind', () => {
  const fee = (id: string, value: number, over: Partial<PromotionRule> = {}) =>
    rule({ id, kind: 'AUTOMATIC', code: null, target: 'DELIVERY_FEE', discountValue: value, ...over });
  const ok = { promoVerified: true, hasDevice: true };

  it('at most one delivery deal and one items deal: the best of each', () => {
    const d = decide(
      [fee('free', 100), fee('half', 50), rule({ id: 'items10', kind: 'AUTOMATIC', code: null }), rule({ id: 'items5', kind: 'AUTOMATIC', code: null, discountValue: 5 })],
      ctx(ok),
      null,
    );
    expect(d.applied.map((a) => a.promotionId).sort()).toEqual(['free', 'items10']);
    expect(d.deliveryFeeDiscountMinor).toBe(1500);
  });

  it('"first N orders" counts delivered orders', () => {
    const p = fee('first5', 50, { maxDeliveredOrders: 5 });
    expect(evaluate(p, ctx({ ...ok, deliveredOrders: 4 }))).toEqual({ discountMinor: 750 });
    expect(evaluate(p, ctx({ ...ok, deliveredOrders: 5 }))).toEqual({ reason: 'PROMO_ORDER_LIMIT_REACHED' });
    // orders on their way that used it count too: 3 delivered + 2 open = 5
    expect(evaluate(p, ctx({ ...ok, deliveredOrders: 3, openUses: { first5: 2 } }))).toEqual({ reason: 'PROMO_ORDER_LIMIT_REACHED' });
    expect(evaluate(p, ctx({ ...ok, deliveredOrders: 3, openUses: { first5: 1 } }))).toEqual({ discountMinor: 750 });
  });

  it('a new-account deal needs a verified customer and a phone that has not taken it under another account', () => {
    const p = fee('welcome', 100, { newCustomersOnly: true });
    expect(evaluate(p, ctx({ joinedAt: new Date('2100-01-01'), hasDevice: true }))).toEqual({ reason: 'PROMO_VERIFICATION_REQUIRED' });
    expect(evaluate(p, ctx({ joinedAt: new Date('2100-01-01'), promoVerified: true }))).toEqual({ reason: 'PROMO_APP_UPDATE_REQUIRED' });
    expect(evaluate(p, ctx({ joinedAt: new Date('2100-01-01'), ...ok, deviceUsedElsewhere: { welcome: true } }))).toEqual({ reason: 'PROMO_DEVICE_ALREADY_USED' });
    expect(evaluate(p, ctx({ joinedAt: new Date('2100-01-01'), ...ok, deviceUsedElsewhere: { welcome: true }, deviceCheckWaived: true }))).toEqual({ discountMinor: 1500 });
    expect(evaluate(p, ctx({ joinedAt: new Date('2100-01-01'), ...ok }))).toEqual({ discountMinor: 1500 });
  });

  it('ordinary deals need neither verification nor a device', () => {
    expect(evaluate(fee('all', 50), ctx())).toEqual({ discountMinor: 750 });
  });
});

describe('phase 3 — welcome vouchers', () => {
  const ok = { promoVerified: true, hasDevice: true };
  const welcome = (over: Partial<PromotionRule> = {}) =>
    rule({ id: 'welcome', kind: 'VOUCHER', code: null, discountType: 'FIXED', discountValue: 10000, autoIssue: 'ON_VERIFICATION', ...over });

  it('a welcome voucher is capped at its share of the order', () => {
    // 100 EGP voucher, at most 30% of the items
    const p = welcome({ maxOrderSharePercent: 30 });
    const items = (subtotalMinor: number) => [{ vendorBranchId: 'b1', sectorId: 's1', subtotalMinor }];
    expect(evaluate(p, ctx({ ...ok, groups: items(20000) }))).toEqual({ discountMinor: 6000 });
    expect(evaluate(p, ctx({ ...ok, groups: items(50000) }))).toEqual({ discountMinor: 10000 });
  });

  it('a welcome voucher is a new-account deal: one per phone, no verified phone needed (owner 2026-12-22)', () => {
    const p = welcome();
    expect(isNewAccountDeal(p)).toBe(true);
    expect(evaluate(p, ctx({ hasDevice: true }))).toEqual({ discountMinor: 10000 });
    expect(evaluate(p, ctx({}))).toEqual({ discountMinor: 10000 }); // phone not identified: one per account (owner 2026-12-22)
    expect(evaluate(p, ctx({ ...ok, deviceUsedElsewhere: { welcome: true } }))).toEqual({ reason: 'PROMO_DEVICE_ALREADY_USED' });
  });
});

describe('PD-027: an items deal split over the stores, and the stores\' shares', () => {
  const groups = [
    { vendorBranchId: 'b1', sectorId: null, subtotalMinor: 20000 },
    { vendorBranchId: 'b2', sectorId: null, subtotalMinor: 10000 },
    { vendorBranchId: null, sectorId: null, subtotalMinor: 0 },
  ];
  it('splits by each store\'s items and the parts add up exactly', () => {
    const r = splitAcrossGroups(rule({ storeShares: { b1: 50 } }), groups, 1000);
    expect(r.amounts).toEqual([667, 333, 0]);
    expect(r.amounts.reduce((t, v) => t + v, 0)).toBe(1000);
    expect(r.storeShares).toEqual([334, 0, 0]);
  });
  it('only stores in the deal\'s scope get a part', () => {
    const r = splitAcrossGroups(rule({ scopeType: 'BRANCHES', scopeIds: ['b2'], storeShares: { b2: 100 } }), groups, 900);
    expect(r.amounts).toEqual([0, 900, 0]);
    expect(r.storeShares).toEqual([0, 900, 0]);
  });
  it('decide() carries the per-store parts on an applied items deal', () => {
    const d = decide([rule({ kind: 'AUTOMATIC', target: 'ITEMS', discountType: 'FIXED', discountValue: 3000, storeShares: { b2: 40 } })], ctx({ groups }), null);
    const a = d.applied[0];
    expect(a.groupAmounts).toEqual([2000, 1000, 0]);
    expect(a.groupStoreShares).toEqual([0, 400, 0]);
    expect(a.storeShareMinor).toBe(400);
  });
});

describe('PD-047: where a deal applies — chosen stores, and the Hatly / Wasaly services on their own', () => {
  const fee = (over: Partial<PromotionRule>) => rule({ target: 'DELIVERY_FEE', discountType: 'PERCENTAGE', discountValue: 100, ...over });
  const hatly = ctx({ groups: [{ service: 'HATLY', vendorBranchId: null, sectorId: null, subtotalMinor: null }] });
  const wasaly = ctx({ groups: [{ service: 'WASALLY', vendorBranchId: null, sectorId: null, subtotalMinor: 0 }] });

  it('older deals (no service choice) keep today\'s behaviour: only "all stores" covers Hatly / Wasaly', () => {
    expect(evaluate(fee({}), hatly)).toEqual({ discountMinor: 1500 });
    expect(evaluate(fee({ scopeType: 'SECTORS', scopeIds: ['s1'] }), wasaly)).toEqual({ reason: 'PROMO_NOT_IN_SCOPE' });
  });

  it('the service boxes decide for Hatly / Wasaly requests, whatever the store choice', () => {
    expect(evaluate(fee({ appliesHatlyService: false, appliesWasallyService: true }), hatly)).toEqual({ reason: 'PROMO_NOT_IN_SCOPE' });
    expect(evaluate(fee({ appliesHatlyService: false, appliesWasallyService: true }), wasaly)).toEqual({ discountMinor: 1500 });
    expect(evaluate(fee({ scopeType: 'BRANCHES', scopeIds: ['b9'], appliesHatlyService: true }), hatly)).toEqual({ discountMinor: 1500 });
  });

  it('no stores (services only) never applies to a store order; chosen stores apply only to those stores', () => {
    const servicesOnly = fee({ scopeType: 'NONE', appliesHatlyService: true, appliesWasallyService: true });
    expect(evaluate(servicesOnly, ctx())).toEqual({ reason: 'PROMO_NOT_IN_SCOPE' });
    expect(evaluate(servicesOnly, wasaly)).toEqual({ discountMinor: 1500 });
    expect(evaluate(rule({ scopeType: 'BRANCHES', scopeIds: ['b1'] }), ctx())).toEqual({ discountMinor: 2000 });
    expect(evaluate(rule({ scopeType: 'BRANCHES', scopeIds: ['b2'] }), ctx())).toEqual({ reason: 'PROMO_NOT_IN_SCOPE' });
  });
});
