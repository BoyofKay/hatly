import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { Order } from '../orders/entities/order.entity';
import { OrderStatus } from '../orders/order-status.enum';
import { notifyVendorsOfNewOrder } from '../orders/vendor-new-order-alerts';
import { reanchorPreparationTiming } from '../orders/order-preparation-timing';
import { StaffAlertsService } from '../notifications/staff-alerts.service';
import { OpsAlertsService } from '../notifications/ops-alerts.service';
import { NotificationOutboxService } from '../notifications/outbox/notification-outbox.service';
import { CUSTOMER_NOTIFICATION_FALLBACK_TEXT, CustomerNotificationType, recordOrderNotification } from '../notifications/customer-notification-events';
import { Payment } from './entities/payment.entity';
import { PaymentStatus } from './payment-status.enum';
import { PendingRefundStatus } from './pending-refund-status.enum';
import { ManualTransferRefundService } from './manual-transfer-refund.service';

export type TransferRejectionCode = 'NO_TRANSFER' | 'WRONG_AMOUNT';

/** Order statuses in which the customer or Operations may still settle a short transfer (the order is open and not picked up). */
const OPEN_STATUSES: string[] = [OrderStatus.PENDING, OrderStatus.CONFIRMED, OrderStatus.PREPARING, OrderStatus.READY_FOR_PICKUP, OrderStatus.ASSIGNED_TO_DRIVER];

/**
 * F-06 (owner 2026-12-10). A Manual Transfer that Operations cannot approve is rejected WITH a reason:
 *  - NO_TRANSFER   nothing arrived;
 *  - WRONG_AMOUNT  a SMALLER amount arrived (Operations enter it; it must be less than what was expected). More than expected is
 *                  handled manually (owner decision) — Operations approve it and refund the excess through Refund Requests.
 * The payment then waits for the customer (AWAITING_CUSTOMER) and the customer is told. The choices (customer; Operations have the last
 * two as well):
 *  - send the rest      → the payment returns to PENDING for the amount still missing, reviewed as any transfer (`sendRest`);
 *  - pay the rest cash  → the order becomes cash on delivery for what is still missing; the received money stays as a PAID transfer
 *                         for exactly that amount, and the store sees the order now (`convertToCash`);
 *  - cancel             → the ordinary cancellation; the received money is refunded through Refund Requests
 *                         (`ManualTransferRefundService.settleShortTransferOnCancel`, called inside the cancellation).
 * No choice within the transfer-review window (`MANUAL_TRANSFER_VERIFICATION_WINDOW_MINUTES`, counted from the rejection) cancels the order
 * automatically, with the same refund (ManualTransferExpiryService). Fulfilment, including the store's acceptance, stays blocked meanwhile.
 * Every write locks the order row first, then the payment row (the order — payment lock order used by approvals and cancellations).
 */
@Injectable()
export class TransferShortfallService {
  private readonly logger = new Logger(TransferShortfallService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly refunds: ManualTransferRefundService,
    @Optional() private readonly staffAlerts?: StaffAlertsService,
    @Optional() private readonly opsAlerts?: OpsAlertsService,
    @Optional() private readonly outbox?: NotificationOutboxService,
  ) {}

