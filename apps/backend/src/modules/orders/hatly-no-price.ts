/**
 * PD-042 (owner 2026-12-13): a Hatly request placed while "the customer must accept the price" was OFF (`priceAcknowledgementOnly`)
 * may be picked up and delivered WITHOUT a price. The driver pays the shop with their own money and collects the goods money from the
 * customer themselves; the system records only the delivery fee (goods count as 0). Store custom requests (a registered store's
 * product-less item) still need their price — a store part cannot even be marked Ready without it — and an order placed with the
 * switch ON keeps the acceptance rules (PD-038).
 */

type Query = (sql: string, params?: unknown[]) => Promise<any[]>;

/** Product-less items of a REGISTERED STORE part (not a Hatly / Wasaly request) that still have no price. */
export async function unpricedStoreCustomItemCount(query: Query, orderId: string): Promise<number> {
  const [r] = await query(
    `SELECT count(*)::int AS n FROM order_items i JOIN order_vendor_segments s ON s.id = i.order_vendor_segment_id
      WHERE s.order_id = $1 AND s.deleted_at IS NULL AND s.status::text <> 'CANCELLED' AND s.group_type::text <> 'AD_HOC_SERVICE'
        AND i.product_id IS NULL AND i.actual_amount_minor IS NULL AND i.removed_at IS NULL`,
    [orderId],
  );
  return Number(r?.n ?? 0);
}

export interface NoPriceOrder {
  priceAcknowledgementOnly?: boolean | null;
  requiresPriceConfirmation?: boolean | null;
  hasPendingAdHocPricing?: boolean | null;
}

/** True when the order is still being priced but may go on without the price (only its Hatly requests are unpriced, switch was OFF). */
export function mayContinueWithoutPrice(order: NoPriceOrder, unpricedStoreItems: number): boolean {
  return order.hasPendingAdHocPricing === true && order.priceAcknowledgementOnly === true && order.requiresPriceConfirmation !== true && unpricedStoreItems === 0;
}

export interface TotalsInput {
  subtotalMinor: number | string;
  deliveryFeeMinor?: number | string | null;
  discountMinor?: number | string | null;
  walletAmountMinor?: number | string | null;
}

/**
 * The totals with the unpriced goods counted as 0 — the same formula as a fully priced order (ad-hoc-purchase-record's
 * finalizeTotalsIfComplete): total = items priced so far + delivery fee − discount; cash due = total − wallet. Null without a fee.
 */
export function totalsWithoutPrice(o: TotalsInput): { totalMinor: number; amountDueMinor: number } | null {
  if (o.deliveryFeeMinor == null) return null;
  const totalMinor = Math.max(0, Number(o.subtotalMinor ?? 0) + Number(o.deliveryFeeMinor) - Number(o.discountMinor ?? 0));
  return { totalMinor, amountDueMinor: Math.max(0, totalMinor - Number(o.walletAmountMinor ?? 0)) };
}
