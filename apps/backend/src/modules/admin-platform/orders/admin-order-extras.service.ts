import { BadRequestException, ConflictException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { RequestContextService } from '../../../common/request-context/request-context.service';
import { hideStaffNames } from '../staff/staff-name-policy';
import { DataSource } from 'typeorm';
import { Order } from '../../orders/entities/order.entity';
import { OrderVendorSegment } from '../../orders/entities/order-vendor-segment.entity';
import { OrderStatus } from '../../orders/order-status.enum';
import { OrderVendorSegmentStatus } from '../../orders/order-vendor-segment-status.enum';
import { OrderStateMachineService } from '../../orders/order-state-machine.service';
import { Role } from '../../../common/enums/role.enum';
import { assertUuid, num } from '../common/platform-sql';
import { DriverFailedDeliveryReason } from '../../delivery/driver-failed-delivery-reason.enum';

export const ADMIN_CANCEL_REASONS = ['CUSTOMER_REQUEST', 'VENDOR_UNAVAILABLE', 'OUT_OF_STOCK', 'PAYMENT_ISSUE', 'FRAUD_SUSPECTED', 'OPERATIONAL_ISSUE', 'OTHER', 'PAYMENT_NOT_VERIFIED', 'PRICE_NOT_CONFIRMED', 'PRICE_DECLINED'] as const;
export type AdminCancelReason = (typeof ADMIN_CANCEL_REASONS)[number];

/**
 * States in which the order state machine lets an ADMIN cancel. R3 (2026-11-06): until the driver picks the goods up — including
 * ASSIGNED_TO_DRIVER (the driver is freed and Operations alerted). After pickup the failed-delivery / return-to-office flow applies.
 */
export const ADMIN_CANCELLABLE_STATUSES: string[] = [OrderStatus.PENDING, OrderStatus.CONFIRMED, OrderStatus.PREPARING, OrderStatus.READY_FOR_PICKUP, OrderStatus.ASSIGNED_TO_DRIVER];

/** F-07 (owner 2026-12-10): Operations may record a failed delivery for the driver — only once the goods are with the driver. */
export const ADMIN_FAILABLE_STATUSES: string[] = [OrderStatus.PICKED_UP, OrderStatus.ON_THE_WAY];

@Injectable()
export class AdminOrderExtrasService {
  constructor(
    private readonly ds: DataSource,
    private readonly stateMachine: OrderStateMachineService,
    @Optional() private readonly requestContext?: RequestContextService,
  ) {}

  /**
   * Administrative cancellation through the SAME state machine the customer path uses — so stock/flash-sale restoration, the refund
   * (wallet / manual-transfer obligation / pending entitlement), PD-014/PD-015 discount & coupon restoration and the post-commit
   * effects are exactly the ordinary cancellation's. Segments (by id) are locked before the order, as in the customer path, so a vendor
   * or a concurrent driver assignment cannot interleave. The Dashboard never computes any money; the response reports what happened.
   */
  async cancel(orderId: string, actor: { id: string | null; role: string }, reasonCode: AdminCancelReason, reasonText?: string) {
    assertUuid(orderId, 'orderId');
    if (!ADMIN_CANCEL_REASONS.includes(reasonCode)) {
      throw new BadRequestException({ message: 'Choose a cancellation reason.', details: { code: 'VALIDATION_FAILED' } });
    }
    if (reasonText && reasonText.length > 500) throw new BadRequestException({ message: 'The reason text is limited to 500 characters.', details: { code: 'VALIDATION_FAILED' } });
    const visible = await this.ds.getRepository(Order).findOne({ where: { id: orderId } });
    if (!visible) throw new NotFoundException('Order not found.');

    let afterCommit: (() => Promise<void>) | undefined;
    await this.ds.transaction(async (manager) => {
      const segments = await manager.find(OrderVendorSegment, { where: { orderId }, order: { id: 'ASC' }, lock: { mode: 'pessimistic_write' } });
      const order = await manager.findOne(Order, { where: { id: orderId }, lock: { mode: 'pessimistic_write' } });
      if (!order) throw new NotFoundException('Order not found.');
      if (order.status === OrderStatus.CANCELLED) {
        throw new ConflictException({ message: 'This order is already cancelled.', details: { code: 'ORDER_ALREADY_CANCELLED' } });
      }
      if (!ADMIN_CANCELLABLE_STATUSES.includes(order.status)) {
        throw new ConflictException({
          message: `This order is ${order.status} and can no longer be cancelled from here. After the driver picked it up, use the failed-delivery resolution.`,
          details: { code: 'STATE_CONFLICT', status: order.status },
        });
      }
      const cancelled = await this.stateMachine.transitionInTransaction(manager, {
        orderId,
        to: OrderStatus.CANCELLED,
        actorRole: actor.role as Role,
        actorUserId: actor.id ?? undefined,
        cancellationReason: `${reasonCode}${reasonText?.trim() ? `: ${reasonText.trim()}` : ''}`,
      });
      afterCommit = cancelled.afterCommit;
      const stillActive = segments.filter((s) => s.status !== OrderVendorSegmentStatus.CANCELLED).map((s) => s.id);
      if (stillActive.length > 0) {
        await manager.createQueryBuilder().update(OrderVendorSegment).set({ status: OrderVendorSegmentStatus.CANCELLED }).where('id IN (:...ids)', { ids: stillActive }).execute();
      }
    });
    await afterCommit!();
    return this.cancellationOutcome(orderId);
  }

  /**
   * F-07 (owner 2026-12-10): record a failed delivery on the driver's behalf (the driver's phone is off, the app fails…). The SAME state
   * machine transition the driver uses — same metadata (reason, failedAt), same driver release and Operations alert — and the same
   * controlled reason list as the driver app, with an optional note. No money moves here: the refund decision stays on the Failed
   * Deliveries page (failed-delivery-resolution), exactly as for a driver-reported failure.
   */
  async failDelivery(orderId: string, actor: { id: string | null; role: string }, reasonCode: DriverFailedDeliveryReason, note?: string) {
    assertUuid(orderId, 'orderId');
    if (!Object.values(DriverFailedDeliveryReason).includes(reasonCode)) {
      throw new BadRequestException({ message: 'Choose why the delivery failed.', details: { code: 'INVALID_FAILURE_REASON', allowed: Object.values(DriverFailedDeliveryReason) } });
    }
    const text = typeof note === 'string' ? note.trim() : '';
    if (text.length > 500) throw new BadRequestException({ message: 'The note is limited to 500 characters.', details: { code: 'VALIDATION_FAILED' } });
    if (reasonCode === DriverFailedDeliveryReason.OTHER && !text) {
      throw new BadRequestException({ message: 'Write what happened when the reason is "Other".', details: { code: 'NOTE_REQUIRED' } });
    }
    let afterCommit: (() => Promise<void>) | undefined;
    await this.ds.transaction(async (manager) => {
      const order = await manager.findOne(Order, { where: { id: orderId }, lock: { mode: 'pessimistic_write' } });
      if (!order) throw new NotFoundException('Order not found.');
      if (!ADMIN_FAILABLE_STATUSES.includes(order.status)) {
        throw new ConflictException({
          message: `This order is ${order.status}. A failed delivery can be recorded only after the driver picked the order up and before it is delivered.`,
          details: { code: 'STATE_CONFLICT', status: order.status },
        });
      }
      const failed = await this.stateMachine.transitionInTransaction(manager, {
        orderId,
        to: OrderStatus.FAILED_DELIVERY,
        actorRole: actor.role as Role,
        actorUserId: actor.id ?? undefined,
        failureReason: text ? `${reasonCode}: ${text}` : reasonCode,
      });
      afterCommit = failed.afterCommit;
    });
    await afterCommit!();
    const [o] = await this.ds.query(`SELECT id, order_number, status, failure_reason, failed_at FROM orders WHERE id = $1`, [orderId]);
    return { orderId, orderNumber: o.order_number as string, status: o.status as string, failureReason: o.failure_reason as string | null, failedAt: o.failed_at ? new Date(o.failed_at).toISOString() : null };
  }

  async adminCanFail(orderId: string): Promise<boolean> {
    const [o] = await this.ds.query(`SELECT status FROM orders WHERE id = $1`, [orderId]);
    return Boolean(o && ADMIN_FAILABLE_STATUSES.includes(o.status));
  }

  /** What the cancellation did to the money — read back from the ledgers, never computed here. */
  async cancellationOutcome(orderId: string) {
    const [order] = await this.ds.query(`SELECT id, order_number, status, payment_method, total_minor, cancellation_reason, cancelled_by_role FROM orders WHERE id = $1`, [orderId]);
    const [payment] = await this.ds.query(`SELECT status, method, amount_minor, pending_refund_minor, pending_refund_status FROM payments WHERE order_id = $1 ORDER BY created_at DESC LIMIT 1`, [orderId]);
    const [wallet] = await this.ds.query(`SELECT coalesce(sum(amount_delta_minor), 0)::bigint AS refunded FROM wallet_transactions WHERE order_id = $1 AND type = 'ORDER_REFUND'`, [orderId]);
    const [fin] = await this.ds.query(
      `SELECT coalesce(sum(amount_minor) FILTER (WHERE type = 'MANUAL_TRANSFER_REFUND_RECORDED'), 0)::bigint AS transfer_refund,
              coalesce(sum(amount_minor) FILTER (WHERE type = 'HATLY_FUNDED_OFFER_DISCOUNT_RESTORED'), 0)::bigint AS discount_restored
         FROM financial_events WHERE order_id = $1`,
      [orderId],
    );
    const [coupons] = await this.ds.query(`SELECT count(*) FILTER (WHERE is_reversed)::int AS reversed, count(*)::int AS total FROM offer_consumptions WHERE order_id = $1`, [orderId]);
    return {
      orderId, orderNumber: order.order_number, status: order.status, cancelledByRole: order.cancelled_by_role, cancellationReason: order.cancellation_reason,
      money: {
        walletRefundedMinor: num(wallet.refunded), transferRefundRecordedMinor: num(fin.transfer_refund), pendingRefundMinor: num(payment?.pending_refund_minor), pendingRefundStatus: payment?.pending_refund_status ?? null,
        hatlyFundedDiscountRestoredMinor: num(fin.discount_restored), offerConsumptionsReversed: coupons.reversed, offerConsumptions: coupons.total,
        paymentMethod: order.payment_method, paymentStatus: payment?.status ?? null,
      },
    };
  }

  async adminCanCancel(orderId: string): Promise<boolean> {
    const [o] = await this.ds.query(`SELECT status FROM orders WHERE id = $1`, [orderId]);
    return Boolean(o && ADMIN_CANCELLABLE_STATUSES.includes(o.status));
  }

  // ---------------------------------------------------------------- notes

  async notes(orderId: string) {
    assertUuid(orderId, 'orderId');
    const rows = await this.ds.query(
      `SELECT n.id, n.body, n.created_at, n.author_user_id, u.full_name FROM order_notes n JOIN users u ON u.id = n.author_user_id WHERE n.order_id = $1 ORDER BY n.created_at DESC, n.id DESC`,
      [orderId],
    );
    await hideStaffNames((sql: string, params?: unknown[]) => this.ds.query(sql, params), this.requestContext, rows, [['author_user_id', 'full_name']]);
    return rows.map((r: any) => ({ id: r.id, body: r.body, createdAt: new Date(r.created_at).toISOString(), authorId: r.author_user_id, authorName: r.full_name }));
  }

  async addNote(orderId: string, body: string, authorId: string) {
    assertUuid(orderId, 'orderId');
    const text = (body ?? '').trim();
    if (!text || text.length > 1000) throw new BadRequestException({ message: 'A note must be 1–1000 characters.', details: { code: 'VALIDATION_FAILED' } });
    const [order] = await this.ds.query(`SELECT 1 FROM orders WHERE id = $1`, [orderId]);
    if (!order) throw new NotFoundException('Order not found.');
    const [row] = await this.ds.query(`INSERT INTO order_notes (order_id, author_user_id, body) VALUES ($1,$2,$3) RETURNING id, created_at`, [orderId, authorId, text]);
    return { id: row.id, createdAt: new Date(row.created_at).toISOString() };
  }

  // ---------------------------------------------------------------- timeline

  /** One merged, chronological timeline of everything that happened to the order. Amounts only with financial access. */
  async timeline(orderId: string, includeFinancial: boolean) {
    assertUuid(orderId, 'orderId');
    const [order] = await this.ds.query(`SELECT id FROM orders WHERE id = $1`, [orderId]);
    if (!order) throw new NotFoundException('Order not found.');
    const rows = await this.ds.query(
      `SELECT * FROM (
         SELECT e.created_at AS at, 'STATUS' AS kind, e.to_status AS title, e.from_status AS detail, e.actor_role, u.full_name AS actor_name, e.actor_user_id AS actor_id, NULL::bigint AS amount, false AS on_behalf, e.id::text AS ref
           FROM order_status_events e LEFT JOIN users u ON u.id = e.actor_user_id WHERE e.order_id = $1
         UNION ALL
         SELECT g.created_at, 'SEGMENT', g.to_status, coalesce(g.reason, g.from_status), g.actor_role, u.full_name, g.actor_user_id, NULL, g.on_behalf_of_vendor, g.id::text
           FROM order_vendor_segment_events g LEFT JOIN users u ON u.id = g.actor_user_id WHERE g.order_id = $1
         UNION ALL
         SELECT f.created_at, 'FINANCIAL', f.type, f.reason, NULL, NULL, NULL::uuid, ${includeFinancial ? 'f.amount_minor' : 'NULL::bigint'}, false, f.id::text FROM financial_events f WHERE f.order_id = $1
         UNION ALL
         SELECT d.created_at, 'DISPATCH', d.outcome, d.detail, NULL, NULL, NULL::uuid, NULL, false, d.id::text FROM dispatch_attempts d WHERE d.order_id = $1
         UNION ALL
         SELECT p.claimed_at, 'PAYMENT', 'CUSTOMER_CLAIMED_TRANSFER', p.method, NULL, NULL, NULL::uuid, ${includeFinancial ? 'p.amount_minor' : 'NULL::bigint'}, false, p.id::text FROM payments p WHERE p.order_id = $1 AND p.claimed_at IS NOT NULL
         UNION ALL
         SELECT p.verified_at, 'PAYMENT', p.status, p.rejection_reason, NULL, v.full_name, p.verified_by_user_id, ${includeFinancial ? 'p.amount_minor' : 'NULL::bigint'}, false, p.id::text || ':v'
           FROM payments p LEFT JOIN users v ON v.id = p.verified_by_user_id WHERE p.order_id = $1 AND p.verified_at IS NOT NULL
         UNION ALL
         SELECT rp.created_at, 'REFUND_SENT', 'REFUND_MARKED_SENT', rp.note, NULL, s.full_name, rp.sent_by_user_id, NULL, false, rp.id::text
           FROM refund_payouts rp JOIN financial_events fe ON fe.id = rp.financial_event_id LEFT JOIN users s ON s.id = rp.sent_by_user_id WHERE fe.order_id = $1
         UNION ALL
         SELECT x.created_at, 'EXCEPTION', x.action, x.note, x.actor_role, a.full_name, x.actor_user_id, NULL, false, x.id::text FROM order_exception_events x JOIN order_exceptions ex ON ex.id = x.exception_id LEFT JOIN users a ON a.id = x.actor_user_id WHERE ex.order_id = $1
         UNION ALL
         SELECT n.created_at, 'NOTE', 'NOTE', n.body, NULL, a.full_name, n.author_user_id, NULL, false, n.id::text FROM order_notes n JOIN users a ON a.id = n.author_user_id WHERE n.order_id = $1
       ) t WHERE t.at IS NOT NULL ORDER BY t.at, t.ref`,
      [orderId],
    );
    await hideStaffNames((sql: string, params?: unknown[]) => this.ds.query(sql, params), this.requestContext, rows, [['actor_id', 'actor_name']]);
    return rows.map((r: any) => ({ at: new Date(r.at).toISOString(), kind: r.kind, title: r.title, detail: r.detail, actorRole: r.actor_role, actorName: r.actor_name, amountMinor: r.amount === null ? null : num(r.amount), onBehalfOfVendor: r.on_behalf, ref: r.ref }));
  }
}
