import { CartGroupType } from './cart-group-type.enum';
import { FulfillmentType } from './fulfillment-type.enum';
import { PricingUnit } from '../products/pricing-unit.enum';

/**
 * Shapes the cart endpoints actually return. Still not the raw
 * TypeORM entities — every catalog price here is server-computed
 * fresh on every request, unchanged principle from Phase 2D.
 *
 * PHASE 3 STEP 3 CHANGE: restructured around groups. A CATALOG item's
 * `unitPriceMinor`/`lineTotalMinor` are always numbers; an
 * AD_HOC_SERVICE item's are always `null` — explicitly representing
 * "not priced," never a fabricated 0 or placeholder amount (per the
 * approved clarification). Same for `CartGroupView.subtotalMinor`.
 */

export interface SelectedOptionValueView {
  id: string;
  name: string;
  nameAr: string | null;
  priceDeltaMinor: number;
}

export interface CartItemView {
  id: string;
  productId: string | null;
  productName: string | null;
  productNameAr: string | null;
  productImageUrl: string | null;
  quantity: number;
  /** PHASE G addition (Weighted Products). Null for a PIECE item and for an AD_HOC_SERVICE item. */
  pricingUnit: PricingUnit | null;
  /** WEIGHT items only — the customer's requested amount, in integer grams. Never overloaded onto `quantity`. */
  requestedWeightGrams: number | null;
  /**
   * Tracked Inventory Order-Time Enforcement. Live product state, not
   * a snapshot — mirrors `Product.inventoryMode`/`Product.quantity`
   * exactly, read fresh on every cart request (this whole interface
   * is already never cached, per this file's own top comment). Null
   * for an AD_HOC_SERVICE item. Used ONLY as a Cart UX guard
   * (max "+" quantity) — the backend remains the sole authoritative
   * check at Order creation regardless of this value.
   */
  inventoryMode: 'OPEN' | 'TRACKED' | null;
  availableQuantity: number | null;
  notes: string | null;
  selectedOptionValues: SelectedOptionValueView[];
  /** Null for an AD_HOC_SERVICE item — no formula exists to price it. For a WEIGHT item, this is the price PER KILOGRAM. */
  unitPriceMinor: number | null;
  lineTotalMinor: number | null;
  /** False if a catalog product has since become unavailable/deleted. Always true for an ad-hoc item (nothing to become unavailable). */
  isAvailable: boolean;
  /** AD_HOC_SERVICE items only. */
  freeTextDescription: string | null;
  /** AD_HOC_SERVICE items only — always Hatly-upload-produced URLs (see uploads module), never arbitrary external links. */
  imageUrls: string[];
  /** Custom-request voice note (Hatly upload) or null. */
  voiceNoteUrl: string | null;
  /**
   * PHASE G addition (Offers & Promotions). BEST-EFFORT PREVIEW ONLY —
   * checks targeting/validity/perOrderLimit but deliberately NOT
   * lifetime/allocation/budget limits (those require locked,
   * authoritative state — see OfferConsumptionService's own comment).
   * Order creation independently re-validates everything and is
   * authoritative; this preview may show a discount that ends up
   * reduced (never increased) once the order is actually placed. Null
   * for a WEIGHT item, an AD_HOC_SERVICE item, or when no Offer applies.
   */
  offerId: string | null;
  offerDiscountType: string | null;
  offerDiscountValue: number | null;
  /** How many of `quantity` this preview expects to receive the Offer — see OrderItem.offerDiscountedQuantity's own comment. */
  offerDiscountedQuantity: number | null;
  offerDiscountAmountMinor: number | null;
  /** `lineTotalMinor - offerDiscountAmountMinor` — the amount the customer would actually pay for this line, for display only. */
  payableLineTotalMinor: number | null;
  /**
   * Customer Offers Integration. Unambiguous discriminator — CONFIRMED
   * added because `offerDiscountType`/`offerDiscountValue` above no
   * longer cleanly represent a Flash Sale's real special price after
   * the mechanism split (they're populated with a workaround shape to
   * avoid breaking existing consumers). Null when no Flash Sale
   * applies to this item. SUBTOTAL_DISCOUNT never sets this field on
   * an item — see `CartGroupView.hasSubtotalDiscountOffer` instead,
   * since that mechanism is segment-level, never per-item.
   */
  offerMechanism: 'FLASH_SALE' | 'BUY_X_GET_Y' | null;
  /** FLASH_SALE only — the real replacement price. Null otherwise. */
  specialPriceMinor: number | null;
}

export interface CartGroupView {
  id: string;
  groupType: CartGroupType;
  vendorBranchId: string | null;
  vendorName: string | null;
  adHocPlaceName: string | null;
  /** AD_HOC_SERVICE only — which of the two Hatly Service flows this group represents. */
  adHocServiceType: string | null;
  /** The route ORIGIN the customer chose (null = the configured default is used; the resolved route is returned by the checkout quote). */
  adHocPickupLatitude: number | null;
  adHocPickupLongitude: number | null;
  adHocPickupLabel: string | null;
  /** The route DESTINATION the customer chose (null = the configured default is used). */
  adHocDestinationLatitude: number | null;
  adHocDestinationLongitude: number | null;
  adHocDestinationLabel: string | null;
  vendorNote: string | null;
  items: CartItemView[];
  /** Null for an AD_HOC_SERVICE group — see the file's own top comment. */
  subtotalMinor: number | null;
  /**
   * Customer Offers Integration. Segment-level, non-authoritative
   * signal: an active SUBTOTAL_DISCOUNT offer currently targets at
   * least one item in this group — CONFIRMED never a computed
   * discount amount (that requires the full eligible-subtotal
   * calculation, which only happens authoritatively at checkout — see
   * planSubtotalDiscountForSegment). Always `false` for an
   * AD_HOC_SERVICE group.
   */
  hasSubtotalDiscountOffer: boolean;
  /**
   * PD-027: a "buy X get Y" offer on items of this basket, and how many more of its items complete the next round ("add 1 more and get
   * it free"). Display only; the checkout computes the real discount. Absent when there is none.
   */
  buyXGetYHints?: Array<{ offerId: string; name: string; nameAr: string | null; buyQuantity: number; getQuantity: number; getDiscountPercent: number; piecesInBasket: number; piecesToNextRound: number }>;
  /**
   * Owner UAT 2026-12-05: the store offer's name and its amount on this basket (an estimate — the checkout decides; a per-customer
   * limit is checked there). Null when no store offer applies.
   */
  storeOffer?: { name: string; nameAr: string | null; discountMinor: number } | null;
}

export interface CartView {
  id: string;
  fulfillmentType: FulfillmentType;
  orderNote: string | null;
  groups: CartGroupView[];
  /** Sum of CATALOG groups' subtotals only — an AD_HOC_SERVICE group contributes nothing numeric here, never a fabricated value. */
  subtotalMinor: number;
  /** True if any group is AD_HOC_SERVICE (i.e. the cart contains at least one not-yet-priced item). */
  hasUnpricedItems: boolean;
  /** True when the cart has ≥1 item and every catalog item is available. A pending (unconfirmed) Hatly Service price does NOT block it — see `hasUnpricedItems` (information only). Does NOT create an order; the checkout quote is the authority on whether the order can actually be placed. */
  readyForCheckout: boolean;
}
