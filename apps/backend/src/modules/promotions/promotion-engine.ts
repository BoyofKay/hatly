/**
 * Hatly promotions (owner decision 2026-11-27) — the pure rules. No I/O: the service loads the candidates and the customer's history,
 * this decides what applies, how much, and why something does not.
 *
 *  - kind CODE (applied only when the customer enters the code) or AUTOMATIC (a campaign: applies by itself while it runs).
 *  - target ITEMS (the order's items) or DELIVERY_FEE.
 *  - discount PERCENTAGE (1–100 of the target), FIXED (an amount off) or FIXED_FEE (delivery fee becomes this amount; DELIVERY_FEE only).
 *  - scope ALL stores, chosen SECTORS or chosen BRANCHES (per-store promotions): the target base is only the part of the order in scope
 *    (items: the in-scope stores' subtotal; delivery fee: the whole fee when any store of the order is in scope).
 *  - minimum spend (on the in-scope items), maximum discount, per-customer uses, total uses, budget, new customers only, dates.
 *  - stackable: whether it may combine with other promotions / store offers / codes. A non-stackable promotion applies only alone; when
 *    several options exist the customer gets the one with the biggest saving (an entered code that loses is reported, not silently lost).
 *  - feeBearer (DELIVERY_FEE only): HATLY (driver earns on the full fee) or DRIVER (driver earns on the reduced fee).
 *
 * Owner decisions 2026-12-04 (PD-020):
 *  - at most ONE delivery-fee deal and ONE items deal per order (one of each kind), the best ones; wallet credit comes on top;
 *  - maxDeliveredOrders: "the customer's first N orders" counts DELIVERED orders;
 *  - deals for new accounts (newCustomersOnly or maxDeliveredOrders) need a verified customer (operations call / SMS) and a phone that has
 *    not already taken this deal under another account (unless operations waived the device check for this customer).
 */
/** VOUCHER (2026-12-04): used through its own unique codes (promotion_codes), one use per code. */
export type PromotionKind = 'CODE' | 'AUTOMATIC' | 'VOUCHER';
export type PromotionTarget = 'ITEMS' | 'DELIVERY_FEE';
export type PromotionDiscountType = 'PERCENTAGE' | 'FIXED' | 'FIXED_FEE';
/** Store scope. NONE (PD-047): no stores — the deal is for the Hatly and/or Wasaly service only. */
export type PromotionScope = 'ALL' | 'SECTORS' | 'BRANCHES' | 'NONE';
export type FeeBearer = 'HATLY' | 'DRIVER';

export interface PromotionRule {
  id: string;
  name: string;
  nameAr: string | null;
  kind: PromotionKind;
  code: string | null;
  target: PromotionTarget;
  discountType: PromotionDiscountType;
  discountValue: number;
  maxDiscountMinor: number | null;
  minSubtotalMinor: number | null;
  scopeType: PromotionScope;
  scopeIds: string[];
  /**
   * PD-047 (owner 2026-12-14): whether the deal applies to a Hatly request (هاتلي من مكان, store requests with no menu included) and to a
   * Wasaly request (وصّلي لمكان). Absent (older callers / tests) = as before: only a deal for all stores covered them.
   */
  appliesHatlyService?: boolean;
  appliesWasallyService?: boolean;
  startsAt: Date;
  endsAt: Date;
  isActive: boolean;
  perCustomerLimit: number | null;
  totalUsesLimit: number | null;
  budgetCapMinor: number | null;
  newCustomersOnly: boolean;
  stackable: boolean;
  feeBearer: FeeBearer;
  /** Applies only while the customer has fewer than this many DELIVERED orders (null = no such rule). */
  maxDeliveredOrders: number | null;
  /** The discount is at most this share (%) of the order's items in scope (welcome vouchers; null = no such cap). */
  maxOrderSharePercent?: number | null;
  /** Given automatically to new customers when Operations verify them (a welcome voucher). */
  /** ON_VERIFICATION: new sign-ups when verified (welcome). ALL_CUSTOMERS (owner 2026-12-21): every customer, current and new, one per phone. */
  autoIssue?: 'ON_VERIFICATION' | 'ALL_CUSTOMERS' | null;
  /** PD-024: DISCOUNT (every promotion so far) or CREDIT (a "Hatly credit" voucher: spent over several orders, never decided here). */
  benefit?: 'DISCOUNT' | 'CREDIT';
  /**
   * PD-024 delivery zones (owner 2026-12-05): only for addresses in these neighborhoods / villages (`zoneIds`) or anywhere in these whole
   * zones (`zoneKeys`, "<service area id>|<zone Arabic name>"). Both empty = every zone. Combined with the store / sector scope.
   */
  zoneIds?: string[];
  zoneKeys?: string[];
  /** PD-027: stores that pay a share (%) of this deal's discount on their own items (vendor branch id → percent). */
  storeShares?: Record<string, number>;
  usesCount: number;
  discountGivenMinor: number;
}

