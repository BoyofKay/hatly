import { ActiveOfferSummary } from '../offers/offer-consumption.service';
import { MarketplaceVendorView } from '../sectors/marketplace-vendors.service';

/**
 * The three Home product sections, in the order the Customer Home shows them (Offers, then Most ordered, then New). The ids are a stable,
 * public contract — the app maps them to its own `HomeSectionKind`.
 */
export const HOME_SECTION_IDS = ['OFFERS', 'MOST_ORDERED', 'NEW'] as const;
export type HomeSectionId = (typeof HOME_SECTION_IDS)[number];

/** Version of THIS response shape. Only ever incremented for a breaking change; additive fields do not change it. */
export const HOME_PRODUCT_SECTIONS_CONTRACT_VERSION = 1;

/** Exactly the product fields the Customer app's product card reads (the same names `GET vendor-branches/:id/products` uses). */
export interface HomeProductView {
  id: string;
  vendorBranchId: string;
  categoryId: string;
  name: string;
  nameAr: string | null;
  description: string | null;
  descriptionAr: string | null;
  imageUrl: string | null;
  priceMinor: number;
  isAvailable: boolean;
  pricingUnit: string;
  inventoryMode: string;
  quantity: number | null;
  deliveredQuantityCount: number;
  deliveredWeightGramsCount: number;
  /** ISO-8601 — the app decides what counts as "new" from it (and so does the NEW section here). */
  createdAt: string;
  activeOffer: ActiveOfferSummary | null;
  /** PD-058: the store's name, shown under the item on Home (additive). */
  vendorName: string;
  vendorNameAr: string | null;
  /** PD-058: the item is in the store's "Offers" section — an offer by placement, at its own price (activeOffer may be null). */
  inOffersCategory: boolean;
  /** PD-058: delivered orders of the last 30 days that included it (Most ordered only; null elsewhere). */
  recentOrderCount: number | null;
}

export type HomeSectionResult =
  | { id: HomeSectionId; status: 'OK'; products: HomeProductView[] }
  /** This section could not be produced; the other sections are unaffected. `products` is empty. */
  | { id: HomeSectionId; status: 'ERROR'; code: 'SECTION_UNAVAILABLE'; products: [] };

export interface HomeProductSectionsResponse {
  contractVersion: number;
  generatedAt: string;
  /** What the response was scoped to: null = the whole marketplace (the Home's behaviour today); a zone id = that zone's service area only. */
  scope: { deliveryZoneId: string | null };
  /** The ranked source vendors (at most 6) the sections were drawn from — the app needs their offer flags for the Offers row. */
  vendors: MarketplaceVendorView[];
  /** PD-058: the admin's "Recommended" stores, in the order set (a separate Home row). Additive; older apps ignore it. */
  recommended: MarketplaceVendorView[];
  /** PD-058: the 10 newest stores across every sector (one branch per store), newest first — Explore's "New on Hatly". Additive. */
  newStores: MarketplaceVendorView[];
  /** Always the requested sections, in Home order. */
  sections: HomeSectionResult[];
}

/** PD-060: a store-wide deal ("10% off orders over 200") shown on the store's card on the Offers page. */
export interface OffersPageDeal {
  id: string;
  name: string;
  nameAr: string | null;
  discountType: string;
  discountValue: number;
  minimumSubtotalMinor: number | null;
  maximumDiscountMinor: number | null;
  endAt: string;
}

export interface OffersPageStore extends MarketplaceVendorView {
  sectorId: string | null;
  deals: OffersPageDeal[];
  offerCount: number;
}

/** PD-060 (owner 2026-12-24): `GET /home/offers-page`. Items are grouped by the app under their store (`vendorBranchId`). */
export interface OffersPageResponse {
  generatedAt: string;
  scope: { deliveryZoneId: string | null };
  sectors: Array<{ id: string; name: string; nameAr: string | null }>;
  stores: OffersPageStore[];
  products: HomeProductView[];
  /** Hatly's own automatic deals (free / discounted delivery, order discounts), in the app's `Deal` shape. */
  hatlyDeals: OffersPageHatlyDeal[];
}

export interface OffersPageHatlyDeal {
  promotionId: string;
  name: string;
  nameAr: string | null;
  kind: 'AUTOMATIC';
  target: string;
  discountType: string;
  discountValue: number;
  maxDiscountMinor: number | null;
  minSubtotalMinor: number | null;
  maxDeliveredOrders: number | null;
  maxOrderSharePercent: number | null;
  newCustomersOnly: boolean;
  endsAt: string;
  status: 'AVAILABLE';
}
