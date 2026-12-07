import { CreditPlan } from '../../promotions/hatly-credit.service';
import { Cart } from '../../cart/entities/cart.entity';
import { CartVendorGroup } from '../../cart/entities/cart-vendor-group.entity';
import { CartView, CartGroupView } from '../../cart/cart-view.interface';
import { FulfillmentType } from '../../cart/fulfillment-type.enum';
import { VendorBranch } from '../../vendors/entities/vendor-branch.entity';
import { DeliveryFeeBreakdown } from '../../delivery-fee/delivery-fee-calculation.service';
import { OfferItemPlan, OfferSegmentPlan } from '../../offers/offer-consumption.service';
import { ElectronicPaymentMethod } from '../../payments/electronic-payment-method.enum';
import { DeliveryAddressSnapshot, DeliveryZoneSnapshot } from '../entities/order.entity';
import { OrderPaymentMethod } from '../order-payment-method';

/** What the customer asked for at checkout. Nothing here is an authoritative amount. */
import { RouteEndpoint } from '../../finance/hatly-service-pricing.service';

export interface CheckoutInput {
  customerId: string;
  /** The resolved delivery address (a saved address is turned into a snapshot by the caller). Null for pickup. */
  address: DeliveryAddressSnapshot | null;
  paymentMethod?: OrderPaymentMethod;
  electronicPaymentMethod?: ElectronicPaymentMethod;
  useWallet?: boolean;
  /** An optional CAP on the wallet amount the customer wants to use. The server still decides the real amount. */
  walletAmountMinor?: number;
  couponCode?: string;
  /** A verified quote whose frozen delivery breakdown is honoured while the inputs it was made for are unchanged. */
  frozen?: { inputsHash: string; breakdown: DeliveryFeeBreakdown } | null;
  /** QUOTE: read-only, no row locks, address problems are reported. ORDER: under the cart lock, problems throw. */
  mode: 'QUOTE' | 'ORDER';
  multiVendorEnabled: boolean;
}

export interface VendorEligibility {
  vendorBranchId: string;
  deliverable: boolean;
  code?: string;
}

/**
 * PD-009 — where the delivery price (and serviceability) of an address comes from:
 *  - DISTANCE       the address has a map pin: the existing service-area radius check + distance-based fee;
 *  - DELIVERY_ZONE  no pin, an active Delivery Zone: the zone decides serviceability and its fee is the base fee.
 */
export type DeliveryPricingSource = 'DISTANCE' | 'DELIVERY_ZONE';

/** The zone as resolved server-side: names for the customer/snapshot, plus its current base fee for pricing. */
export interface ResolvedDeliveryZone extends DeliveryZoneSnapshot {
  deliveryFeeMinor: number;
  /** The parent zone's title (present when the neighborhood is classified). */
  zoneName?: string | null;
  zoneNameAr?: string | null;
  /** PD-024: the neighborhood's centre point (priced when the address has no pin); absent when not set yet. Never frozen on the address. */
  centerLatitude?: number;
  centerLongitude?: number;
}

export interface AddressEligibility {
  serviceable: boolean;
  code?: string;
  message?: string;
  serviceAreaId: string | null;
  /** Null when the address could not be priced at all (not serviceable before a source was established). */
  pricingSource?: DeliveryPricingSource | null;
  /** The address's zone when it has a serviceable one (also present for pin addresses that carry a zone). */
  deliveryZone?: ResolvedDeliveryZone | null;
  vendors: VendorEligibility[];
}

export interface EtaEstimate {
  available: boolean;
  /** Why no estimate exists — never a fabricated number. */
  reason?: string;
  preparationMinutes: number | null;
  travelMinutes: number | null;
  totalMinutes: number | null;
}

