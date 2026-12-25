import { ConflictException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository, IsNull } from 'typeorm';
import { NotificationOutboxService } from '../notifications/outbox/notification-outbox.service';
import { CUSTOMER_NOTIFICATION_FALLBACK_TEXT, CustomerNotificationType, recordOrderNotification } from '../notifications/customer-notification-events';
import { RefundPayout } from './entities/refund-payout.entity';
import { Payment } from './entities/payment.entity';
import { PaymentStatus } from './payment-status.enum';
import { PaymentStateMachineService } from './payment-state-machine.service';
import { Role } from '../../common/enums/role.enum';

/**
 * Admin-facing side of Manual Transfer. Confirmed: "only an authorized
 * Admin may mark a payment PAID or REJECTED" and "a terminal decision
 * is never silently overwritten or reversed." Both are enforced by
 * PaymentStateMachineService's own transition table (PAID/REJECTED
 * have no outgoing rule at all) — this service adds nothing on top of
 * that beyond a clearer error message for the already-terminal case.
 */
@Injectable()
export class AdminManualTransferService {
  constructor(
    @InjectRepository(Payment) private readonly paymentsRepository: Repository<Payment>,
    private readonly paymentStateMachine: PaymentStateMachineService,
    private readonly dataSource: DataSource,
    @Optional() private readonly outbox?: NotificationOutboxService,
  ) {}

  /**
   * Transfers waiting for a decision, oldest claim first. Each one also carries what the reviewer needs to match it against the customer's
   * message without opening the order: the order number and status, the order total, and who the customer is.
   */
  async listUnderReview(): Promise<Array<Payment & { orderNumber: string | null; orderStatus: string | null; orderTotalMinor: number | null; customerName: string | null; customerPhone: string | null; electronicPaymentMethod: string | null; hatlyNumber: string | null }>> {
    const payments = await this.paymentsRepository.find({
      where: { status: PaymentStatus.UNDER_REVIEW },
      order: { claimedAt: 'ASC' },
    });
    if (payments.length === 0) return [];
    const rows: Array<{ id: string; order_number: string; status: string; total_minor: string | null; full_name: string | null; phone: string | null; electronic_payment_method: string | null }> = await this.dataSource.query(
      `SELECT o.id, o.order_number, o.status, o.total_minor, u.full_name, u.phone, o.electronic_payment_method
         FROM orders o LEFT JOIN users u ON u.id = o.customer_id WHERE o.id = ANY($1::uuid[])`,
      [payments.map((p) => p.orderId)],
    );
    const numbers = await this.hatlyNumbers();
    const byOrder = new Map(rows.map((r) => [r.id, r]));
    return payments.map((p) => {
      const o = byOrder.get(p.orderId);
      return Object.assign(p, {
        orderNumber: o?.order_number ?? null,
        orderStatus: o?.status ?? null,
        orderTotalMinor: o?.total_minor != null ? Number(o.total_minor) : null,
        customerName: o?.full_name ?? null,
        customerPhone: o?.phone ?? null,
        // Owner UAT 2026-11-28: the app the customer chose and Hatly's number on it, so the transfer can be checked on that wallet.
        electronicPaymentMethod: o?.electronic_payment_method ?? null,
        hatlyNumber: numbers(o?.electronic_payment_method ?? null),
      });
    });
  }

  /** Hatly's receiving number for an app: the per-app number, else the general transfer number. */
  private async hatlyNumbers(): Promise<(method: string | null) => string | null> {
    const rows: Array<{ key: string; value: any }> = await this.dataSource.query(
      `SELECT key, value FROM business_config WHERE key IN ('MANUAL_TRANSFER_METHOD_NUMBERS', 'MANUAL_TRANSFER_DESTINATION')`,
    );
    const per = rows.find((r) => r.key === 'MANUAL_TRANSFER_METHOD_NUMBERS')?.value ?? null;
    const general = rows.find((r) => r.key === 'MANUAL_TRANSFER_DESTINATION')?.value?.phoneOrAccountNumber ?? null;
    return (method) => (method && per && typeof per[method] === 'string' && per[method].trim() ? per[method].trim() : general);
  }

