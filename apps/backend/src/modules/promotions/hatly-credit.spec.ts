import { CreditVoucher, planCredit } from './hatly-credit.service';
import { evaluate, inZone, PromotionRule } from './promotion-engine';

const voucher = (over: Partial<CreditVoucher> = {}): CreditVoucher => ({
  codeId: 'c1', code: 'CR-1', promotionId: 'p1', name: 'Credit', nameAr: null, balanceMinor: 10000, expiresAt: new Date('2027-01-10'),
  minSubtotalMinor: null, maxOrderSharePercent: null, maxDiscountMinor: null, scopeType: 'ALL', scopeIds: [], zoneIds: [], zoneKeys: [], ...over,
});
const ctx = (over: any = {}) => ({
  groups: [{ vendorBranchId: 'b1', sectorId: 's-food', subtotalMinor: 6000 }],
  deliveryFeeMinor: 2000, promoVerified: true, deliveryZone: { id: 'z1', key: 'area|Zone A' }, ...over,
});

describe('PD-024 Hatly credit — planCredit', () => {
  it('pays the whole total, delivery fee included, up to the balance; the rest of the credit stays', () => {
    const p = planCredit([voucher({ balanceMinor: 10000 })], ctx(), 8000);
    expect(p).toMatchObject({ balanceMinor: 10000, appliedMinor: 8000, uses: [{ codeId: 'c1', amountMinor: 8000 }] });
  });

  it('owner 2026-12-21: a delivery-fee credit pays only the delivery fee, at most the amount per order; the rest stays for later orders', () => {
    const fee = voucher({ target: 'DELIVERY_FEE', balanceMinor: 10000, maxDiscountMinor: 2000 });
    expect(planCredit([fee], ctx({ deliveryFeeMinor: 3500 }), 9500)).toMatchObject({ appliedMinor: 2000, balanceMinor: 10000 });
    expect(planCredit([fee], ctx({ deliveryFeeMinor: 1500 }), 7500).appliedMinor).toBe(1500); // never more than the fee
    expect(planCredit([fee], ctx({ deliveryFeeMinor: 0 }), 6000).appliedMinor).toBe(0); // free delivery already: nothing to pay
  });

  it('spends the voucher that expires first, then the next', () => {
    const a = voucher({ codeId: 'late', code: 'L', balanceMinor: 5000, expiresAt: new Date('2027-03-01') });
    const b = voucher({ codeId: 'soon', code: 'S', balanceMinor: 3000, expiresAt: new Date('2027-01-01') });
    const p = planCredit([a, b], ctx(), 7000);
    expect(p.uses).toEqual([expect.objectContaining({ codeId: 'soon', amountMinor: 3000 }), expect.objectContaining({ codeId: 'late', amountMinor: 4000 })]);
  });

  it('every voucher rule applies: minimum order, share of the order, amount per order, sectors, zones, verified customer', () => {
    expect(planCredit([voucher({ minSubtotalMinor: 7000 })], ctx(), 8000).blocked[0]).toMatchObject({ reason: 'PROMO_MIN_SUBTOTAL', shortByMinor: 1000 });
    expect(planCredit([voucher({ maxOrderSharePercent: 25 })], ctx(), 8000).appliedMinor).toBe(2000);
    expect(planCredit([voucher({ maxDiscountMinor: 1500 })], ctx(), 8000).appliedMinor).toBe(1500);
    expect(planCredit([voucher({ scopeType: 'SECTORS', scopeIds: ['s-other'] })], ctx(), 8000).blocked[0].reason).toBe('PROMO_NOT_IN_SCOPE');
    expect(planCredit([voucher({ zoneIds: ['z9'] })], ctx(), 8000).blocked[0].reason).toBe('PROMO_NOT_IN_ZONE');
    expect(planCredit([voucher({ zoneKeys: ['area|Zone A'] })], ctx(), 8000).appliedMinor).toBe(8000);
    expect(planCredit([voucher()], ctx({ promoVerified: false }), 8000).appliedMinor).toBe(8000); // owner 2026-12-22: no verification
    expect(planCredit([voucher({ zoneIds: ['z1'] })], ctx({ deliveryZone: null }), 8000).appliedMinor).toBe(0);
  });

  it('a sector-limited voucher pays only its stores and the delivery fee, never another store', () => {
    const c = ctx({ groups: [{ vendorBranchId: 'b1', sectorId: 's-food', subtotalMinor: 3000 }, { vendorBranchId: 'b2', sectorId: 's-other', subtotalMinor: 5000 }] });
    expect(planCredit([voucher({ scopeType: 'SECTORS', scopeIds: ['s-food'] })], c, 10000).appliedMinor).toBe(3000 + 2000);
  });

  it('2026-12-05: credit counts against the deal budget — shared by the deal\'s vouchers on one order, blocked when spent', () => {
    expect(planCredit([voucher({ budgetLeftMinor: 2500 })], ctx(), 8000).appliedMinor).toBe(2500);
    const two = planCredit([voucher({ codeId: 'a', budgetLeftMinor: 3000 }), voucher({ codeId: 'b', code: 'CR-2', budgetLeftMinor: 3000 })], ctx(), 8000);
    expect(two.appliedMinor).toBe(3000);
    expect(two.blocked).toEqual([expect.objectContaining({ code: 'CR-2', reason: 'PROMO_BUDGET_EXHAUSTED' })]);
    expect(planCredit([voucher({ budgetLeftMinor: 0 })], ctx(), 8000).blocked[0].reason).toBe('PROMO_BUDGET_EXHAUSTED');
    expect(planCredit([voucher({ budgetLeftMinor: null })], ctx(), 8000).appliedMinor).toBe(8000);
  });
});

