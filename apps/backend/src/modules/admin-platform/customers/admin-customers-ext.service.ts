import { PromotionsService } from '../../promotions/promotions.service';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { RequestContextService } from '../../../common/request-context/request-context.service';
import { hideStaffNames } from '../staff/staff-name-policy';
import { DataSource } from 'typeorm';
import { WalletService } from '../../wallet/wallet.service';
import { WalletTransactionType } from '../../wallet/wallet-transaction-type.enum';
import { RefreshTokenStore } from '../../auth/refresh-token.store';
import { assertUuid, maskEmail, maskName, maskPhone, num, pageParams, returned } from '../common/platform-sql';

export const WALLET_ADJUSTMENT_REASONS = ['GOODWILL', 'SERVICE_FAILURE', 'PAYMENT_CORRECTION', 'PROMOTION_CORRECTION', 'OTHER'] as const;
const approvalThreshold = () => Number(process.env.WALLET_ADJUSTMENT_APPROVAL_THRESHOLD_MINOR ?? 5000);
const maxAdjustment = () => Number(process.env.WALLET_ADJUSTMENT_MAX_MINOR ?? 100000);

type RatingTarget = 'vendor' | 'driver' | 'product';
const RATING_TABLE: Record<RatingTarget, { table: string; owner: string; ownerTable: string; ownerCol: string }> = {
  vendor: { table: 'vendor_ratings', owner: 'vendor_branch_id', ownerTable: 'vendor_branches', ownerCol: 'id' },
  driver: { table: 'driver_ratings', owner: 'driver_id', ownerTable: 'drivers', ownerCol: 'id' },
  product: { table: 'product_ratings', owner: 'product_id', ownerTable: 'products', ownerCol: 'id' },
};

@Injectable()
export class AdminCustomersExtService {
  constructor(
    private readonly ds: DataSource,
    private readonly wallet: WalletService,
    private readonly refreshTokens: RefreshTokenStore,
    private readonly promotions: PromotionsService,
    @Optional() private readonly requestContext?: RequestContextService,
  ) {}

  private async customer(id: string) {
    assertUuid(id, 'id');
    const [u] = await this.ds.query(`SELECT id, full_name, phone, email, is_active, is_phone_verified, created_at FROM users WHERE id = $1 AND role = 'CUSTOMER' AND deleted_at IS NULL AND NOT is_system_account`, [id]);
    // PD-039: the External / Direct system accounts are never a customer an admin can activate, sign out or reveal.
    if (!u) throw new NotFoundException('Customer not found.');
    return u;
  }

  async summary(id: string, financial: boolean) {
    const u = await this.customer(id);
    const [o] = await this.ds.query(
      `SELECT count(*)::int AS orders, count(*) FILTER (WHERE status IN ('DELIVERED','COLLECTED'))::int AS delivered, count(*) FILTER (WHERE status = 'CANCELLED')::int AS cancelled,
              min(created_at) AS first_order, max(created_at) AS last_order FROM orders WHERE customer_id = $1`,
      [id],
    );
    const [notes] = await this.ds.query(`SELECT count(*)::int AS n FROM customer_notes WHERE customer_user_id = $1`, [id]);
    const [loy] = await this.ds.query(`SELECT coalesce(sum(points_delta), 0)::int AS points FROM loyalty_points_transactions WHERE customer_id = $1`, [id]);
    const out: Record<string, unknown> = {
      id: u.id, isActive: u.is_active, isPhoneVerified: u.is_phone_verified, registeredAt: new Date(u.created_at).toISOString(),
      orders: o.orders, delivered: o.delivered, cancelled: o.cancelled, firstOrderAt: o.first_order, lastOrderAt: o.last_order, notes: notes.n, loyaltyPoints: loy.points,
    };
    if (financial) {
      const [v] = await this.ds.query(
        `SELECT coalesce(sum(s.subtotal_minor), 0)::bigint AS gmv FROM order_vendor_segments s JOIN orders o ON o.id = s.order_id WHERE o.customer_id = $1 AND s.status <> 'CANCELLED' AND o.status IN ('DELIVERED','COLLECTED')`,
        [id],
      );
      out.lifetimeValueMinor = num(v.gmv);
      out.walletBalanceMinor = await this.wallet.getBalance(id);
    }
    return out;
  }

