import { BadRequestException, ConflictException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { Order } from '../orders/entities/order.entity';
import { notifyVendorsOfNewOrder } from '../orders/vendor-new-order-alerts';
import { reanchorPreparationTiming } from '../orders/order-preparation-timing';
import { OpsAlertsService } from '../notifications/ops-alerts.service';
import { ElectronicPaymentMethod } from './electronic-payment-method.enum';
import { StaffAlertsService } from '../notifications/staff-alerts.service';
import { Permission } from '../permissions/permission.enum';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Payment } from './entities/payment.entity';
import { PaymentStatus } from './payment-status.enum';
import { PaymentStateMachineService } from './payment-state-machine.service';
import { TransferShortfallService } from './transfer-shortfall.service';
import { BusinessConfigService } from '../business-config/business-config.service';
import { Role } from '../../common/enums/role.enum';

/**
 * Customer-facing side of Manual Transfer. Confirmed: "the WhatsApp
 * button is a communication/support mechanism, NOT the source of
 * truth for payment status" — this service (and the Payment row it
 * manages) is that source of truth; nothing here trusts a WhatsApp
 * message or screenshot.
 */
@Injectable()
export class ManualTransferService {
  constructor(
    @InjectRepository(Payment) private readonly paymentsRepository: Repository<Payment>,
    private readonly paymentStateMachine: PaymentStateMachineService,
    private readonly businessConfigService: BusinessConfigService,
    // Staff inbox (Operations notification centre). Optional so unit tests that build this service by hand keep working unchanged.
    @Optional() private readonly staffAlerts?: StaffAlertsService,
    @Optional() private readonly dataSource?: DataSource,
    @Optional() private readonly opsAlerts?: OpsAlertsService,
    @Optional() private readonly shortfall?: TransferShortfallService,
  ) {}

  /**
   * Owner UAT 2026-11-28 (MT-01): before sending the transfer, the customer may pay with another transfer app, or switch to cash on
   * delivery. Only while the transfer has NOT been sent (payment PENDING) and the order is still open. Switching to cash removes the
   * transfer payment and releases the order exactly as a cash order placed at checkout: the store and Operations are told now, and
   * preparation timing starts now.
   */
  async changePaymentMethod(customerId: string, orderId: string, input: { paymentMethod: 'MANUAL_TRANSFER' | 'COD'; electronicPaymentMethod?: string }): Promise<{ paymentMethod: string; electronicPaymentMethod: string | null }> {
    if (!this.dataSource) throw new Error('DataSource unavailable');
    return this.dataSource.transaction(async (m) => {
      const order = await m.findOne(Order, { where: { id: orderId, customerId }, lock: { mode: 'pessimistic_write' } });
      if (!order) throw new NotFoundException('Order not found.');
      if (order.paymentMethod !== 'MANUAL_TRANSFER' || ['CANCELLED', 'DELIVERED', 'COLLECTED', 'FAILED_DELIVERY'].includes(String(order.status))) {
        throw new ConflictException({ message: 'The payment method of this order can no longer be changed.', details: { code: 'PAYMENT_METHOD_LOCKED' } });
      }
      const payment = await m.findOne(Payment, { where: { orderId }, lock: { mode: 'pessimistic_write' } });
      // F-06: after "send the rest" the payment is PENDING again but part of the money already arrived — switching to cash keeps it.
      if (payment && payment.status === PaymentStatus.PENDING && Number(payment.receivedMinor ?? 0) > 0) {
        if (input.paymentMethod === 'COD' && this.shortfall) {
          const done = await this.shortfall.convertToCashInTransaction(m, order, payment);
          return { paymentMethod: done.paymentMethod, electronicPaymentMethod: null };
        }
        if (input.paymentMethod === 'COD') throw new Error('TransferShortfallService unavailable');
      }
      if (!payment || payment.status !== PaymentStatus.PENDING) {
        throw new ConflictException({ message: 'The transfer was already sent for review; the payment method cannot be changed.', details: { code: 'PAYMENT_ALREADY_SENT' } });
      }
      if (input.paymentMethod === 'MANUAL_TRANSFER') {
        const method = input.electronicPaymentMethod as ElectronicPaymentMethod;
        const enabled = await this.businessConfigService.getEnabledElectronicPaymentMethods(m);
        if (!method || !enabled.includes(method)) {
          throw new BadRequestException({ message: 'Choose one of the transfer apps offered.', details: { code: 'ELECTRONIC_METHOD_NOT_AVAILABLE' } });
        }
        payment.electronicMethod = method;
        await m.save(payment);
        await m.update(Order, { id: orderId }, { electronicPaymentMethod: method });
        return { paymentMethod: 'MANUAL_TRANSFER', electronicPaymentMethod: method };
      }
      // Cash on delivery.
      await m.delete(Payment, { id: payment.id });
      await m.update(Order, { id: orderId }, { paymentMethod: 'COD', electronicPaymentMethod: null });
      await reanchorPreparationTiming(m, orderId);
      const updated = await m.findOne(Order, { where: { id: orderId } });
      if (updated && this.staffAlerts) await notifyVendorsOfNewOrder(m, this.staffAlerts, updated);
      if (updated && this.opsAlerts) await this.opsAlerts.raiseNewOrder(m, updated);
      return { paymentMethod: 'COD', electronicPaymentMethod: null };
    });
  }