  /**
   * The Manual Transfer payment of an order, found by the order number an admin reads (HT-…) — so recording a refund never needs an internal
   * id. Includes what has already been recorded as refunded against it. Read-only; the refund itself is still validated by the refund service.
   */
  async findByOrderNumber(orderNumber: string): Promise<{ paymentId: string; orderId: string; orderNumber: string; status: string; amountMinor: number | null; refundedMinor: number; customerName: string | null }> {
    const [row] = await this.dataSource.query(
      `SELECT p.id, p.order_id, o.order_number, p.status, p.amount_minor, u.full_name,
              (SELECT coalesce(sum(e.amount_minor), 0) FROM financial_events e WHERE e.payment_id = p.id AND e.type = 'MANUAL_TRANSFER_REFUND_RECORDED') AS refunded
         FROM payments p JOIN orders o ON o.id = p.order_id LEFT JOIN users u ON u.id = o.customer_id
        WHERE upper(o.order_number) = upper($1) AND p.method = 'MANUAL_TRANSFER' AND p.deleted_at IS NULL
        ORDER BY p.created_at DESC LIMIT 1`,
      [orderNumber.trim()],
    );
    if (!row) throw new NotFoundException({ message: 'No Manual Transfer payment was found for this order number.', details: { code: 'TRANSFER_NOT_FOUND' } });
    return {
      paymentId: row.id,
      orderId: row.order_id,
      orderNumber: row.order_number,
      status: row.status,
      amountMinor: row.amount_minor != null ? Number(row.amount_minor) : null,
      refundedMinor: Number(row.refunded ?? 0),
      customerName: row.full_name ?? null,
    };
  }

  /**
   * Owner 2026-12-25: transfers the customer has not confirmed in the app yet (payment PENDING) on orders that are still open, newest first,
   * so Operations can approve one whose money already arrived. Same reviewer context as the review list.
   */
  async listNotConfirmed(): Promise<Array<Record<string, unknown>>> {
    const rows: any[] = await this.dataSource.query(
      `SELECT p.id, p.order_id, p.method, p.status, p.amount_minor, p.received_minor, p.created_at,
              o.order_number, o.status AS order_status, o.total_minor, o.electronic_payment_method, u.full_name, u.phone
         FROM payments p JOIN orders o ON o.id = p.order_id LEFT JOIN users u ON u.id = o.customer_id
        WHERE p.method = 'MANUAL_TRANSFER' AND p.status = 'PENDING' AND p.deleted_at IS NULL
          AND o.status NOT IN ('DELIVERED', 'FAILED_DELIVERY')
          -- owner 2026-12-26: a cancelled order stays listed for 7 days — money that arrives late is approved so its refund is recorded
          AND (o.status <> 'CANCELLED' OR o.updated_at > now() - interval '7 days')
        ORDER BY p.created_at DESC LIMIT 100`,
    );
    const numbers = await this.hatlyNumbers();
    return rows.map((r) => ({
      id: r.id,
      orderId: r.order_id,
      method: r.method,
      status: r.status,
      amountMinor: r.amount_minor != null ? Number(r.amount_minor) : null,
      receivedMinor: Number(r.received_minor ?? 0),
      createdAt: r.created_at,
      claimedAt: null,
      orderNumber: r.order_number,
      orderStatus: r.order_status,
      orderTotalMinor: r.total_minor != null ? Number(r.total_minor) : null,
      customerName: r.full_name ?? null,
      customerPhone: r.phone ?? null,
      electronicPaymentMethod: r.electronic_payment_method ?? null,
      hatlyNumber: numbers(r.electronic_payment_method ?? null),
    }));
  }

  /**
   * Approves the transfer as paid. Normally after the customer's claim (UNDER_REVIEW); since 2026-12-25 (owner) also a transfer the
   * customer never confirmed in the app (PENDING), when the money is seen in Hatly's wallet — only while the order is still open.
   */
  async approve(paymentId: string, adminUserId: string): Promise<Payment> {
    await this.assertApprovable(paymentId);
    return this.paymentStateMachine.transition({
      paymentId,
      to: PaymentStatus.PAID,
      actorRole: Role.ADMIN,
      verifiedByUserId: adminUserId,
    });
  }

