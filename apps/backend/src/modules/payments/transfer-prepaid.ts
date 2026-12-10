import { EntityManager } from 'typeorm';

/**
 * F-06 (owner 2026-12-10): on an order that became cash on delivery after a short Manual Transfer, the money that DID arrive by transfer
 * (net of what was refunded from it) still pays part of the order — the cash due is what is left after it, exactly like a wallet part.
 * 0 for every other order: a Manual Transfer order's own payment IS its amount due and is never subtracted from it, and a cash order
 * without a confirmed transfer has nothing prepaid by transfer.
 */
export async function transferPrepaidOnCashOrderMinor(manager: EntityManager, order: { id: string; paymentMethod: string }): Promise<number> {
  if (order.paymentMethod === 'MANUAL_TRANSFER') return 0;
  const [row] = await manager.query(
    `SELECT p.amount_minor,
            (SELECT coalesce(sum(e.amount_minor), 0) FROM financial_events e
              WHERE e.payment_id = p.id AND e.type = 'MANUAL_TRANSFER_REFUND_RECORDED' AND e.deleted_at IS NULL) AS refunded
       FROM payments p
      WHERE p.order_id = $1 AND p.method = 'MANUAL_TRANSFER' AND p.status = 'PAID' AND p.deleted_at IS NULL
      ORDER BY p.created_at DESC LIMIT 1`,
    [order.id],
  );
  if (!row || row.amount_minor == null) return 0;
  return Math.max(0, Number(row.amount_minor) - Number(row.refunded ?? 0));
}