  /** Operations reject a transfer under review, saying why and (for a wrong amount) how much arrived. */
  async reject(paymentId: string, adminUserId: string, input: { code: TransferRejectionCode; receivedMinor?: number; note?: string }): Promise<Payment> {
    if (input.code !== 'NO_TRANSFER' && input.code !== 'WRONG_AMOUNT') {
      throw new BadRequestException({ message: 'Choose why the transfer is rejected.', details: { code: 'REJECTION_REASON_REQUIRED' } });
    }
    const note = typeof input.note === 'string' ? input.note.trim() : '';
    if (note.length > 500) throw new BadRequestException({ message: 'The note is limited to 500 characters.', details: { code: 'VALIDATION_FAILED' } });
    return this.dataSource.transaction(async (m) => {
      const peek = await m.findOne(Payment, { where: { id: paymentId } });
      if (!peek) throw new NotFoundException('Payment not found.');
      const order = await m.findOne(Order, { where: { id: peek.orderId }, lock: { mode: 'pessimistic_write' } });
      const payment = await m.findOne(Payment, { where: { id: paymentId }, lock: { mode: 'pessimistic_write' } });
      if (!order || !payment) throw new NotFoundException('Payment not found.');
      if (payment.status !== PaymentStatus.UNDER_REVIEW) {
        throw new ConflictException({ message: `This payment is already ${payment.status} — a terminal decision is never overwritten.`, details: { code: 'PAYMENT_NOT_UNDER_REVIEW', status: payment.status } });
      }
      const expectedMinor = Number(payment.amountMinor ?? 0) - Number(payment.receivedMinor ?? 0);
      let addedMinor = 0;
      if (input.code === 'WRONG_AMOUNT') {
        const r = input.receivedMinor;
        if (typeof r !== 'number' || !Number.isInteger(r) || r <= 0) {
          throw new BadRequestException({ message: 'Enter the amount that really arrived.', details: { code: 'RECEIVED_AMOUNT_REQUIRED' } });
        }
        if (r >= expectedMinor) {
          throw new BadRequestException({
            message: 'The amount that arrived must be less than the amount expected. If the full amount (or more) arrived, approve the transfer instead.',
            details: { code: 'RECEIVED_NOT_LESS_THAN_EXPECTED', expectedMinor },
          });
        }
        addedMinor = r;
      }
      const now = new Date();
      if (order.status === OrderStatus.CANCELLED) {
        // The order was cancelled while this transfer waited for review (PD-004): nobody is asked to act any more. What Operations confirm
        // as received is refunded now (net of any confirmed part already refunded at cancellation); nothing arrived → nothing is owed.
        payment.rejectionCode = input.code;
        payment.rejectionReason = note || null;
        payment.receivedMinor = Number(payment.receivedMinor ?? 0) + addedMinor;
        payment.verifiedByUserId = adminUserId;
        payment.verifiedAt = now;
        await this.refunds.settleShortTransferAsFinal(payment, m);
        if ((payment.status as PaymentStatus) === PaymentStatus.PAID) {
          await this.refunds.recordRemainingRefund(
            { paymentId: payment.id, actorUserId: adminUserId, reason: 'Cancelled order — refund of the transfer amount Operations confirmed as received.' },
            m,
          );
        }
        this.logger.log(`Transfer ${payment.id} of cancelled order ${order.id} rejected (${input.code}); confirmed ${payment.receivedMinor} settled.`);
        return payment;
      }
      payment.status = PaymentStatus.AWAITING_CUSTOMER;
      payment.rejectionCode = input.code;
      payment.rejectionReason = note || null;
      payment.receivedMinor = Number(payment.receivedMinor ?? 0) + addedMinor;
      payment.verifiedByUserId = adminUserId;
      payment.verifiedAt = now;
      payment.windowStartedAt = now;
      const saved = await m.save(Payment, payment);

      // The customer is told now (inbox + push), in the same transaction; one notice per rejection.
      const type = CustomerNotificationType.ORDER_TRANSFER_ACTION_NEEDED;
      const key = `transfer-action:${payment.id}:${now.getTime()}`;
      const inserted = await recordOrderNotification(m, { id: order.id, customerId: order.customerId, orderNumber: order.orderNumber }, type, key);
      if (inserted && this.outbox) {
        const text = CUSTOMER_NOTIFICATION_FALLBACK_TEXT[type];
        await this.outbox.enqueue(m, {
          eventKey: `customer:${key}`, recipientUserId: order.customerId, recipientKind: 'CUSTOMER', channel: 'PUSH', category: type, severity: 'INFO',
          title: text.title, body: text.body, data: { type, orderId: order.id },
        });
      }
      this.logger.log(`Transfer ${payment.id} rejected (${input.code}); received so far ${payment.receivedMinor}; waiting for the customer.`);
      return saved;
    });
  }

  /** What Operations have already confirmed as received for this transfer (0 for an ordinary transfer, or an unknown payment). */
  async receivedSoFarMinor(paymentId: string): Promise<number> {
    const p = await this.dataSource.getRepository(Payment).findOne({ where: { id: paymentId } });
    return Number(p?.receivedMinor ?? 0);
  }

  /** The customer will send what is still missing: the payment goes back to PENDING for exactly that amount. */
  async sendRest(customerId: string, orderId: string): Promise<{ amountToSendMinor: number; payment: Payment }> {
    return this.dataSource.transaction(async (m) => {
      const { order, payment } = await this.lockAwaiting(m, orderId, customerId);
      const owedMinor = this.owedByTransferMinor(order);
      if (owedMinor == null) throw new ConflictException({ message: 'The order total is not known yet.', details: { code: 'TOTAL_UNKNOWN' } });
      const restMinor = owedMinor - Number(payment.receivedMinor ?? 0);
      if (restMinor <= 0) {
        throw new ConflictException({ message: 'Nothing is left to send for this order. Contact customer service.', details: { code: 'NOTHING_LEFT_TO_SEND' } });
      }
      // amountMinor = everything this transfer pays once the rest arrives; the review then checks the missing part (amount − received).
      payment.amountMinor = owedMinor;
      payment.status = PaymentStatus.PENDING;
      payment.claimedAt = null;
      payment.windowStartedAt = new Date();
      const saved = await m.save(Payment, payment);
      return { amountToSendMinor: restMinor, payment: saved };
    });
  }