export interface OrderContextGroup {
  /** PD-047: a Hatly / Wasaly request part (no store); null or absent for a store's part. */
  service?: 'HATLY' | 'WASALLY' | null;
  vendorBranchId: string | null;
  sectorId: string | null;
  /** Items subtotal of this store part AFTER its own store offers / store coupon; null while the price is pending. */
  subtotalMinor: number | null;
}

export interface PromotionContext {
  now: Date;
  groups: OrderContextGroup[];
  /** Delivery fee before promotions (null: pickup, or not known yet). */
  deliveryFeeMinor: number | null;
  /** Discounts already on the order from store offers / store coupons. */
  existingStoreDiscountMinor: number;
  /** When the customer's account was created (owner 2026-12-05: "new customers only" = joined on or after the deal's start). */
  joinedAt: Date | null;
  /** Non-reversed uses of each promotion by this customer. */
  customerUses: Record<string, number>;
  /** The customer's delivered orders so far. */
  deliveredOrders?: number;
  /** Per promotion: this customer's orders that used it and are still open (not delivered, not cancelled). */
  openUses?: Record<string, number>;
  /** Verified for promotions (operations call, SMS code, field sales, or order history). */
  promoVerified?: boolean;
  /** The app sent its device id (old app versions do not). */
  hasDevice?: boolean;
  /** Operations cleared this customer's device check (e.g. a phone that changed hands). */
  deviceCheckWaived?: boolean;
  /** Promotions this phone already took under ANOTHER account. */
  deviceUsedElsewhere?: Record<string, boolean>;
  /** PD-024: the delivery address's neighborhood and its zone key (null: pickup, or an address with no neighborhood). */
  deliveryZone?: { id: string; key: string | null } | null;
}

export interface AppliedPromotion {
  promotionId: string;
  name: string;
  nameAr: string | null;
  code: string | null;
  target: PromotionTarget;
  discountMinor: number;
  feeBearer: FeeBearer | null;
  stackable: boolean;
  /** PD-027, items deals: the discount per order group (same order as the context groups), split by the groups' items in scope. */
  groupAmounts?: number[];
  /** PD-027: per order group, the part the store pays (its share in the deal); the rest is Hatly's. */
  groupStoreShares?: number[];
  /** PD-027: the stores' part of `discountMinor` (the sum of `groupStoreShares`). */
  storeShareMinor?: number;
}

export type PromotionRejection =
  | 'PROMO_NOT_FOUND'
  | 'PROMO_NOT_ACTIVE'
  | 'PROMO_EXPIRED'
  | 'PROMO_NOT_STARTED'
  | 'PROMO_NOT_IN_SCOPE'
  | 'PROMO_MIN_SUBTOTAL'
  | 'PROMO_CUSTOMER_LIMIT'
  | 'PROMO_USAGE_LIMIT'
  | 'PROMO_BUDGET_EXHAUSTED'
  | 'PROMO_NEW_CUSTOMERS_ONLY'
  | 'PROMO_NOTHING_TO_DISCOUNT'
  | 'PROMO_NOT_COMBINABLE'
  | 'PROMO_PRICE_PENDING'
  | 'PROMO_ORDER_LIMIT_REACHED'
  | 'PROMO_VERIFICATION_REQUIRED'
  | 'PROMO_APP_UPDATE_REQUIRED'
  | 'PROMO_DEVICE_ALREADY_USED'
  | 'PROMO_CODE_USED'
  | 'PROMO_CODE_NOT_YOURS'
  | 'PROMO_ALREADY_HAVE'
  | 'PROMO_NOT_IN_ZONE'
  | 'PROMO_CREDIT_USE_MY_VOUCHERS';

