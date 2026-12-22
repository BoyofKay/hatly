import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { RequestContextService } from '../../common/request-context/request-context.service';
import { hideStaffNames } from '../admin-platform/staff/staff-name-policy';
import Redis from 'ioredis';
import { randomInt } from 'crypto';
import { DataSource, EntityManager } from 'typeorm';
import { REDIS_CLIENT } from '../../common/redis/redis.constants';
import { Deal, dealStatuses, decide, isNewAccountDeal, AppliedPromotion, OrderContextGroup, PromotionContext, PromotionDecision, PromotionRejection, PromotionRule } from './promotion-engine';
import { PromotionAlertsService } from './promotion-alerts.service';
import { FinancialEvent } from '../finance/entities/financial-event.entity';
import { FinancialEventDirection, FinancialEventType } from '../finance/financial-event-type.enum';

/** Wrong codes allowed per customer per hour before code entry is paused (guessing protection). */
export const PROMO_FAILED_ATTEMPTS_PER_HOUR = 10;
/**
 * Per network address: generous, because many phones share one address on mobile networks (carrier NAT). It stops scripted guessing
 * from one place without locking out a whole network over a few typos. Needs TRUST_PROXY behind the reverse proxy (else every client
 * shares the proxy's address).
 */
export const PROMO_FAILED_ATTEMPTS_PER_HOUR_PER_IP = 100;
/** Owner decision 2026-12-04: public codes have at least 6 characters (unique codes at least 10). Existing shorter codes keep working. */
export const MIN_PUBLIC_CODE_LENGTH = 6;
/** Fraud alert thresholds (owner decision 2026-12-04). */
/**
 * A QR shown on the Admin screen can be scanned for this many minutes. After that it no longer works and no longer counts against the
 * promotion's voucher limit, even if the screen never got to switch it off (browser closed, laptop asleep, network lost), so a photo of
 * it cannot be used later.
 */
export const SHOWN_QR_MINUTES = 15;
const SHARED_DEVICE_ALERT = 3;
const USE_THEN_CANCEL_ALERT = 3;
const BURN_ALERT_SHARE = 0.8;

const num = (v: unknown) => (v == null ? 0 : Number(v));
const rows = <T>(r: unknown): T[] => (Array.isArray(r) && Array.isArray(r[0]) ? (r[0] as T[]) : (r as T[]));

/** PD-027: the stores paying a share of a deal, as {vendor branch id: percent}, for a query over promotions aliased `alias`. */
const storeSharesSql = (alias: string) =>
  `(SELECT coalesce(jsonb_object_agg(ss.vendor_branch_id, ss.share_percent), '{}'::jsonb) FROM promotion_store_shares ss WHERE ss.promotion_id = ${alias}.id) AS store_shares`;

function toRule(r: any): PromotionRule {
  return {
    id: r.id, name: r.name, nameAr: r.name_ar ?? null, kind: r.kind, code: r.code ?? null, target: r.target, discountType: r.discount_type,
    discountValue: num(r.discount_value), maxDiscountMinor: r.max_discount_minor == null ? null : num(r.max_discount_minor),
    minSubtotalMinor: r.min_subtotal_minor == null ? null : num(r.min_subtotal_minor), scopeType: r.scope_type, scopeIds: r.scope_ids ?? [],
    appliesHatlyService: r.applies_hatly_service ?? r.scope_type === 'ALL', appliesWasallyService: r.applies_wasally_service ?? r.scope_type === 'ALL',
    startsAt: new Date(r.starts_at), endsAt: new Date(r.ends_at), isActive: r.is_active, perCustomerLimit: r.per_customer_limit ?? null,
    totalUsesLimit: r.total_uses_limit ?? null, budgetCapMinor: r.budget_cap_minor == null ? null : num(r.budget_cap_minor),
    newCustomersOnly: r.new_customers_only, stackable: r.stackable, feeBearer: r.fee_bearer, usesCount: num(r.uses_count),
    discountGivenMinor: num(r.discount_given_minor),
    maxDeliveredOrders: r.max_delivered_orders == null ? null : Number(r.max_delivered_orders),
    maxOrderSharePercent: r.max_order_share_percent == null ? null : Number(r.max_order_share_percent),
    autoIssue: r.auto_issue ?? null,
    benefit: r.benefit === 'CREDIT' ? 'CREDIT' : 'DISCOUNT',
    zoneIds: r.zone_ids ?? [],
    zoneKeys: r.zone_keys ?? [],
    storeShares: r.store_shares ?? {},
  };
}

export interface PromotionInput {
  name: string;
  nameAr?: string | null;
  kind: 'CODE' | 'AUTOMATIC' | 'VOUCHER';
  code?: string | null;
  target: 'ITEMS' | 'DELIVERY_FEE';
  discountType: 'PERCENTAGE' | 'FIXED' | 'FIXED_FEE';
  discountValue: number;
  maxDiscountMinor?: number | null;
  minSubtotalMinor?: number | null;
  scopeType: 'ALL' | 'SECTORS' | 'BRANCHES' | 'NONE';
  scopeIds?: string[];
  /** PD-047: also for Hatly requests / Wasaly requests. Omitted = as before (only with all stores). */
  appliesHatlyService?: boolean;
  appliesWasallyService?: boolean;
  startsAt: string;
  endsAt: string;
  perCustomerLimit?: number | null;
  totalUsesLimit?: number | null;
  budgetCapMinor?: number | null;
  newCustomersOnly?: boolean;
  stackable?: boolean;
  feeBearer?: 'HATLY' | 'DRIVER';
  /** "The customer's first N delivered orders" (owner decision 2026-12-04). */
  maxDeliveredOrders?: number | null;
  /** Welcome voucher (VOUCHER only): give one code to each new customer when Operations verify the sign-up. */
  autoIssue?: 'ON_VERIFICATION' | 'ALL_CUSTOMERS' | null;
  /** Each code is valid this many days from the day it is given (null = until the promotion ends). */
  voucherValidDays?: number | null;
  /** The discount is at most this % of the order's items. */
  maxOrderSharePercent?: number | null;
  /** VOUCHER only: how many vouchers may be given out in total (on-screen QR and welcome vouchers); null = no limit. */
  maxCodes?: number | null;
  /** PD-024: CREDIT = "Hatly credit" voucher (VOUCHER only; `discountValue` is the credit amount, `voucherValidDays` required). */
  benefit?: 'DISCOUNT' | 'CREDIT';
  /** PD-024: single neighborhoods / villages. */
  zoneIds?: string[];
  /** PD-024: whole delivery zones, as { serviceAreaId, zoneNameAr } (every village of the zone, also ones added later). */
  zones?: Array<{ serviceAreaId: string; zoneNameAr: string }>;
  /**
   * PD-027: stores that pay a share (%) of this deal's discount on their own items (items deals only). They are paid in full at pickup
   * and owe the share at their settlement. Omitted on an edit = unchanged; [] = none.
   */
  storeShares?: Array<{ vendorBranchId: string; sharePercent: number }>;
  /**
   * Owner 2026-12-22: "Announce to customers" (VOUCHER only). Each customer who gets it (every customer for an every-customer voucher)
   * receives this message once: a popup in the app with a "My vouchers" button, and a push (held between 22:00 and 08:00 Cairo).
   */
  announce?: boolean;
  announceTitleEn?: string | null;
  announceTitleAr?: string | null;
  announceBodyEn?: string | null;
  announceBodyAr?: string | null;
}

/**
 * Hatly promotions (owner decision 2026-11-27): loads candidates and the customer's history for the pure engine, records uses in the
 * same transaction as the order (rows locked, so limits and budgets hold under concurrent orders), reverses them when an order is
 * cancelled, slows down code guessing, and serves the admin screens.
 */
@Injectable()
export class PromotionsService {
  private readonly logger = new Logger(PromotionsService.name);

  constructor(
    private readonly ds: DataSource,
    @Optional() @Inject(REDIS_CLIENT) private readonly redis?: Redis,
    @Optional() private readonly requestContext?: RequestContextService,
    @Optional() private readonly alerts?: PromotionAlertsService,
  ) {}

  private device(): string | null {
    return this.requestContext?.get()?.deviceHash ?? null;
  }

  private failKeys(customerId: string): Array<{ key: string; limit: number }> {
    const ctx = this.requestContext?.get();
    return [
      { key: `promo-fail:${customerId}`, limit: PROMO_FAILED_ATTEMPTS_PER_HOUR },
      ...(ctx?.deviceHash ? [{ key: `promo-fail:dev:${ctx.deviceHash}`, limit: PROMO_FAILED_ATTEMPTS_PER_HOUR }] : []),
      ...(ctx?.clientIp ? [{ key: `promo-fail:ip:${ctx.clientIp}`, limit: PROMO_FAILED_ATTEMPTS_PER_HOUR_PER_IP }] : []),
    ];
  }

  /** Is this text a Hatly promotion code (any state)? Store coupons are handled by the offers module when it is not. */
  async isPromotionCode(manager: EntityManager, code: string): Promise<boolean> {
    const [r] = await manager.query(
      `SELECT 1 FROM promotions WHERE upper(code) = upper($1) UNION ALL SELECT 1 FROM promotion_codes WHERE upper(code) = upper($1) LIMIT 1`,
      [code.trim()],
    );
    return !!r;
  }

  /** Too many wrong codes in the last hour from this customer, this phone or this network address (new accounts do not reset it). */
  async tooManyFailedCodes(customerId: string): Promise<boolean> {
    if (!this.redis) return false;
    for (const { key, limit } of this.failKeys(customerId)) {
      const n = Number(await this.redis.get(key).catch(() => 0));
      if (n >= limit) return true;
    }
    return false;
  }

  async recordFailedCode(customerId: string): Promise<void> {
    if (!this.redis) return;
    const keys = this.failKeys(customerId);
    const m = this.redis.multi();
    for (const { key } of keys) m.incr(key).expire(key, 3600);
    const res = await m.exec().catch(() => null);
    // The moment a counter reaches its limit (once per hour per customer / phone / network): someone is trying codes.
    const hit = keys.find((k, i) => Number(res?.[i * 2]?.[1] ?? 0) === k.limit);
    if (hit) {
      const by = hit.key.startsWith('promo-fail:ip:') ? 'NETWORK' : hit.key.startsWith('promo-fail:dev:') ? 'PHONE' : 'CUSTOMER';
      await this.alerts?.raise(null, { kind: 'CODE_GUESSING', subjectKey: hit.key, customerId, details: { by, wrongCodesInHour: hit.limit } });
    }
  }