  async walletLedger(id: string, q: { page?: string | number; limit?: string | number }) {
    await this.customer(id);
    const { page, limit, offset } = pageParams(q);
    const [{ total }] = await this.ds.query(`SELECT count(*)::int AS total FROM wallet_transactions WHERE customer_id = $1`, [id]);
    const rows = await this.ds.query(
      `SELECT t.id, t.created_at, t.type, t.amount_delta_minor, t.reason, t.order_id, o.order_number FROM wallet_transactions t LEFT JOIN orders o ON o.id = t.order_id
        WHERE t.customer_id = $1 ORDER BY t.created_at DESC, t.id DESC LIMIT ${limit} OFFSET ${offset}`,
      [id],
    );
    return { balanceMinor: await this.wallet.getBalance(id), items: rows.map((r: any) => ({ id: r.id, createdAt: new Date(r.created_at).toISOString(), type: r.type, amountMinor: num(r.amount_delta_minor), reason: r.reason, orderId: r.order_id, orderNumber: r.order_number })), page, limit, total };
  }

  async loyalty(id: string, q: { page?: string | number; limit?: string | number }) {
    await this.customer(id);
    const { page, limit, offset } = pageParams(q);
    const [{ total, points }] = await this.ds.query(`SELECT count(*)::int AS total, coalesce(sum(points_delta), 0)::int AS points FROM loyalty_points_transactions WHERE customer_id = $1`, [id]);
    const rows = await this.ds.query(`SELECT id, created_at, type, points_delta, order_id FROM loyalty_points_transactions WHERE customer_id = $1 ORDER BY created_at DESC, id DESC LIMIT ${limit} OFFSET ${offset}`, [id]);
    return { points, items: rows.map((r: any) => ({ id: r.id, createdAt: new Date(r.created_at).toISOString(), type: r.type, points: r.points_delta, orderId: r.order_id })), page, limit, total };
  }

  async addresses(id: string, pii: boolean) {
    await this.customer(id);
    const rows = await this.ds.query(`SELECT id, label, line1, governorate, city, is_default FROM addresses WHERE customer_id = $1 AND deleted_at IS NULL ORDER BY is_default DESC, created_at`, [id]);
    return rows.map((r: any) => ({ id: r.id, label: r.label, line1: pii ? r.line1 : null, governorate: r.governorate, city: r.city, isDefault: r.is_default, masked: !pii }));
  }

  async ratingsOf(id: string) {
    await this.customer(id);
    const rows = await this.ds.query(
      `SELECT 'vendor' AS target, id, stars, comment, created_at, hidden_at FROM vendor_ratings WHERE customer_id = $1
       UNION ALL SELECT 'driver', id, stars, comment, created_at, hidden_at FROM driver_ratings WHERE customer_id = $1
       UNION ALL SELECT 'product', id, stars, comment, created_at, hidden_at FROM product_ratings WHERE customer_id = $1 ORDER BY created_at DESC LIMIT 100`,
      [id],
    );
    return rows.map((r: any) => ({ target: r.target, id: r.id, stars: r.stars, comment: r.comment, createdAt: new Date(r.created_at).toISOString(), hidden: Boolean(r.hidden_at) }));
  }

  async couponsOf(id: string) {
    await this.customer(id);
    const rows = await this.ds.query(
      `SELECT c.id, c.created_at, c.discount_applied_minor, c.is_reversed, c.reversed_at, o.name AS offer_name, o.coupon_code, ord.order_number
         FROM offer_consumptions c JOIN offers o ON o.id = c.offer_id LEFT JOIN orders ord ON ord.id = c.order_id WHERE c.customer_id = $1 ORDER BY c.created_at DESC LIMIT 100`,
      [id],
    );
    return rows.map((r: any) => ({ id: r.id, createdAt: new Date(r.created_at).toISOString(), offerName: r.offer_name, couponCode: r.coupon_code, orderNumber: r.order_number, discountMinor: num(r.discount_applied_minor), reversed: r.is_reversed }));
  }