describe('PD-024 delivery-zone scope of promotions', () => {
  const rule = (over: Partial<PromotionRule> = {}): PromotionRule => ({
    id: 'p', name: 'P', nameAr: null, kind: 'AUTOMATIC', code: null, target: 'ITEMS', discountType: 'FIXED', discountValue: 500, maxDiscountMinor: null,
    minSubtotalMinor: null, scopeType: 'ALL', scopeIds: [], startsAt: new Date('2026-01-01'), endsAt: new Date('2027-12-31'), isActive: true, perCustomerLimit: null,
    totalUsesLimit: null, budgetCapMinor: null, newCustomersOnly: false, stackable: true, feeBearer: 'HATLY', maxDeliveredOrders: null, usesCount: 0, discountGivenMinor: 0, ...over,
  });
  const pctx = (zone: any) => ({ now: new Date('2026-12-05'), groups: [{ vendorBranchId: 'b1', sectorId: 's', subtotalMinor: 5000 }], deliveryFeeMinor: 1000, existingStoreDiscountMinor: 0, joinedAt: null, customerUses: {}, deliveryZone: zone });

  it('no zones = every address; a chosen village or a whole zone (any of its villages) matches; elsewhere or pickup does not', () => {
    expect(inZone({}, null)).toBe(true);
    expect(evaluate(rule({ zoneIds: ['v1'] }), pctx({ id: 'v1', key: 'a|Z' }))).toEqual({ discountMinor: 500 });
    expect(evaluate(rule({ zoneKeys: ['a|Z'] }), pctx({ id: 'v-new', key: 'a|Z' }))).toEqual({ discountMinor: 500 });
    expect(evaluate(rule({ zoneIds: ['v1'], zoneKeys: ['a|Y'] }), pctx({ id: 'v2', key: 'a|Z' }))).toEqual({ reason: 'PROMO_NOT_IN_ZONE' });
    expect(evaluate(rule({ zoneKeys: ['a|Z'] }), pctx(null))).toEqual({ reason: 'PROMO_NOT_IN_ZONE' });
  });
});
