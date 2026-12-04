import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { RequestContextService } from '../../common/request-context/request-context.service';
import Redis from 'ioredis';
import { randomInt } from 'crypto';
import { DataSource, EntityManager } from 'typeorm';
import { REDIS_CLIENT } from '../../common/redis/redis.constants';
import { Deal, dealStatuses, decide, isNewAccountDeal, OrderContextGroup, PromotionContext, PromotionDecision, PromotionRejection, PromotionRule } from './promotion-engine';

/** Wrong codes allowed per customer per hour before code entry is paused (guessing protection). */
export const PROMO_FAILED_ATTEMPTS_PER_HOUR = 10;
export const PROMO_FAILED_ATTEMPTS_PER_HOUR_PER_IP = 30;
/** Owner decision 2026-12-04: public codes have at least 6 characters (unique codes at least 10). Existing shorter codes keep working. */
export const MIN_PUBLIC_CODE_LENGTH = 6;

const num = (v: unknown) => (v == null ? 0 : Number(v));
const rows = <T>(r: unknown): T[] => (Array.isArray(r) && Array.isArray(r[0]) ? (r[0] as T[]) : (r as T[]));

function toRule(r: any): PromotionRule {
  return {
    id: r.id, name: r.name, nameAr: r.name_ar ?? null, kind: r.kind, code: r.code ?? null, target: r.target, discountType: r.discount_type,
    discountValue: num(r.discount_value), maxDiscountMinor: r.max_discount_minor == null ? null : num(r.max_discount_minor),
    minSubtotalMinor: r.min_subtotal_minor == null ? null : num(r.min_subtotal_minor), scopeType: r.scope_type, scopeIds: r.scope_ids ?? [],
    startsAt: new Date(r.starts_at), endsAt: new Date(r.ends_at), isActive: r.is_active, perCustomerLimit: r.per_customer_limit ?? null,
    totalUsesLimit: r.total_uses_limit ?? null, budgetCapMinor: r.budget_cap_minor == null ? null : num(r.budget_cap_minor),
    newCustomersOnly: r.new_customers_only, stackable: r.stackable, feeBearer: r.fee_bearer, usesCount: num(r.uses_count),
    discountGivenMinor: num(r.discount_given_minor),
    maxDeliveredOrders: r.max_delivered_orders == null ? null : Number(r.max_delivered_orders),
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
  scopeType: 'ALL' | 'SECTORS' | 'BRANCHES';
  scopeIds?: string[];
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
}

/**
 * Hatly promotions (owner decision 2026-11-27): loads candidates and the customer's history for the pure engine, records uses in the
 * same transaction as the order (rows locked, so limits and budgets hold under concurrent orders), reverses them when an order is
 * cancelled, slows down code guessing, and serves the admin screens.
 */
@Injectable()
export class PromotionsService {
  constructor(
    private readonly ds: DataSource,
    @Optional() @Inject(REDIS_CLIENT) private readonly redis?: Redis,
    @Optional() private readonly requestContext?: RequestContextService,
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
    const m = this.redis.multi();
    for (const { key } of this.failKeys(customerId)) m.incr(key).expire(key, 3600);
    await m.exec().catch(() => undefined);
  }

  /** The promotions of one order. In ORDER mode this customer's (and phone's) orders are serialized until the transaction ends. */
  async decideFor(
    manager: EntityManager,
    params: { customerId: string; groups: OrderContextGroup[]; deliveryFeeMinor: number | null; existingStoreDiscountMinor: number; code: string | null; lock: boolean },
  ): Promise<PromotionDecision> {
    const now = new Date();
    const deviceHash = this.device();
    // Placing an order: serialize this customer's (and this phone's) orders only. Campaigns are no longer locked for everyone; their
    // counters are updated with a "still room left" condition in redeem().
    if (params.lock) {
      await manager.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`promo-customer:${params.customerId}`]);
      if (deviceHash) await manager.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`promo-device:${deviceHash}`]);
    }
    if (deviceHash) {
      await manager.query(
        `INSERT INTO customer_devices (user_id, device_hash) VALUES ($1, $2) ON CONFLICT (user_id, device_hash) DO UPDATE SET last_seen_at = now()`,
        [params.customerId, deviceHash],
      );
    }
    const entered = params.code?.trim() || null;
    const list: any[] = await manager.query(
      `SELECT * FROM promotions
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
        `SELECT c.id AS code_id, c.code AS voucher_code, c.assigned_customer_id, c.redeemed_order_id, c.disabled_at AS code_disabled_at, b.disabled_at AS batch_disabled_at, p.*
           FROM promotion_codes c JOIN promotions p ON p.id = c.promotion_id LEFT JOIN promotion_code_batches b ON b.id = c.batch_id
          WHERE upper(c.code) = upper($1)`,
        [entered],
      );
      if (v) {
        if (v.code_disabled_at || v.batch_disabled_at) voucherReject = 'PROMO_NOT_ACTIVE';
        else if (v.redeemed_order_id) voucherReject = 'PROMO_CODE_USED';
        else if (v.assigned_customer_id && v.assigned_customer_id !== params.customerId) voucherReject = 'PROMO_CODE_NOT_YOURS';
        else {
          voucherCodeId = v.code_id;
          list.push({ ...v, kind: 'CODE', code: v.voucher_code });
        }
      }
    }
    // The customer's own vouchers, shown as "available" deals at checkout.
    const mine: any[] = await manager.query(
      `SELECT c.id AS code_id, c.code AS voucher_code, p.* FROM promotion_codes c JOIN promotions p ON p.id = c.promotion_id
         LEFT JOIN promotion_code_batches b ON b.id = c.batch_id
        WHERE c.assigned_customer_id = $1 AND c.redeemed_order_id IS NULL AND c.disabled_at IS NULL AND b.disabled_at IS NULL
          AND p.is_active AND p.ends_at > $2 ORDER BY p.ends_at`,
      [params.customerId, now],
    );
    if (list.length === 0 && mine.length === 0 && !voucherReject) {
      return { applied: [], itemsDiscountMinor: 0, deliveryFeeDiscountMinor: 0, deliveryFeeBearer: null, code: null, deals: [] };
    }
    if (voucherReject) enteredForEngine = null;
    const rules = list.map(toRule);
    const [c] = await manager.query(
      `SELECT u.is_phone_verified, u.promo_verified_at, u.promo_device_check_waived,
              (SELECT count(*) FROM orders o WHERE o.customer_id = u.id AND o.status::text <> 'CANCELLED' AND o.deleted_at IS NULL)::int AS live_orders,
              (SELECT count(*) FROM orders o WHERE o.customer_id = u.id AND o.status::text IN ('DELIVERED', 'COLLECTED') AND o.deleted_at IS NULL)::int AS delivered
         FROM users u WHERE u.id = $1`,
      [params.customerId],
    );
    const uses: Array<{ promotion_id: string; n: number }> = await manager.query(
      `SELECT promotion_id, count(*)::int AS n FROM promotion_redemptions WHERE customer_id = $1 AND reversed_at IS NULL AND promotion_id = ANY($2) GROUP BY promotion_id`,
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
        isNewCustomer: Number(c?.live_orders ?? 0) === 0,
        customerUses: Object.fromEntries(uses.map((u) => [u.promotion_id, Number(u.n)])),
        deliveredOrders: Number(c?.delivered ?? 0),
        promoVerified: !!c && (c.is_phone_verified === true || c.promo_verified_at != null),
        hasDevice: !!deviceHash,
        deviceCheckWaived: c?.promo_device_check_waived === true,
        deviceUsedElsewhere: Object.fromEntries(elsewhere.map((e) => [e.promotion_id, true])),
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
      const st = statuses.get(r.id)!;
      if (st.status === 'LOCKED' && !isVoucher && !actionable.includes(st.reason)) continue;
      // a voucher deal is "applied" only through its own code
      const appliedHere = st.status === 'APPLIED' && (!isVoucher || decision.code?.code?.toUpperCase() === r.code?.toUpperCase());
      out.push({
        promotionId: r.id, name: r.name, nameAr: r.nameAr, kind: isVoucher ? 'VOUCHER' : r.kind === 'AUTOMATIC' ? 'AUTOMATIC' : 'CODE', code: r.kind === 'AUTOMATIC' ? null : r.code,
        target: r.target, discountType: r.discountType, discountValue: r.discountValue, maxDiscountMinor: r.maxDiscountMinor, minSubtotalMinor: r.minSubtotalMinor,
        maxDeliveredOrders: r.maxDeliveredOrders, newCustomersOnly: r.newCustomersOnly, endsAt: r.endsAt.toISOString(),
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
  async redeem(manager: EntityManager, orderId: string, customerId: string, decision: PromotionDecision): Promise<void> {
    const deviceHash = this.device();
    let voucherPromotionId: string | null = null;
    if (decision.voucherCodeId) {
      // A unique code is used once, by the customer it belongs to (it becomes theirs if it was not claimed yet).
      const used = rows<{ promotion_id: string }>(
        await manager.query(
          `UPDATE promotion_codes SET redeemed_order_id = $2, redeemed_at = now(), assigned_customer_id = coalesce(assigned_customer_id, $3), assigned_at = coalesce(assigned_at, now())
            WHERE id = $1 AND redeemed_order_id IS NULL AND disabled_at IS NULL AND (assigned_customer_id IS NULL OR assigned_customer_id = $3)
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
            RETURNING id`,
          [a.promotionId, a.discountMinor],
        ),
      );
      if (took.length === 0) {
        throw new ConflictException({ message: `The offer "${a.name}" just ran out. Review your order and try again.`, details: { code: 'PROMO_JUST_RAN_OUT', promotionId: a.promotionId } });
      }
      await manager.query(
        `INSERT INTO promotion_redemptions (promotion_id, order_id, customer_id, target, discount_minor, fee_bearer, device_hash, promotion_code_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [a.promotionId, orderId, customerId, a.target, a.discountMinor, a.feeBearer, deviceHash, a.promotionId === voucherPromotionId ? decision.voucherCodeId : null],
      );
    }
  }

  /** Cancellation gives the uses back (once): the customer may use the code again, and limits / budget are restored. */
  async reverseForOrder(manager: EntityManager, orderId: string): Promise<void> {
    // a voucher used on a cancelled order goes back to its owner
    await manager.query(`UPDATE promotion_codes SET redeemed_order_id = NULL, redeemed_at = NULL WHERE redeemed_order_id = $1`, [orderId]);
    const reversed = rows<{ promotion_id: string; discount_minor: string }>(
      await manager.query(`UPDATE promotion_redemptions SET reversed_at = now() WHERE order_id = $1 AND reversed_at IS NULL RETURNING promotion_id, discount_minor`, [orderId]),
    );
    for (const r of reversed) {
      await manager.query(
        `UPDATE promotions SET uses_count = greatest(0, uses_count - 1), discount_given_minor = greatest(0, discount_given_minor - $2), updated_at = now() WHERE id = $1`,
        [r.promotion_id, num(r.discount_minor)],
      );
    }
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
      const [batch] = await m.query(
        `INSERT INTO promotion_code_batches (promotion_id, label, prefix, quantity, created_by_user_id) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [promotionId, label.slice(0, 120), prefix, quantity, actorId],
      );
      let made = 0;
      while (made < quantity) {
        const chunk = Array.from({ length: Math.min(500, quantity - made) }, () => voucherCode(prefix));
        const inserted = rows<{ id: string }>(
          await m.query(
            `INSERT INTO promotion_codes (promotion_id, batch_id, code, assigned_customer_id, assigned_at)
             SELECT $1, $2, c, $4::uuid, CASE WHEN $4::uuid IS NULL THEN NULL ELSE now() END FROM unnest($3::text[]) AS c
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

  /** The customer's vouchers (claimed or given, not used yet, deal still running) — "My vouchers" in the app. */
  async customerVouchers(customerId: string) {
    const r = await this.ds.query(
      `SELECT c.code, c.assigned_at, p.id AS promotion_id, p.name, p.name_ar, p.target, p.discount_type, p.discount_value, p.max_discount_minor,
              p.min_subtotal_minor, p.ends_at, p.scope_type
         FROM promotion_codes c JOIN promotions p ON p.id = c.promotion_id LEFT JOIN promotion_code_batches b ON b.id = c.batch_id
        WHERE c.assigned_customer_id = $1 AND c.redeemed_order_id IS NULL AND c.disabled_at IS NULL AND b.disabled_at IS NULL AND p.is_active AND p.ends_at > now()
        ORDER BY p.ends_at`,
      [customerId],
    );
    return r.map((v: any) => ({
      code: v.code, promotionId: v.promotion_id, name: v.name, nameAr: v.name_ar, target: v.target, discountType: v.discount_type, discountValue: num(v.discount_value),
      maxDiscountMinor: v.max_discount_minor == null ? null : num(v.max_discount_minor), minSubtotalMinor: v.min_subtotal_minor == null ? null : num(v.min_subtotal_minor),
      endsAt: v.ends_at, scopeType: v.scope_type, claimedAt: v.assigned_at,
    }));
  }

  /** A customer scans a voucher QR or types its code: it becomes theirs (nobody else can use it). Wrong codes count as guesses. */
  async claim(customerId: string, rawCode: string) {
    const code = String(rawCode ?? '').trim().toUpperCase();
    if (await this.tooManyFailedCodes(customerId)) throw new BadRequestException({ message: 'Too many wrong codes. Try again in an hour.', details: { code: 'PROMO_TOO_MANY_ATTEMPTS' } });
    const [v] = await this.ds.query(
      `SELECT c.id, c.assigned_customer_id, c.redeemed_order_id, c.disabled_at, b.disabled_at AS batch_disabled_at, p.is_active, p.ends_at
         FROM promotion_codes c JOIN promotions p ON p.id = c.promotion_id LEFT JOIN promotion_code_batches b ON b.id = c.batch_id WHERE upper(c.code) = $1`,
      [code],
    );
    if (!v) {
      await this.recordFailedCode(customerId);
      throw new NotFoundException({ message: 'This voucher code is not valid.', details: { code: 'PROMO_NOT_FOUND' } });
    }
    if (v.assigned_customer_id && v.assigned_customer_id !== customerId) throw new BadRequestException({ message: 'This voucher belongs to another customer.', details: { code: 'PROMO_CODE_NOT_YOURS' } });
    if (v.redeemed_order_id) throw new BadRequestException({ message: 'This voucher has already been used.', details: { code: 'PROMO_CODE_USED' } });
    if (v.disabled_at || v.batch_disabled_at || !v.is_active) throw new BadRequestException({ message: 'This voucher is no longer active.', details: { code: 'PROMO_NOT_ACTIVE' } });
    if (new Date(v.ends_at).getTime() <= Date.now()) throw new BadRequestException({ message: 'This voucher has expired.', details: { code: 'PROMO_EXPIRED' } });
    const took = rows<any>(
      await this.ds.query(
        `UPDATE promotion_codes SET assigned_customer_id = $2, assigned_at = coalesce(assigned_at, now()) WHERE id = $1 AND (assigned_customer_id IS NULL OR assigned_customer_id = $2) RETURNING id`,
        [v.id, customerId],
      ),
    );
    if (took.length === 0) throw new BadRequestException({ message: 'This voucher belongs to another customer.', details: { code: 'PROMO_CODE_NOT_YOURS' } });
    return (await this.customerVouchers(customerId)).find((x: any) => x.code.toUpperCase() === code) ?? { code };
  }

  // ---- admin ---------------------------------------------------------------------------------------------------------------------

  async list(): Promise<any[]> {
    const r = await this.ds.query(`SELECT * FROM promotions ORDER BY created_at DESC LIMIT 500`);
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
         starts_at, ends_at, per_customer_limit, total_uses_limit, budget_cap_minor, new_customers_only, stackable, fee_bearer, created_by_user_id, max_delivered_orders)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21) RETURNING *`,
      [v.name, v.nameAr, v.kind, v.code, v.target, v.discountType, v.discountValue, v.maxDiscountMinor, v.minSubtotalMinor, v.scopeType, v.scopeIds,
       v.startsAt, v.endsAt, v.perCustomerLimit, v.totalUsesLimit, v.budgetCapMinor, v.newCustomersOnly, v.stackable, v.feeBearer, actorUserId, v.maxDeliveredOrders],
    );
    return this.view(r);
  }

  /** Editing keeps the uses so far; the code cannot change once used (customers may have it), nor can the kind. */
  async update(id: string, input: PromotionInput): Promise<any> {
    const [cur] = await this.ds.query(`SELECT * FROM promotions WHERE id = $1`, [id]);
    if (!cur) throw new NotFoundException('Promotion not found.');
    const v = await this.validate(input, id);
    if (num(cur.uses_count) > 0 && ((v.code ?? null) !== (cur.code ?? null) || v.kind !== cur.kind || v.target !== cur.target)) {
      throw new BadRequestException({ message: 'This promotion has been used: its code, kind and target cannot change. Pause it and create a new one.', details: { code: 'PROMO_LOCKED_AFTER_USE' } });
    }
    const [r] = await this.ds.query(
      `UPDATE promotions SET name=$2, name_ar=$3, kind=$4, code=$5, target=$6, discount_type=$7, discount_value=$8, max_discount_minor=$9, min_subtotal_minor=$10,
         scope_type=$11, scope_ids=$12, starts_at=$13, ends_at=$14, per_customer_limit=$15, total_uses_limit=$16, budget_cap_minor=$17, new_customers_only=$18,
         stackable=$19, fee_bearer=$20, max_delivered_orders=$21, updated_at=now() WHERE id=$1 RETURNING *`,
      [id, v.name, v.nameAr, v.kind, v.code, v.target, v.discountType, v.discountValue, v.maxDiscountMinor, v.minSubtotalMinor, v.scopeType, v.scopeIds,
       v.startsAt, v.endsAt, v.perCustomerLimit, v.totalUsesLimit, v.budgetCapMinor, v.newCustomersOnly, v.stackable, v.feeBearer, v.maxDeliveredOrders],
    );
    return this.view(r);
  }

  async setActive(id: string, active: boolean): Promise<any> {
    const [r] = rows<any>(await this.ds.query(`UPDATE promotions SET is_active = $2, updated_at = now() WHERE id = $1 RETURNING *`, [id, active]));
    if (!r) throw new NotFoundException('Promotion not found.');
    return this.view(r);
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
    const scopeIds = i.scopeType === 'ALL' ? [] : [...new Set(i.scopeIds ?? [])];
    if (i.scopeType !== 'ALL' && scopeIds.length === 0) throw bad('Choose at least one sector or branch.', 'PROMO_SCOPE_EMPTY');
    const pos = (v: unknown) => (v == null || v === '' ? null : Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : (() => { throw bad('Limits must be whole numbers above 0.'); })());
    return {
      name, nameAr: i.nameAr?.trim() || null, kind: i.kind, code, target: i.target, discountType: i.discountType, discountValue: value,
      maxDiscountMinor: pos(i.maxDiscountMinor), minSubtotalMinor: i.minSubtotalMinor == null || (i.minSubtotalMinor as unknown) === '' ? null : Math.max(0, Number(i.minSubtotalMinor)),
      scopeType: i.scopeType, scopeIds, startsAt, endsAt, perCustomerLimit: pos(i.perCustomerLimit), totalUsesLimit: pos(i.totalUsesLimit),
      budgetCapMinor: pos(i.budgetCapMinor), newCustomersOnly: !!i.newCustomersOnly, stackable: !!i.stackable,
      feeBearer: i.feeBearer === 'DRIVER' ? 'DRIVER' : 'HATLY',
      maxDeliveredOrders: pos(i.maxDeliveredOrders),
    };
  }

  private view(r: any) {
    const rule = toRule(r);
    return { ...rule, budgetLeftMinor: rule.budgetCapMinor == null ? null : Math.max(0, rule.budgetCapMinor - rule.discountGivenMinor), createdAt: r.created_at, updatedAt: r.updated_at };
  }
}

/** Unique voucher code: PREFIX-XXXX-XXXX from an alphabet without look-alikes (0/O, 1/I); ~8.5e11 combinations per prefix. */
const VOUCHER_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export function voucherCode(prefix: string): string {
  const part = () => Array.from({ length: 4 }, () => VOUCHER_ALPHABET[randomInt(VOUCHER_ALPHABET.length)]).join('');
  return `${prefix}-${part()}-${part()}`;
}
