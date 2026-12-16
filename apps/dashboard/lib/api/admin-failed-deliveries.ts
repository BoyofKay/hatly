import { DeliveryAddressView } from '../delivery-address';
import { apiClient } from './client';

/** Mirrors the real backend `FailedDeliveryQueueItem` exactly (failed-delivery-resolution.service.ts). */
export interface FailedDeliveryQueueItem {
  orderId: string;
  orderNumber: string;
  failedAt: string | null;
  failureReason: string | null;
  customerId: string;
  customerName: string | null;
  driverId: string | null;
  driverName: string | null;
  totalMinor: number | null;
  paymentMethod: string;
  paymentStatus: string | null;
  createdAt: string;
  /** Owner UAT 2026-12-10: NEEDS_DECISION, or REFUND_NOT_CARRIED_OUT (a refund was decided but not carried out yet). */
  stage: 'NEEDS_DECISION' | 'REFUND_NOT_CARRIED_OUT';
  recordedRefundMinor: number | null;
}

/** BUY_FROM_PLACE: origin = the named place (pickup*), destination = the order's delivery address. DELIVER_TO_PLACE: origin = the delivery address, destination = the named place (destination*). */
export interface AdminHatlyService {
  serviceType: string | null;
  placeName: string | null;
  /** Arabic form of the place (External / Direct orders from a registered store). */
  placeNameAr?: string | null;
  pickupLatitude: number | null;
  pickupLongitude: number | null;
  destinationLatitude: number | null;
  destinationLongitude: number | null;
  /** Orders placed from PD-012 on: the route as it was frozen at checkout (origin → destination). Absent for earlier orders. */
  route?: { origin: AdminRoutePoint; destination: AdminRoutePoint } | null;
  /** Owner UAT 2026-11-29 (RT-03): the fee calculation as frozen at placement. */
  feeCalculation?: {
    pricingSource: string | null;
    distanceMethod: 'ROAD' | 'STRAIGHT_LINE' | null;
    rawDistanceMeters: number | null;
    roundedDistanceMeters: number | null;
    roadFactorUsed: number | null;
    pricePer100mMinorUsed: number | null;
    minimumDeliveryFeeMinorUsed: number | null;
    longDistanceFromMetersUsed?: number | null;
    longDistancePricePer100mMinorUsed?: number | null;
    maximumDeliveryFeeMinorUsed?: number | null;
    baseFeeMinor: number | null;
    multiplierUsed: number | null;
    chargeMinor: number | null;
    /** PD-046: places Operations set on a Hatly request (null = not set / 1) and the extra charge added to the fee. */
    places?: number | null;
    extraPlaceFeeMinorUsed?: number | null;
    extraPlacesChargeMinor?: number | null;
  } | null;
}

export interface AdminRoutePoint {
  latitude: number;
  labelAr?: string | null;
  longitude: number;
  label: string | null;
  source: 'CUSTOMER' | 'DEFAULT' | 'ADDRESS';
}

export interface AdminSegmentHistoryEntry {
  id: string;
  fromStatus: string | null;
  toStatus: string;
  at: string;
  onBehalfOfVendor: boolean;
  /** SYSTEM when the platform itself made the change. */
  actorRole: string;
  actorName?: string | null;
  reason: string | null;
}

export interface AdminRefundSummary {
  walletRefundedMinor: number;
  transferRefundRecordedMinor: number;
  transferRefundSentMinor: number;
  pendingRefundMinor: number;
  totalRefundMinor: number;
  status: string;
  transferRefunds: Array<{ id: string; amountMinor: number; recordedAt: string; sentAt: string | null }>;
}

