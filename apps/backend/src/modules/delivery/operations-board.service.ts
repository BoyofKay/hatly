import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type Redis from 'ioredis';
import { REDIS_CLIENT } from '../../common/redis/redis.constants';
import { DataSource } from 'typeorm';
import { storesPaused } from '../../common/branch-availability';
import { AdminDispatchService } from './admin-dispatch.service';
import { ACTIVE_DRIVER_ORDER_STATUSES } from './driver-capacity';

const num = (v: unknown) => (v == null ? null : Number(v));
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);

/** Same figure the Control Tower and the ops alerts use for "the store has not accepted" (approved initial value). */
export const STORE_ACCEPT_ALERT_MINUTES = 5;
/** How many "needs a driver" orders get a suggested driver per board read (the ranking is a real query each). */
const SUGGESTION_LIMIT = 25;
/**
 * Load test 2026-12-08: every open Operations screen refreshes every 10 s and re-ranked the drivers for up to 25 waiting orders, one
 * after another — the board was the slowest screen and grew slower exactly when orders piled up. Suggestions are advice only (the
 * operator chooses; automatic dispatch always ranks afresh), so they are shared between screens and server copies for 10 s.
 */
const SUGGESTION_TTL_SECONDS = 10;
const SUGGESTION_CONCURRENCY = 4;
type Suggestion = { id: string; name: string; active: number; capacity: number };
/** The newest live orders the board carries; when there are more, the response says so (never silently cut). */
export const BOARD_LIMIT = 500;
const LIVE = `o.deleted_at IS NULL
          AND o.status IN ('PENDING','CONFIRMED','PREPARING','READY_FOR_PICKUP','ASSIGNED_TO_DRIVER','PICKED_UP','ON_THE_WAY')`;

export type BoardReason =
  | 'FAILED_DELIVERY' | 'STORE_NOT_ACCEPTED' | 'DRIVER_OFFLINE' | 'NEEDS_DRIVER' | 'VERIFY_TRANSFER' | 'NEW'
  | 'DRIVER_NOT_ACKNOWLEDGED' | 'PREPARATION_LATE' | 'READY_FOR_CUSTOMER' | 'PREPARING' | 'WITH_DRIVER';

/** Higher = more urgent. Display ordering only — no business rule is defined here. */
const SCORE: Record<BoardReason, number> = {
  FAILED_DELIVERY: 100, STORE_NOT_ACCEPTED: 95, DRIVER_OFFLINE: 92, NEEDS_DRIVER: 90, VERIFY_TRANSFER: 85, NEW: 80,
  DRIVER_NOT_ACKNOWLEDGED: 75, PREPARATION_LATE: 70, READY_FOR_CUSTOMER: 50, PREPARING: 30, WITH_DRIVER: 10,
};

/**
 * The Operations board (stage 1 of the Admin simplification, 2026-11-13): every live order in ONE list, most urgent first, each with WHY it is
 * on the list and the facts needed to do the next step from the row itself (the store parts and their status, the driver, a suggested driver).
 * Read-only. Every action the page offers is an existing endpoint (on-behalf segment transitions, assign/reassign) with its own permission
 * check; nothing here decides or changes anything. R2: a manual-transfer order that is not verified yet shows "verify the transfer" and no
 * store actions.
 */
@Injectable()
export class OperationsBoardService {
  constructor(
    private readonly ds: DataSource,
    private readonly dispatch: AdminDispatchService,
    @Optional() @Inject(REDIS_CLIENT) private readonly redis?: Redis,
  ) {}

  private readonly logger = new Logger(OperationsBoardService.name);