export interface CheckoutSegmentPlan {
  groupIndex: number;
  group: CartVendorGroup;
  groupView: CartGroupView;
  branch: VendorBranch | null;
  /** Flash-sale discounts of this segment's items + its segment-level (subtotal/coupon) discount. */
  discountMinor: number;
  /** PD-027: the part of `discountMinor` the store pays itself — the driver pays the store that much less at pickup. */
  storePaidDiscountMinor: number;
  /** PD-027: the store's share of shared offers and Hatly deals — paid in full at pickup, owed at the store's settlement. */
  storeShareOwedMinor: number;
  preparationMinutes: number | null;
  couponApplied: boolean;
  /** Owner UAT 2026-12-05: each store offer / coupon behind `discountMinor`, by name, for the checkout's discounts breakdown. */
  storeOffers?: Array<{ offerId: string; name: string; nameAr: string | null; code: string | null; discountMinor: number }>;
}

export interface CouponOutcome {
  status: 'NONE' | 'APPLIED' | 'REJECTED';
  code?: string;
  offerId?: string;
  offerName?: string;
  vendorBranchId?: string;
  groupIndex?: number;
  discountMinor?: number;
  reasonCode?: string;
  message?: string;
}

export interface CheckoutPlan {
  cart: Cart;
  view: CartView;
  branchById: Map<string, VendorBranch>;
  fulfillmentType: FulfillmentType;
  hasPendingAdHocPricing: boolean;
  /** A Hatly request or a store custom request without a price yet: cash on delivery only (C5, UAT 2026-11-29). */
  hasUnpricedItem: boolean;
  hasWeightedItem: boolean;
  address: DeliveryAddressSnapshot | null;
  eligibility: AddressEligibility | null;
  delivery: {
    applicable: boolean;
    feeMinor: number | null;
    /** Registered-vendor breakdown, or the Hatly-Service charge for ad-hoc orders. */
    breakdown: unknown | null;
    source: 'NONE' | 'FRESH' | 'FROZEN_QUOTE';
    adHocLocations: {
      // The resolved route ORIGIN / DESTINATION coordinates (both always set from PD-012 on; the "pickup" name is the original column name).
      pickupLatitude: number | null;
      pickupLongitude: number | null;
      destinationLatitude: number | null;
      destinationLongitude: number | null;
      /** The resolved route with labels and sources (customer's choice or the service default). Null only for a plan without an ad-hoc group. */
      route: { origin: RouteEndpoint; destination: RouteEndpoint } | null;
    } | null;
  };
  segments: CheckoutSegmentPlan[];
  offerPlans: Map<string, OfferItemPlan>;
  subtotalPlansByGroupIndex: Map<number, OfferSegmentPlan>;
  coupon: CouponOutcome;
  /** Hatly promotions applied (2026-11-27); already included in discountMinor (items) and deliveryFeeMinor (fee, as charged). */
  promotions?: import('../../promotions/promotion-engine').PromotionDecision | null;
  subtotalMinor: number;
  discountMinor: number;
  deliveryFeeMinor: number | null;
  totalMinor: number | null;
  /** PD-024: the Hatly credit vouchers that pay this order (spent when the order is placed), and why others pay nothing. */
  credit: CreditPlan | null;
  payment: {
    method: OrderPaymentMethod | null;
    electronicMethod: ElectronicPaymentMethod | null;
    walletBalanceMinor: number;
    walletAppliedMinor: number;
    /** PD-024: Hatly credit (vouchers) — what the customer holds, and what pays this order (before the wallet). */
    creditBalanceMinor: number;
    creditAppliedMinor: number;
    amountDueMinor: number | null;
    /** MANUAL_TRANSFER: fulfilment stays blocked until an admin approves the payment. */
    awaitsPaymentApproval: boolean;
  };
  eta: EtaEstimate;
  /** Fingerprint of every input a quote depends on (cart lines + prices, fulfilment, vendors, location, coupon). */
  inputsHash: string;
  /** Problems that stop an order being placed but that a quote can still describe. */
  blockers: Array<{ code: string; message: string; details?: unknown }>;
}