  async reject(paymentId: string, adminUserId: string, reason?: string): Promise<Payment> {
    await this.assertUnderReview(paymentId);
    return this.paymentStateMachine.transition({
      paymentId,
      to: PaymentStatus.REJECTED,
      actorRole: Role.ADMIN,
      verifiedByUserId: adminUserId,
      rejectionReason: reason,
    });
  }

  private async assertApprovable(paymentId: string): Promise<void> {
    const payment = await this.paymentsRepository.findOne({ where: { id: paymentId }, relations: { order: true } });
    if (!payment) throw new NotFoundException('Payment not found.');
    if (payment.status === PaymentStatus.PENDING) {
      // Owner 2026-12-26: a cancelled order (e.g. expired before the customer confirmed) may still be approved when the money arrived —
      // the approval then records the refund owed back (PD-004 / PD-016 E), and the store is not told (the order stays cancelled).
      if (payment.method !== 'MANUAL_TRANSFER' || !payment.order || ['DELIVERED', 'FAILED_DELIVERY'].includes(payment.order.status)) {
        throw new ConflictException({ message: 'This transfer can no longer be approved: the order is closed.', details: { code: 'ORDER_CLOSED' } });
      }
      if (payment.amountMinor == null) {
        throw new ConflictException({ message: 'The order amount is not known yet, so the transfer cannot be approved.', details: { code: 'AMOUNT_NOT_KNOWN' } });
      }
      return;
    }
    await this.assertUnderReview(paymentId);
  }

  private async assertUnderReview(paymentId: string): Promise<void> {
    const payment = await this.paymentsRepository.findOne({ where: { id: paymentId } });
    if (!payment) {
      throw new NotFoundException('Payment not found.');
    }
    if (payment.status !== PaymentStatus.UNDER_REVIEW) {
      throw new ConflictException(
        `This payment is already ${payment.status} — a terminal decision is never overwritten.`,
      );
    }
  }

  /**
   * Manual Transfer refund obligations (the REFUND ledger events) and whether operations have really SENT the money. A recorded refund is
   * "owed back"; only the payout marker says it was returned. Newest first; `sent=false` lists what operations still have to send.
   */
  async listRefunds(filter: { sent?: boolean; open?: boolean }): Promise<
    Array<{ eventId: string; orderId: string | null; orderNumber: string | null; paymentId: string | null; amountMinor: number; recordedAt: string; sentAt: string | null; sentByUserId: string | null; note: string | null; customerNotifiedAt: string | null; customerName: string | null; customerPhone: string | null; electronicPaymentMethod: string | null }>
  > {
    const rows = await this.dataSource.query(
      `SELECT e.id, e.order_id, o.order_number, e.payment_id, e.amount_minor, e.created_at, p.sent_at, p.sent_by_user_id, p.note,
              p.customer_notified_at, u.full_name, u.phone, o.electronic_payment_method
         FROM financial_events e
         LEFT JOIN orders o ON o.id = e.order_id
         LEFT JOIN users u ON u.id = o.customer_id
         LEFT JOIN refund_payouts p ON p.financial_event_id = e.id
        WHERE e.type = 'MANUAL_TRANSFER_REFUND_RECORDED'
          AND ($1::boolean IS NULL OR (p.id IS NOT NULL) = $1::boolean)
          AND ($2::boolean IS NOT TRUE OR p.id IS NULL OR p.customer_notified_at IS NULL)
        ORDER BY e.created_at DESC
        LIMIT 200`,
      [filter.sent ?? null, filter.open ?? null],
    );
    return rows.map((r: any) => ({
      eventId: r.id,
      orderId: r.order_id ?? null,
      orderNumber: r.order_number ?? null,
      paymentId: r.payment_id ?? null,
      amountMinor: Number(r.amount_minor ?? 0),
      recordedAt: new Date(r.created_at).toISOString(),
      sentAt: r.sent_at ? new Date(r.sent_at).toISOString() : null,
      sentByUserId: r.sent_by_user_id ?? null,
      note: r.note ?? null,
      customerNotifiedAt: r.customer_notified_at ? new Date(r.customer_notified_at).toISOString() : null,
      customerName: r.full_name ?? null,
      customerPhone: r.phone ?? null,
      electronicPaymentMethod: r.electronic_payment_method ?? null,
    }));
  }