/** Mirrors the real backend `AdminOrderDetailView` exactly (admin-orders.service.ts, Chunk 2a). Only the shape actually used by this chunk's UI is declared here. */
export interface AdminOrderDetail {
  id: string;
  /** M3b (G-04) addition to this existing type — the backend's `AdminOrderDetailView` already returned this field; it just wasn't declared here yet since Failed Deliveries never needed to show it. */
  orderNumber: string;
  status: string;
  /** Operations' note for the driver (owner decision 2026-11-27). */
  operationsNoteForDriver?: string | null;
  customerId: string;
  fulfillmentType: string;
  paymentMethod: string;
  subtotalMinor: number;
  deliveryFeeMinor: number | null;
  discountMinor: number;
  totalMinor: number | null;
  walletAmountMinor?: number;
  /** PD-024: paid with Hatly credit. */
  creditAmountMinor?: number;
  amountDueMinor?: number | null;
  hasPendingAdHocPricing: boolean;
  /** VN-09: the transfer app the customer chose, when any. */
  electronicPaymentMethod?: string | null;
  /** VN-09: Operations price an unpriced request, the customer accepts it in time (null = not required for this order). */
  /** Owner 2026-12-13: `declineCancels` PART = a decline cancels only `declineStores` (the stores with a custom request); the rest continues. */
  priceConfirmation?: { status: 'PRICING' | 'AWAITING_CUSTOMER' | 'ACCEPTED'; dueAt: string | null; confirmedAt: string | null; declineCancels?: 'ORDER' | 'PART'; declineStores?: string[]; declineSegmentIds?: string[] } | null;
  /** PD-039: EXTERNAL (a store needs a driver) / DIRECT (phone / WhatsApp customer), created by Operations. Null for app orders. */
  externalKind?: 'EXTERNAL' | 'DIRECT' | null;
  externalDetails?: { pickup: { text: string; textAr?: string | null; latitude?: number | null; longitude?: number | null; vendorBranchId?: string | null }; dropoff: { text: string; textAr?: string | null; latitude?: number | null; longitude?: number | null; deliveryZoneId?: string | null }; description: string } | null;
  /** PD-038: Operations accepted the price for the customer. */
  priceConfirmedByStaff?: boolean;
  /** PD-037: an order not held for acceptance — the customer is told the price and may acknowledge it. */
  priceNotice?: { status: 'PRICING' | 'PRICE_SET' | 'ACKNOWLEDGED'; readyAt: string | null; acknowledgedAt: string | null } | null;
  /** Hatly Service pricing Admin UI: at least one Hatly Service request is still PENDING. */
  hasPendingHatlyServicePricing?: boolean;
  deliveryAddress?: DeliveryAddressView | null;
  cancellationReason: string | null;
  cancelledByRole: string | null;
  /** PD-028 A: "Hatly – <name>" or "Hatly" when Hatly staff cancelled. */
  cancelledByName?: string | null;
  failureReason: string | null;
  failedAt: string | null;
  createdAt: string;
  updatedAt: string;
  customer: { id: string; fullName: string; phone: string } | null;
  /** Null for a released order (back to READY_FOR_PICKUP): only the driver actually on (or who finished) the order. */
  driver: { id: string; fullName: string; phone: string } | null;
  /** Control Tower milestone: status history, oldest first. */
  timeline?: Array<{ status: string; at: string; actorRole: string | null; actorName?: string | null }>;
  /** Control Tower milestone: dispatch facts of the delivery (null before any assignment). */
  delivery?: {
    assignedAt: string | null;
    acceptDeadlineAt: string | null;
    /** R16: when the current driver acknowledged (null = not yet). */
    acknowledgedAt?: string | null;
    pickedUpAt: string | null;
    deliveredAt: string | null;
    reassignmentCount: number;
  } | null;
  /** Control Tower milestone: "no eligible driver" alerts for this order, newest first. */
  dispatchAlerts?: Array<{ id: string; reason: string; detail?: string | null; createdAt: string; resolvedAt: string | null }>;
  /** Order operations: every automatic assignment attempt and its outcome, newest first. */
  dispatchAttempts?: Array<{ outcome: string; driverId: string | null; detail: string | null; at: string }>;
  /** Order operations: what has been given back so far, from the real ledgers. */
  refundSummary?: AdminRefundSummary;
  /** PD-015: the Hatly-funded promotional cost, recorded minus restored (informational — not a refund). */
  hatlyFundedDiscount?: { recordedMinor: number; restoredMinor: number; netMinor: number };
  segments: Array<{
    id: string;
    groupType: string;
    vendorBranchId: string | null;
    status: string;
    subtotalMinor: number | null;
    vendorName?: string | null;
    branchName?: string | null;
    /** Every transition of the segment, oldest first (who, in which role, on whose behalf, and why). */
    history?: AdminSegmentHistoryEntry[];
    rejectionReason?: string | null;
    /** 2026-12-07: the store's Arabic name and phone numbers (WhatsApp marked). */
    storeContact?: { vendorNameAr: string | null; branchNameAr: string | null; phones: Array<{ number: string; whatsapp: boolean; label: string | null }> } | null;
    /** 2026-12-07: what the driver pays this store (after a discount the store pays); null before pricing. */
    payStoreMinor?: number | null;
    /** Hatly Service request details — present only for an AD_HOC_SERVICE segment. */
    hatlyService?: AdminHatlyService | null;
    /** Items taken off the order (unavailable, or a declined custom item): kept for the record, no longer charged. */
    removedItems?: Array<{ id: string; productNameSnapshot: string | null; productNameArSnapshot?: string | null; freeTextDescriptionSnapshot?: string | null; quantity: number; removedAmountMinor: number | null }>;
    items: Array<{
      id: string;
      productId: string | null;
      productNameSnapshot: string | null;
      productNameArSnapshot?: string | null;
      /** The customer's choices, extras and removals (Arabic names on orders from 2026-12-07). */
      options?: Array<{ name: string; nameAr: string | null; valueName: string; valueNameAr: string | null; priceDeltaMinor: number }>;
      notes?: string | null;
      freeTextDescription: string | null;
      imageUrls: string[] | null;
      /** The customer's voice note (Hatly upload), or null. */
      voiceNoteUrl?: string | null;
      quantity: number;
      unitPriceMinor: number | null;
      actualAmountMinor: number | null;
      /** `null` for a normal catalog item. */
      priceStatus?: 'PENDING' | 'CONFIRMED' | null;
      /** Owner 2026-12-13: why Operations confirmed this price as 0 (null otherwise). */
      zeroPriceReason?: string | null;
      requestedWeightGrams: number | null;
      actualWeightGrams: number | null;
      estimatedAmountMinor?: number | null;
      finalAmountMinor?: number | null;
      offerDiscountAmountMinor: number | null;
      orderVendorSegmentId: string;
    }>;
  }>;
  payment: { id: string; method: string; status: string; amountMinor: number | null; receivedMinor?: number; rejectionCode?: string | null; rejectionReason?: string | null; createdAt: string; updatedAt: string } | null;
  financialEvents: Array<{ id: string; type: string; direction: string; amountMinor: number | null; paymentId?: string | null; createdAt?: string }>;
  driverCashRemainders: Array<{ id: string; status: string; remainderAmountMinor: number }>;
  adHocPurchaseRecords: Array<{ id: string; orderItemId: string; amountMinor: number; recordedByRole: string }>;
  /** F-17 (owner 2026-12-10): the Wasaly conditions the customer accepted (null = none recorded, e.g. not a Wasaly order). */
  wasalyConsent?: { version: string; acceptedAt: string; acceptedGroups: string[]; appVersion: string | null; platform: string | null; locale: string | null } | null;
  /** F-17: the driver's pickup photos of each Wasaly part, by part id. */
  pickupPhotos?: Record<string, string[]>;
  /** PD-050: the customer app that placed the order ("customer-android/68"); null = the app did not say, or an older order. */
  clientApp?: string | null;
  /** PD-050: address flags frozen when the order was placed (null for older orders). */
  addressCheck?: OrderAddressCheck | null;
}