  /**
   * Fails closed (throws) if either config value is unset — matches
   * OrderCreationService's own decision not to offer MANUAL_TRANSFER
   * until both are configured.
   */
  async getConfig(): Promise<{
    destination: { label: string; phoneOrAccountNumber: string; accountName?: string };
    whatsappNumber: string;
    /** The transfer apps currently offered (owner UAT 2026-11-28: the customer may switch app before sending). */
    electronicMethods: string[];
    /** Hatly's number for each offered app (owner UAT 2026-11-28); an app missing here uses `destination`. */
    methodNumbers: Record<string, string>;
  }> {
    const [destination, whatsappNumber, electronicMethods, numbers] = await Promise.all([
      this.businessConfigService.getManualTransferDestination(),
      this.businessConfigService.getCustomerServiceWhatsappNumber(),
      this.businessConfigService.getEnabledElectronicPaymentMethods(),
      this.businessConfigService.getManualTransferMethodNumbers(),
    ]);
    const methodNumbers: Record<string, string> = {};
    for (const m of electronicMethods) methodNumbers[m] = (numbers?.[m]) ?? destination.phoneOrAccountNumber;
    return { destination, whatsappNumber, electronicMethods, methodNumbers };
  }

  /**
   * Idempotent: repeat calls after the first successful claim simply
   * return the current state rather than erroring — "idempotent,
   * never a duplicate claim or a confusing error." Internally performs
   * BOTH confirmed transitions (PENDING -> CUSTOMER_CLAIMED_TRANSFER,
   * then automatically -> UNDER_REVIEW) within this one call — the
   * customer never triggers the second step directly, satisfying
   * "automatic, not a separate Admin action."
   *
   * Reliability & Adversarial Testing milestone fix: the guard above
   * only protects SEQUENTIAL replay — it reads the payment WITHOUT a
   * lock, so under true concurrency (the same customer double-tapping
   * "I sent the transfer") several calls can all observe PENDING before
   * any of them commits, and all proceed past the guard. Each one's own
   * `transition()` call is individually safe (row-locked, never
   * corrupts data), but a call that reaches the row lock while a
   * DIFFERENT concurrent call is between its own two steps (status is
   * now CUSTOMER_CLAIMED_TRANSFER, not yet UNDER_REVIEW) got a raw
   * `ConflictException` — a confusing error for an operation that, by
   * the time the client sees the response, has ALREADY succeeded via
   * the other caller. Reproduced deterministically under real
   * concurrency (see the e2e suite's own test). A `ConflictException`
   * from either step here means exactly that: something else already
   * moved this payment past the state this call expected — the same
   * "benign, expected replay" outcome the guard above already returns
   * for, so it's treated identically: re-read the (now further along)
   * row and return it, never surfaced as an error to the client.
   */
  async claimTransfer(customerId: string, orderId: string): Promise<Payment> {
    const payment = await this.paymentsRepository.findOne({
      where: { orderId },
      relations: { order: true },
    });
    if (!payment || payment.order.customerId !== customerId) {
      // Same "don't leak which case" pattern used throughout this
      // codebase for ownership checks.
      throw new NotFoundException('Payment not found.');
    }

    if (payment.status !== PaymentStatus.PENDING) {
      return payment; // already claimed (or beyond) — idempotent, no error
    }

    try {
      await this.paymentStateMachine.transition({
        paymentId: payment.id,
        to: PaymentStatus.CUSTOMER_CLAIMED_TRANSFER,
        actorRole: Role.CUSTOMER,
      });

      // Automatic — the confirmed rule that this is not a separate Admin
      // action, only ever system-driven, using the same "system actor"
      // convention (Role.ADMIN) already established by OrderReadinessService.
      const reviewed = await this.paymentStateMachine.transition({
        paymentId: payment.id,
        to: PaymentStatus.UNDER_REVIEW,
        actorRole: Role.ADMIN,
      });
      // The staff who verify transfers are told it is waiting for them (one row per payment; never blocks the customer's claim).
      if (this.staffAlerts) {
        const manager = this.paymentsRepository.manager;
        await this.staffAlerts.alert(manager, {
          eventKey: `transfer-review:${payment.id}`, category: 'OPS_TRANSFER_TO_VERIFY', requiredAction: 'VERIFY_TRANSFER',
          recipients: await this.staffAlerts.recipientsHolding(manager, [Permission.VERIFY_MANUAL_PAYMENTS]),
          orderId: payment.orderId, orderNumber: payment.order.orderNumber,
        });
      }
      return reviewed;
    } catch (error) {
      if (error instanceof ConflictException) {
        // A concurrent call already advanced this payment past the state
        // this attempt expected — re-read the current, authoritative row
        // rather than surfacing the race as an error.
        const current = await this.paymentsRepository.findOne({ where: { id: payment.id } });
        if (current) return current;
      }
      throw error;
    }
  }
}
