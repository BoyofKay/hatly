import { CartGroupType } from '../cart/cart-group-type.enum';
import { OrderVendorSegmentStatus } from './order-vendor-segment-status.enum';

type ScopeItem = { id?: string; productId?: string | null; removedAt?: Date | null };
type ScopeSegment = {
  id: string;
  status: OrderVendorSegmentStatus | string;
  groupType: CartGroupType | string;
  vendorNameSnapshot?: string | null;
  items?: ScopeItem[] | null;
};

const live = (s: Pick<ScopeSegment, 'items'>): ScopeItem[] => (s.items ?? []).filter((i) => !i.removedAt);
const isCustom = (i: ScopeItem): boolean => i.productId === null || i.productId === undefined;

/** A store part holds a custom (priced-on-request) item: a live item with no catalog product. */
export function segmentHasCustomItem(segment: Pick<ScopeSegment, 'items'>): boolean {
  return live(segment).some(isCustom);
}

export interface PriceDeclineScope {
  /** false = the whole order is cancelled. */
  partial: boolean;
  /** Store parts that hold ONLY custom items: the part is cancelled (PD-002/003/004, as a store rejecting it). */
  cancelSegmentIds: string[];
  /** Custom items of store parts that also hold menu items: only these items leave; the part continues. */
  removeItems: Array<{ segmentId: string; itemIds: string[] }>;
  /** Every store part that loses something (cancelled or with items removed), for the wording shown to the customer and Operations. */
  declinedSegmentIds: string[];
  declinedStoreNames: string[];
}

/**
 * Owner 2026-12-13 (second test): declining the price of custom items (or not accepting it in time) takes away ONLY the custom items. The
 * menu items of the same store continue, and so do the other stores; a store part left with nothing is cancelled as a store rejecting it.
 * The whole order is cancelled only when no menu item would be left, and for a Hatly / Wasaly request (priced as a whole).
 */
export function priceDeclineScope(segments: ScopeSegment[]): PriceDeclineScope {
  const active = segments.filter((s) => s.status !== OrderVendorSegmentStatus.CANCELLED);
  const declined = active.filter((s) => segmentHasCustomItem(s));
  const menuItemsLeft = active.some((s) => live(s).some((i) => !isCustom(i)));
  const partial = declined.length > 0 && menuItemsLeft && active.every((s) => s.groupType === CartGroupType.CATALOG);
  if (!partial) return { partial: false, cancelSegmentIds: [], removeItems: [], declinedSegmentIds: [], declinedStoreNames: [] };
  const cancelSegmentIds: string[] = [];
  const removeItems: Array<{ segmentId: string; itemIds: string[] }> = [];
  for (const s of declined) {
    const items = live(s);
    if (items.every(isCustom)) cancelSegmentIds.push(s.id);
    else removeItems.push({ segmentId: s.id, itemIds: items.filter(isCustom).map((i) => i.id as string) });
  }
  return {
    partial: true,
    cancelSegmentIds,
    removeItems,
    declinedSegmentIds: declined.map((s) => s.id),
    declinedStoreNames: declined.map((s) => s.vendorNameSnapshot ?? '').filter(Boolean),
  };
}