export type OrderAddressFlag = 'TEXT_NAMES_OTHER_PLACE' | 'PIN_FAR' | 'PIN_NOT_CHECKED' | 'OLD_APP';
export interface OrderAddressPlace { id: string; nameAr: string; name: string; zoneNameAr: string | null; areaType: 'TOWN' | 'VILLAGE'; deliveryFeeMinor: number; pinDistanceMeters?: number | null }
export interface OrderAddressCheck {
  flags: OrderAddressFlag[];
  review: boolean;
  chosen: OrderAddressPlace | null;
  placesNamed: OrderAddressPlace[];
  pinNearer: OrderAddressPlace | null;
  pinDistanceMeters: number | null;
  clientApp: string | null;
  checkedAt: string;
}

/** Mirrors the real backend `FailedDeliveryResolution` entity exactly (Chunk 2b). */
export interface FailedDeliveryResolutionRecord {
  id: string;
  orderId: string;
  outcome: 'RESOLVED_NO_REFUND' | 'REFUND_CUSTOMER';
  refundAmountMinor: number | null;
  driverReviewNeeded: boolean;
  driverReviewNotes: string | null;
  notes: string | null;
  resolvedByUserId: string;
  resolvedAt: string;
}

/** Mirrors the real backend `FailedDeliveryRefundResult` exactly (Chunk 2c). */
export interface FailedDeliveryRefundResult {
  orderId: string;
  resolutionId: string;
  refundAmountMinor: number;
  paymentId: string | null;
  transferRefundedMinor?: number;
  walletRefundedMinor?: number;
  status: 'REFUNDED' | 'ALREADY_REFUNDED';
}

