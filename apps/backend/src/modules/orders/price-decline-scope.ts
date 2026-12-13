import { CartGroupType } from '../cart/cart-group-type.enum';
import { OrderVendorSegmentStatus } from './order-vendor-segment-status.enum';

type ScopeSegment = {
  id: string;
  status: OrderVendorSegmentStatus | string;
  groupType: CartGroupType | string;
  vendorNameSnapshot?: string | null;
  items?: Array<{ productId?: string | null; removedAt?: Date | null }> | null;
};

/** A store part holds a custom (priced-on-request) item: a live item with no catalog product. */
export function segmentHasCustomItem(segment: Pick<ScopeSegment, 'items'>): boolean {
  return (segment.items ?? []).some((i) => !i.removedAt && (i.productId === null || i.productId === undefined));
}

/**
 * Owner 2026-12-13: on an order from several stores, only the store parts with a custom request wait for the customer's price acceptance,
 * and a decline (or the acceptance time running out) cancels ONLY those parts — the menu-only stores continue. The whole order is cancelled
 * when nothing would be left, and for a Hatly / Wasaly request (always a single place).
 */
export function priceDeclineScope(segments: ScopeSegment[]): { partial: boolean; declinedSegmentIds: string[]; declinedStoreNames: string[] } {
  const active = segments.filter((s) => s.status !== OrderVendorSegmentStatus.CANCELLED);
  const declined = active.filter((s) => segmentHasCustomItem(s));
  const kept = active.filter((s) => !segmentHasCustomItem(s));
  const partial =
    declined.length > 0 && kept.length > 0 && active.every((s) => s.groupType === CartGroupType.CATALOG);
  return {
    partial,
    declinedSegmentIds: partial ? declined.map((s) => s.id) : [],
    declinedStoreNames: partial ? declined.map((s) => s.vendorNameSnapshot ?? '').filter(Boolean) : [],
  };
}