  /** The promotions of one order. In ORDER mode this customer's (and phone's) orders are serialized until the transaction ends. */
  async decideFor(
    manager: EntityManager,
    params: {
      customerId: string;
      groups: OrderContextGroup[];
      deliveryFeeMinor: number | null;
      existingStoreDiscountMinor: number;
      code: string | null;
      lock: boolean;
      /** PD-024: the delivery address's neighborhood (zone-scoped deals). */
      deliveryZone?: { id: string; key: string | null } | null;
      /** PD-051: re-deciding from an admin request — the phone the order was placed from (the admin request has none). */
      deviceHash?: string | null;
    },
  ): Promise<PromotionDecision> {
    const now = new Date();
    const deviceHash = params.deviceHash !== undefined ? params.deviceHash : this.device();
    // Placing an order: serialize this customer's (and this phone's) orders only. Campaigns are no longer locked for everyone; their
    // counters are updated with a "still room left" condition in redeem().
    if (params.lock) {
      await manager.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`promo-customer:${params.customerId}`]);
      if (deviceHash) await manager.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`promo-device:${deviceHash}`]);
    }
    await this.recordDevice(manager, params.customerId);
    const entered = params.code?.trim() || null;
    const list: any[] = await manager.query(
      `SELECT promotions.*, ${storeSharesSql('promotions')} FROM promotions
        WHERE (kind = 'AUTOMATIC' AND is_active AND starts_at <= $1 AND ends_at > $1) OR ($2::text IS NOT NULL AND kind = 'CODE' AND upper(code) = upper($2))
        ORDER BY id`,
      [now, entered],
    );
    // The entered text may be a unique voucher code (2026-12-04): its deal is used like a typed code, once, by the customer it belongs to.
    let voucherCodeId: string | null = null;
    let voucherReject: PromotionRejection | null = null;
    let enteredForEngine = entered;
    if (entered && !list.some((r) => r.kind === 'CODE' && String(r.code).toUpperCase() === entered.toUpperCase())) {
      const [v] = await manager.query(
        `SELECT c.id AS code_id, c.code AS voucher_code, c.assigned_customer_id, c.redeemed_order_id, c.disabled_at AS code_disabled_at, b.disabled_at AS batch_disabled_at, c.shown_at AS code_shown_at, p.*, ${storeSharesSql('p')},
              least(p.ends_at, coalesce(c.expires_at, p.ends_at)) AS ends_at,
              (c.shown_at IS NOT NULL AND c.shown_at <= now() - make_interval(mins => $2::int)) AS shown_timed_out
           FROM promotion_codes c JOIN promotions p ON p.id = c.promotion_id LEFT JOIN promotion_code_batches b ON b.id = c.batch_id
          WHERE upper(c.code) = upper($1)`,
        [entered, SHOWN_QR_MINUTES],
      );
      if (v) {
        // A spare welcome code is given by the system only; typed in by anyone it is simply not a valid code. A code of the same pool shown
        // on an Admin screen ("Show next code", PD-022 C) is the exception: it works like any shown voucher code.
        // PD-024: a Hatly credit voucher is not a code for checkout: added in My vouchers, its credit then pays orders by itself.
        if (v.benefit === 'CREDIT') voucherReject = 'PROMO_CREDIT_USE_MY_VOUCHERS';
        else if (!v.assigned_customer_id && v.auto_issue && !v.code_shown_at) voucherReject = 'PROMO_NOT_FOUND';
        else if (v.code_disabled_at || v.batch_disabled_at) voucherReject = 'PROMO_NOT_ACTIVE';
        // An Admin-screen QR nobody scanned in time: typing the code printed under it later does not work either.
        else if (!v.assigned_customer_id && v.shown_timed_out) voucherReject = 'PROMO_NOT_ACTIVE';
        else if (v.redeemed_order_id) voucherReject = 'PROMO_CODE_USED';
        else if (v.assigned_customer_id && v.assigned_customer_id !== params.customerId) voucherReject = 'PROMO_CODE_NOT_YOURS';
        // A shown code typed straight into checkout gets the same "one per customer and per phone" checks as scanning it into My vouchers.
        else {
          if (!v.assigned_customer_id) voucherReject = await this.takerRefusal(manager, v.id, v.code_id, params.customerId, v.auto_issue === 'ON_VERIFICATION');
          if (!voucherReject) {
            voucherCodeId = v.code_id;
            list.push({ ...v, kind: 'CODE', code: v.voucher_code });
          }
        }
      }
    }
    // The customer's own vouchers, shown as "available" deals at checkout.
    const mine: any[] = await manager.query(
      `SELECT c.id AS code_id, c.code AS voucher_code, p.*, ${storeSharesSql('p')}, least(p.ends_at, coalesce(c.expires_at, p.ends_at)) AS ends_at
         FROM promotion_codes c JOIN promotions p ON p.id = c.promotion_id
         LEFT JOIN promotion_code_batches b ON b.id = c.batch_id
        WHERE c.assigned_customer_id = $1 AND c.redeemed_order_id IS NULL AND c.disabled_at IS NULL AND b.disabled_at IS NULL AND p.benefit = 'DISCOUNT'
          AND p.is_active AND p.ends_at > $2 AND (c.expires_at IS NULL OR c.expires_at > $2) ORDER BY least(p.ends_at, coalesce(c.expires_at, p.ends_at))`,
      [params.customerId, now],
    );
    if (list.length === 0 && mine.length === 0 && !voucherReject) {
      return { applied: [], itemsDiscountMinor: 0, deliveryFeeDiscountMinor: 0, deliveryFeeBearer: null, code: null, deals: [] };
    }
    if (voucherReject) enteredForEngine = null;
    const rules = list.map(toRule);
    const [c] = await manager.query(
      `SELECT u.is_phone_verified, u.promo_verified_at, u.promo_device_check_waived, u.created_at,
              (SELECT count(*) FROM orders o WHERE o.customer_id = u.id AND o.status::text IN ('DELIVERED', 'COLLECTED') AND o.deleted_at IS NULL)::int AS delivered
         FROM users u WHERE u.id = $1`,
      [params.customerId],
    );
    const uses: Array<{ promotion_id: string; n: number; open: number }> = await manager.query(
      `SELECT r.promotion_id, count(*)::int AS n,
              count(*) FILTER (WHERE o.status::text NOT IN ('DELIVERED', 'COLLECTED', 'CANCELLED'))::int AS open
         FROM promotion_redemptions r JOIN orders o ON o.id = r.order_id
        WHERE r.customer_id = $1 AND r.reversed_at IS NULL AND r.promotion_id = ANY($2) GROUP BY r.promotion_id`,
      [params.customerId, [...list, ...mine].map((r) => r.id)],
    );
    const gated = [...rules, ...mine.map(toRule)].filter(isNewAccountDeal).map((r) => r.id);
    const elsewhere: Array<{ promotion_id: string }> =
      deviceHash && gated.length > 0
        ? await manager.query(
            `SELECT DISTINCT promotion_id FROM promotion_redemptions WHERE device_hash = $1 AND customer_id <> $2 AND reversed_at IS NULL AND promotion_id = ANY($3)`,
            [deviceHash, params.customerId, gated],
          )
        : [];
    const ctx: PromotionContext = {
        now,
        groups: params.groups,
        deliveryFeeMinor: params.deliveryFeeMinor,
        existingStoreDiscountMinor: params.existingStoreDiscountMinor,
        joinedAt: c?.created_at ? new Date(c.created_at) : null,
        customerUses: Object.fromEntries(uses.map((u) => [u.promotion_id, Number(u.n)])),
        deliveredOrders: Number(c?.delivered ?? 0),
        openUses: Object.fromEntries(uses.map((u) => [u.promotion_id, Number(u.open)])),
        promoVerified: !!c && (c.is_phone_verified === true || c.promo_verified_at != null),
        hasDevice: !!deviceHash,
        deviceCheckWaived: c?.promo_device_check_waived === true,
        deviceUsedElsewhere: Object.fromEntries(elsewhere.map((e) => [e.promotion_id, true])),
        deliveryZone: params.deliveryZone ?? null,
    };
    const decision: PromotionDecision = decide(rules, ctx, enteredForEngine);
    if (voucherReject && entered) decision.code = { code: entered.toUpperCase(), status: 'REJECTED', reason: voucherReject };
    decision.voucherCodeId = voucherCodeId && decision.code?.status === 'APPLIED' ? voucherCodeId : null;
    decision.deals = this.deals(rules, mine, ctx, decision);
    return decision;
  }

  /**
   * "Deals for you" (2026-12-04): every running campaign and the customer's own vouchers with their state. Locked deals are shown only
   * when the customer can do something about it (verify, update the app, add items); the rest (not for them) stay hidden.
   */
  private deals(rules: PromotionRule[], mine: any[], ctx: PromotionContext, decision: PromotionDecision): Deal[] {
    const voucherRules = mine.map((m) => ({ rule: { ...toRule(m), kind: 'CODE' as const, code: m.voucher_code }, code: m.voucher_code as string }));
    const all = [...rules, ...voucherRules.map((v) => v.rule)];
    const statuses = dealStatuses(all, ctx, decision);
    const actionable: PromotionRejection[] = ['PROMO_VERIFICATION_REQUIRED', 'PROMO_APP_UPDATE_REQUIRED', 'PROMO_PRICE_PENDING', 'PROMO_NOT_COMBINABLE'];
    const out: Deal[] = [];
    const seen = new Set<string>();
    for (const r of all) {
      const isVoucher = voucherRules.some((v) => v.rule === r);
      const key = `${r.id}:${r.code ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      let st = statuses.get(r.id)!;
      // A voucher is "available" only if using it would really apply (one deal of each kind, the best wins, non-stackable deals not
      // with store offers) — never a "Use" button that ends in "cannot be combined".
      if (isVoucher && st.status === 'AVAILABLE' && decision.code?.code?.toUpperCase() !== r.code?.toUpperCase()) {
        const trial = decide([...rules.filter((x) => x.kind === 'AUTOMATIC'), r], ctx, r.code);
        if (trial.code?.status !== 'APPLIED') st = { status: 'LOCKED', reason: 'PROMO_NOT_COMBINABLE' };
      }
      if (st.status === 'LOCKED' && !isVoucher && !actionable.includes(st.reason)) continue;
      // a voucher deal is "applied" only through its own code
      const appliedHere = st.status === 'APPLIED' && (!isVoucher || decision.code?.code?.toUpperCase() === r.code?.toUpperCase());
      out.push({
        promotionId: r.id, name: r.name, nameAr: r.nameAr, kind: isVoucher ? 'VOUCHER' : r.kind === 'AUTOMATIC' ? 'AUTOMATIC' : 'CODE', code: r.kind === 'AUTOMATIC' ? null : r.code,
        target: r.target, discountType: r.discountType, discountValue: r.discountValue, maxDiscountMinor: r.maxDiscountMinor, minSubtotalMinor: r.minSubtotalMinor,
        maxDeliveredOrders: r.maxDeliveredOrders, maxOrderSharePercent: r.maxOrderSharePercent ?? null, newCustomersOnly: r.newCustomersOnly, endsAt: r.endsAt.toISOString(),
        status: st.status === 'APPLIED' && !appliedHere ? 'AVAILABLE' : st.status,
        ...('discountMinor' in st ? { discountMinor: st.discountMinor } : {}),
        ...('shortByMinor' in st ? { shortByMinor: st.shortByMinor } : {}),
        ...('reason' in st ? { reason: st.reason } : {}),
      });
    }
    const order = { APPLIED: 0, AVAILABLE: 1, NEEDS_MORE: 2, LOCKED: 3 } as const;
    return out.sort((a, b) => order[a.status] - order[b.status] || (a.shortByMinor ?? 0) - (b.shortByMinor ?? 0));
  }

  /** Records the uses of an order (inside the order's transaction; rows were locked by decideFor). */
  async redeem(manager: EntityManager, orderId: string, customerId: string, decision: PromotionDecision, deviceHashOverride?: string | null): Promise<void> {
    const deviceHash = deviceHashOverride !== undefined ? deviceHashOverride : this.device();
    let voucherPromotionId: string | null = null;
    if (decision.voucherCodeId) {
      // A unique code is used once, by the customer it belongs to (it becomes theirs if it was not claimed yet).
      const used = rows<{ promotion_id: string }>(
        await manager.query(
          `UPDATE promotion_codes SET redeemed_order_id = $2, redeemed_at = now(), assigned_customer_id = coalesce(assigned_customer_id, $3), assigned_at = coalesce(assigned_at, now())
            WHERE id = $1 AND redeemed_order_id IS NULL AND disabled_at IS NULL AND (assigned_customer_id IS NULL OR assigned_customer_id = $3)
              AND (expires_at IS NULL OR expires_at > now())
            RETURNING promotion_id`,
          [decision.voucherCodeId, orderId, customerId],
        ),
      );
      if (used.length === 0) throw new ConflictException({ message: 'This voucher was just used. Review your order and try again.', details: { code: 'PROMO_CODE_USED' } });
      voucherPromotionId = used[0].promotion_id;
    }
    for (const a of decision.applied) {
      // Counted only while there is still room: a campaign that ran out between the quote and the order refuses the order (no overspend).
      const took = rows<{ id: string }>(
        await manager.query(
          `UPDATE promotions SET uses_count = uses_count + 1, discount_given_minor = discount_given_minor + $2, updated_at = now()
            WHERE id = $1 AND is_active
              AND (total_uses_limit IS NULL OR uses_count < total_uses_limit)
              AND (budget_cap_minor IS NULL OR discount_given_minor + $2 <= budget_cap_minor)
            RETURNING id, name, uses_count, total_uses_limit, discount_given_minor, budget_cap_minor`,
          [a.promotionId, a.discountMinor],
        ),
      );
      if (took[0]) await this.checkBurn(manager, took[0] as any, a.discountMinor);
      if (took.length === 0) {
        throw new ConflictException({ message: `The offer "${a.name}" just ran out. Review your order and try again.`, details: { code: 'PROMO_JUST_RAN_OUT', promotionId: a.promotionId } });
      }
      await manager.query(
        `INSERT INTO promotion_redemptions (promotion_id, order_id, customer_id, target, discount_minor, fee_bearer, device_hash, promotion_code_id, store_share_minor) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [a.promotionId, orderId, customerId, a.target, a.discountMinor, a.feeBearer, deviceHash, a.promotionId === voucherPromotionId ? decision.voucherCodeId : null, a.storeShareMinor ?? 0],
      );
    }
  }

  /**
   * PD-051 (owner 2026-12-17): the delivery address of a placed order was corrected, so its delivery fee changed. Only the order's
   * DELIVERY-FEE deal is decided again, with the new fee and neighborhood (same rules as checkout: limits, zones, the same code or
   * voucher, the customer's other uses): its current use is given back, then the deal that applies now (if any) is used. Items deals are
   * left as they are. Inside the caller's transaction, with the order locked.
   */
  async redecideDeliveryDeal(
    manager: EntityManager,
    params: {
      orderId: string;
      customerId: string;
      groups: OrderContextGroup[];
      deliveryFeeMinor: number;
      existingStoreDiscountMinor: number;
      deliveryZone: { id: string; key: string | null } | null;
    },
  ): Promise<{ discountMinor: number; bearer: 'HATLY' | 'DRIVER' | null; applied: AppliedPromotion[] }> {
    const current = rows<{ id: string; promotion_id: string; discount_minor: string; promotion_code_id: string | null; device_hash: string | null }>(
      await manager.query(
        `SELECT id, promotion_id, discount_minor, promotion_code_id, device_hash FROM promotion_redemptions WHERE order_id = $1 AND reversed_at IS NULL AND target = 'DELIVERY_FEE' FOR UPDATE`,
        [params.orderId],
      ),
    );
    // The code the customer used for the fee deal: their voucher's code, or the deal's own code (an automatic deal has none).
    let code: string | null = null;
    for (const r of current) {
      if (r.promotion_code_id) {
        const [c] = await manager.query(`SELECT code FROM promotion_codes WHERE id = $1`, [r.promotion_code_id]);
        code = c?.code ?? code;
      } else {
        const [p] = await manager.query(`SELECT code, kind FROM promotions WHERE id = $1`, [r.promotion_id]);
        if (p?.kind === 'CODE' && p.code) code = p.code;
      }
    }
    if (current.length > 0) {
      await manager.query(`UPDATE promotion_codes SET redeemed_order_id = NULL, redeemed_at = NULL WHERE id = ANY($1)`, [current.map((r) => r.promotion_code_id).filter(Boolean)]);
      await manager.query(`UPDATE promotion_redemptions SET reversed_at = now() WHERE id = ANY($1)`, [current.map((r) => r.id)]);
      for (const r of current) {
        await manager.query(
          `UPDATE promotions SET uses_count = greatest(0, uses_count - 1), discount_given_minor = greatest(0, discount_given_minor - $2), updated_at = now() WHERE id = $1`,
          [r.promotion_id, num(r.discount_minor)],
        );
      }
    }
    // The phone the order was placed from (its deal uses keep it), so "new customers" / one-per-phone deals are judged as at checkout.
    const [placed] = await manager.query(
      `SELECT device_hash FROM promotion_redemptions WHERE order_id = $1 AND device_hash IS NOT NULL ORDER BY created_at LIMIT 1`,
      [params.orderId],
    );
    const deviceHash: string | null = current.find((r) => r.device_hash)?.device_hash ?? placed?.device_hash ?? null;
    const decision = await this.decideFor(manager, {
      customerId: params.customerId,
      groups: params.groups,
      deliveryFeeMinor: params.deliveryFeeMinor,
      existingStoreDiscountMinor: params.existingStoreDiscountMinor,
      code,
      lock: true,
      deliveryZone: params.deliveryZone,
      deviceHash,
    });
    // The order's Hatly items deals stay: a delivery deal is added only as checkout would combine them (one of each kind, both
    // combinable; a non-combinable deal is used alone).
    const keptItems = rows<{ stackable: boolean }>(
      await manager.query(
        `SELECT p.stackable FROM promotion_redemptions r JOIN promotions p ON p.id = r.promotion_id WHERE r.order_id = $1 AND r.reversed_at IS NULL AND r.target = 'ITEMS'`,
        [params.orderId],
      ),
    );
    let applied = decision.applied.filter((a) => a.target === 'DELIVERY_FEE');
    if (keptItems.length > 0) applied = keptItems.every((k) => k.stackable) ? applied.filter((a) => a.stackable) : [];
    if (applied.length > 0) {
      let voucherCodeId: string | null = null;
      if (decision.voucherCodeId) {
        const [v] = await manager.query(`SELECT promotion_id FROM promotion_codes WHERE id = $1`, [decision.voucherCodeId]);
        if (v && applied.some((a) => a.promotionId === v.promotion_id)) voucherCodeId = decision.voucherCodeId;
      }
      await this.redeem(manager, params.orderId, params.customerId, { ...decision, applied, voucherCodeId }, deviceHash);
    }
    const discountMinor = Math.min(params.deliveryFeeMinor, applied.reduce((t, a) => t + a.discountMinor, 0));
    return { discountMinor, bearer: applied.length > 0 ? decision.deliveryFeeBearer : null, applied };
  }

  /** Cancellation gives the uses back (once): the customer may use the code again, and limits / budget are restored. */
  async reverseForOrder(manager: EntityManager, orderId: string): Promise<void> {
    // a voucher used on a cancelled order goes back to its owner
    await manager.query(`UPDATE promotion_codes SET redeemed_order_id = NULL, redeemed_at = NULL WHERE redeemed_order_id = $1`, [orderId]);
    const reversed = rows<{ id: string; promotion_id: string; discount_minor: string; customer_id: string; target: string; store_share_minor: string }>(
      await manager.query(
        `UPDATE promotion_redemptions SET reversed_at = now() WHERE order_id = $1 AND reversed_at IS NULL RETURNING id, promotion_id, discount_minor, customer_id, target, store_share_minor`,
        [orderId],
      ),
    );
    if (reversed[0]) {
      // Orders placed with a deal and then cancelled, again and again: a customer may be "parking" deals or testing limits.
      const [r] = await manager.query(
        `SELECT count(DISTINCT order_id)::int AS n FROM promotion_redemptions WHERE customer_id = $1 AND reversed_at > now() - interval '30 days'`,
        [reversed[0].customer_id],
      );
      if (Number(r?.n ?? 0) >= USE_THEN_CANCEL_ALERT) {
        await this.alerts?.raise(manager, {
          kind: 'USE_THEN_CANCEL', subjectKey: `customer:${reversed[0].customer_id}`, customerId: reversed[0].customer_id,
          details: { cancelledWithDealIn30Days: Number(r.n) },
        });
      }
    }
    for (const r of reversed) {
      await manager.query(
        `UPDATE promotions SET uses_count = greatest(0, uses_count - 1), discount_given_minor = greatest(0, discount_given_minor - $2), updated_at = now() WHERE id = $1`,
        [r.promotion_id, num(r.discount_minor)],
      );
    }
    await this.recordItemsDiscountRestorations(manager, orderId, reversed);
  }

  /**
   * PD-027: an items deal's discount was part of the order's "Hatly-funded discount" (HATLY_FUNDED_OFFER_DISCOUNT_RECORDED, Hatly's part
   * only). When the order is cancelled, Hatly's part of each reversed items deal is given back with a compensating RESTORED event, once
   * per redemption — exactly as store offers already do. Delivery-fee deals were never in that ledger. No original event: nothing to give
   * back.
   */
  private async recordItemsDiscountRestorations(
    manager: EntityManager,
    orderId: string,
    reversed: Array<{ id: string; target: string; discount_minor: string; store_share_minor: string }>,
  ): Promise<void> {
    const items = reversed.filter((r) => r.target === 'ITEMS' && num(r.discount_minor) - num(r.store_share_minor) > 0);
    if (items.length === 0) return;
    const repo = manager.getRepository(FinancialEvent);
    const original = await repo.findOne({ where: { idempotencyKey: `hatly-funded-offer-discount:${orderId}` } });
    if (!original) return;
    for (const r of items) {
      const key = `hatly-funded-promotion-discount-restored:${r.id}`;
      if (await repo.findOne({ where: { idempotencyKey: key } })) continue;
      await repo.save(
        repo.create({
          type: FinancialEventType.HATLY_FUNDED_OFFER_DISCOUNT_RESTORED,
          direction: FinancialEventDirection.INFORMATIONAL,
          idempotencyKey: key,
          amountMinor: num(r.discount_minor) - num(r.store_share_minor),
          orderId,
          relatedEventId: original.id,
          reason: 'Hatly deal discount restored: the order was cancelled (compensates HATLY_FUNDED_OFFER_DISCOUNT_RECORDED; the original is unchanged).',
        }),
      );
    }
  }

  /**
   * Remembers the phone (hashed app device id) this customer uses — on the app's session check and at checkout — so welcome deals and
   * vouchers go to one account per phone. last_seen_at is refreshed at most hourly (the session check runs often). A phone seen with a
   * third account raises an alert.
   */
  async recordDevice(manager: EntityManager | null, customerId: string): Promise<void> {
    const deviceHash = this.device();
    if (!deviceHash) return;
    const m = manager ?? this.ds.manager;
    const [seen] = rows<{ inserted: boolean }>(
      await m.query(
        `INSERT INTO customer_devices (user_id, device_hash) VALUES ($1, $2)
         ON CONFLICT (user_id, device_hash) DO UPDATE SET last_seen_at = now() WHERE customer_devices.last_seen_at < now() - interval '1 hour'
         RETURNING (xmax = 0) AS inserted`,
        [customerId, deviceHash],
      ),
    );
    if (seen?.inserted) await this.checkSharedDevice(m, customerId, deviceHash);
  }

  /** A phone used by several accounts (one phone, several SIMs / sign-ups): Operations should look before verifying them. */
  private async checkSharedDevice(manager: EntityManager, customerId: string, deviceHash: string) {
    const [r] = await manager.query(`SELECT count(*)::int AS n FROM customer_devices WHERE device_hash = $1`, [deviceHash]);
    const n = Number(r?.n ?? 0);
    if (n >= SHARED_DEVICE_ALERT) {
      await this.alerts?.raise(manager, { kind: 'SHARED_DEVICE', subjectKey: `device:${deviceHash.slice(0, 16)}`, customerId, details: { accountsOnThisPhone: n } });
    }
  }

  /** A campaign crossing 80% of its budget or of its uses (once per crossing). */
  private async checkBurn(
    manager: EntityManager,
    p: { id: string; name: string; uses_count: string | number; total_uses_limit: number | null; discount_given_minor: string | number; budget_cap_minor: string | number | null },
    discountMinor: number,
  ) {
    const crossed = (before: number, after: number, cap: number | null) => cap != null && cap > 0 && before < cap * BURN_ALERT_SHARE && after >= cap * BURN_ALERT_SHARE;
    const given = num(p.discount_given_minor);
    const uses = num(p.uses_count);
    const cap = p.budget_cap_minor == null ? null : num(p.budget_cap_minor);
    const limit = p.total_uses_limit == null ? null : Number(p.total_uses_limit);
    if (crossed(given - discountMinor, given, cap) || crossed(uses - 1, uses, limit)) {
      await this.alerts?.raise(manager, {
        kind: 'BUDGET_BURN', subjectKey: `promotion:${p.id}`, promotionId: p.id,
        details: { name: p.name, discountGivenMinor: given, budgetCapMinor: cap, usesCount: uses, totalUsesLimit: limit },
      });
    }
  }

  // ---- welcome vouchers (owner decisions 2026-12-04: "the first N new users") ---------------------------------------------------

  /**
   * Gives a verified NEW customer (no delivered order yet) one code of each running welcome-voucher promotion: a spare pre-made code if
   * there is one, otherwise a new code while the promotion's voucher limit (`max_codes`, "the first N sign-ups") is not reached. One per phone: a code already given to another
   * account seen on the same phone is not given again (unless Operations allowed this phone). Runs in the caller's transaction; the
   * spare codes are taken with SKIP LOCKED, so two verifications at once never get the same code. Returns the codes given.
   */
  async issueWelcomeVouchers(manager: EntityManager, customerId: string): Promise<string[]> {
    const promos: Array<{ id: string; voucher_valid_days: number | null; max_codes: number | null }> = await manager.query(
      `SELECT p.id, p.voucher_valid_days, p.max_codes FROM promotions p
        WHERE p.auto_issue = 'ON_VERIFICATION' AND p.is_active AND p.starts_at <= now() AND p.ends_at > now()
          AND (NOT p.new_customers_only OR (SELECT u.created_at FROM users u WHERE u.id = $1) >= p.starts_at)
        ORDER BY p.created_at`,
      [customerId],
    );
    if (promos.length === 0) return [];
    await manager.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`promo-customer:${customerId}`]);
    const [u] = await manager.query(
      `SELECT u.promo_device_check_waived,
              (SELECT count(*) FROM orders o WHERE o.customer_id = u.id AND o.status::text IN ('DELIVERED', 'COLLECTED') AND o.deleted_at IS NULL)::int AS delivered
         FROM users u WHERE u.id = $1 AND u.role = 'CUSTOMER'`,
      [customerId],
    );
    if (!u || Number(u.delivered) > 0) return [];
    const devices: string[] = (
      await manager.query(`SELECT device_hash FROM customer_devices WHERE user_id = $1 ORDER BY last_seen_at DESC`, [customerId])
    ).map((d: any) => d.device_hash);
    // Two accounts of one phone verified at the same moment: one at a time (same per-phone keys as placing an order; sorted, no deadlock).
    for (const d of [...devices].sort()) await manager.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`promo-device:${d}`]);
    const given: string[] = [];
    for (const p of promos) {
      const [has] = await manager.query(`SELECT 1 FROM promotion_codes WHERE promotion_id = $1 AND assigned_customer_id = $2 LIMIT 1`, [p.id, customerId]);
      if (has) continue;
      if (!u.promo_device_check_waived && devices.length > 0) {
        // Another account already holds one and shares a phone with this customer (the phone it was given on, or any phone it used).
        const [other] = await manager.query(
          `SELECT 1 FROM promotion_codes pc
            WHERE pc.promotion_id = $1 AND pc.assigned_customer_id IS NOT NULL AND pc.assigned_customer_id <> $3
              AND (pc.issued_device_hash = ANY($2)
                   OR EXISTS (SELECT 1 FROM customer_devices d WHERE d.user_id = pc.assigned_customer_id AND d.device_hash = ANY($2)))
            LIMIT 1`,
          [p.id, devices, customerId],
        );
        if (other) continue;
      }
      const [code] = rows<{ code: string }>(
        await manager.query(
          `UPDATE promotion_codes SET assigned_customer_id = $2, assigned_at = now(), issued_device_hash = $4,
                  expires_at = CASE WHEN $3::int IS NULL THEN NULL ELSE now() + make_interval(days => $3::int) END
            WHERE id = (SELECT c.id FROM promotion_codes c LEFT JOIN promotion_code_batches b ON b.id = c.batch_id
                         WHERE c.promotion_id = $1 AND c.assigned_customer_id IS NULL AND c.shown_at IS NULL AND c.disabled_at IS NULL AND b.disabled_at IS NULL
                         ORDER BY c.created_at LIMIT 1 FOR UPDATE OF c SKIP LOCKED)
            RETURNING code`,
          [p.id, customerId, p.voucher_valid_days ?? null, devices[0] ?? null],
        ),
      );
      if (code) { given.push(code.code); continue; }
      // No spare pre-made code: make one if the promotion's voucher limit allows (the limit is "the first N verified sign-ups").
      // (Older welcome vouchers without a limit keep using only their pre-made codes.)
      if (p.max_codes == null) continue;
      const made = await this.makeCode(manager, p.id, { customerId, deviceHash: devices[0] ?? null, validDays: p.voucher_valid_days ?? null });
      if (made) given.push(made.code);
    }
    return given;
  }

  /**
   * Owner 2026-12-21: one delivered (or collected) order verifies the customer for deals and vouchers — marked "from order history"
   * (HISTORY), in the order's own transaction, unless the switch PROMO_VERIFY_BY_DELIVERED_ORDER is off. An SMS or team verification
   * already there is kept.
   */
  async verifyByDeliveredOrder(manager: EntityManager, customerId: string): Promise<boolean> {
    const [cfg] = await manager.query(`SELECT value FROM business_config WHERE key = 'PROMO_VERIFY_BY_DELIVERED_ORDER'`);
    if (cfg && cfg.value === false) return false;
    const r = await manager.query(
      `UPDATE users SET promo_verified_at = now(), promo_verification_method = 'HISTORY', updated_at = now()
        WHERE id = $1 AND role = 'CUSTOMER' AND promo_verified_at IS NULL AND NOT is_phone_verified RETURNING id`,
      [customerId],
    );
    return rows<{ id: string }>(r).length > 0;
  }

  /**
   * Owner 2026-12-21: a voucher "for every customer, current and new" (auto_issue = ALL_CUSTOMERS) lands in My vouchers by itself the
   * next time the customer opens the app (My vouchers, deals, checkout), while the pool lasts. One per customer and one per phone: the
   * phone must be known (sent by the app), and a code already held by another account seen on the same phone is not given again
   * (unless Operations allowed this phone). Its expiry is the valid days from today, never past the deal's end. Using it still needs a
   * verified phone. Returns the codes given; never throws (the screen it runs for must still load).
   */
  async issueAllCustomerVouchers(customerId: string): Promise<string[]> {
    try {
      const [any] = await this.ds.query(
        `SELECT 1 FROM promotions p WHERE p.auto_issue = 'ALL_CUSTOMERS' AND p.is_active AND p.starts_at <= now() AND p.ends_at > now()
            AND NOT EXISTS (SELECT 1 FROM promotion_codes c WHERE c.promotion_id = p.id AND c.assigned_customer_id = $1)
            -- the pool is used up: nothing to give, skip the locks (every screen open runs this)
            AND (p.max_codes IS NULL OR (SELECT count(*) FROM promotion_codes c WHERE c.promotion_id = p.id AND c.assigned_customer_id IS NOT NULL) < p.max_codes)
            -- the phone was told already and another account on it holds one: skip as well
            AND NOT EXISTS (SELECT 1 FROM customer_devices d JOIN promotion_codes c ON c.promotion_id = p.id AND c.assigned_customer_id <> $1
                             AND (c.issued_device_hash = d.device_hash) WHERE d.user_id = $1)
          LIMIT 1`,
        [customerId],
      );
      if (!any) return [];
      return await this.ds.transaction((m) => this.issueAllCustomerVouchersIn(m, customerId));
    } catch (error) {
      this.logger.warn(`Every-customer voucher not given: ${(error as Error).message}`);
      return [];
    }
  }

  /**
   * Owner 2026-12-22 (PD-053 follow-up): an every-customer voucher is given at once, when it goes live, to every active customer, so they
   * can be told by push and popup without opening the app first. Same rules as on opening the app: one per customer, one per phone
   * where the phone is known (a phone the app cannot identify does not hold anyone back), while the pool lasts, expiry from today.
   * Run by the marketing worker in batches; returns how many customers got one.
   */
  async issueAllCustomerVouchersToKnownPhones(limit = 100): Promise<number> {
    const due: Array<{ id: string }> = await this.ds.query(
      `SELECT u.id FROM users u
        WHERE u.role = 'CUSTOMER' AND NOT u.is_system_account AND u.is_active AND u.deleted_at IS NULL
          AND EXISTS (
            SELECT 1 FROM promotions p
             WHERE p.auto_issue = 'ALL_CUSTOMERS' AND p.is_active AND p.starts_at <= now() AND p.ends_at > now()
               AND (NOT p.new_customers_only OR u.created_at >= p.starts_at)
               AND NOT EXISTS (SELECT 1 FROM promotion_codes c WHERE c.promotion_id = p.id AND c.assigned_customer_id = u.id)
               AND (p.max_codes IS NULL OR (SELECT count(*) FROM promotion_codes c WHERE c.promotion_id = p.id AND c.assigned_customer_id IS NOT NULL) < p.max_codes)
               -- one per phone: another account seen on one of this customer's phones already holds one
               AND (u.promo_device_check_waived OR NOT EXISTS (
                     SELECT 1 FROM customer_devices d
                       JOIN promotion_codes c ON c.promotion_id = p.id AND c.assigned_customer_id IS NOT NULL AND c.assigned_customer_id <> u.id
                      WHERE d.user_id = u.id
                        AND (c.issued_device_hash = d.device_hash
                             OR EXISTS (SELECT 1 FROM customer_devices d2 WHERE d2.user_id = c.assigned_customer_id AND d2.device_hash = d.device_hash)))))
        ORDER BY u.created_at
        LIMIT $1`,
      [limit],
    );
    let given = 0;
    for (const u of due) if ((await this.issueAllCustomerVouchers(u.id)).length > 0) given++;
    return given;
  }

  private async issueAllCustomerVouchersIn(manager: EntityManager, customerId: string): Promise<string[]> {
    await this.recordDevice(manager, customerId);
    const [u] = await manager.query(
      `SELECT u.promo_device_check_waived, u.created_at FROM users u WHERE u.id = $1 AND u.role = 'CUSTOMER' AND NOT u.is_system_account AND u.deleted_at IS NULL`,
      [customerId],
    );
    if (!u) return [];
    const promos: Array<{ id: string; voucher_valid_days: number | null; ends_at: Date }> = await manager.query(
      `SELECT p.id, p.voucher_valid_days, p.ends_at FROM promotions p
        WHERE p.auto_issue = 'ALL_CUSTOMERS' AND p.is_active AND p.starts_at <= now() AND p.ends_at > now()
          AND (NOT p.new_customers_only OR $1::timestamptz >= p.starts_at)
        ORDER BY p.created_at`,
      [u.created_at],
    );
    if (promos.length === 0) return [];
    const devices: string[] = (await manager.query(`SELECT device_hash FROM customer_devices WHERE user_id = $1 ORDER BY last_seen_at DESC`, [customerId])).map(
      (d: any) => d.device_hash,
    );
    // Owner 2026-12-22: a phone the app cannot identify (iPhones before 1.24.1, older Android apps) still gets it, one per account;
    // one per phone applies wherever the phone is known.
    await manager.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`promo-customer:${customerId}`]);
    for (const d of [...devices].sort()) await manager.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`promo-device:${d}`]);
    const given: string[] = [];
    for (const p of promos) {
      const [has] = await manager.query(`SELECT 1 FROM promotion_codes WHERE promotion_id = $1 AND assigned_customer_id = $2 LIMIT 1`, [p.id, customerId]);
      if (has) continue;
      if (!u.promo_device_check_waived && devices.length > 0) {
        const [other] = await manager.query(
          `SELECT 1 FROM promotion_codes pc
            WHERE pc.promotion_id = $1 AND pc.assigned_customer_id IS NOT NULL AND pc.assigned_customer_id <> $3
              AND (pc.issued_device_hash = ANY($2)
                   OR EXISTS (SELECT 1 FROM customer_devices d WHERE d.user_id = pc.assigned_customer_id AND d.device_hash = ANY($2)))
            LIMIT 1`,
          [p.id, devices, customerId],
        );
        if (other) continue;
      }
      const made = await this.makeCode(manager, p.id, { customerId, deviceHash: devices[0] ?? null, validDays: null });
      if (!made) continue; // the pool is used up
      await manager.query(
        `UPDATE promotion_codes SET expires_at = least(CASE WHEN $2::int IS NULL THEN $3::timestamptz ELSE now() + make_interval(days => $2::int) END, $3::timestamptz)
          WHERE id = $1`,
        [made.id, p.voucher_valid_days ?? null, p.ends_at],
      );
      // PD-053: an announced voucher's message is written with it, so the popup can show on this very visit (the push follows from the
      // marketing worker, outside the quiet hours).
      await manager.query(
        `INSERT INTO customer_inbox_messages (customer_user_id, promotion_id, title_en, title_ar, body_en, body_ar, deep_link)
         SELECT $1, p.id, p.announce_title_en, p.announce_title_ar, p.announce_body_en, p.announce_body_ar, 'vouchers' FROM promotions p
          WHERE p.id = $2 AND p.announce AND p.announce_title_en IS NOT NULL AND p.announce_title_ar IS NOT NULL
            AND p.announce_body_en IS NOT NULL AND p.announce_body_ar IS NOT NULL
         ON CONFLICT DO NOTHING`,
        [customerId, p.id],
      );
      given.push(made.code);
    }
    return given;
  }

  /**
   * Makes one new code for a voucher promotion if its limit (`max_codes`) allows — under a per-promotion lock, so two staff screens or
   * two verifications at once never go over it. Codes count against the limit while they can still be used or were given to a customer
   * (a skipped on-screen code is disabled and frees its place). Returns null when the limit is reached.
   */
  private async makeCode(
    m: EntityManager,
    promotionId: string,
    o: { customerId?: string | null; deviceHash?: string | null; validDays?: number | null; shownBy?: string | null },
  ): Promise<{ id: string; code: string; made: number; maxCodes: number | null } | null> {
    await m.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`promo-codes:${promotionId}`]);
    const [p] = await m.query(
      `SELECT p.max_codes,
              (SELECT count(*) FROM promotion_codes c LEFT JOIN promotion_code_batches b ON b.id = c.batch_id
                WHERE c.promotion_id = p.id AND (c.assigned_customer_id IS NOT NULL OR (c.disabled_at IS NULL AND b.disabled_at IS NULL
                       AND (c.shown_at IS NULL OR c.shown_at > now() - make_interval(mins => $2::int)))))::int AS made
         FROM promotions p WHERE p.id = $1`,
      [promotionId, SHOWN_QR_MINUTES],
    );
    if (!p) return null;
    const maxCodes = p.max_codes == null ? null : Number(p.max_codes);
    if (maxCodes != null && Number(p.made) >= maxCodes) return null;
    for (let attempt = 0; attempt < 5; attempt++) {
      const [c] = rows<{ id: string; code: string }>(
        await m.query(
          `INSERT INTO promotion_codes (promotion_id, code, assigned_customer_id, assigned_at, issued_device_hash, expires_at, shown_at, shown_by_user_id)
           VALUES ($1, $2, $3::uuid, CASE WHEN $3::uuid IS NULL THEN NULL ELSE now() END, $4,
                   CASE WHEN $5::int IS NULL OR $3::uuid IS NULL THEN NULL ELSE now() + make_interval(days => $5::int) END,
                   CASE WHEN $6::uuid IS NULL THEN NULL ELSE now() END, $6::uuid)
           ON CONFLICT DO NOTHING RETURNING id, code`,
          [promotionId, voucherCode('HTL'), o.customerId ?? null, o.deviceHash ?? null, o.validDays ?? null, o.shownBy ?? null],
        ),
      );
      if (c) return { ...c, made: Number(p.made) + 1, maxCodes };
    }
    throw new BadRequestException({ message: 'Could not make a voucher code. Try again.', details: { code: 'PROMO_CODE_RETRY' } });
  }

  // ---- vouchers shown on screen (owner decision 2026-12-04, round 2) -----------------------------------------------------------

  /**
   * "Show next code": makes one new code of a running voucher pool and records that this staff member showed it. Welcome (automatic)
   * pools too (PD-022 C, owner 2026-12-05): the code comes out of the same pool, so the pool size covers both channels. If the code shown
   * before was not scanned (`skipCodeId`), it is switched off first, so a photo of it cannot be used later and its place is freed.
   */
  async nextOnScreenCode(promotionId: string, actorId: string, skipCodeId?: string | null) {
    return this.ds.transaction(async (m) => {
      const [p] = await m.query(`SELECT kind, auto_issue, is_active, starts_at, ends_at FROM promotions WHERE id = $1`, [promotionId]);
      if (!p) throw new NotFoundException('Promotion not found.');
      if (p.kind !== 'VOUCHER') throw new BadRequestException({ message: 'Only a voucher can be shown on screen.', details: { code: 'PROMO_NOT_VOUCHER' } });
      if (!p.is_active || new Date(p.starts_at).getTime() > Date.now() || new Date(p.ends_at).getTime() <= Date.now()) {
        throw new BadRequestException({ message: 'This promotion is not running now.', details: { code: 'PROMO_NOT_ACTIVE' } });
      }
      if (skipCodeId) await this.withdrawShownCode(m, promotionId, skipCodeId);
      const made = await this.makeCode(m, promotionId, { shownBy: actorId });
      if (!made) throw new BadRequestException({ message: 'All the vouchers of this promotion have been given.', details: { code: 'PROMO_CODES_LIMIT' } });
      return { id: made.id, code: made.code, made: made.made, maxCodes: made.maxCodes };
    });
  }

  /** The code on screen was not scanned (the screen moved on or was closed): switch it off. A claimed code is left as it is. */
  async withdrawShownCode(m: EntityManager | null, promotionId: string, codeId: string) {
    const db = m ?? this.ds;
    await db.query(`UPDATE promotion_codes SET disabled_at = now() WHERE id = $1 AND promotion_id = $2 AND assigned_customer_id IS NULL AND disabled_at IS NULL`, [codeId, promotionId]);
    return { withdrawn: true };
  }

  /** Has the code on screen been scanned yet? (the screen asks every few seconds). */
  async codeStatus(codeId: string) {
    const [c] = await this.ds.query(
      `SELECT c.id, c.code, c.assigned_at, c.disabled_at, c.redeemed_at, u.full_name,
              (c.shown_at IS NOT NULL AND c.shown_at <= now() - make_interval(mins => $2::int)) AS timed_out
         FROM promotion_codes c LEFT JOIN users u ON u.id = c.assigned_customer_id WHERE c.id = $1`,
      [codeId, SHOWN_QR_MINUTES],
    );
    if (!c) throw new NotFoundException('Code not found.');
    const unclaimed = !c.assigned_at;
    return {
      id: c.id, code: c.code, claimed: !unclaimed, customerName: c.full_name ?? null, claimedAt: c.assigned_at,
      withdrawn: unclaimed && (!!c.disabled_at || !!c.timed_out), timedOut: unclaimed && !c.disabled_at && !!c.timed_out, usedAt: c.redeemed_at,
    };
  }

  /** Every code of a promotion (newest first) with what happened to it — the list and the spreadsheet in Admin. */
  async promotionCodes(promotionId: string) {
    const r = await this.ds.query(
      `SELECT c.id, c.code, c.assigned_at, c.redeemed_at, c.disabled_at, c.shown_at, c.expires_at, u.full_name, s.full_name AS shown_by, c.shown_by_user_id,
              (c.shown_at IS NOT NULL AND c.shown_at <= now() - make_interval(mins => $2::int)) AS timed_out,
              p.benefit = 'CREDIT' AS is_credit, p.discount_value, cs.spent_minor, cs.last_spent_at
         FROM promotion_codes c JOIN promotions p ON p.id = c.promotion_id
         LEFT JOIN users u ON u.id = c.assigned_customer_id LEFT JOIN users s ON s.id = c.shown_by_user_id
         LEFT JOIN LATERAL (
           SELECT -sum(e.amount_delta_minor) AS spent_minor, max(e.created_at) FILTER (WHERE e.kind = 'SPEND') AS last_spent_at
             FROM hatly_credit_entries e WHERE p.benefit = 'CREDIT' AND e.promotion_code_id = c.id
         ) cs ON true
        WHERE c.promotion_id = $1 ORDER BY c.created_at DESC LIMIT 2000`,
      [promotionId, SHOWN_QR_MINUTES],
    );
    await hideStaffNames((sql: string, params?: unknown[]) => this.ds.query(sql, params), this.requestContext, r, [['shown_by_user_id', 'shown_by']]);
    return r.map((c: any) => {
      // PD-024: a Hatly credit code is never marked redeemed; it is "used" once part of its credit was spent (and stays spent).
      const spent = c.is_credit ? Math.max(0, num(c.spent_minor ?? 0)) : null;
      const creditLeftMinor = c.is_credit ? Math.max(0, num(c.discount_value) - (spent ?? 0)) : null;
      const used = c.redeemed_at || (spent ?? 0) > 0;
      return {
        id: c.id, code: c.code, customerName: c.full_name ?? null, claimedAt: c.assigned_at, usedAt: c.redeemed_at ?? (used ? c.last_spent_at : null),
        expiresAt: c.expires_at, shownAt: c.shown_at, shownBy: c.shown_by ?? null, creditSpentMinor: spent, creditLeftMinor,
        status: used ? 'USED' : c.assigned_at ? 'CLAIMED' : c.disabled_at || c.timed_out ? 'WITHDRAWN' : c.shown_at ? 'SHOWN' : 'NOT_GIVEN',
      };
    });
  }

  // ---- campaign board -----------------------------------------------------------------------------------------------------------

  /** Every promotion (newest 200) with its results: uses, spend vs budget, orders kept / cancelled, customers, codes given / used. */
  async board() {
    const r = await this.ds.query(
      `SELECT p.id, p.name, p.name_ar, p.kind, p.target, p.is_active, p.starts_at, p.ends_at, p.uses_count, p.total_uses_limit, p.discount_given_minor,
              p.budget_cap_minor, p.auto_issue, p.benefit,
              coalesce(rd.kept, 0) AS kept, coalesce(rd.cancelled, 0) AS cancelled, coalesce(rd.customers, 0) AS customers,
              coalesce(rd.delivered, 0) AS delivered, rd.avg_order_minor, coalesce(rd.items_sales_minor, 0) AS items_sales_minor,
              coalesce(cd.total, 0) AS codes_total, coalesce(cd.given, 0) AS codes_given, coalesce(cd.used, 0) AS codes_used,
              coalesce(cr.kept, 0) AS cr_kept, coalesce(cr.cancelled, 0) AS cr_cancelled, coalesce(cr.customers, 0) AS cr_customers,
              coalesce(cr.delivered, 0) AS cr_delivered, cr.avg_order_minor AS cr_avg_order_minor, coalesce(cr.items_sales_minor, 0) AS cr_items_sales_minor,
              coalesce(cr.given_minor, 0) AS cr_given_minor, coalesce(cu.used, 0) AS cr_codes_used
         FROM (SELECT * FROM promotions ORDER BY created_at DESC LIMIT 200) p
         LEFT JOIN LATERAL (
           SELECT count(DISTINCT r.order_id) FILTER (WHERE r.reversed_at IS NULL)::int AS kept,
                  count(DISTINCT r.order_id) FILTER (WHERE r.reversed_at IS NOT NULL)::int AS cancelled,
                  count(DISTINCT r.customer_id) FILTER (WHERE r.reversed_at IS NULL)::int AS customers,
                  count(DISTINCT r.order_id) FILTER (WHERE r.reversed_at IS NULL AND o.status::text IN ('DELIVERED', 'COLLECTED'))::int AS delivered,
                  round(avg(o.total_minor) FILTER (WHERE r.reversed_at IS NULL)) AS avg_order_minor,
                  sum(o.subtotal_minor) FILTER (WHERE r.reversed_at IS NULL) AS items_sales_minor
             FROM promotion_redemptions r JOIN orders o ON o.id = r.order_id WHERE r.promotion_id = p.id
         ) rd ON true
         LEFT JOIN LATERAL (
           SELECT count(*)::int AS total, count(c.assigned_customer_id)::int AS given, count(c.redeemed_order_id)::int AS used
             FROM promotion_codes c WHERE c.promotion_id = p.id
         ) cd ON true
         -- PD-024: a Hatly credit voucher never writes promotion_redemptions; its use is the credit ledger. One row per order, net =
         -- credit spent minus credit returned (an order whose credit all came back counts as cancelled).
         LEFT JOIN LATERAL (
           SELECT count(*) FILTER (WHERE x.net > 0)::int AS kept, count(*) FILTER (WHERE x.net <= 0)::int AS cancelled,
                  count(DISTINCT x.customer_id) FILTER (WHERE x.net > 0)::int AS customers,
                  count(*) FILTER (WHERE x.net > 0 AND x.status IN ('DELIVERED', 'COLLECTED'))::int AS delivered,
                  round(avg(x.total_minor) FILTER (WHERE x.net > 0)) AS avg_order_minor,
                  sum(x.subtotal_minor) FILTER (WHERE x.net > 0) AS items_sales_minor,
                  sum(x.net) FILTER (WHERE x.net > 0) AS given_minor
             FROM (SELECT e.order_id, o.customer_id, o.status::text AS status, o.total_minor, o.subtotal_minor, -sum(e.amount_delta_minor) AS net
                     FROM hatly_credit_entries e JOIN promotion_codes c ON c.id = e.promotion_code_id JOIN orders o ON o.id = e.order_id
                    WHERE p.benefit = 'CREDIT' AND c.promotion_id = p.id
                    GROUP BY e.order_id, o.customer_id, o.status, o.total_minor, o.subtotal_minor) x
         ) cr ON true
         LEFT JOIN LATERAL (
           SELECT count(*)::int AS used FROM (
             SELECT 1 FROM hatly_credit_entries e JOIN promotion_codes c ON c.id = e.promotion_code_id
              WHERE p.benefit = 'CREDIT' AND c.promotion_id = p.id GROUP BY e.promotion_code_id HAVING sum(e.amount_delta_minor) < 0
           ) u
         ) cu ON true
        ORDER BY p.is_active DESC, p.ends_at DESC`,
    );
    return r.map((x: any) => {
      const credit = x.benefit === 'CREDIT';
      const avg = credit ? x.cr_avg_order_minor : x.avg_order_minor;
      return {
        id: x.id, name: x.name, nameAr: x.name_ar, kind: x.kind, target: x.target, isActive: x.is_active, startsAt: x.starts_at, endsAt: x.ends_at,
        autoIssue: x.auto_issue, benefit: credit ? 'CREDIT' : 'DISCOUNT', totalUsesLimit: x.total_uses_limit,
        usesCount: credit ? x.cr_kept : num(x.uses_count), discountGivenMinor: num(credit ? x.cr_given_minor : x.discount_given_minor),
        budgetCapMinor: x.budget_cap_minor == null ? null : num(x.budget_cap_minor),
        ordersKept: credit ? x.cr_kept : x.kept, ordersCancelled: credit ? x.cr_cancelled : x.cancelled, ordersDelivered: credit ? x.cr_delivered : x.delivered,
        customers: credit ? x.cr_customers : x.customers, avgOrderMinor: avg == null ? null : num(avg),
        itemsSalesMinor: num(credit ? x.cr_items_sales_minor : x.items_sales_minor),
        codesTotal: x.codes_total, codesGiven: x.codes_given, codesUsed: credit ? x.cr_codes_used : x.codes_used,
      };
    });
  }

  // ---- unique voucher codes (owner decisions 2026-12-04, PD-020) ------------------------------------------------------------------

  /** Generates `quantity` unique codes like HTL-7KQ2-9XMB (no 0/O/1/I), optionally all assigned to one customer (a personal voucher). */
  async createBatch(promotionId: string, input: { label?: string; quantity?: number; prefix?: string; customerId?: string | null }, actorId: string) {
    const [p] = await this.ds.query(`SELECT id, kind, ends_at FROM promotions WHERE id = $1`, [promotionId]);
    if (!p) throw new NotFoundException('Promotion not found.');
    if (p.kind !== 'VOUCHER') throw new BadRequestException({ message: 'Codes can be generated only for a Voucher promotion.', details: { code: 'PROMO_NOT_VOUCHER' } });
    const quantity = Number(input.quantity ?? 1);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 5000) throw new BadRequestException({ message: 'Generate 1–5000 codes at a time.', details: { code: 'PROMO_BATCH_SIZE' } });
    const prefix = (input.prefix ?? 'HTL').trim().toUpperCase();
    if (!/^[A-Z]{2,4}$/.test(prefix)) throw new BadRequestException({ message: 'The prefix is 2–4 letters (e.g. HTL).', details: { code: 'PROMO_BATCH_PREFIX' } });
    if (input.customerId) {
      const [c] = await this.ds.query(`SELECT 1 FROM users WHERE id = $1 AND role = 'CUSTOMER' AND deleted_at IS NULL`, [input.customerId]);
      if (!c) throw new NotFoundException('Customer not found.');
    }
    const label = (input.label ?? '').trim() || (input.customerId ? 'Personal voucher' : `Batch of ${quantity}`);
    return this.ds.transaction(async (m) => {
      // PD-022 C: the pool size covers every channel (pre-made batches, shown on screen, given automatically).
      await m.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`promo-codes:${promotionId}`]);
      const [pool] = await m.query(
        `SELECT p.max_codes,
                (SELECT count(*) FROM promotion_codes c LEFT JOIN promotion_code_batches b ON b.id = c.batch_id
                  WHERE c.promotion_id = p.id AND (c.assigned_customer_id IS NOT NULL OR (c.disabled_at IS NULL AND b.disabled_at IS NULL
                         AND (c.shown_at IS NULL OR c.shown_at > now() - make_interval(mins => $2::int)))))::int AS made
           FROM promotions p WHERE p.id = $1`,
        [promotionId, SHOWN_QR_MINUTES],
      );
      if (pool?.max_codes != null && Number(pool.made) + quantity > Number(pool.max_codes)) {
        throw new BadRequestException({
          message: `This voucher pool has ${Math.max(0, Number(pool.max_codes) - Number(pool.made))} codes left.`,
          details: { code: 'PROMO_CODES_LIMIT', left: Math.max(0, Number(pool.max_codes) - Number(pool.made)) },
        });
      }
      const [batch] = await m.query(
        `INSERT INTO promotion_code_batches (promotion_id, label, prefix, quantity, created_by_user_id) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [promotionId, label.slice(0, 120), prefix, quantity, actorId],
      );
      let made = 0;
      while (made < quantity) {
        const chunk = Array.from({ length: Math.min(500, quantity - made) }, () => voucherCode(prefix));
        const inserted = rows<{ id: string }>(
          await m.query(
            // A code given straight to a customer starts its "valid N days" now (PD-024: a credit voucher always has an end).
            `INSERT INTO promotion_codes (promotion_id, batch_id, code, assigned_customer_id, assigned_at, expires_at)
             SELECT $1, $2, c, $4::uuid, CASE WHEN $4::uuid IS NULL THEN NULL ELSE now() END,
                    (SELECT CASE WHEN $4::uuid IS NULL OR p.voucher_valid_days IS NULL THEN NULL ELSE now() + make_interval(days => p.voucher_valid_days) END
                       FROM promotions p WHERE p.id = $1)
               FROM unnest($3::text[]) AS c
             ON CONFLICT DO NOTHING RETURNING id`,
            [promotionId, batch.id, chunk, input.customerId ?? null],
          ),
        );
        made += inserted.length; // a (very rare) duplicate is simply generated again
      }
      return { id: batch.id, label: batch.label, prefix, quantity, createdAt: batch.created_at };
    });
  }

  async batches(promotionId: string) {
    const r = await this.ds.query(
      `SELECT b.*, count(c.id)::int AS total, count(c.assigned_customer_id)::int AS claimed, count(c.redeemed_order_id)::int AS redeemed,
              count(c.disabled_at)::int AS disabled
         FROM promotion_code_batches b LEFT JOIN promotion_codes c ON c.batch_id = b.id WHERE b.promotion_id = $1 GROUP BY b.id ORDER BY b.created_at DESC`,
      [promotionId],
    );
    return r.map((b: any) => ({ id: b.id, label: b.label, prefix: b.prefix, quantity: b.quantity, total: b.total, claimed: b.claimed, redeemed: b.redeemed, disabled: b.disabled, disabledAt: b.disabled_at, createdAt: b.created_at }));
  }

  async batchCodes(batchId: string) {
    const r = await this.ds.query(
      `SELECT c.id, c.code, c.assigned_customer_id, u.full_name, c.assigned_at, c.redeemed_at, c.disabled_at FROM promotion_codes c
         LEFT JOIN users u ON u.id = c.assigned_customer_id WHERE c.batch_id = $1 ORDER BY c.created_at, c.code`,
      [batchId],
    );
    return r.map((c: any) => ({ id: c.id, code: c.code, customerId: c.assigned_customer_id, customerName: c.full_name, claimedAt: c.assigned_at, redeemedAt: c.redeemed_at, disabledAt: c.disabled_at }));
  }

  async setBatchDisabled(batchId: string, disabled: boolean) {
    const [b] = rows<any>(await this.ds.query(`UPDATE promotion_code_batches SET disabled_at = ${disabled ? 'now()' : 'NULL'} WHERE id = $1 RETURNING id`, [batchId]));
    if (!b) throw new NotFoundException('Batch not found.');
    return { disabled };
  }

  async setCodeDisabled(codeId: string, disabled: boolean) {
    const [c] = rows<any>(await this.ds.query(`UPDATE promotion_codes SET disabled_at = ${disabled ? 'now()' : 'NULL'} WHERE id = $1 RETURNING id`, [codeId]));
    if (!c) throw new NotFoundException('Code not found.');
    return { disabled };
  }

  /**
   * The customer's vouchers (claimed or given, not used yet, deal still running) — "My vouchers" in the app. PD-024: a Hatly credit
   * voucher is listed while it has credit left and has not expired (`benefit: 'CREDIT'`, `creditLeftMinor`).
   */
  async customerVouchers(customerId: string) {
    await this.issueAllCustomerVouchers(customerId);
    const r = await this.ds.query(
      `SELECT * FROM (
         SELECT c.code, c.assigned_at, p.id AS promotion_id, p.name, p.name_ar, p.target, p.discount_type, p.discount_value, p.max_discount_minor,
                p.min_subtotal_minor, p.scope_type, p.max_delivered_orders, p.max_order_share_percent, p.benefit,
                CASE WHEN p.benefit = 'CREDIT' THEN c.expires_at ELSE least(p.ends_at, coalesce(c.expires_at, p.ends_at)) END AS ends_at,
                CASE WHEN p.benefit = 'CREDIT'
                     THEN p.discount_value + coalesce((SELECT sum(e.amount_delta_minor) FROM hatly_credit_entries e WHERE e.promotion_code_id = c.id), 0) END AS credit_left,
                (cardinality(p.zone_ids) + cardinality(p.zone_keys)) > 0 AS zone_limited
           FROM promotion_codes c JOIN promotions p ON p.id = c.promotion_id LEFT JOIN promotion_code_batches b ON b.id = c.batch_id
          WHERE c.assigned_customer_id = $1 AND c.disabled_at IS NULL AND b.disabled_at IS NULL
            AND (
              (p.benefit = 'DISCOUNT' AND c.redeemed_order_id IS NULL AND p.is_active AND p.ends_at > now() AND (c.expires_at IS NULL OR c.expires_at > now()))
              OR (p.benefit = 'CREDIT' AND p.is_active AND c.expires_at > now()) -- a paused credit deal is frozen (2026-12-05)
            )
       ) v
       WHERE v.credit_left IS NULL OR v.credit_left > 0
       ORDER BY v.ends_at`,
      [customerId],
    );
    return r.map((v: any) => ({
      code: v.code, promotionId: v.promotion_id, name: v.name, nameAr: v.name_ar, target: v.target, discountType: v.discount_type, discountValue: num(v.discount_value),
      maxDiscountMinor: v.max_discount_minor == null ? null : num(v.max_discount_minor), minSubtotalMinor: v.min_subtotal_minor == null ? null : num(v.min_subtotal_minor),
      endsAt: v.ends_at, scopeType: v.scope_type, claimedAt: v.assigned_at,
      maxDeliveredOrders: v.max_delivered_orders == null ? null : Number(v.max_delivered_orders),
      maxOrderSharePercent: v.max_order_share_percent == null ? null : Number(v.max_order_share_percent),
      benefit: v.benefit === 'CREDIT' ? 'CREDIT' : 'DISCOUNT',
      creditLeftMinor: v.credit_left == null ? null : num(v.credit_left),
      zoneLimited: v.zone_limited === true,
    }));
  }

  /**
   * Voucher history (owner 2026-12-10): every voucher ever given to / taken by the customer, newest first, 10 per page (keyset on
   * when it was taken, then id — stable while new vouchers arrive). Status, from the real ledgers:
   *  - USED: a discount voucher redeemed on an order, or a credit voucher spent to zero;
   *  - PARTIALLY_USED: a credit voucher partly spent and still valid;
   *  - EXPIRED: past its end (or withdrawn by Hatly) and not fully used — a partly spent credit shows what was used before it expired;
   *  - AVAILABLE: still usable and untouched.
   */
  async customerVoucherHistory(customerId: string, opts: { cursor?: string | null; limit?: number } = {}) {
    const limit = Math.min(Math.max(Math.trunc(Number(opts.limit) || 10), 1), 50);
    let after: { at: string; id: string } | null = null;
    if (opts.cursor) {
      try {
        const parsed = JSON.parse(Buffer.from(String(opts.cursor), 'base64url').toString('utf8'));
        // `at` is the database's own text of the timestamp (microseconds kept — a JS Date would drop them and skip rows).
        if (typeof parsed?.at === 'string' && typeof parsed?.id === 'string' && /^[0-9a-f-]{36}$/i.test(parsed.id) && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d{1,6})?([+-]\d{2}(:?\d{2})?|Z)$/.test(parsed.at)) after = parsed;
      } catch {
        after = null;
      }
      if (!after) throw new BadRequestException({ message: 'Invalid cursor.', details: { code: 'INVALID_CURSOR' } });
    }
    const rows = await this.ds.query(
      `SELECT c.id, c.code, coalesce(c.assigned_at, c.created_at) AS taken_at, coalesce(c.assigned_at, c.created_at)::text AS taken_key, c.redeemed_at, c.redeemed_order_id,
              (c.disabled_at IS NOT NULL OR b.disabled_at IS NOT NULL) AS withdrawn,
              p.name, p.name_ar, p.benefit, p.discount_type, p.discount_value, p.max_discount_minor,
              CASE WHEN p.benefit = 'CREDIT' THEN c.expires_at ELSE least(p.ends_at, coalesce(c.expires_at, p.ends_at)) END AS ends_at,
              CASE WHEN p.benefit = 'CREDIT'
                   THEN coalesce((SELECT -sum(e.amount_delta_minor) FROM hatly_credit_entries e WHERE e.promotion_code_id = c.id), 0) END AS credit_used,
              o.order_number AS redeemed_order_number
         FROM promotion_codes c JOIN promotions p ON p.id = c.promotion_id
         LEFT JOIN promotion_code_batches b ON b.id = c.batch_id
         LEFT JOIN orders o ON o.id = c.redeemed_order_id
        WHERE c.assigned_customer_id = $1
          AND ($2::timestamptz IS NULL OR (coalesce(c.assigned_at, c.created_at), c.id) < ($2::timestamptz, $3::uuid))
        ORDER BY coalesce(c.assigned_at, c.created_at) DESC, c.id DESC
        LIMIT $4`,
      [customerId, after?.at ?? null, after?.id ?? null, limit + 1],
    );
    const page = rows.slice(0, limit);
    const now = Date.now();
    const items = page.map((v: any) => {
      const credit = v.benefit === 'CREDIT';
      const ended = v.withdrawn === true || (v.ends_at != null && new Date(v.ends_at).getTime() <= now);
      const valueMinor = num(v.discount_value);
      const usedMinor = credit ? Math.min(Math.max(num(v.credit_used), 0), valueMinor) : null;
      let status: 'USED' | 'PARTIALLY_USED' | 'EXPIRED' | 'AVAILABLE';
      if (credit) status = usedMinor! >= valueMinor ? 'USED' : ended ? 'EXPIRED' : usedMinor! > 0 ? 'PARTIALLY_USED' : 'AVAILABLE';
      else status = v.redeemed_order_id ? 'USED' : ended ? 'EXPIRED' : 'AVAILABLE';
      return {
        code: v.code,
        name: v.name,
        nameAr: v.name_ar,
        benefit: credit ? 'CREDIT' : 'DISCOUNT',
        discountType: v.discount_type,
        discountValue: valueMinor,
        maxDiscountMinor: v.max_discount_minor == null ? null : num(v.max_discount_minor),
        status,
        takenAt: v.taken_at,
        endsAt: v.ends_at,
        usedAt: credit ? null : v.redeemed_at,
        usedOnOrderNumber: credit ? null : (v.redeemed_order_number ?? null),
        creditUsedMinor: usedMinor,
        creditLeftMinor: credit ? (ended ? 0 : valueMinor - usedMinor!) : null,
      };
    });
    const last = page[page.length - 1];
    const nextCursor = rows.length > limit && last
      ? Buffer.from(JSON.stringify({ at: last.taken_key, id: last.id }), 'utf8').toString('base64url')
      : null;
    return { items, nextCursor };
  }

  /**
   * Whether this customer may take an unassigned (shown) code of a voucher pool: not a second code of the same deal, not when another
   * account on the same phone already holds one (unless Operations allowed this phone), and — for a welcome pool (PD-022 C) — only a
   * new customer (no delivered order yet). Shared by "Scan / add" in My vouchers and by typing the code at checkout.
   */
  private async takerRefusal(m: { query: (q: string, p?: unknown[]) => Promise<any> }, promotionId: string, codeId: string, customerId: string, welcome: boolean): Promise<PromotionRejection | null> {
    const [mine] = await m.query(`SELECT 1 FROM promotion_codes WHERE promotion_id = $1 AND assigned_customer_id = $2 AND id <> $3 LIMIT 1`, [promotionId, customerId, codeId]);
    if (mine) return 'PROMO_ALREADY_HAVE';
    const [u] = await m.query(
      `SELECT u.promo_device_check_waived,
              (SELECT count(*) FROM orders o WHERE o.customer_id = u.id AND o.status::text IN ('DELIVERED', 'COLLECTED') AND o.deleted_at IS NULL)::int AS delivered,
              (SELECT p.new_customers_only AND u.created_at < p.starts_at FROM promotions p WHERE p.id = $2) AS joined_before_deal
         FROM users u WHERE u.id = $1`,
      [customerId, promotionId],
    );
    if (welcome && Number(u?.delivered ?? 0) > 0) return 'PROMO_NEW_CUSTOMERS_ONLY';
    // Owner 2026-12-05: a "new customers only" voucher can be taken only by an account created on or after the deal's start.
    if (u?.joined_before_deal === true) return 'PROMO_NEW_CUSTOMERS_ONLY';
    const devices: string[] = (await m.query(`SELECT device_hash FROM customer_devices WHERE user_id = $1`, [customerId])).map((d: any) => d.device_hash);
    if (!u?.promo_device_check_waived && devices.length > 0) {
      const [other] = await m.query(
        `SELECT 1 FROM promotion_codes pc
          WHERE pc.promotion_id = $1 AND pc.assigned_customer_id IS NOT NULL AND pc.assigned_customer_id <> $3
            AND (pc.issued_device_hash = ANY($2)
                 OR EXISTS (SELECT 1 FROM customer_devices d WHERE d.user_id = pc.assigned_customer_id AND d.device_hash = ANY($2)))
          LIMIT 1`,
        [promotionId, devices, customerId],
      );
      if (other) return 'PROMO_DEVICE_ALREADY_USED';
    }
    return null;
  }

  /**
   * Owner decision 2026-12-05: the festive welcome card shown once after a new customer signs in. The running "new customers only"
   * deals this account qualifies for (joined on or after the deal's start — codes and automatic deals) and the welcome / new-customer
   * vouchers it already holds. Empty for anyone else, so the app shows nothing.
   */
  async welcomeOffers(customerId: string) {
    const r = await this.ds.query(
      `SELECT p.id, p.name, p.name_ar, p.kind, CASE WHEN p.kind = 'CODE' THEN p.code END AS code, p.target, p.discount_type, p.discount_value,
              p.max_discount_minor, p.min_subtotal_minor, p.ends_at, p.benefit, NULL::text AS voucher_code
         FROM promotions p, users u
        WHERE u.id = $1 AND p.new_customers_only AND p.kind IN ('CODE', 'AUTOMATIC') AND p.is_active AND p.starts_at <= now() AND p.ends_at > now()
          AND u.created_at >= p.starts_at
       UNION ALL
       SELECT p.id, p.name, p.name_ar, p.kind, NULL, p.target, p.discount_type, p.discount_value, p.max_discount_minor, p.min_subtotal_minor,
              CASE WHEN p.benefit = 'CREDIT' THEN c.expires_at ELSE least(p.ends_at, coalesce(c.expires_at, p.ends_at)) END, p.benefit, c.code
         FROM promotion_codes c JOIN promotions p ON p.id = c.promotion_id
        WHERE c.assigned_customer_id = $1 AND (p.auto_issue = 'ON_VERIFICATION' OR p.new_customers_only) AND c.redeemed_order_id IS NULL AND c.disabled_at IS NULL
          AND p.is_active AND (c.expires_at IS NULL OR c.expires_at > now()) AND (p.benefit = 'CREDIT' OR p.ends_at > now())
        ORDER BY 11 NULLS LAST`,
      [customerId],
    );
    return r.map((x: any) => ({
      promotionId: x.id, name: x.name, nameAr: x.name_ar, kind: x.voucher_code ? 'VOUCHER' : x.kind, code: x.voucher_code ?? x.code, target: x.target,
      discountType: x.benefit === 'CREDIT' ? 'FIXED' : x.discount_type, discountValue: num(x.discount_value),
      maxDiscountMinor: x.max_discount_minor == null ? null : num(x.max_discount_minor), minSubtotalMinor: x.min_subtotal_minor == null ? null : num(x.min_subtotal_minor),
      endsAt: x.ends_at, benefit: x.benefit === 'CREDIT' ? 'CREDIT' : 'DISCOUNT', newCustomersOnly: true, status: 'AVAILABLE',
    }));
  }

  /** A customer scans a voucher QR or types its code: it becomes theirs (nobody else can use it). Wrong codes count as guesses. */
  async claim(customerId: string, rawCode: string) {
    const code = String(rawCode ?? '').trim().toUpperCase();
    if (await this.tooManyFailedCodes(customerId)) throw new BadRequestException({ message: 'Too many wrong codes. Try again in an hour.', details: { code: 'PROMO_TOO_MANY_ATTEMPTS' } });
    const [v] = await this.ds.query(
      `SELECT c.id, c.promotion_id, c.assigned_customer_id, c.redeemed_order_id, c.disabled_at, c.shown_at, b.disabled_at AS batch_disabled_at, p.is_active, p.auto_issue,
              (c.shown_at IS NOT NULL AND c.shown_at <= now() - make_interval(mins => $2::int)) AS shown_timed_out,
              least(p.ends_at, coalesce(c.expires_at, p.ends_at)) AS ends_at
         FROM promotion_codes c JOIN promotions p ON p.id = c.promotion_id LEFT JOIN promotion_code_batches b ON b.id = c.batch_id WHERE upper(c.code) = $1`,
      [code, SHOWN_QR_MINUTES],
    );
    if (!v) {
      await this.recordFailedCode(customerId);
      throw new NotFoundException({ message: 'This voucher code is not valid.', details: { code: 'PROMO_NOT_FOUND' } });
    }
    if (v.assigned_customer_id && v.assigned_customer_id !== customerId) throw new BadRequestException({ message: 'This voucher belongs to another customer.', details: { code: 'PROMO_CODE_NOT_YOURS' } });
    if (v.redeemed_order_id) throw new BadRequestException({ message: 'This voucher has already been used.', details: { code: 'PROMO_CODE_USED' } });
    // A welcome voucher is given by the system to one verified new customer; its spare codes cannot be taken by typing them — except a
    // code of the pool that Marketing showed on screen ("Show next code", PD-022 C), which is claimed like any shown voucher.
    if (!v.assigned_customer_id && v.auto_issue && !v.shown_at) {
      await this.recordFailedCode(customerId);
      throw new NotFoundException({ message: 'This voucher code is not valid.', details: { code: 'PROMO_NOT_FOUND' } });
    }
    if (v.disabled_at || v.batch_disabled_at || !v.is_active) throw new BadRequestException({ message: 'This voucher is no longer active.', details: { code: 'PROMO_NOT_ACTIVE' } });
    if (new Date(v.ends_at).getTime() <= Date.now()) throw new BadRequestException({ message: 'This voucher has expired.', details: { code: 'PROMO_EXPIRED' } });
    // A QR shown in Admin works only while it is on the screen (a photo of it must not work later).
    if (!v.assigned_customer_id && v.shown_timed_out) {
      throw new BadRequestException({ message: 'This QR code has expired. Ask for a new one.', details: { code: 'PROMO_QR_EXPIRED' } });
    }
    // One voucher of a promotion per customer, and per phone (owner, 2026-12-04: a QR can't be "scanned twice" — not the same code,
    // and not a second code of the same deal by the same person or another account on the same phone). Checked and taken under the
    // customer's and phone's locks, the same keys the welcome voucher and checkout use.
    const took = await this.ds.transaction(async (m) => {
      if (!v.assigned_customer_id) {
        await m.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`promo-customer:${customerId}`]);
        const devices: string[] = (await m.query(`SELECT device_hash FROM customer_devices WHERE user_id = $1`, [customerId])).map((d: any) => d.device_hash);
        for (const d of [...devices].sort()) await m.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`promo-device:${d}`]);
        const refusal = await this.takerRefusal(m, v.promotion_id, v.id, customerId, v.auto_issue === 'ON_VERIFICATION');
        if (refusal === 'PROMO_ALREADY_HAVE') throw new BadRequestException({ message: 'You already have a voucher from this deal (see My vouchers).', details: { code: 'PROMO_ALREADY_HAVE' } });
        if (refusal === 'PROMO_DEVICE_ALREADY_USED') throw new BadRequestException({ message: 'This deal was already given to another account on this phone.', details: { code: 'PROMO_DEVICE_ALREADY_USED' } });
        if (refusal === 'PROMO_NEW_CUSTOMERS_ONLY') throw new BadRequestException({ message: 'This welcome voucher is for new customers only.', details: { code: 'PROMO_NEW_CUSTOMERS_ONLY' } });
      }
      const r = rows<any>(
        await m.query(
          // Re-checks "not switched off" in the same statement: a Skip / close on the Admin screen can land between the read above and here.
          // The voucher's "valid for N days after it is given" starts now, when the customer takes it.
          `UPDATE promotion_codes c SET assigned_customer_id = $2, assigned_at = coalesce(c.assigned_at, now()),
                  expires_at = CASE WHEN c.assigned_customer_id IS NULL AND c.expires_at IS NULL AND p.voucher_valid_days IS NOT NULL
                                    THEN now() + make_interval(days => p.voucher_valid_days) ELSE c.expires_at END
             FROM promotions p
            WHERE c.id = $1 AND p.id = c.promotion_id AND (c.assigned_customer_id IS NULL OR c.assigned_customer_id = $2) AND c.disabled_at IS NULL
            RETURNING c.id`,
          [v.id, customerId],
        ),
      );
      if (r.length === 0) {
        const [now] = await m.query(`SELECT disabled_at FROM promotion_codes WHERE id = $1`, [v.id]);
        if (now?.disabled_at) throw new BadRequestException({ message: 'This voucher is no longer active.', details: { code: 'PROMO_NOT_ACTIVE' } });
      }
      return r;
    });
    if (took.length === 0) throw new BadRequestException({ message: 'This voucher belongs to another customer.', details: { code: 'PROMO_CODE_NOT_YOURS' } });
    return (await this.customerVouchers(customerId)).find((x: any) => x.code.toUpperCase() === code) ?? { code };
  }

  // ---- admin ---------------------------------------------------------------------------------------------------------------------

  async list(): Promise<any[]> {
    // A credit deal's "given" is the credit spent (its ledger), which also counts against its budget (2026-12-05).
    const r = await this.ds.query(
      `SELECT p.*, CASE WHEN p.benefit = 'CREDIT' THEN coalesce((SELECT -sum(e.amount_delta_minor) FROM hatly_credit_entries e
                       JOIN promotion_codes c ON c.id = e.promotion_code_id WHERE c.promotion_id = p.id), 0) END AS credit_spent_minor,
              ${storeSharesSql('p')}
         FROM promotions p ORDER BY p.created_at DESC LIMIT 500`,
    );
    const now = Date.now();
    return r.map((x: any) => ({
      ...this.view(x),
      state: !x.is_active ? 'PAUSED' : new Date(x.starts_at).getTime() > now ? 'SCHEDULED' : new Date(x.ends_at).getTime() <= now ? 'ENDED' : 'RUNNING',
    }));
  }

  async redemptions(id: string): Promise<any[]> {
    const r = await this.ds.query(
      `SELECT r.*, o.order_number, u.full_name FROM promotion_redemptions r JOIN orders o ON o.id = r.order_id JOIN users u ON u.id = r.customer_id
        WHERE r.promotion_id = $1 ORDER BY r.created_at DESC LIMIT 300`,
      [id],
    );
    return r.map((x: any) => ({ id: x.id, orderId: x.order_id, orderNumber: x.order_number, customerName: x.full_name, discountMinor: num(x.discount_minor), target: x.target, feeBearer: x.fee_bearer, reversedAt: x.reversed_at, createdAt: x.created_at }));
  }

  async create(input: PromotionInput, actorUserId: string): Promise<any> {
    const v = await this.validate(input);
    const [r] = await this.ds.query(
      `INSERT INTO promotions (name, name_ar, kind, code, target, discount_type, discount_value, max_discount_minor, min_subtotal_minor, scope_type, scope_ids,
         starts_at, ends_at, per_customer_limit, total_uses_limit, budget_cap_minor, new_customers_only, stackable, fee_bearer, created_by_user_id, max_delivered_orders,
         auto_issue, voucher_valid_days, max_order_share_percent, max_codes, benefit, zone_ids, zone_keys, applies_hatly_service, applies_wasally_service,
         announce, announce_title_en, announce_title_ar, announce_body_en, announce_body_ar)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35) RETURNING *`,
      [v.name, v.nameAr, v.kind, v.code, v.target, v.discountType, v.discountValue, v.maxDiscountMinor, v.minSubtotalMinor, v.scopeType, v.scopeIds,
       v.startsAt, v.endsAt, v.perCustomerLimit, v.totalUsesLimit, v.budgetCapMinor, v.newCustomersOnly, v.stackable, v.feeBearer, actorUserId, v.maxDeliveredOrders,
       v.autoIssue, v.voucherValidDays, v.maxOrderSharePercent, v.maxCodes, v.benefit, v.zoneIds, v.zoneKeys, v.appliesHatlyService, v.appliesWasallyService,
       v.announce, v.announceTitleEn, v.announceTitleAr, v.announceBodyEn, v.announceBodyAr],
    );
    await this.saveStoreShares(r.id, v.storeShares);
    return this.view(await this.withCreditSpent(await this.withStoreShares(r)));
  }

  /** Editing keeps the uses so far; the code cannot change once used (customers may have it), nor can the kind. */
  async update(id: string, input: PromotionInput): Promise<any> {
    const [cur] = await this.ds.query(`SELECT * FROM promotions WHERE id = $1`, [id]);
    if (!cur) throw new NotFoundException('Promotion not found.');
    const v = await this.validate(input, id);
    // PD-024: a credit voucher's amount is every holder's starting balance — once given, it cannot change (create a new voucher).
    if (cur.benefit === 'CREDIT' && num(cur.discount_value) !== num(v.discountValue)) {
      const [given] = await this.ds.query(`SELECT 1 FROM promotion_codes WHERE promotion_id = $1 AND assigned_customer_id IS NOT NULL LIMIT 1`, [id]);
      if (given) throw new BadRequestException({ message: 'Customers already hold this credit: its amount cannot change. Create a new voucher.', details: { code: 'PROMO_CREDIT_AMOUNT_LOCKED' } });
    }
    if ((cur.benefit ?? 'DISCOUNT') !== v.benefit) {
      // Customers may already hold credit from it: a credit voucher stays a credit voucher, and a discount stays a discount.
      const [given] = await this.ds.query(`SELECT 1 FROM promotion_codes WHERE promotion_id = $1 AND assigned_customer_id IS NOT NULL LIMIT 1`, [id]);
      if (given || num(cur.uses_count) > 0) throw new BadRequestException({ message: 'Vouchers of this deal were already given: its type cannot change. Create a new one.', details: { code: 'PROMO_LOCKED_AFTER_USE' } });
    }
    if (num(cur.uses_count) > 0 && ((v.code ?? null) !== (cur.code ?? null) || v.kind !== cur.kind || v.target !== cur.target)) {
      throw new BadRequestException({ message: 'This promotion has been used: its code, kind and target cannot change. Pause it and create a new one.', details: { code: 'PROMO_LOCKED_AFTER_USE' } });
    }
    // UPDATE … RETURNING comes back as [rows, count]: take the row itself (the edited promotion was returned garbled before).
    const [r] = rows<any>(await this.ds.query(
      `UPDATE promotions SET name=$2, name_ar=$3, kind=$4, code=$5, target=$6, discount_type=$7, discount_value=$8, max_discount_minor=$9, min_subtotal_minor=$10,
         scope_type=$11, scope_ids=$12, starts_at=$13, ends_at=$14, per_customer_limit=$15, total_uses_limit=$16, budget_cap_minor=$17, new_customers_only=$18,
         stackable=$19, fee_bearer=$20, max_delivered_orders=$21, auto_issue=$22, voucher_valid_days=$23, max_order_share_percent=$24, max_codes=$25,
         benefit=$26, zone_ids=$27, zone_keys=$28, applies_hatly_service=$29, applies_wasally_service=$30,
         announce=$31, announce_title_en=$32, announce_title_ar=$33, announce_body_en=$34, announce_body_ar=$35, updated_at=now()
       WHERE id=$1 RETURNING *`,
      [id, v.name, v.nameAr, v.kind, v.code, v.target, v.discountType, v.discountValue, v.maxDiscountMinor, v.minSubtotalMinor, v.scopeType, v.scopeIds,
       v.startsAt, v.endsAt, v.perCustomerLimit, v.totalUsesLimit, v.budgetCapMinor, v.newCustomersOnly, v.stackable, v.feeBearer, v.maxDeliveredOrders,
       v.autoIssue, v.voucherValidDays, v.maxOrderSharePercent, v.maxCodes, v.benefit, v.zoneIds, v.zoneKeys, v.appliesHatlyService, v.appliesWasallyService,
       v.announce, v.announceTitleEn, v.announceTitleAr, v.announceBodyEn, v.announceBodyAr],
    ));
    // Changing who pays applies to orders from now on; orders already placed keep the shares they were placed with (frozen per order).
    if (v.storeShares !== undefined) await this.saveStoreShares(id, v.storeShares);
    return this.view(await this.withCreditSpent(await this.withStoreShares(r)));
  }

  async setActive(id: string, active: boolean): Promise<any> {
    const [r] = rows<any>(await this.ds.query(`UPDATE promotions SET is_active = $2, updated_at = now() WHERE id = $1 RETURNING *`, [id, active]));
    if (!r) throw new NotFoundException('Promotion not found.');
    return this.view(await this.withCreditSpent(await this.withStoreShares(r)));
  }

  private async validate(i: PromotionInput, selfId?: string) {
    const bad = (message: string, code = 'PROMO_INVALID') => new BadRequestException({ message, details: { code } });
    const name = (i.name ?? '').trim();
    if (!name) throw bad('Give the promotion a name.');
    if (!['CODE', 'AUTOMATIC', 'VOUCHER'].includes(i.kind) || !['ITEMS', 'DELIVERY_FEE'].includes(i.target) || !['PERCENTAGE', 'FIXED', 'FIXED_FEE'].includes(i.discountType)) throw bad('Choose the kind, target and discount type.');
    if (i.discountType === 'FIXED_FEE' && i.target !== 'DELIVERY_FEE') throw bad('A set delivery fee only applies to the delivery fee.');
    const value = Number(i.discountValue);
    if (!Number.isInteger(value) || value < 0 || (i.discountType === 'PERCENTAGE' && (value < 1 || value > 100)) || (i.discountType === 'FIXED' && value < 1)) throw bad('Enter a valid discount (1–100 % or an amount).');
    const code = i.kind === 'CODE' ? (i.code ?? '').trim().toUpperCase() : null;
    if (i.kind === 'CODE' && !/^[A-Z0-9_-]{3,40}$/.test(code ?? '')) throw bad('The code must be 6–40 letters, digits, - or _ (no spaces).', 'PROMO_CODE_INVALID');
    if (code && code.length < MIN_PUBLIC_CODE_LENGTH) {
      // Owner decision 2026-12-04: short codes are easy to guess. An existing shorter code keeps working while it is not changed.
      const [same] = selfId ? await this.ds.query(`SELECT 1 FROM promotions WHERE id = $1 AND upper(code) = $2`, [selfId, code]) : [];
      if (!same) throw bad(`The code must have at least ${MIN_PUBLIC_CODE_LENGTH} characters (short codes are easy to guess).`, 'PROMO_CODE_TOO_SHORT');
    }
    if (code) {
      const [dup] = await this.ds.query(`SELECT 1 FROM promotions WHERE upper(code) = $1 AND ($2::uuid IS NULL OR id <> $2)`, [code, selfId ?? null]);
      const [store] = await this.ds.query(`SELECT 1 FROM offers WHERE upper(coupon_code) = $1 AND deleted_at IS NULL`, [code]).catch(() => [null]);
      if (dup || store) throw bad('This code is already used by another promotion or store coupon.', 'PROMO_CODE_TAKEN');
    }
    const startsAt = new Date(i.startsAt);
    const endsAt = new Date(i.endsAt);
    if (Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime()) || endsAt <= startsAt) throw bad('The end must be after the start.', 'PROMO_DATES_INVALID');
    if (!['ALL', 'SECTORS', 'BRANCHES', 'NONE'].includes(i.scopeType)) throw bad('Choose where the promotion applies.');
    const scopeIds = i.scopeType === 'ALL' || i.scopeType === 'NONE' ? [] : [...new Set(i.scopeIds ?? [])];
    if ((i.scopeType === 'SECTORS' || i.scopeType === 'BRANCHES') && scopeIds.length === 0) throw bad('Choose at least one sector or store.', 'PROMO_SCOPE_EMPTY');
    // PD-047 (owner 2026-12-14): the Hatly and Wasaly services are chosen on their own (omitted = as before: only with all stores).
    const appliesHatlyService = typeof i.appliesHatlyService === 'boolean' ? i.appliesHatlyService : i.scopeType === 'ALL';
    const appliesWasallyService = typeof i.appliesWasallyService === 'boolean' ? i.appliesWasallyService : i.scopeType === 'ALL';
    if (i.scopeType === 'NONE' && !appliesHatlyService && !appliesWasallyService) {
      throw bad('Choose where the deal applies: stores, the Hatly service or the Wasaly service.', 'PROMO_SCOPE_EMPTY');
    }
    if (i.scopeType === 'BRANCHES') {
      // PD-047 (owner 2026-12-14) amends PD-022 A: codes, deals and vouchers may again be limited to chosen stores (branches).
      const [found] = await this.ds.query(`SELECT count(*)::int AS n FROM vendor_branches WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL`, [scopeIds]).catch(() => [{ n: -1 }]);
      if (Number(found?.n) !== scopeIds.length) throw bad('One of the chosen stores does not exist.', 'PROMO_SCOPE_INVALID');
    }
    const autoIssue = i.autoIssue === 'ON_VERIFICATION' || i.autoIssue === 'ALL_CUSTOMERS' ? i.autoIssue : null;
    if (autoIssue && i.kind !== 'VOUCHER') throw bad('Only a voucher promotion can be given automatically to new customers.', 'PROMO_AUTO_ISSUE_KIND');
    if (autoIssue && (i.maxCodes == null || (i.maxCodes as unknown) === '')) throw bad('Set how many customers get the voucher.', 'PROMO_WELCOME_LIMIT_REQUIRED');
    const hadSize = selfId ? (await this.ds.query(`SELECT 1 FROM promotions WHERE id = $1 AND max_codes IS NOT NULL`, [selfId]))[0] : null;
    // (An older pool without a size may be saved as it is; a size, once set, cannot be cleared.)
    if ((!selfId || hadSize) && i.kind === 'VOUCHER' && (i.maxCodes == null || (i.maxCodes as unknown) === '')) {
      // PD-022 C: a voucher is a pool of N codes; every channel (given automatically, shown on screen) takes from it.
      throw bad('Set how many vouchers the pool has.', 'PROMO_POOL_SIZE_REQUIRED');
    }
    const whole = (v: unknown, min: number, max: number, what: string) => {
      if (v == null || v === '') return null;
      const n = Number(v);
      if (!Number.isInteger(n) || n < min || n > max) throw bad(`${what} must be a whole number from ${min} to ${max}.`);
      return n;
    };
    const voucherValidDays = whole(i.voucherValidDays, 1, 365, 'Valid days');
    const maxOrderSharePercent = whole(i.maxOrderSharePercent, 1, 100, 'The share of the order');
    const pos = (v: unknown) => (v == null || v === '' ? null : Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : (() => { throw bad('Limits must be whole numbers above 0.'); })());
    // PD-024 "Hatly credit" voucher: an amount of credit (FIXED), valid N days from the day it is given.
    const benefit = i.benefit === 'CREDIT' ? 'CREDIT' : 'DISCOUNT';
    if (benefit === 'CREDIT') {
      if (i.kind !== 'VOUCHER') throw bad('Hatly credit is given only as a voucher.', 'PROMO_CREDIT_KIND');
      if (i.discountType !== 'FIXED') throw bad('Hatly credit is an amount.', 'PROMO_CREDIT_AMOUNT');
      // Given to every customer (owner 2026-12-21): empty = until the deal ends.
      if (voucherValidDays == null && autoIssue !== 'ALL_CUSTOMERS') throw bad('Set for how many days the credit can be used.', 'PROMO_CREDIT_DAYS_REQUIRED');
    }
    // PD-024 delivery zones: single neighborhoods and / or whole zones (every neighborhood of the zone, also ones added later).
    const zoneIds = [...new Set((i.zoneIds ?? []).map(String))];
    if (zoneIds.some((z) => !/^[0-9a-f-]{36}$/i.test(z))) throw bad('Choose the neighborhoods from the list.', 'PROMO_ZONE_INVALID');
    if (zoneIds.length > 0) {
      const found = await this.ds.query(`SELECT count(*)::int AS n FROM delivery_zones WHERE id = ANY($1::uuid[])`, [zoneIds]);
      if (Number(found[0]?.n ?? 0) !== zoneIds.length) throw bad('One of the chosen neighborhoods does not exist.', 'PROMO_ZONE_INVALID');
    }
    const zoneKeys = [...new Set((i.zones ?? []).map((z) => `${String(z?.serviceAreaId ?? '').trim()}|${String(z?.zoneNameAr ?? '').trim()}`))];
    if (zoneKeys.some((k) => /^\||\|$/.test(k))) throw bad('Choose the zones from the list.', 'PROMO_ZONE_INVALID');
    // PD-027: stores paying a share of an items deal (1–100 % of the discount on their own items).
    let storeShares: Array<{ vendorBranchId: string; sharePercent: number }> | undefined;
    if (i.storeShares !== undefined && i.storeShares !== null) {
      if (!Array.isArray(i.storeShares) || i.storeShares.length > 100) throw bad('Choose up to 100 stores that share this deal.', 'PROMO_STORE_SHARE_INVALID');
      storeShares = i.storeShares.map((x) => ({ vendorBranchId: String(x?.vendorBranchId ?? ''), sharePercent: Number(x?.sharePercent) }));
      if (storeShares.length > 0 && (i.target !== 'ITEMS' || benefit !== 'DISCOUNT')) throw bad('Stores can share only a discount on items.', 'PROMO_STORE_SHARE_INVALID');
      if (storeShares.some((x) => !/^[0-9a-f-]{36}$/i.test(x.vendorBranchId) || !Number.isInteger(x.sharePercent) || x.sharePercent < 1 || x.sharePercent > 100)) {
        throw bad('Each store share is a whole percentage from 1 to 100.', 'PROMO_STORE_SHARE_INVALID');
      }
      if (new Set(storeShares.map((x) => x.vendorBranchId)).size !== storeShares.length) throw bad('A store is listed twice.', 'PROMO_STORE_SHARE_INVALID');
      if (storeShares.length > 0) {
        const found = await this.ds.query(`SELECT count(*)::int AS n FROM vendor_branches WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL`, [storeShares.map((x) => x.vendorBranchId)]);
        if (Number(found[0]?.n ?? 0) !== storeShares.length) throw bad('One of the chosen stores does not exist.', 'PROMO_STORE_SHARE_INVALID');
        // PD-047: a store pays a share only of a deal that reaches its items.
        if (i.scopeType === 'NONE') throw bad('A deal for the services only has no store items to share.', 'PROMO_STORE_SHARE_OUT_OF_SCOPE');
        if (i.scopeType === 'BRANCHES' && storeShares.some((x) => !scopeIds.includes(x.vendorBranchId))) {
          throw bad('A store that pays a share must be one of the chosen stores.', 'PROMO_STORE_SHARE_OUT_OF_SCOPE');
        }
        if (i.scopeType === 'SECTORS') {
          const [{ n }] = await this.ds.query(`SELECT count(*)::int AS n FROM vendor_branches WHERE id = ANY($1::uuid[]) AND marketplace_sector_id = ANY($2::uuid[])`, [storeShares.map((x) => x.vendorBranchId), scopeIds]);
          if (Number(n) !== storeShares.length) throw bad('A store that pays a share must be in one of the chosen sectors.', 'PROMO_STORE_SHARE_OUT_OF_SCOPE');
        }
      }
    }
    // Owner 2026-12-22: the announcement of a voucher (popup + push). Its four texts are required: the form fills them in from the voucher.
    const announce = i.kind === 'VOUCHER' && !!i.announce;
    if (i.announce && i.kind !== 'VOUCHER') throw bad('Only a voucher can be announced to customers.', 'PROMO_ANNOUNCE_KIND');
    const text = (x: unknown, max: number, what: string) => {
      const t = typeof x === 'string' ? x.trim() : '';
      if (!announce) return t || null;
      if (!t) throw bad(`Write the announcement ${what}.`, 'PROMO_ANNOUNCE_TEXT_REQUIRED');
      if (t.length > max) throw bad(`The announcement ${what} is longer than ${max} characters.`, 'PROMO_ANNOUNCE_TEXT_TOO_LONG');
      return t;
    };
    const announceTitleEn = text(i.announceTitleEn, 60, 'title (English)');
    const announceTitleAr = text(i.announceTitleAr, 60, 'title (Arabic)');
    const announceBodyEn = text(i.announceBodyEn, 240, 'message (English)');
    const announceBodyAr = text(i.announceBodyAr, 240, 'message (Arabic)');
    if (!announce && [announceTitleEn, announceTitleAr].some((t) => t && t.length > 60)) throw bad('The announcement title is longer than 60 characters.', 'PROMO_ANNOUNCE_TEXT_TOO_LONG');
    if (!announce && [announceBodyEn, announceBodyAr].some((t) => t && t.length > 240)) throw bad('The announcement message is longer than 240 characters.', 'PROMO_ANNOUNCE_TEXT_TOO_LONG');
    // PD-047: a deal for the services only must be able to apply — Hatly / Wasaly requests have no item price and use no Hatly credit.
    if (i.scopeType === 'NONE' && (i.target === 'ITEMS' || benefit === 'CREDIT')) {
      throw bad('A deal for the Hatly / Wasaly services only must be a delivery-fee discount.', 'PROMO_SERVICES_FEE_ONLY');
    }
    return {
      storeShares,
      benefit,
      announce, announceTitleEn, announceTitleAr, announceBodyEn, announceBodyAr,
      zoneIds,
      zoneKeys,
      name, nameAr: i.nameAr?.trim() || null, kind: i.kind, code, target: i.target, discountType: i.discountType, discountValue: value,
      maxDiscountMinor: pos(i.maxDiscountMinor), minSubtotalMinor: i.minSubtotalMinor == null || (i.minSubtotalMinor as unknown) === '' ? null : Math.max(0, Number(i.minSubtotalMinor)),
      scopeType: i.scopeType, scopeIds, appliesHatlyService, appliesWasallyService, startsAt, endsAt, perCustomerLimit: pos(i.perCustomerLimit), totalUsesLimit: pos(i.totalUsesLimit),
      budgetCapMinor: pos(i.budgetCapMinor), newCustomersOnly: !!i.newCustomersOnly, stackable: !!i.stackable,
      feeBearer: i.feeBearer === 'DRIVER' ? 'DRIVER' : 'HATLY',
      maxDeliveredOrders: pos(i.maxDeliveredOrders),
      autoIssue,
      voucherValidDays,
      maxOrderSharePercent,
      maxCodes: i.kind === 'VOUCHER' ? whole(i.maxCodes, 1, 1_000_000, 'The number of vouchers') : null,
    };
  }

  /** A credit deal's spent credit (its ledger) for the single-promotion responses; the list computes it in its own query. */
  private async withStoreShares(r: any) {
    if (!r || r.store_shares != null) return r;
    const [x] = await this.ds.query(`SELECT ${storeSharesSql('p')} FROM promotions p WHERE p.id = $1`, [r.id]);
    return { ...r, store_shares: x?.store_shares ?? {} };
  }

  private async saveStoreShares(promotionId: string, shares: Array<{ vendorBranchId: string; sharePercent: number }> | undefined) {
    if (shares === undefined) return;
    await this.ds.transaction(async (m) => {
      await m.query(`DELETE FROM promotion_store_shares WHERE promotion_id = $1`, [promotionId]);
      for (const sh of shares) {
        await m.query(`INSERT INTO promotion_store_shares (promotion_id, vendor_branch_id, share_percent) VALUES ($1, $2, $3)`, [promotionId, sh.vendorBranchId, sh.sharePercent]);
      }
    });
  }

  private async withCreditSpent(r: any) {
    if (!r || r.benefit !== 'CREDIT' || r.credit_spent_minor != null) return r;
    const [x] = await this.ds.query(
      `SELECT coalesce(-sum(e.amount_delta_minor), 0) AS n FROM hatly_credit_entries e JOIN promotion_codes c ON c.id = e.promotion_code_id WHERE c.promotion_id = $1`,
      [r.id],
    );
    return { ...r, credit_spent_minor: x?.n ?? 0 };
  }

  private view(r: any) {
    const rule = toRule(r);
    return {
      ...rule,
      // whole zones back in the shape the form sends them
      zones: (rule.zoneKeys ?? []).map((k) => ({ serviceAreaId: k.slice(0, k.indexOf('|')), zoneNameAr: k.slice(k.indexOf('|') + 1) })),
      storeShares: Object.entries(rule.storeShares ?? {}).map(([vendorBranchId, sharePercent]) => ({ vendorBranchId, sharePercent: Number(sharePercent) })),
      voucherValidDays: r.voucher_valid_days == null ? null : Number(r.voucher_valid_days), maxCodes: r.max_codes == null ? null : Number(r.max_codes),
      announce: !!r.announce, announceTitleEn: r.announce_title_en ?? null, announceTitleAr: r.announce_title_ar ?? null, announceBodyEn: r.announce_body_en ?? null, announceBodyAr: r.announce_body_ar ?? null,
      creditSpentMinor: r.credit_spent_minor == null ? null : num(r.credit_spent_minor), budgetLeftMinor: rule.budgetCapMinor == null ? null : Math.max(0, rule.budgetCapMinor - (r.credit_spent_minor != null ? num(r.credit_spent_minor) : rule.discountGivenMinor)), createdAt: r.created_at, updatedAt: r.updated_at };
  }
}

/** Unique voucher code: PREFIX-XXXX-XXXX from an alphabet without look-alikes (0/O, 1/I); ~8.5e11 combinations per prefix. */
const VOUCHER_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export function voucherCode(prefix: string): string {
  const part = () => Array.from({ length: 4 }, () => VOUCHER_ALPHABET[randomInt(VOUCHER_ALPHABET.length)]).join('');
  return `${prefix}-${part()}-${part()}`;
}
