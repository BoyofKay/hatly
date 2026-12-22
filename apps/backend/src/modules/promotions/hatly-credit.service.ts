import { ConflictException, Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { inScope, inZone, OrderContextGroup, PromotionContext, PromotionRejection } from './promotion-engine';

/**
 * PD-024 "Hatly credit" (owner decisions 2026-12-05). A credit voucher (`promotions.benefit = 'CREDIT'`) gives its customer an amount
 * of credit — NOT wallet money: it cannot be withdrawn, it expires (the voucher's `expires_at`, N days after it was given), and it is
 * spent over several orders until it runs out.
 *
 *  - balance of one voucher = its promotion's amount (`discount_value`) + the sum of its ledger entries (`hatly_credit_entries`:
 *    SPEND < 0 on an order, RETURN > 0 when that order no longer needs it);
 *  - it pays the order's TOTAL, delivery fee included, after every discount and before the wallet; the stores' and the driver's
 *    amounts do not change (Hatly funds it, like a Hatly-borne discount, and the amount still to collect shrinks);
 *  - every voucher rule applies: minimum order (on the stores in scope), at most N % of the order, at most an amount per order, chosen
 *    sectors and delivery zones; one per customer and phone is enforced when it is taken (claim); no verified phone needed (owner 2026-12-22);
 *  - not for Hatly / Wasally requests, pickup orders, or an order whose total is not known yet;
 *  - owner decisions 2026-12-05: a PAUSED credit deal freezes the credit customers hold (it neither pays nor shows in My vouchers until
 *    the deal runs again; the voucher's own expiry keeps running); credit spent counts against the deal's budget (`budget_cap_minor`),
 *    so a voucher pays at most what is left of the budget; credit of an order whose delivery FAILED is not given back automatically.
 */
export interface CreditVoucher {
  codeId: string;
  code: string;
  promotionId: string;
  name: string;
  nameAr: string | null;
  balanceMinor: number;
  expiresAt: Date;
  minSubtotalMinor: number | null;
  maxOrderSharePercent: number | null;
  maxDiscountMinor: number | null;
  scopeType: 'ALL' | 'SECTORS' | 'BRANCHES' | 'NONE';
  appliesHatlyService?: boolean;
  appliesWasallyService?: boolean;
  scopeIds: string[];
  zoneIds: string[];
  zoneKeys: string[];
  /** Owner 2026-12-21: 'DELIVERY_FEE' = the credit pays only the delivery fee; otherwise the order total (items + delivery). */
  target?: 'ITEMS' | 'DELIVERY_FEE';
  /** What is left of the deal's budget (budget − credit spent by every customer); null = no budget. */
  budgetLeftMinor?: number | null;
}

export interface CreditUse {
  codeId: string;
  code: string;
  promotionId: string;
  name: string;
  nameAr: string | null;
  amountMinor: number;
}

export interface CreditPlan {
  /** Credit the customer holds (usable vouchers, before this order). */
  balanceMinor: number;
  appliedMinor: number;
  uses: CreditUse[];
  /** Why a held voucher pays nothing on this order (shown at checkout). */
  blocked: Array<{ code: string; reason: PromotionRejection | 'PROMO_CREDIT_NOT_FOR_ORDER'; shortByMinor?: number }>;
}

const num = (v: unknown) => (v == null ? 0 : Number(v));
const rows = <T>(r: unknown): T[] => (Array.isArray(r) && Array.isArray(r[0]) ? (r[0] as T[]) : (r as T[]));

/** Pure: how much of each voucher (soonest to expire first) pays this order. `payableMinor` = the order total after every discount. */
export function planCredit(
  vouchers: CreditVoucher[],
  ctx: { groups: OrderContextGroup[]; deliveryFeeMinor: number | null; promoVerified: boolean; deliveryZone: PromotionContext['deliveryZone'] },
  payableMinor: number,
): CreditPlan {
  const plan: CreditPlan = { balanceMinor: vouchers.reduce((s, v) => s + Math.max(0, v.balanceMinor), 0), appliedMinor: 0, uses: [], blocked: [] };
  let left = Math.max(0, payableMinor);
  const budgetLeft = new Map<string, number>(); // per deal, shrinking as this order's vouchers of the same deal take from it
  for (const v of [...vouchers].sort((a, b) => a.expiresAt.getTime() - b.expiresAt.getTime() || a.codeId.localeCompare(b.codeId))) {
    if (v.balanceMinor <= 0) continue;
    // Owner 2026-12-22: credit vouchers no longer need a verified phone (one per customer and per phone is enforced when given).
    if (!inZone(v, ctx.deliveryZone)) {
      plan.blocked.push({ code: v.code, reason: 'PROMO_NOT_IN_ZONE' });
      continue;
    }
    const groups = ctx.groups.filter((g) => inScope(v, g));
    if (groups.length === 0) {
      plan.blocked.push({ code: v.code, reason: 'PROMO_NOT_IN_SCOPE' });
      continue;
    }
    const scopedItems = groups.reduce((s, g) => s + Math.max(0, g.subtotalMinor ?? 0), 0);
    if (v.minSubtotalMinor != null && scopedItems < v.minSubtotalMinor) {
      plan.blocked.push({ code: v.code, reason: 'PROMO_MIN_SUBTOTAL', shortByMinor: v.minSubtotalMinor - scopedItems });
      continue;
    }
    // What this voucher may pay: its stores' items + the delivery fee (the whole order when every store is in scope); a delivery-fee
    // credit (owner 2026-12-21) pays the delivery fee only (after the delivery deal).
    const fee = Math.max(0, ctx.deliveryFeeMinor ?? 0);
    const base = Math.min(left, v.target === 'DELIVERY_FEE' ? fee : scopedItems + fee);
    let take = Math.min(v.balanceMinor, base);
    if (v.maxOrderSharePercent != null) take = Math.min(take, Math.floor((payableMinor * v.maxOrderSharePercent) / 100));
    if (v.maxDiscountMinor != null) take = Math.min(take, v.maxDiscountMinor);
    if (v.budgetLeftMinor != null) {
      const room = budgetLeft.get(v.promotionId) ?? Math.max(0, v.budgetLeftMinor);
      if (room <= 0) {
        plan.blocked.push({ code: v.code, reason: 'PROMO_BUDGET_EXHAUSTED' });
        continue;
      }
      take = Math.min(take, room);
      budgetLeft.set(v.promotionId, room - Math.max(0, take));
    }
    if (take <= 0) {
      if (left > 0) plan.blocked.push({ code: v.code, reason: 'PROMO_NOTHING_TO_DISCOUNT' });
      continue;
    }
    plan.uses.push({ codeId: v.codeId, code: v.code, promotionId: v.promotionId, name: v.name, nameAr: v.nameAr, amountMinor: take });
    plan.appliedMinor += take;
    left -= take;
  }
  return plan;
}

@Injectable()
export class HatlyCreditService {
  constructor(private readonly ds: DataSource) {}

  /**
   * The customer's usable credit vouchers with their balances. With `lock`, the voucher rows are locked (placing an order), so two orders
   * at once can never spend the same credit.
   */
  async vouchers(m: EntityManager | null, customerId: string, lock = false): Promise<CreditVoucher[]> {
    const db = m ?? this.ds.manager;
    if (lock) {
      await db.query(
        `SELECT c.id FROM promotion_codes c JOIN promotions p ON p.id = c.promotion_id
          WHERE c.assigned_customer_id = $1 AND p.benefit = 'CREDIT' ORDER BY c.id FOR UPDATE OF c`,
        [customerId],
      );
    }
    const r: any[] = await db.query(
      `SELECT c.id AS code_id, c.code, c.expires_at, p.id AS promotion_id, p.name, p.name_ar, p.min_subtotal_minor, p.max_order_share_percent,
              p.max_discount_minor, p.scope_type, p.scope_ids, p.zone_ids, p.zone_keys, p.target,
              CASE WHEN p.budget_cap_minor IS NULL THEN NULL
                   ELSE p.budget_cap_minor + coalesce((SELECT sum(e.amount_delta_minor) FROM hatly_credit_entries e
                                                         JOIN promotion_codes pc ON pc.id = e.promotion_code_id WHERE pc.promotion_id = p.id), 0) END AS budget_left,
              p.discount_value + coalesce((SELECT sum(e.amount_delta_minor) FROM hatly_credit_entries e WHERE e.promotion_code_id = c.id), 0) AS balance
         FROM promotion_codes c JOIN promotions p ON p.id = c.promotion_id LEFT JOIN promotion_code_batches b ON b.id = c.batch_id
        WHERE c.assigned_customer_id = $1 AND p.benefit = 'CREDIT' AND p.is_active AND c.disabled_at IS NULL AND b.disabled_at IS NULL
          AND c.expires_at IS NOT NULL AND c.expires_at > now()
        ORDER BY c.expires_at, c.id`,
      [customerId],
    );
    return r
      .map((v) => ({
        codeId: v.code_id,
        code: v.code,
        promotionId: v.promotion_id,
        name: v.name,
        nameAr: v.name_ar ?? null,
        balanceMinor: Math.max(0, num(v.balance)),
        expiresAt: new Date(v.expires_at),
        minSubtotalMinor: v.min_subtotal_minor == null ? null : num(v.min_subtotal_minor),
        maxOrderSharePercent: v.max_order_share_percent == null ? null : Number(v.max_order_share_percent),
        maxDiscountMinor: v.max_discount_minor == null ? null : num(v.max_discount_minor),
        scopeType: v.scope_type,
        scopeIds: v.scope_ids ?? [],
        zoneIds: v.zone_ids ?? [],
        zoneKeys: v.zone_keys ?? [],
        budgetLeftMinor: v.budget_left == null ? null : num(v.budget_left),
        target: v.target === 'DELIVERY_FEE' ? ('DELIVERY_FEE' as const) : ('ITEMS' as const),
      }))
      .filter((v) => v.balanceMinor > 0);
  }

  /** The credit plan of one order: the customer's vouchers (locked when placing the order), verification, then `planCredit`. */
  async planFor(
    m: EntityManager,
    params: { customerId: string; groups: OrderContextGroup[]; deliveryFeeMinor: number | null; deliveryZone: PromotionContext['deliveryZone']; payableMinor: number; lock: boolean },
  ): Promise<CreditPlan> {
    const vouchers = await this.vouchers(m, params.customerId, params.lock);
    if (vouchers.length === 0) return { balanceMinor: 0, appliedMinor: 0, uses: [], blocked: [] };
    const [u] = await m.query(`SELECT is_phone_verified, promo_verified_at FROM users WHERE id = $1`, [params.customerId]);
    const promoVerified = !!u && (u.is_phone_verified === true || u.promo_verified_at != null);
    return planCredit(vouchers, { groups: params.groups, deliveryFeeMinor: params.deliveryFeeMinor, promoVerified, deliveryZone: params.deliveryZone }, params.payableMinor);
  }

  /** Records what the order spends (inside the order's transaction; the vouchers were locked by `vouchers(…, lock)`). */
  async spend(m: EntityManager, orderId: string, customerId: string, uses: CreditUse[]): Promise<void> {
    // The deal's budget is shared by every customer: lock each deal (in a fixed order) and re-check it before spending.
    const byDeal = new Map<string, number>();
    for (const u of uses) byDeal.set(u.promotionId, (byDeal.get(u.promotionId) ?? 0) + u.amountMinor);
    for (const promotionId of [...byDeal.keys()].sort()) {
      const [d] = await m.query(
        `SELECT p.is_active, p.budget_cap_minor,
                coalesce((SELECT -sum(e.amount_delta_minor) FROM hatly_credit_entries e JOIN promotion_codes pc ON pc.id = e.promotion_code_id
                           WHERE pc.promotion_id = p.id), 0) AS spent
           FROM promotions p WHERE p.id = $1 FOR UPDATE OF p`,
        [promotionId],
      );
      if (!d || !d.is_active || (d.budget_cap_minor != null && num(d.spent) + byDeal.get(promotionId)! > num(d.budget_cap_minor))) {
        throw new ConflictException({ message: 'Your Hatly credit just changed. Review your order and try again.', details: { code: 'CREDIT_CHANGED' } });
      }
    }
    for (const u of uses) {
      const [b] = await m.query(
        `SELECT p.discount_value + coalesce((SELECT sum(e.amount_delta_minor) FROM hatly_credit_entries e WHERE e.promotion_code_id = c.id), 0) AS balance
           FROM promotion_codes c JOIN promotions p ON p.id = c.promotion_id WHERE c.id = $1 AND c.assigned_customer_id = $2`,
        [u.codeId, customerId],
      );
      if (!b || num(b.balance) < u.amountMinor) {
        throw new ConflictException({ message: 'Your Hatly credit just changed. Review your order and try again.', details: { code: 'CREDIT_CHANGED' } });
      }
      await m.query(
        `INSERT INTO hatly_credit_entries (customer_id, promotion_code_id, order_id, kind, amount_delta_minor, idempotency_key) VALUES ($1, $2, $3, 'SPEND', $4, $5)`,
        [customerId, u.codeId, orderId, -u.amountMinor, `credit-spend:${orderId}:${u.codeId}`],
      );
    }
  }

  /** Credit that still pays for this order (spent − returned). */
  async stillPayingMinor(m: EntityManager, orderId: string): Promise<number> {
    const [r] = await m.query(`SELECT coalesce(-sum(amount_delta_minor), 0) AS n FROM hatly_credit_entries WHERE order_id = $1`, [orderId]);
    return Math.max(0, num(r?.n));
  }

  /**
   * The order now needs at most `keepMinor` of credit (it was cancelled, or its total went down): the rest goes back to the vouchers it
   * came from (the latest-expiring first, so the customer keeps the longest-lived credit). Idempotent per `idempotencyKey`. Returns the
   * credit that still pays for the order.
   */
  async returnExcess(m: EntityManager, params: { orderId: string; customerId: string; keepMinor: number; idempotencyKey: string }): Promise<number> {
    const spent = rows<{ promotion_code_id: string; net: string; expires_at: Date }>(
      await m.query(
        `SELECT e.promotion_code_id, -sum(e.amount_delta_minor) AS net, max(c.expires_at) AS expires_at
           FROM hatly_credit_entries e JOIN promotion_codes c ON c.id = e.promotion_code_id
          WHERE e.order_id = $1 GROUP BY e.promotion_code_id ORDER BY max(c.expires_at) DESC, e.promotion_code_id`,
        [params.orderId],
      ),
    );
    let paying = spent.reduce((s, x) => s + Math.max(0, num(x.net)), 0);
    let excess = paying - Math.max(0, params.keepMinor);
    for (const x of spent) {
      if (excess <= 0) break;
      const back = Math.min(excess, Math.max(0, num(x.net)));
      if (back <= 0) continue;
      const key = `${params.idempotencyKey}:${x.promotion_code_id}`;
      const done = await m.query(
        `INSERT INTO hatly_credit_entries (customer_id, promotion_code_id, order_id, kind, amount_delta_minor, idempotency_key)
         VALUES ($1, $2, $3, 'RETURN', $4, $5) ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
        [params.customerId, x.promotion_code_id, params.orderId, back, key],
      );
      if (rows(done).length === 0) continue; // already returned under this key
      excess -= back;
      paying -= back;
    }
    return Math.max(0, paying);
  }
}