/** A deal meant for new accounts — the kind multiple accounts could farm, so it needs verification and the device check. */
export const isNewAccountDeal = (p: Pick<PromotionRule, 'newCustomersOnly' | 'maxDeliveredOrders' | 'autoIssue'>) =>
  p.newCustomersOnly || p.maxDeliveredOrders != null || p.autoIssue === 'ON_VERIFICATION' || p.autoIssue === 'ALL_CUSTOMERS';

export interface PromotionDecision {
  applied: AppliedPromotion[];
  itemsDiscountMinor: number;
  deliveryFeeDiscountMinor: number;
  /** The bearer of the delivery-fee discount (a mix is resolved to DRIVER only when every fee promotion says DRIVER). */
  deliveryFeeBearer: FeeBearer | null;
  /** The entered code's outcome (null when no code was entered or it is not a Hatly promotion). */
  code: { code: string; status: 'APPLIED' | 'REJECTED'; reason?: PromotionRejection; minSubtotalMinor?: number } | null;
  /** The unique voucher code used on this order (promotion_codes.id), when the entered code is one. */
  voucherCodeId?: string | null;
  /** "Deals for you" (2026-12-04): what the checkout shows — applied, available vouchers, "spend X more", and fixable blockers. */
  deals?: Deal[];
}

export interface Deal {
  promotionId: string;
  name: string;
  nameAr: string | null;
  /** AUTOMATIC campaign, a public CODE the customer typed, or one of the customer's own VOUCHER codes. */
  kind: 'AUTOMATIC' | 'CODE' | 'VOUCHER';
  /** The code to apply it with (a voucher's own code, or the typed code). */
  code: string | null;
  target: PromotionTarget;
  discountType: PromotionDiscountType;
  discountValue: number;
  maxDiscountMinor: number | null;
  minSubtotalMinor: number | null;
  maxDeliveredOrders: number | null;
  /** The discount is at most this % of the order's items (shown so a smaller-than-face-value discount is not a surprise). */
  maxOrderSharePercent?: number | null;
  newCustomersOnly: boolean;
  endsAt: string;
  status: DealStatus['status'];
  discountMinor?: number;
  shortByMinor?: number;
  reason?: PromotionRejection;
}

export const inScope = (p: Pick<PromotionRule, 'scopeType' | 'scopeIds' | 'appliesHatlyService' | 'appliesWasallyService'>, g: OrderContextGroup): boolean =>
  g.service
    ? ((g.service === 'HATLY' ? p.appliesHatlyService : p.appliesWasallyService) ?? p.scopeType === 'ALL')
    : p.scopeType === 'ALL' ||
  (p.scopeType === 'BRANCHES' && !!g.vendorBranchId && p.scopeIds.includes(g.vendorBranchId)) ||
  (p.scopeType === 'SECTORS' && !!g.sectorId && p.scopeIds.includes(g.sectorId));

/**
 * PD-027: an items deal's discount split over the order's store parts in scope, in proportion to their items (largest remainder, so the
 * parts add up exactly), and each store's share of its part when it pays one in this deal.
 */