  /** Owner UAT 2026-11-28: after the refund is SENT, Operations confirm the customer was told. Once only. */
  async markRefundCustomerNotified(eventId: string, adminUserId: string): Promise<{ eventId: string; customerNotifiedAt: string }> {
    const repo = this.dataSource.getRepository(RefundPayout);
    const payout = await repo.findOne({ where: { financialEventId: eventId } });
    if (!payout) {
      throw new ConflictException({ message: 'Confirm the refund was sent first.', details: { code: 'REFUND_NOT_SENT' } });
    }
    if (payout.customerNotifiedAt) {
      throw new ConflictException({ message: 'The customer is already marked as notified.', details: { code: 'REFUND_ALREADY_NOTIFIED' } });
    }
    const at = new Date();
    const result = await repo.update({ id: payout.id, customerNotifiedAt: IsNull() }, { customerNotifiedAt: at, customerNotifiedByUserId: adminUserId });
    if (!result.affected) {
      throw new ConflictException({ message: 'The customer is already marked as notified.', details: { code: 'REFUND_ALREADY_NOTIFIED' } });
    }
    return { eventId, customerNotifiedAt: at.toISOString() };
  }

  /** Marks a recorded refund as actually sent. Once only: a second mark is a conflict, never a second record. */
  async markRefundSent(eventId: string, adminUserId: string, note?: string): Promise<{ eventId: string; sentAt: string }> {
    const event = await this.dataSource.query(`SELECT id FROM financial_events WHERE id = $1 AND type = 'MANUAL_TRANSFER_REFUND_RECORDED'`, [eventId]);
    if (event.length === 0) throw new NotFoundException('Refund record not found.');
    const repo = this.dataSource.getRepository(RefundPayout);
    const existing = await repo.findOne({ where: { financialEventId: eventId } });
    if (existing) {
      throw new ConflictException({ message: 'This refund is already marked as sent.', details: { code: 'REFUND_ALREADY_SENT' } });
    }
    try {
      const saved = await this.dataSource.transaction(async (m) => {
        const row = await m.save(RefundPayout, m.create(RefundPayout, { financialEventId: eventId, sentByUserId: adminUserId, note: note?.trim() || null }));
        // UAT 2026-11-28 (MT-07): the customer is told the refund was sent (inbox + push), in the same transaction.
        const [o] = await m.query(
          `SELECT o.id, o.customer_id, o.order_number FROM financial_events e JOIN orders o ON o.id = e.order_id WHERE e.id = $1`,
          [eventId],
        );
        if (o) {
          const type = CustomerNotificationType.ORDER_REFUND_SENT;
          const inserted = await recordOrderNotification(m, { id: o.id, customerId: o.customer_id, orderNumber: o.order_number }, type, `refund:${eventId}`);
          if (inserted && this.outbox) {
            const text = CUSTOMER_NOTIFICATION_FALLBACK_TEXT[type];
            await this.outbox.enqueue(m, {
              eventKey: `customer:refund-sent:${eventId}`, recipientUserId: o.customer_id, recipientKind: 'CUSTOMER', channel: 'PUSH', category: type, severity: 'INFO',
              title: text.title, body: text.body, data: { type, orderId: o.id },
            });
          }
        }
        return row;
      });
      return { eventId, sentAt: saved.sentAt.toISOString() };
    } catch (error) {
      if ((error as { code?: string }).code === '23505') {
        throw new ConflictException({ message: 'This refund is already marked as sent.', details: { code: 'REFUND_ALREADY_SENT' } });
      }
      throw error;
    }
  }
}