  // ---------------------------------------------------------------- notes / block / reveal

  async notes(id: string) {
    await this.customer(id);
    const rows = await this.ds.query(`SELECT n.id, n.body, n.created_at, n.author_user_id, u.full_name FROM customer_notes n JOIN users u ON u.id = n.author_user_id WHERE n.customer_user_id = $1 ORDER BY n.created_at DESC`, [id]);
    await hideStaffNames((sql: string, params?: unknown[]) => this.ds.query(sql, params), this.requestContext, rows, [['author_user_id', 'full_name']]);
    return rows.map((r: any) => ({ id: r.id, body: r.body, createdAt: new Date(r.created_at).toISOString(), authorName: r.full_name }));
  }

  async addNote(id: string, body: string, authorId: string) {
    await this.customer(id);
    const text = (body ?? '').trim();
    if (!text || text.length > 1000) throw new BadRequestException({ message: 'A note must be 1–1000 characters.', details: { code: 'VALIDATION_FAILED' } });
    const [row] = await this.ds.query(`INSERT INTO customer_notes (customer_user_id, author_user_id, body) VALUES ($1,$2,$3) RETURNING id, created_at`, [id, authorId, text]);
    return { id: row.id, createdAt: new Date(row.created_at).toISOString() };
  }

  /** Block = the existing `is_active` flag (already refused at login) + the customer's refresh session is revoked. */
  /**
   * Promotions verification (owner decision 2026-12-04, PD-020; PD-034 2026-12-11). A new sign-up is verified by an SMS code or by our
   * team (Operations call it, or meet the customer); only verified customers get deals meant for new accounts. With SMS on, this
   * "To verify" list holds only those who did not verify by code — the exceptions. Each row says how the person was verified and
   * whether "Remove verification" works for them, and how many OTHER accounts used the same phone (device).
   */
  async promoVerificationQueue(q: { status?: string; page?: string | number; limit?: string | number }) {
    const limit = Math.min(100, Math.max(1, Number(q.limit) || 50));
    const page = Math.max(1, Number(q.page) || 1);
    const pending = (q.status ?? 'PENDING') !== 'VERIFIED';
    const where = `u.role = 'CUSTOMER' AND NOT u.is_system_account AND u.deleted_at IS NULL AND ${pending ? 'u.promo_verified_at IS NULL AND NOT u.is_phone_verified' : '(u.promo_verified_at IS NOT NULL OR u.is_phone_verified)'}`;
    const items = await this.ds.query(
      `SELECT u.id, u.full_name, u.phone, u.created_at, u.is_active, u.promo_verified_at, u.promo_verification_method, u.promo_device_check_waived,
              u.is_phone_verified, u.phone_verified_via,
              (SELECT count(DISTINCT d2.user_id)::int FROM customer_devices d JOIN customer_devices d2 ON d2.device_hash = d.device_hash AND d2.user_id <> d.user_id
                WHERE d.user_id = u.id) AS accounts_on_same_device,
              (SELECT count(*)::int FROM orders o WHERE o.customer_id = u.id AND o.deleted_at IS NULL) AS orders
         FROM users u WHERE ${where} ORDER BY u.created_at DESC LIMIT $1 OFFSET $2`,
      [limit, (page - 1) * limit],
    );
    const [{ total }] = await this.ds.query(`SELECT count(*)::int AS total FROM users u WHERE ${where}`);
    return {
      page, limit, total,
      items: items.map((r: any) => {
        const verifiedBy = verifiedByOf(r);
        return {
          id: r.id, fullName: r.full_name, phone: r.phone, createdAt: r.created_at, isActive: r.is_active, orders: r.orders,
          promoVerifiedAt: r.promo_verified_at, promoVerificationMethod: r.promo_verification_method, deviceCheckWaived: r.promo_device_check_waived,
          accountsOnSameDevice: r.accounts_on_same_device,
          // V6: how the person was verified, and whether "Remove verification" can undo it (an SMS code cannot be undone by us).
          verifiedBy,
          canRemoveVerification: verifiedBy === 'OPS_CALL' || verifiedBy === 'FIELD_SALES' || verifiedBy === 'HISTORY',
        };
      }),
    };
  }