/** `GET admin/orders/:id/failed-delivery-resolution` — the recorded decision (null when none) and whether its refund was carried out. */
export interface FailedDeliveryResolutionView {
  resolution: FailedDeliveryResolutionRecord | null;
  refundCarriedOut: boolean;
  refundPending: boolean;
}

export async function getFailedDeliveryResolution(orderId: string): Promise<FailedDeliveryResolutionView> {
  const res = await apiClient.get(`/admin/orders/${orderId}/failed-delivery-resolution`);
  return res.data.data;
}

/** Reuses the real backend `GET admin/orders/failed-deliveries` (Chunk 2b). */
export async function listFailedDeliveryQueue(): Promise<FailedDeliveryQueueItem[]> {
  const res = await apiClient.get('/admin/orders/failed-deliveries');
  return res.data.data;
}

/** Reuses the real backend `GET admin/orders/:id` (Chunk 2a) — the same general-purpose Admin Order Detail endpoint, not a Failed-Delivery-specific one. */
export async function getAdminOrderDetail(orderId: string): Promise<AdminOrderDetail> {
  const res = await apiClient.get(`/admin/orders/${orderId}`);
  return res.data.data;
}

export interface CreateFailedDeliveryResolutionInput {
  outcome: 'RESOLVED_NO_REFUND' | 'REFUND_CUSTOMER';
  refundAmountMinor?: number;
  driverReviewNeeded?: boolean;
  driverReviewNotes?: string;
  notes?: string;
}

/** Reuses the real backend `POST admin/orders/:id/failed-delivery-resolution` (Chunk 2b). Terminal — the backend has no update/delete endpoint for this, and neither does this client. */
export async function createFailedDeliveryResolution(
  orderId: string,
  input: CreateFailedDeliveryResolutionInput,
): Promise<FailedDeliveryResolutionRecord> {
  const res = await apiClient.post(`/admin/orders/${orderId}/failed-delivery-resolution`, input);
  return res.data.data;
}

/** Reuses the real backend `POST admin/orders/:id/failed-delivery-refund` (Chunk 2c). Deliberately a separate call from resolution creation — the backend keeps decision and execution as two distinct actions. */
export async function executeFailedDeliveryRefund(orderId: string): Promise<FailedDeliveryRefundResult> {
  const res = await apiClient.post(`/admin/orders/${orderId}/failed-delivery-refund`);
  return res.data.data;
}

/** Operations write (or clear with an empty text) the note the driver sees on this order. */
export async function setOrderDriverNote(orderId: string, note: string): Promise<string | null> {
  const res = await apiClient.patch(`/admin/orders/${orderId}/driver-note`, { note });
  return res.data.data.operationsNoteForDriver ?? null;
}

/** PD-038: Operations accept the price for the customer (the customer agreed by phone / WhatsApp, or a Direct order). */
export async function acceptPriceForCustomer(orderId: string): Promise<void> {
  await apiClient.post(`/admin/orders/${orderId}/price/accept-for-customer`, {});
}

/** PD-038: Operations record that the customer declined the price — the order is cancelled (owner 2026-12-13: on a several-store order, only the stores with a custom request). */
export async function declinePriceForCustomer(orderId: string, note?: string): Promise<void> {
  await apiClient.post(`/admin/orders/${orderId}/price/decline-for-customer`, { note: note ?? null });
}
