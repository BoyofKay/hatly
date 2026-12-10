/**
 * Owner UAT 2026-12-10: a failed delivery is HANDLED only when its decision is complete — a resolution exists AND, when that
 * resolution is "refund the customer", the refund itself was carried out (the whole-payment transfer refund event, or the
 * wallet credit of the failed-delivery refund). Before this, recording a refund decision alone removed the order from every
 * queue, so a refund that was never carried out had no screen left to finish it on.
 *
 * `alias` is the SQL alias of the `orders` row. Returns a boolean SQL expression. The keys match
 * `ManualTransferRefundService.wholePaymentKey` and `FailedDeliveryResolutionService.walletRefundKey`.
 */
export function failedDeliveryHandledSql(alias: string): string {
  return `EXISTS (SELECT 1 FROM failed_delivery_resolutions fdr WHERE fdr.order_id = ${alias}.id
            AND (fdr.outcome <> 'REFUND_CUSTOMER'
                 OR EXISTS (SELECT 1 FROM wallet_transactions fdw WHERE fdw.idempotency_key = 'order-refund:' || ${alias}.id::text || ':failed-delivery')
                 OR EXISTS (SELECT 1 FROM financial_events fde WHERE fde.order_id = ${alias}.id AND fde.type = 'MANUAL_TRANSFER_REFUND_RECORDED'
                              AND fde.deleted_at IS NULL AND fde.idempotency_key = 'manual-transfer-refund:' || fde.payment_id::text)))`;
}