export function splitAcrossGroups(p: PromotionRule, groups: OrderContextGroup[], amount: number): { amounts: number[]; storeShares: number[] } {
  const weights = groups.map((g) => (inScope(p, g) ? Math.max(0, g.subtotalMinor ?? 0) : 0));
  const total = weights.reduce((t, w) => t + w, 0);
  const amounts = groups.map(() => 0);
  if (total > 0 && amount > 0) {
    const raw = weights.map((w) => (amount * w) / total);
    let left = amount;
    raw.forEach((r, i) => {
      amounts[i] = Math.floor(r);
      left -= amounts[i];
    });
    const byRemainder = raw.map((r, i) => ({ i, rem: r - Math.floor(r) })).filter((x) => weights[x.i] > 0).sort((a, b) => b.rem - a.rem || a.i - b.i);
    for (let k = 0; left > 0 && byRemainder.length > 0; k++, left--) amounts[byRemainder[k % byRemainder.length].i] += 1;
  }
  const storeShares = groups.map((g, i) => {
    const pct = g.vendorBranchId ? Number(p.storeShares?.[g.vendorBranchId] ?? 0) : 0;
    return pct > 0 ? Math.min(amounts[i], Math.round((amounts[i] * Math.min(100, pct)) / 100)) : 0;
  });
  return { amounts, storeShares };
}

/** PD-024: is the delivery address inside the promotion's zones (always, when it has none)? */
export function inZone(p: Pick<PromotionRule, 'zoneIds' | 'zoneKeys'>, zone: PromotionContext['deliveryZone']): boolean {
  const ids = p.zoneIds ?? [];
  const keys = p.zoneKeys ?? [];
  if (ids.length === 0 && keys.length === 0) return true;
  if (!zone) return false;
  return ids.includes(zone.id) || (zone.key != null && keys.includes(zone.key));
}

/** Owner 2026-12-05: a "new customers only" deal is for accounts created on or after the deal's start (a welcome on board). */
export const joinedSince = (joinedAt: Date | null | undefined, startsAt: Date) => !!joinedAt && joinedAt.getTime() >= startsAt.getTime();

/** Why this promotion cannot apply to this order (null = it can), and the discount it gives. */
export function evaluate(p: PromotionRule, ctx: PromotionContext): { reason: PromotionRejection; shortByMinor?: number } | { discountMinor: number } {
  if (!p.isActive) return { reason: 'PROMO_NOT_ACTIVE' };
  if (ctx.now < p.startsAt) return { reason: 'PROMO_NOT_STARTED' };
  if (ctx.now >= p.endsAt) return { reason: 'PROMO_EXPIRED' };
  if (p.totalUsesLimit != null && p.usesCount >= p.totalUsesLimit) return { reason: 'PROMO_USAGE_LIMIT' };
  const budgetLeft = p.budgetCapMinor == null ? Number.POSITIVE_INFINITY : p.budgetCapMinor - p.discountGivenMinor;
  if (budgetLeft <= 0) return { reason: 'PROMO_BUDGET_EXHAUSTED' };
  if (p.perCustomerLimit != null && (ctx.customerUses[p.id] ?? 0) >= p.perCustomerLimit) return { reason: 'PROMO_CUSTOMER_LIMIT' };
  if (p.newCustomersOnly && !joinedSince(ctx.joinedAt, p.startsAt)) return { reason: 'PROMO_NEW_CUSTOMERS_ONLY' };
  // "First N orders": delivered orders, plus orders on their way that already used this deal (no N orders placed at once before one arrives).
  if (p.maxDeliveredOrders != null && (ctx.deliveredOrders ?? 0) + (ctx.openUses?.[p.id] ?? 0) >= p.maxDeliveredOrders) return { reason: 'PROMO_ORDER_LIMIT_REACHED' };
  if (isNewAccountDeal(p)) {
    // Owner 2026-12-22: vouchers no longer need a verified phone (one per phone is the protection that matters); new-account codes and
    // deals still do.
    if (!ctx.promoVerified && p.kind !== 'VOUCHER') return { reason: 'PROMO_VERIFICATION_REQUIRED' };
    if (!ctx.deviceCheckWaived) {
      // Owner 2026-12-22: a voucher is not held back when the phone cannot be identified (one per account then).
      if (!ctx.hasDevice && p.kind !== 'VOUCHER') return { reason: 'PROMO_APP_UPDATE_REQUIRED' };
      if (ctx.deviceUsedElsewhere?.[p.id]) return { reason: 'PROMO_DEVICE_ALREADY_USED' };
    }
  }
  if (!inZone(p, ctx.deliveryZone)) return { reason: 'PROMO_NOT_IN_ZONE' };
  const groups = ctx.groups.filter((g) => inScope(p, g));
  if (groups.length === 0) return { reason: 'PROMO_NOT_IN_SCOPE' };
  if (groups.some((g) => g.subtotalMinor == null) && (p.target === 'ITEMS' || p.minSubtotalMinor != null)) return { reason: 'PROMO_PRICE_PENDING' };
  const scopedSubtotal = groups.reduce((s, g) => s + (g.subtotalMinor ?? 0), 0);
  if (p.minSubtotalMinor != null && scopedSubtotal < p.minSubtotalMinor) return { reason: 'PROMO_MIN_SUBTOTAL', shortByMinor: p.minSubtotalMinor - scopedSubtotal };

  let base: number;
  if (p.target === 'ITEMS') base = scopedSubtotal;
  else {
    if (ctx.deliveryFeeMinor == null) return { reason: 'PROMO_NOTHING_TO_DISCOUNT' };
    base = ctx.deliveryFeeMinor;
  }
  let d: number;
  if (p.discountType === 'PERCENTAGE') d = Math.floor((base * Math.min(100, Math.max(0, p.discountValue))) / 100);
  else if (p.discountType === 'FIXED') d = p.discountValue;
  else d = p.target === 'DELIVERY_FEE' ? base - Math.max(0, p.discountValue) : 0; // FIXED_FEE: the fee becomes the set amount
  if (p.maxDiscountMinor != null) d = Math.min(d, p.maxDiscountMinor);
  if (p.maxOrderSharePercent != null) d = Math.min(d, Math.floor((scopedSubtotal * p.maxOrderSharePercent) / 100));
  d = Math.max(0, Math.min(d, base, budgetLeft));
  if (d <= 0) return { reason: 'PROMO_NOTHING_TO_DISCOUNT' };
  return { discountMinor: d };
}