  /** Driver suggestions per order: shared copies from Redis when fresh, the rest ranked a few at a time. A Redis failure only means ranking afresh. */
  async suggestionsFor(orderIds: string[]): Promise<Map<string, Suggestion[]>> {
    const out = new Map<string, Suggestion[]>();
    if (orderIds.length === 0) return out;
    const key = (id: string) => `ops:board:suggest:${id}`;
    if (this.redis) {
      try {
        const cached = await this.redis.mget(...orderIds.map(key));
        cached.forEach((v, i) => { if (v) out.set(orderIds[i], JSON.parse(v)); });
      } catch (e) {
        this.logger.warn(`Board suggestions cache unavailable: ${(e as Error).message}`);
      }
    }
    const missing = orderIds.filter((id) => !out.has(id));
    for (let i = 0; i < missing.length; i += SUGGESTION_CONCURRENCY) {
      await Promise.all(missing.slice(i, i + SUGGESTION_CONCURRENCY).map(async (id) => {
        out.set(id, await this.dispatch.suggestDrivers(id, 3).catch(() => []));
      }));
    }
    if (this.redis && missing.length > 0) {
      try {
        const m = this.redis.multi();
        for (const id of missing) m.set(key(id), JSON.stringify(out.get(id)), 'EX', SUGGESTION_TTL_SECONDS);
        await m.exec();
      } catch { /* the next refresh ranks again */ }
    }
    return out;
  }