  /**
   * Verifying a new sign-up also gives them any running welcome voucher (same transaction: both happen or neither).
   * V4 (PD-034): "Verified (called)" (OPS_CALL) also marks the PHONE verified — Operations reached this exact number. "Verified (met in
   * person)" (FIELD_SALES) gives deals only. Removing works only for our team's own marks; a phone verified by SMS code stays verified
   * (V6: 409 VERIFIED_BY_SMS). Removing an OPS_CALL also clears the phone mark that it set. Vouchers already given stay.
   */
  async setPromoVerified(id: string, verified: boolean, method: string | undefined, actorId: string): Promise<{ verified: boolean; welcomeVouchers: string[] }> {
    await this.customer(id);
    const m = ['OPS_CALL', 'FIELD_SALES'].includes(String(method)) ? method : 'OPS_CALL';
    return this.ds.transaction(async (tx) => {
      // One verification of this customer at a time (two staff, or the same row in a bulk run and a single click).
      await tx.query(`SELECT 1 FROM users WHERE id = $1 FOR UPDATE`, [id]);
      if (!verified) {
        const [u] = await tx.query(`SELECT is_phone_verified, phone_verified_via, promo_verified_at FROM users WHERE id = $1`, [id]);
        if (u?.is_phone_verified && u.phone_verified_via !== 'OPS_CALL') {
          throw new ConflictException({ message: 'This customer verified their phone by SMS code; that cannot be removed.', details: { code: 'VERIFIED_BY_SMS' } });
        }
        await tx.query(
          `UPDATE users SET promo_verified_at = NULL, promo_verification_method = NULL, promo_verified_by_user_id = NULL,
                  is_phone_verified = CASE WHEN phone_verified_via = 'OPS_CALL' THEN false ELSE is_phone_verified END,
                  phone_verified_at = CASE WHEN phone_verified_via = 'OPS_CALL' THEN NULL ELSE phone_verified_at END,
                  phone_verified_via = CASE WHEN phone_verified_via = 'OPS_CALL' THEN NULL ELSE phone_verified_via END,
                  updated_at = now() WHERE id = $1`,
          [id],
        );
        return { verified: false, welcomeVouchers: [] };
      }
      await tx.query(
        `UPDATE users SET promo_verified_at = coalesce(promo_verified_at, now()), promo_verification_method = coalesce(promo_verification_method, $2), promo_verified_by_user_id = coalesce(promo_verified_by_user_id, $3), updated_at = now() WHERE id = $1`,
        [id, m, actorId],
      );
      if (m === 'OPS_CALL') {
        await tx.query(
          `UPDATE users SET is_phone_verified = true, phone_verified_via = 'OPS_CALL', phone_verified_at = now(), updated_at = now() WHERE id = $1 AND NOT is_phone_verified`,
          [id],
        );
      }
      const welcomeVouchers = await this.promotions.issueWelcomeVouchers(tx, id);
      return { verified: true, welcomeVouchers };
    });
  }

