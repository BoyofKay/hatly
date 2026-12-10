import { EntityManager } from 'typeorm';
import { Order } from './entities/order.entity';
import { OrderWalletRefundService } from './order-wallet-refund.service';
import { transferPrepaidOnCashOrderMinor } from '../payments/transfer-prepaid';

/**
 * After an order's total changed (final weight, a price entered later): the amount still to collect at the door is the total minus what the
 * wallet still pays, and a wallet that now pays more than the total gets the excess back — the same rule an unavailable-item removal uses.
 * A total that is not known yet (pending price) is left alone.
 */
export async function settleAmountDue(
  manager: EntityManager,
  order: Order,
  walletRefunds: OrderWalletRefundService | undefined,
  refund: { idempotencyKey: string; reason: string },
): Promise<void> {
  const fresh = await manager.findOne(Order, { where: { id: order.id } });
  if (!fresh || fresh.totalMinor == null) return;
  const total = Number(fresh.totalMinor);
  let walletStillPaying = Number(fresh.walletAmountMinor ?? 0) + Number(fresh.creditAmountMinor ?? 0) + (await transferPrepaidOnCashOrderMinor(manager, fresh));
  if (walletRefunds) {
    await walletRefunds.refundExcess(manager, { order: fresh, owedAfterMinor: total, idempotencyKey: refund.idempotencyKey, reason: refund.reason });
    walletStillPaying = await walletRefunds.prepaidStillPayingMinor(manager, fresh);
  }
  const due = Math.max(0, total - walletStillPaying);
  if (fresh.amountDueMinor == null || Number(fresh.amountDueMinor) !== due) {
    fresh.amountDueMinor = due;
    await manager.save(Order, fresh);
    order.amountDueMinor = due;
  }
}