  async board(opts: { withSuggestions?: boolean } = {}) {
    const rows: any[] = await this.ds.query(
      `SELECT o.id, o.order_number, o.status, o.fulfillment_type, o.payment_method, o.total_minor, o.amount_due_minor, o.created_at,
              o.requires_price_confirmation, o.price_confirmation_due_at, o.price_confirmed_at, o.price_acknowledgement_only, o.price_ready_at, o.external_kind,
              o.delivery_address_snapshot ->> 'areaLabel' AS area, o.delivery_address_snapshot ->> 'line1' AS line1,
              (SELECT p.status FROM payments p WHERE p.order_id = o.id ORDER BY p.created_at DESC LIMIT 1) AS payment_status,
              d.id AS delivery_id, d.driver_id, d.assigned_at, d.acknowledged_at, d.accept_deadline_at, u.full_name AS driver_name, u.phone AS driver_phone,
              dr.is_online AS driver_online,
              EXISTS (SELECT 1 FROM ops_alerts a WHERE a.order_id = o.id AND a.category = 'DRIVER_OFFLINE' AND a.resolved_at IS NULL) AS driver_offline_alert,
              (SELECT coalesce(json_agg(json_build_object('id', e.id, 'status', e.status, 'type', e.type, 'priority', e.priority) ORDER BY e.created_at), '[]'::json)
                 FROM order_exceptions e WHERE e.order_id = o.id AND e.status NOT IN ('RESOLVED','WITHDRAWN')) AS exceptions,
              (SELECT coalesce(json_agg(a.reason ORDER BY a.created_at), '[]'::json)
                 FROM dispatch_alerts a WHERE a.order_id = o.id AND a.resolved_at IS NULL AND a.deleted_at IS NULL) AS open_dispatch_alerts,
              coalesce((o.address_check->>'review')::boolean, false) AS address_review,
              (SELECT coalesce(json_agg(json_build_object(
                  'id', s.id, 'status', s.status, 'groupType', s.group_type, 'vendorName', v.name, 'vendorNameAr', v.name_ar, 'branchName', b.name,
                  'placeName', s.ad_hoc_place_name_snapshot, 'createdAt', s.created_at, 'expectedReadyAt', s.expected_ready_at, 'subtotalMinor', s.subtotal_minor
                ) ORDER BY s.created_at), '[]'::json)
                 FROM order_vendor_segments s LEFT JOIN vendor_branches b ON b.id = s.vendor_branch_id LEFT JOIN vendors v ON v.id = b.vendor_id
                WHERE s.order_id = o.id AND s.deleted_at IS NULL) AS segments
         FROM orders o
         LEFT JOIN deliveries d ON d.order_id = o.id AND d.deleted_at IS NULL
         LEFT JOIN drivers dr ON dr.id = d.driver_id
         LEFT JOIN users u ON u.id = dr.user_id
        WHERE ${LIVE}
        ORDER BY o.created_at DESC
        LIMIT ${BOARD_LIMIT}`,
    );
    const [{ total }] = await this.ds.query(`SELECT count(*)::int AS total FROM orders o WHERE ${LIVE}`);
    const now = Date.now();
    const items = rows.map((r) => {
      const segments = (r.segments ?? []) as any[];
      const live = segments.filter((s) => s.status !== 'CANCELLED');
      const unverifiedTransfer = r.payment_method === 'MANUAL_TRANSFER' && r.payment_status !== 'PAID';
      const pending = live.filter((s) => s.status === 'PENDING');
      const lateAccept = pending.some((s) => now - Date.parse(s.createdAt) > STORE_ACCEPT_ALERT_MINUTES * 60_000);
      const lateReady = live.some((s) => ['CONFIRMED', 'PREPARING'].includes(s.status) && s.expectedReadyAt && Date.parse(s.expectedReadyAt) < now);
      const withDriver = ACTIVE_DRIVER_ORDER_STATUSES.includes(r.status);
      const assignedButReleased = r.status === 'READY_FOR_PICKUP'; // a delivery row may still name a released driver — not "with" them
      let reason: BoardReason;
      if (r.status === 'FAILED_DELIVERY') reason = 'FAILED_DELIVERY';
      else if (unverifiedTransfer && ['PENDING', 'CONFIRMED', 'PREPARING'].includes(r.status)) reason = 'VERIFY_TRANSFER';
      else if (lateAccept) reason = 'STORE_NOT_ACCEPTED';
      else if (withDriver && r.driver_offline_alert) reason = 'DRIVER_OFFLINE';
      else if (r.status === 'READY_FOR_PICKUP' && r.fulfillment_type === 'DELIVERY') reason = 'NEEDS_DRIVER';
      else if (r.status === 'READY_FOR_PICKUP') reason = 'READY_FOR_CUSTOMER';
      else if (pending.length > 0) reason = 'NEW';
      else if (r.status === 'ASSIGNED_TO_DRIVER' && !r.acknowledged_at && r.accept_deadline_at && Date.parse(r.accept_deadline_at) < now) reason = 'DRIVER_NOT_ACKNOWLEDGED';
      else if (lateReady) reason = 'PREPARATION_LATE';
      else if (withDriver) reason = 'WITH_DRIVER';
      else reason = 'PREPARING';
      return {
        id: r.id, orderNumber: r.order_number, status: r.status, fulfillmentType: r.fulfillment_type, paymentMethod: r.payment_method,
        paymentStatus: r.payment_status ?? null, unverifiedTransfer, totalMinor: num(r.total_minor), amountDueMinor: num(r.amount_due_minor),
        createdAt: iso(r.created_at), area: r.area ?? r.line1 ?? null,
        // UAT 2026-11-29 (PC-02): an order waiting for its price (Operations) or for the customer's acceptance cannot be accepted yet.
        // PD-037: an order not held for acceptance still needs Operations to enter its price.
        externalKind: r.external_kind ?? null, // PD-039: External / Direct order label
        priceHold: r.requires_price_confirmation && !r.price_confirmed_at ? (r.price_confirmation_due_at ? 'AWAITING_CUSTOMER' : 'PRICE_NEEDED') : r.price_acknowledgement_only && !r.price_ready_at ? 'PRICE_NEEDED' : null, // PD-038: never held — price to enter, or the customer's acceptance
        priceDueAt: iso(r.price_confirmation_due_at),
        // PD-050: the address may not match the neighborhood it was priced on — check it before the order goes out.
        addressReview: Boolean(r.address_review) && !withDriver,
        // Secondary facts are independent from the primary display priority (and do not grant action eligibility).
        storeAcceptanceLate: lateAccept, preparationLate: lateReady,
        exceptions: r.exceptions ?? [], openDispatchAlerts: r.open_dispatch_alerts ?? [],
        reason, score: SCORE[reason],
        segments: segments.map((s) => ({ ...s, createdAt: iso(s.createdAt), expectedReadyAt: iso(s.expectedReadyAt), subtotalMinor: num(s.subtotalMinor) })),
        driver: r.driver_id && !assignedButReleased
          ? { id: r.driver_id, name: r.driver_name, phone: r.driver_phone, online: Boolean(r.driver_online), acknowledgedAt: iso(r.acknowledged_at), assignedAt: iso(r.assigned_at) }
          : null,
        suggestedDrivers: [] as Suggestion[],
      };
    });
    items.sort((a, b) => b.score - a.score || Date.parse(a.createdAt!) - Date.parse(b.createdAt!));

    if (opts.withSuggestions !== false) {
      const needing = items.filter((i) => i.reason === 'NEEDS_DRIVER').slice(0, SUGGESTION_LIMIT);
      const suggestions = await this.suggestionsFor(needing.map((i) => i.id));
      for (const item of needing) item.suggestedDrivers = suggestions.get(item.id) ?? [];
    }
    const counts: Record<string, number> = {};
    for (const i of items) counts[i.reason] = (counts[i.reason] ?? 0) + 1;
    // PD-049: "Pause all stores" is on — the board says so, so nobody forgets it.
    const storesPausedNow = await storesPaused(this.ds);
    return { items, counts, totalLive: total, truncated: total > items.length, storesPaused: storesPausedNow, generatedAt: new Date(now).toISOString() };
  }

