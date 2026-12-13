import { ConflictException, Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { Order } from './entities/order.entity';
import { Payment } from '../payments/entities/payment.entity';
import { PaymentStatus } from '../payments/payment-status.enum';

/**
 * Payment gating, enforced in the backend state machines (never only in the app):
 *
 *   COD               fulfilment proceeds — cash is collected on delivery
 *   PAY_AT_DELIVERY   fulfilment proceeds — the electronic payment is made when the driver arrives
 *   WALLET            the wallet covers the whole order, already debited — fulfilment proceeds
 *   MANUAL_TRANSFER   an ELECTRONIC PREPAYMENT: the order may not enter PREPARING (order or vendor segment) nor be dispatched
 *                     until an admin has verified the payment as PAID — nor be accepted (CONFIRMED) by the store or by Operations
 *                     acting for it (F-14, owner 2026-12-10). A short transfer converted to cash is a COD order from then on.
 *
 * A PARTIAL wallet payment (PD-001, amended) keeps whichever method pays the remainder — including MANUAL_TRANSFER: the wallet
 * part needs no approval, but the Payment row (holding only the remainder) still gates PREPARING/dispatch until it is PAID.
 */
export function paymentBlocksFulfilment(paymentMethod: string, payment: Pick<Payment, 'status'> | null, amountDueMinor?: number | string | null): boolean {
  if (paymentMethod !== 'MANUAL_TRANSFER') return false;
  // PD-024: the Hatly credit paid the whole order — no transfer (and no Payment row) exists, nothing waits for approval.
  if (!payment && amountDueMinor != null && Number(amountDueMinor) === 0) return false;
  return !payment || payment.status !== PaymentStatus.PAID;
}

/**
 * VN-09, narrowed by PD-038 (owner 2026-12-13): an order whose price the customer must accept (switch ON) is not held any more at
 * acceptance, preparation or dispatch — only the store's READY and the driver's pickup wait until the customer (or Operations on the
 * customer's behalf) accepted the price. Orders placed before the rule never require it.
 */
export function priceHoldBlocks(order: Pick<Order, 'requiresPriceConfirmation' | 'priceConfirmedAt'>): boolean {
  return order.requiresPriceConfirmation === true && !order.priceConfirmedAt;
}

export function assertNoPriceHold(order: Pick<Order, 'requiresPriceConfirmation' | 'priceConfirmedAt'>): void {
  if (priceHoldBlocks(order)) {
    throw new ConflictException({
      message: 'The customer has not accepted the price yet. — لم يوافق العميل على السعر بعد.',
      details: { code: 'PRICE_NOT_CONFIRMED' },
    });
  }
}

@Injectable()
export class OrderPaymentGateService {
  async assertFulfilmentMayProceed(manager: EntityManager, order: Pick<Order, 'id' | 'paymentMethod'> & Partial<Pick<Order, 'amountDueMinor'>>): Promise<void> {
    if (order.paymentMethod !== 'MANUAL_TRANSFER') return;

    const payment = await manager.getRepository(Payment).findOne({ where: { orderId: order.id } });
    if (paymentBlocksFulfilment(order.paymentMethod, payment, order.amountDueMinor)) {
      throw new ConflictException({
        message: 'This order is waiting for its payment to be approved before it can be accepted, prepared or dispatched.',
        details: { code: 'PAYMENT_NOT_APPROVED', paymentStatus: payment?.status ?? null },
      });
    }
  }
}