  /**
   * V7 (PD-034): verify several ticked customers at once (at most 100, one page). Each customer is handled on its own — its own
   * transaction, the same rules and welcome voucher as a single verification — so one failure (already verified, deleted meanwhile…)
   * never stops the rest. Returns a summary. The caller audits every verification with the staff member's name.
   */
  async bulkPromoVerify(ids: string[], method: string | undefined, actorId: string) {
    const unique = [...new Set(ids)].slice(0, 100);
    const results: Array<{ id: string; ok: boolean; vouchers: number; skippedReason?: string }> = [];
    for (const id of unique) {
      try {
        const [u] = await this.ds.query(`SELECT promo_verified_at, is_phone_verified FROM users WHERE id = $1 AND role = 'CUSTOMER' AND deleted_at IS NULL`, [id]);
        if (!u) { results.push({ id, ok: false, vouchers: 0, skippedReason: 'NOT_FOUND' }); continue; }
        if (u.promo_verified_at || u.is_phone_verified) { results.push({ id, ok: false, vouchers: 0, skippedReason: 'ALREADY_VERIFIED' }); continue; }
        const r = await this.setPromoVerified(id, true, method, actorId);
        results.push({ id, ok: true, vouchers: r.welcomeVouchers.length });
      } catch (error) {
        results.push({ id, ok: false, vouchers: 0, skippedReason: 'ERROR' });
      }
    }
    return {
      verified: results.filter((r) => r.ok).length,
      vouchersGiven: results.reduce((n, r) => n + r.vouchers, 0),
      skipped: results.filter((r) => !r.ok).map((r) => ({ id: r.id, reason: r.skippedReason! })),
      results,
    };
  }

  async setDeviceCheckWaived(id: string, waived: boolean): Promise<{ waived: boolean }> {
    await this.customer(id);
    await this.ds.query(`UPDATE users SET promo_device_check_waived = $2, updated_at = now() WHERE id = $1`, [id, waived]);
    return { waived };
  }

  async setBlocked(id: string, blocked: boolean, reason: string): Promise<{ changed: boolean }> {
    const u = await this.customer(id);
    if (!reason || reason.trim().length < 5) throw new BadRequestException({ message: 'A reason is required (at least 5 characters).', details: { code: 'VALIDATION_FAILED' } });
    const wantActive = !blocked;
    if (u.is_active === wantActive) return { changed: false };
    await this.ds.query(`UPDATE users SET is_active = $2, updated_at = now() WHERE id = $1 AND role = 'CUSTOMER'`, [id, wantActive]);
    if (blocked) await this.refreshTokens.revoke(id);
    return { changed: true };
  }

  /** PD-032: ends every device's session of the customer at once (a lost phone); they sign in again with their password. */
  async signOutEverywhere(id: string): Promise<{ signedOut: true }> {
    await this.customer(id);
    await this.ds.query(`UPDATE users SET session_version = session_version + 1, updated_at = now() WHERE id = $1 AND role = 'CUSTOMER'`, [id]);
    await this.refreshTokens.revoke(id);
    return { signedOut: true };
  }

  async reveal(id: string, field: string) {
    const u = await this.customer(id);
    if (field === 'PHONE') return { field, value: u.phone };
    if (field === 'EMAIL') return { field, value: u.email };
    if (field === 'ADDRESS') {
      const [a] = await this.ds.query(`SELECT line1, city, governorate FROM addresses WHERE customer_id = $1 AND deleted_at IS NULL ORDER BY is_default DESC, created_at LIMIT 1`, [id]);
      return { field, value: a ? [a.line1, a.city, a.governorate].filter(Boolean).join(', ') : null };
    }
    throw new BadRequestException({ message: 'field must be PHONE, EMAIL or ADDRESS.', details: { code: 'VALIDATION_FAILED' } });
  }

  // ---------------------------------------------------------------- wallet adjustments (two-person control)