  /**
   * Stage 4 (2026-11-14): "Stores now" — every branch that has a store part to act on right now (not accepted yet, accepted, preparing,
   * ready and waiting for the driver), with how late it is and who to call (the branch's active staff accounts — a branch has no phone of
   * its own). Read-only; the same timing figures as the board (STORE_ACCEPT_ALERT_MINUTES, expected-ready time). Ad-hoc Hatly Service
   * parts have no branch and stay on the board only. The actions the page offers are the existing on-behalf segment transitions.
   */
  async storesNow() {
    const rows: any[] = await this.ds.query(
      `SELECT b.id AS branch_id, b.name AS branch_name, b.is_open, b.acceptance_mode, v.name AS vendor_name, v.name_ar AS vendor_name_ar,
              s.id AS segment_id, s.status AS segment_status, s.created_at AS segment_created_at, s.expected_ready_at, s.subtotal_minor,
              o.id AS order_id, o.order_number, o.status AS order_status, o.fulfillment_type, o.payment_method,
              o.requires_price_confirmation, o.price_confirmation_due_at, o.price_confirmed_at, o.price_acknowledgement_only, o.price_ready_at, o.external_kind,
              (SELECT p.status FROM payments p WHERE p.order_id = o.id ORDER BY p.created_at DESC LIMIT 1) AS payment_status
         FROM order_vendor_segments s
         JOIN orders o ON o.id = s.order_id AND o.deleted_at IS NULL
         JOIN vendor_branches b ON b.id = s.vendor_branch_id
         JOIN vendors v ON v.id = b.vendor_id
        WHERE s.deleted_at IS NULL
          AND s.status IN ('PENDING','CONFIRMED','PREPARING','READY_FOR_PICKUP')
          AND o.status IN ('PENDING','CONFIRMED','PREPARING','READY_FOR_PICKUP','ASSIGNED_TO_DRIVER')
        ORDER BY s.created_at DESC
        LIMIT ${BOARD_LIMIT}`,
    );
    // the newest parts when there are more than the limit (as the board); then oldest first inside each store
    rows.reverse();
    const [{ total }] = await this.ds.query(
      `SELECT count(*)::int AS total FROM order_vendor_segments s JOIN orders o ON o.id = s.order_id AND o.deleted_at IS NULL
        WHERE s.deleted_at IS NULL AND s.vendor_branch_id IS NOT NULL AND s.status IN ('PENDING','CONFIRMED','PREPARING','READY_FOR_PICKUP')
          AND o.status IN ('PENDING','CONFIRMED','PREPARING','READY_FOR_PICKUP','ASSIGNED_TO_DRIVER')`,
    );
    const branchIds = [...new Set(rows.map((r) => r.branch_id))];
    const staff: any[] = branchIds.length
      ? await this.ds.query(
          `SELECT st.vendor_branch_id AS branch_id, u.full_name AS name, u.phone, u.role
             FROM vendor_staff st JOIN users u ON u.id = st.user_id
            WHERE st.vendor_branch_id = ANY($1) AND st.deleted_at IS NULL AND u.deleted_at IS NULL AND u.is_active
            ORDER BY (u.role = 'VENDOR_MANAGER') DESC, u.full_name`,
          [branchIds],
        )
      : [];
    const now = Date.now();
    const stores = new Map<string, any>();
    for (const r of rows) {
      let st = stores.get(r.branch_id);
      if (!st) {
        st = {
          branchId: r.branch_id, branchName: r.branch_name, vendorName: r.vendor_name, vendorNameAr: r.vendor_name_ar ?? null,
          isOpen: Boolean(r.is_open), acceptanceMode: r.acceptance_mode,
          contacts: staff.filter((c) => c.branch_id === r.branch_id).slice(0, 3).map((c) => ({ name: c.name, phone: c.phone, role: c.role })),
          counts: { notAccepted: 0, lateAccept: 0, preparing: 0, latePreparation: 0, ready: 0 },
          oldestWaitingAt: null as string | null,
          parts: [] as any[],
        };
        stores.set(r.branch_id, st);
      }
      const created = new Date(r.segment_created_at).toISOString();
      const lateAccept = r.segment_status === 'PENDING' && now - Date.parse(created) > STORE_ACCEPT_ALERT_MINUTES * 60_000;
      const latePreparation = ['CONFIRMED', 'PREPARING'].includes(r.segment_status) && r.expected_ready_at != null && Date.parse(r.expected_ready_at) < now;
      if (r.segment_status === 'PENDING') {
        st.counts.notAccepted++;
        if (!st.oldestWaitingAt) st.oldestWaitingAt = created;
      }
      if (lateAccept) st.counts.lateAccept++;
      if (['CONFIRMED', 'PREPARING'].includes(r.segment_status)) st.counts.preparing++;
      if (latePreparation) st.counts.latePreparation++;
      if (r.segment_status === 'READY_FOR_PICKUP') st.counts.ready++;
      st.parts.push({
        segmentId: r.segment_id, status: r.segment_status, createdAt: created, expectedReadyAt: iso(r.expected_ready_at), subtotalMinor: num(r.subtotal_minor),
        orderId: r.order_id, orderNumber: r.order_number, orderStatus: r.order_status, fulfillmentType: r.fulfillment_type,
        // R2: no store action before a manual transfer is verified — the page shows "verify the transfer" instead
        unverifiedTransfer: r.payment_method === 'MANUAL_TRANSFER' && r.payment_status !== 'PAID',
        // PD-037: an order not held for acceptance still needs Operations to enter its price.
        externalKind: r.external_kind ?? null, // PD-039: External / Direct order label
        priceHold: r.requires_price_confirmation && !r.price_confirmed_at ? (r.price_confirmation_due_at ? 'AWAITING_CUSTOMER' : 'PRICE_NEEDED') : r.price_acknowledgement_only && !r.price_ready_at ? 'PRICE_NEEDED' : null, // PD-038: never held — price to enter, or the customer's acceptance
        lateAccept, latePreparation,
      });
    }
    const list = [...stores.values()].sort((a, b) =>
      b.counts.lateAccept - a.counts.lateAccept || b.counts.latePreparation - a.counts.latePreparation || b.counts.notAccepted - a.counts.notAccepted
      || (a.oldestWaitingAt ?? '~').localeCompare(b.oldestWaitingAt ?? '~') || a.vendorName.localeCompare(b.vendorName));
    return { stores: list, acceptAlertMinutes: STORE_ACCEPT_ALERT_MINUTES, totalParts: total, truncated: total > rows.length, generatedAt: new Date(now).toISOString() };
  }
}