  /** The customer (or Operations) pays the rest in cash: the order becomes cash on delivery for what is still missing. */
  async convertToCash(orderId: string, actor: { customerId?: string }): Promise<{ paymentMethod: 'COD'; receivedMinor: number; amountDueMinor: number | null }> {
    return this.dataSource.transaction(async (m) => {
      const { order, payment } = await this.lockAwaiting(m, orderId, actor.customerId);
      return this.convertToCashInTransaction(m, order, payment);
    });
  }

  /**
   * Shared with ManualTransferService.changePaymentMethod (a customer who chose "send the rest" may still switch to cash before sending).
   * Expects the order and payment rows locked by the caller.
   */
  async convertToCashInTransaction(m: EntityManager, order: Order, payment: Payment): Promise<{ paymentMethod: 'COD'; receivedMinor: number; amountDueMinor: number | null }> {
    const received = Number(payment.receivedMinor ?? 0);
    const owedMinor = this.owedByTransferMinor(order);
    if (owedMinor != null && received >= owedMinor) {
      throw new ConflictException({
        message: 'What arrived already covers the order. This is handled manually by Operations.',
        details: { code: 'RECEIVED_COVERS_ORDER' },
      });
    }
    if (received > 0) {
      // The received money is a real, verified transfer: it stays as a PAID payment for exactly that amount (refundable as usual).
      payment.status = PaymentStatus.PAID;
      payment.amountMinor = received;
    } else {
      payment.status = PaymentStatus.REJECTED; // nothing arrived: the rejection stands, nothing is owed back
    }
    payment.pendingRefundMinor = 0;
    if (payment.pendingRefundStatus === PendingRefundStatus.PENDING) {
      payment.pendingRefundStatus = PendingRefundStatus.VOIDED;
      payment.pendingRefundResolvedAt = new Date();
    }
    payment.windowStartedAt = null;
    await m.save(Payment, payment);

    order.paymentMethod = 'COD';
    order.electronicPaymentMethod = null;
    order.amountDueMinor = owedMinor == null ? order.amountDueMinor ?? null : Math.max(0, owedMinor - received);
    await m.save(Order, order);

    // Released exactly as a cash order placed at checkout: preparation timing starts now; the store and Operations are told now.
    await reanchorPreparationTiming(m, order.id);
    if (this.staffAlerts) await notifyVendorsOfNewOrder(m, this.staffAlerts, order);
    if (this.opsAlerts) await this.opsAlerts.raiseNewOrder(m, order);
    this.logger.log(`Order ${order.id}: short transfer settled as cash on delivery (received ${received}).`);
    return { paymentMethod: 'COD', receivedMinor: received, amountDueMinor: order.amountDueMinor == null ? null : Number(order.amountDueMinor) };
  }

  /** What the transfer has to pay for the order (total − wallet/credit), as stored on the order; null while the total is unknown. */
  private owedByTransferMinor(order: Order): number | null {
    return order.amountDueMinor == null ? null : Number(order.amountDueMinor);
  }

  private async lockAwaiting(m: EntityManager, orderId: string, customerId?: string): Promise<{ order: Order; payment: Payment }> {
    const order = await m.findOne(Order, { where: { id: orderId }, lock: { mode: 'pessimistic_write' } });
    if (!order || (customerId !== undefined && order.customerId !== customerId)) throw new NotFoundException('Order not found.');
    const payment = await m.findOne(Payment, { where: { orderId }, lock: { mode: 'pessimistic_write' } });
    if (order.paymentMethod !== 'MANUAL_TRANSFER' || !payment || payment.status !== PaymentStatus.AWAITING_CUSTOMER) {
      throw new ConflictException({ message: 'This order is not waiting for a transfer decision.', details: { code: 'TRANSFER_NOT_AWAITING_CUSTOMER', status: payment?.status ?? null } });
    }
    if (!OPEN_STATUSES.includes(String(order.status))) {
      throw new ConflictException({ message: 'This order can no longer be changed.', details: { code: 'STATE_CONFLICT', status: order.status } });
    }
    return { order, payment };
  }
}
