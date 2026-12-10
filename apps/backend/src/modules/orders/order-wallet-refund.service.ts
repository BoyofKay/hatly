import { Injectable, Optional } from '@nestjs/common';
import { HatlyCreditService } from '../promotions/hatly-credit.service';
import { EntityManager } from 'typeorm';
import { Order } from './entities/order.entity';
import { WalletService } from '../wallet/wallet.service';
import { WalletTransactionType } from '../wallet/wallet-transaction-type.enum';
import { transferPrepaidOnCashOrderMinor } from '../payments/transfer-prepaid';

/**
 * Wallet-paid money goes back to the WALLET (never to another source). What the customer paid from the wallet is
 * `Order.walletAmountMinor` (server-decided and debited at creation); what is owed back is
 *
 *   refund = walletAmount − max(0, amountNowOwed) − alreadyRefundedToThisOrder
 *
 * clamped at 0 — the wallet keeps paying for the part of the order that still stands (wallet is consumed first), and only
 * the excess is credited back. Every credit is an append-only `ORDER_REFUND` ledger row with an idempotency key, on the
 * caller's transaction and under the customer's wallet lock, so repeats and races can never credit twice.
 */
@Injectable()
export class OrderWalletRefundService {
  constructor(
    private readonly walletService: WalletService,
    @Optional() private readonly credit?: HatlyCreditService,
  ) {}

  /**
   * Credits back what the wallet paid beyond `owedAfterMinor`. Returns the amount newly credited to the wallet (0 = nothing due).
   *
   * PD-024: Hatly credit is given back LAST (refunds go external first, wallet second, credit last): the credit keeps paying
   * min(credit, owedAfter), only the rest goes back to the customer's credit vouchers, and the wallet then keeps paying the part
   * of what is still owed that the credit does not cover.
   */
  async refundExcess(
    manager: EntityManager,
    params: { order: Order; owedAfterMinor: number; idempotencyKey: string; reason: string; actorUserId?: string | null },
  ): Promise<number> {
    let creditKeeps = 0;
    if (Number(params.order.creditAmountMinor ?? 0) > 0) {
      // Never refund the wallet for money the credit is still paying: without the credit service, stop rather than guess.
      if (!this.credit) throw new Error('HatlyCreditService is required to refund an order paid with Hatly credit.');
      creditKeeps = await this.credit.returnExcess(manager, {
        orderId: params.order.id,
        customerId: params.order.customerId,
        keepMinor: Math.max(0, params.owedAfterMinor),
        idempotencyKey: `${params.idempotencyKey}:credit`,
      });
    }
    const walletPaid = Number(params.order.walletAmountMinor ?? 0);
    if (walletPaid <= 0) return 0;

    await this.walletService.lockCustomerWallet(params.order.customerId, manager);
    const alreadyRefunded = await this.walletService.getRefundedForOrderMinor(params.order.id, manager);
    const dueMinor = walletPaid - Math.max(0, params.owedAfterMinor - creditKeeps) - alreadyRefunded;
    if (dueMinor <= 0) return 0;

    await this.walletService.recordTransaction(
      {
        customerId: params.order.customerId,
        amountDeltaMinor: dueMinor,
        type: WalletTransactionType.ORDER_REFUND,
        idempotencyKey: params.idempotencyKey,
        orderId: params.order.id,
        reason: params.reason,
        createdByUserId: params.actorUserId ?? null,
      },
      manager,
    );
    return dueMinor;
  }

  /** PD-024: wallet + Hatly credit still paying for the order — the amount still due is the total minus this. */
  async prepaidStillPayingMinor(manager: EntityManager, order: Order): Promise<number> {
    if (Number(order.creditAmountMinor ?? 0) > 0 && !this.credit) throw new Error('HatlyCreditService is required for an order paid with Hatly credit.');
    const credit = Number(order.creditAmountMinor ?? 0) > 0 ? await this.credit!.stillPayingMinor(manager, order.id) : 0;
    // F-06: a short transfer settled as cash on delivery keeps paying its confirmed part (0 for every other order).
    return (await this.effectiveWalletPaidMinor(manager, order)) + credit + (await transferPrepaidOnCashOrderMinor(manager, order));
  }

  /** What the wallet still effectively pays for an order after any refunds — the basis of the cash/electronic amount still due. */
  async effectiveWalletPaidMinor(manager: EntityManager, order: Order): Promise<number> {
    const walletPaid = Number(order.walletAmountMinor ?? 0);
    if (walletPaid <= 0) return 0;
    return walletPaid - (await this.walletService.getRefundedForOrderMinor(order.id, manager));
  }
}