  /**
   * An adjustment at or below the threshold is applied immediately by a user who holds MANAGE_CUSTOMER_WALLET; above it, it waits for a
   * DIFFERENT admin holding WALLET_ADJUST_APPROVE. Either way the money moves ONLY through the wallet ledger (an ADJUSTMENT row keyed by
   * the adjustment id, so a retry can never apply it twice) and a debit can never take the wallet below zero.
   */
  async requestAdjustment(customerId: string, input: { amountMinor: number; reasonCode: string; note?: string }, actor: { id: string }, idempotencyKey: string) {
    await this.customer(customerId);
    if (!Number.isInteger(input.amountMinor) || input.amountMinor === 0) throw new BadRequestException({ message: 'amountMinor must be a non-zero integer.', details: { code: 'VALIDATION_FAILED' } });
    if (Math.abs(input.amountMinor) > maxAdjustment()) throw new BadRequestException({ message: `An adjustment may not exceed ${maxAdjustment()} minor units.`, details: { code: 'ADJUSTMENT_TOO_LARGE' } });
    if (!(WALLET_ADJUSTMENT_REASONS as readonly string[]).includes(input.reasonCode)) throw new BadRequestException({ message: 'Choose a reason.', details: { code: 'VALIDATION_FAILED' } });
    if (input.note && input.note.length > 300) throw new BadRequestException({ message: 'The note is limited to 300 characters.', details: { code: 'VALIDATION_FAILED' } });

    const existing = (await this.ds.query(`SELECT * FROM wallet_adjustments WHERE idempotency_key = $1`, [idempotencyKey]))[0];
    const same = (r: any) => r.customer_user_id === customerId && num(r.amount_minor) === input.amountMinor && r.reason_code === input.reasonCode;
    if (existing) {
      if (!same(existing)) throw new ConflictException({ message: 'This Idempotency-Key was already used for a different adjustment.', details: { code: 'IDEMPOTENCY_CONFLICT' } });
      return { adjustment: this.adjView(existing), replayed: true };
    }
    let row: any;
    try {
      [row] = await this.ds.query(
        `INSERT INTO wallet_adjustments (customer_user_id, amount_minor, reason_code, note, requested_by_user_id, idempotency_key) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [customerId, input.amountMinor, input.reasonCode, input.note ?? null, actor.id, idempotencyKey],
      );
    } catch (error: any) {
      if (error?.code === '23505') {
        const winner = (await this.ds.query(`SELECT * FROM wallet_adjustments WHERE idempotency_key = $1`, [idempotencyKey]))[0];
        if (winner && same(winner)) return { adjustment: this.adjView(winner), replayed: true };
      }
      throw error;
    }
    if (Math.abs(input.amountMinor) <= approvalThreshold()) {
      const applied = await this.apply(row.id, actor.id, 'Applied immediately (at or below the approval threshold).');
      return { adjustment: applied, replayed: false, requiresApproval: false };
    }
    return { adjustment: this.adjView(row), replayed: false, requiresApproval: true };
  }

  private adjView(r: any) {
    return { id: r.id, customerId: r.customer_user_id, amountMinor: num(r.amount_minor), reasonCode: r.reason_code, note: r.note, status: r.status, requestedBy: r.requested_by_user_id, decidedBy: r.decided_by_user_id, decidedAt: r.decided_at, decisionNote: r.decision_note, createdAt: new Date(r.created_at).toISOString(), approvalThresholdMinor: approvalThreshold() };
  }

  private async apply(adjustmentId: string, decidedBy: string, decisionNote: string) {
    return this.ds.transaction(async (m) => {
      const [adj] = await m.query(`SELECT * FROM wallet_adjustments WHERE id = $1 FOR UPDATE`, [adjustmentId]);
      if (!adj) throw new NotFoundException('Adjustment not found.');
      if (adj.status !== 'PENDING') throw new ConflictException({ message: `This adjustment is already ${adj.status}.`, details: { code: 'ALREADY_DECIDED' } });
      await this.wallet.lockCustomerWallet(adj.customer_user_id, m);
      if (num(adj.amount_minor) < 0) {
        const balance = await this.wallet.getBalance(adj.customer_user_id, m);
        if (balance + num(adj.amount_minor) < 0) throw new ConflictException({ message: 'This debit would take the customer wallet below zero.', details: { code: 'INSUFFICIENT_WALLET_BALANCE', balanceMinor: balance } });
      }
      const tx = await this.wallet.recordTransaction({ customerId: adj.customer_user_id, amountDeltaMinor: num(adj.amount_minor), type: WalletTransactionType.ADJUSTMENT, idempotencyKey: `wallet-adjustment:${adj.id}`, reason: `${adj.reason_code}${adj.note ? `: ${adj.note}` : ''}`.slice(0, 300), createdByUserId: decidedBy }, m);
      const [row] = returned(await m.query(`UPDATE wallet_adjustments SET status = 'APPLIED', decided_by_user_id = $2, decided_at = now(), decision_note = $3, wallet_transaction_id = $4, updated_at = now() WHERE id = $1 RETURNING *`, [adj.id, decidedBy, decisionNote.slice(0, 300), tx.id]));
      return this.adjView(row);
    });
  }

  async listAdjustments(q: { status?: string; page?: string | number; limit?: string | number }) {
    const { page, limit, offset } = pageParams(q);
    const params: unknown[] = [];
    let where = 'true';
    if (q.status) { params.push(q.status); where = `a.status = $1`; }
    const [{ total }] = await this.ds.query(`SELECT count(*)::int AS total FROM wallet_adjustments a WHERE ${where}`, params);
    const rows = await this.ds.query(
      `SELECT a.*, c.full_name AS customer_name, r.full_name AS requested_by_name, d.full_name AS decided_by_name FROM wallet_adjustments a
         JOIN users c ON c.id = a.customer_user_id JOIN users r ON r.id = a.requested_by_user_id LEFT JOIN users d ON d.id = a.decided_by_user_id
        WHERE ${where} ORDER BY a.created_at DESC LIMIT ${limit} OFFSET ${offset}`,
      params,
    );
    await hideStaffNames((sql: string, params?: unknown[]) => this.ds.query(sql, params), this.requestContext, rows, [['requested_by_user_id', 'requested_by_name'], ['decided_by_user_id', 'decided_by_name']]);
    return { items: rows.map((r: any) => ({ ...this.adjView(r), customerName: r.customer_name, requestedByName: r.requested_by_name, decidedByName: r.decided_by_name })), page, limit, total };
  }

  async decideAdjustment(id: string, decision: 'APPROVE' | 'REJECT', actor: { id: string }, note?: string) {
    assertUuid(id, 'id');
    const [adj] = await this.ds.query(`SELECT * FROM wallet_adjustments WHERE id = $1`, [id]);
    if (!adj) throw new NotFoundException('Adjustment not found.');
    if (adj.requested_by_user_id === actor.id) throw new ForbiddenException({ message: 'You cannot decide an adjustment you requested.', details: { code: 'FOUR_EYES' } });
    if (decision === 'APPROVE') return { adjustment: await this.apply(id, actor.id, note ?? 'Approved.') };
    if (!note || note.trim().length < 5) throw new BadRequestException({ message: 'A reason is required to reject (at least 5 characters).', details: { code: 'VALIDATION_FAILED' } });
    const [row] = returned(await this.ds.query(`UPDATE wallet_adjustments SET status = 'REJECTED', decided_by_user_id = $2, decided_at = now(), decision_note = $3, updated_at = now() WHERE id = $1 AND status = 'PENDING' RETURNING *`, [id, actor.id, note.slice(0, 300)]));
    if (!row) throw new ConflictException({ message: 'This adjustment is already decided.', details: { code: 'ALREADY_DECIDED' } });
    return { adjustment: this.adjView(row) };
  }

  // ---------------------------------------------------------------- ratings moderation (hide, never delete; counters recomputed)

  async listRatings(q: { target?: string; hidden?: string; stars?: string; page?: string | number; limit?: string | number }) {
    const { page, limit, offset } = pageParams(q);
    const targets: RatingTarget[] = q.target ? [q.target as RatingTarget] : ['vendor', 'driver', 'product'];
    for (const t of targets) if (!RATING_TABLE[t]) throw new BadRequestException({ message: 'target must be vendor, driver or product.', details: { code: 'VALIDATION_FAILED' } });
    const parts = targets.map((t) => {
      const c = RATING_TABLE[t];
      const label = t === 'vendor' ? `(SELECT b.name FROM vendor_branches b WHERE b.id = r.${c.owner})` : t === 'driver' ? `(SELECT u.full_name FROM drivers d JOIN users u ON u.id = d.user_id WHERE d.id = r.${c.owner})` : `(SELECT p.name FROM products p WHERE p.id = r.${c.owner})`;
      return `SELECT '${t}' AS target, r.id, r.stars, r.comment, r.created_at, r.hidden_at, r.hidden_reason, r.customer_id, ${label} AS subject FROM ${c.table} r WHERE r.deleted_at IS NULL`;
    });
    let wrapped = `SELECT * FROM (${parts.join(' UNION ALL ')}) x WHERE true`;
    const params: unknown[] = [];
    if (q.hidden === 'true') wrapped += ' AND x.hidden_at IS NOT NULL';
    if (q.hidden === 'false') wrapped += ' AND x.hidden_at IS NULL';
    if (q.stars) { params.push(Number(q.stars)); wrapped += ` AND x.stars = $${params.length}`; }
    const [{ total }] = await this.ds.query(`SELECT count(*)::int AS total FROM (${wrapped}) c`, params);
    const rows = await this.ds.query(`${wrapped} ORDER BY x.created_at DESC, x.id LIMIT ${limit} OFFSET ${offset}`, params);
    return { items: rows.map((r: any) => ({ target: r.target, id: r.id, stars: r.stars, comment: r.comment, subject: r.subject, createdAt: new Date(r.created_at).toISOString(), hidden: Boolean(r.hidden_at), hiddenReason: r.hidden_reason, customerId: r.customer_id })), page, limit, total };
  }

  async setRatingHidden(target: string, id: string, hidden: boolean, reason: string | undefined, actorId: string) {
    const c = RATING_TABLE[target as RatingTarget];
    if (!c) throw new BadRequestException({ message: 'target must be vendor, driver or product.', details: { code: 'VALIDATION_FAILED' } });
    assertUuid(id, 'id');
    if (hidden && (!reason || reason.trim().length < 5)) throw new BadRequestException({ message: 'A reason is required to hide a rating (at least 5 characters).', details: { code: 'VALIDATION_FAILED' } });
    return this.ds.transaction(async (m) => {
      const [r] = await m.query(`SELECT * FROM ${c.table} WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id]);
      if (!r) throw new NotFoundException('Rating not found.');
      if (Boolean(r.hidden_at) === hidden) return { changed: false };
      await m.query(
        hidden ? `UPDATE ${c.table} SET hidden_at = now(), hidden_by_user_id = $2, hidden_reason = $3 WHERE id = $1` : `UPDATE ${c.table} SET hidden_at = NULL, hidden_by_user_id = NULL, hidden_reason = NULL WHERE id = $1`,
        hidden ? [id, actorId, reason!.slice(0, 300)] : [id],
      );
      // The denormalised counters are recomputed from the VISIBLE ratings in the same transaction (never incremented/decremented).
      await m.query(
        `UPDATE ${c.ownerTable} o SET rating_count = s.n, rating_sum_stars = s.total FROM
           (SELECT count(*)::int AS n, coalesce(sum(stars), 0)::int AS total FROM ${c.table} WHERE ${c.owner} = $1 AND deleted_at IS NULL AND hidden_at IS NULL) s
         WHERE o.${c.ownerCol} = $1`,
        [r[c.owner]],
      );
      return { changed: true };
    });
  }

  masked(u: { full_name: string | null; phone: string; email: string | null }) {
    return { fullName: maskName(u.full_name), phone: maskPhone(u.phone), email: maskEmail(u.email) };
  }
}

/** V6: how a customer was verified — an SMS code, our team's call, a meeting in person, or the one-off history mark. Null = not verified. */
export function verifiedByOf(r: { is_phone_verified?: boolean; phone_verified_via?: string | null; promo_verified_at?: unknown; promo_verification_method?: string | null }):
  'SMS' | 'OPS_CALL' | 'FIELD_SALES' | 'HISTORY' | null {
  if (r.is_phone_verified && r.phone_verified_via !== 'OPS_CALL') return 'SMS';
  if (r.promo_verified_at) {
    const m = r.promo_verification_method;
    return m === 'FIELD_SALES' || m === 'HISTORY' ? m : 'OPS_CALL';
  }
  return r.is_phone_verified ? 'OPS_CALL' : null;
}