/**
 * Decides the promotions of one order: every eligible AUTOMATIC campaign + the entered CODE (when it is a Hatly promotion).
 * Options: all stackable candidates together (only if there is no store discount on the order for a non-stackable… — stackable ones
 * combine with store discounts), or each non-stackable candidate alone (and only when the order has no store discount). The option with
 * the biggest total saving wins. Item discounts are capped at the order's items; fee discounts at the fee.
 */
export function decide(candidates: PromotionRule[], ctx: PromotionContext, enteredCode: string | null): PromotionDecision {
  const code = enteredCode?.trim().toUpperCase() || null;
  const codePromo = code ? candidates.find((p) => p.kind === 'CODE' && p.code?.toUpperCase() === code) ?? null : null;
  const pool = candidates.filter((p) => p.kind === 'AUTOMATIC' || (codePromo && p.id === codePromo.id));

  const eligible: Array<{ p: PromotionRule; d: number }> = [];
  let codeReason: PromotionRejection | undefined;
  for (const p of pool) {
    const r = evaluate(p, ctx);
    if ('reason' in r) {
      if (codePromo && p.id === codePromo.id) codeReason = r.reason;
      continue;
    }
    eligible.push({ p, d: r.discountMinor });
  }

  const totalItems = ctx.groups.reduce((s, g) => s + (g.subtotalMinor ?? 0), 0);
  const fee = ctx.deliveryFeeMinor ?? 0;
  const build = (set: Array<{ p: PromotionRule; d: number }>) => {
    let items = 0;
    let feeDisc = 0;
    const applied: AppliedPromotion[] = [];
    for (const { p, d } of [...set].sort((a, b) => b.d - a.d)) {
      const room = p.target === 'ITEMS' ? Math.max(0, totalItems - items) : Math.max(0, fee - feeDisc);
      const take = Math.min(d, room);
      if (take <= 0) continue;
      if (p.target === 'ITEMS') items += take;
      else feeDisc += take;
      const split = p.target === 'ITEMS' ? splitAcrossGroups(p, ctx.groups, take) : null;
      applied.push({
        promotionId: p.id, name: p.name, nameAr: p.nameAr, code: p.kind === 'CODE' ? p.code : null, target: p.target, discountMinor: take,
        feeBearer: p.target === 'DELIVERY_FEE' ? p.feeBearer : null, stackable: p.stackable,
        ...(split ? { groupAmounts: split.amounts, groupStoreShares: split.storeShares, storeShareMinor: split.storeShares.reduce((t, v) => t + v, 0) } : { storeShareMinor: 0 }),
      });
    }
    return { applied, items, feeDisc };
  };

  // One of each kind (owner 2026-12-04): the best stackable items deal + the best stackable delivery deal; or a non-stackable deal alone.
  const bestOf = (target: PromotionTarget) => eligible.filter((e) => e.p.stackable && e.p.target === target).sort((a, b) => b.d - a.d || a.p.id.localeCompare(b.p.id))[0];
  const options = [build([bestOf('ITEMS'), bestOf('DELIVERY_FEE')].filter((x): x is { p: PromotionRule; d: number } => !!x))];
  if (ctx.existingStoreDiscountMinor === 0) for (const e of eligible.filter((x) => !x.p.stackable)) options.push(build([e]));
  const best = options.reduce((a, b) => (b.items + b.feeDisc > a.items + a.feeDisc ? b : a));

  let codeOutcome: PromotionDecision['code'] = null;
  if (code && codePromo) {
    if (best.applied.some((a) => a.promotionId === codePromo.id)) codeOutcome = { code, status: 'APPLIED' };
    else if (codeReason) codeOutcome = { code, status: 'REJECTED', reason: codeReason, ...(codeReason === 'PROMO_MIN_SUBTOTAL' ? { minSubtotalMinor: codePromo.minSubtotalMinor ?? undefined } : {}) };
    else codeOutcome = { code, status: 'REJECTED', reason: 'PROMO_NOT_COMBINABLE' };
  }
  const feeApplied = best.applied.filter((a) => a.target === 'DELIVERY_FEE');
  return {
    applied: best.applied,
    itemsDiscountMinor: best.items,
    deliveryFeeDiscountMinor: best.feeDisc,
    deliveryFeeBearer: feeApplied.length === 0 ? null : feeApplied.every((a) => a.feeBearer === 'DRIVER') ? 'DRIVER' : 'HATLY',
    code: codeOutcome,
  };
}

/** What the checkout shows for one deal (owner decision 2026-12-04: "deals for you", conditions, "spend X more"). */
export type DealStatus =
  | { status: 'APPLIED'; discountMinor: number }
  | { status: 'AVAILABLE'; discountMinor: number }
  | { status: 'NEEDS_MORE'; shortByMinor: number }
  | { status: 'LOCKED'; reason: PromotionRejection };

/** The state of each deal for this order: applied, available (a voucher not chosen), needs more spend, or locked (with the reason). */
export function dealStatuses(candidates: PromotionRule[], ctx: PromotionContext, decision: PromotionDecision): Map<string, DealStatus> {
  const applied = new Map(decision.applied.map((a) => [a.promotionId, a.discountMinor]));
  const out = new Map<string, DealStatus>();
  for (const p of candidates) {
    const took = applied.get(p.id);
    if (took != null) {
      out.set(p.id, { status: 'APPLIED', discountMinor: took });
      continue;
    }
    const r = evaluate(p, ctx);
    if ('discountMinor' in r) out.set(p.id, { status: 'AVAILABLE', discountMinor: r.discountMinor });
    else if (r.reason === 'PROMO_MIN_SUBTOTAL' && r.shortByMinor) out.set(p.id, { status: 'NEEDS_MORE', shortByMinor: r.shortByMinor });
    else out.set(p.id, { status: 'LOCKED', reason: r.reason });
  }
  return out;
}
