import { Injectable, NotFoundException } from '@nestjs/common';
import { priceDeclineScope } from './price-decline-scope';
import { OrderVendorSegmentStatus } from './order-vendor-segment-status.enum';
import { loadRefundSummary, OrderRefundSummary } from './order-refund-summary';
import { loadSegmentHistory, SegmentHistoryEntry } from './order-segment-history';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { Order } from './entities/order.entity';
import { OrderStatus } from './order-status.enum';
import { VendorBranch } from '../vendors/entities/vendor-branch.entity';
import { Payment } from '../payments/entities/payment.entity';
import { PaymentStatus } from '../payments/payment-status.enum';
import { Delivery } from '../delivery/entities/delivery.entity';
import { Driver } from '../delivery/entities/driver.entity';
import { OrderStatusEvent } from './entities/order-status-event.entity';
import { loadOrderTimeline } from './order-status-history.service';
import { OrderEtaService, OrderEtaView } from './order-eta.service';
import { customerCancellationBlock, servicePurchaseRecordedFor } from './customer-cancellation-rule';
import { paymentBlocksFulfilment } from './order-payment-gate.service';
import { DeliveryFeeBreakdown } from '../delivery-fee/delivery-fee-calculation.service';
import { CustomItemPriceStatus, customItemPriceStatus } from './custom-item-price-status';

const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50; // sanity ceiling — not a business rule, guards against a garbage/malicious limit

/** The three tabs of the customer's order list (PD-006): ongoing · completed · cancelled. */
export type OrderListTab = 'active' | 'completed' | 'cancelled';

export const ORDER_LIST_TAB_STATUSES: Record<OrderListTab, OrderStatus[]> = {
  active: [
    OrderStatus.PENDING,
    OrderStatus.CONFIRMED,
    OrderStatus.PREPARING,
    OrderStatus.READY_FOR_PICKUP,
    OrderStatus.ASSIGNED_TO_DRIVER,
    OrderStatus.PICKED_UP,
    OrderStatus.ON_THE_WAY,
  ],
  // U2: a collected pickup order is the pickup counterpart of a delivered one.
  completed: [OrderStatus.DELIVERED, OrderStatus.COLLECTED],
  // An undelivered (FAILED_DELIVERY) order is not ongoing and did not complete: it is listed with the cancelled ones.
  cancelled: [OrderStatus.CANCELLED, OrderStatus.FAILED_DELIVERY],
};

export interface CustomerOrderSummaryView {
  id: string;
  /** The customer-facing reference (`HT-100234`) — show this, never the id. */
  orderNumber: string;
  createdAt: Date;
  status: OrderStatus;
  totalMinor: number | null;
  paymentMethod: string;
  electronicPaymentMethod: string | null;
  /** MANUAL_TRANSFER awaiting admin approval — "order created" is not "payment successful". */
  awaitingPaymentApproval: boolean;
  fulfillmentType: string;
  vendorBranchNames: string[];
  /** Owner UAT 2026-11-28: the Arabic store names, same order as `vendorBranchNames` (null = no Arabic name). */
  vendorBranchNamesAr: Array<string | null>;
  /** UAT 2026-11-28: the name the customer gave a Hatly / Wasally request (an order with no store shows it as its title). */
  serviceRequestNames: string[];
  /** Up to 3 product images from the order's own snapshots, for the visual card. */
  itemImageUrls: string[];
  itemCount: number;
  /** Operational ETA for an ongoing order; `state` explains why there is none otherwise. */
  eta: OrderEtaView;
}

export interface OrderTimelineEntryView {
  status: string;
  at: Date;
  actorRole: string | null;
}

export interface CustomerOrderPaymentView {
  method: string;
  /**
   * Manual-transfer state (PENDING · CUSTOMER_CLAIMED_TRANSFER · UNDER_REVIEW · AWAITING_CUSTOMER · PAID · REJECTED); DUE_ON_DELIVERY for COD and
   * Pay-at-Delivery; PAID for a wallet-paid order.
   */
  status: string | null;
  amountMinor: number | null;
  electronicMethod: string | null;
  walletAmountMinor: number;
  /** PD-024: paid with Hatly credit. */
  creditAmountMinor: number;
  amountDueMinor: number | null;
  awaitingApproval: boolean;
  /**
   * F-06 (owner 2026-12-10). Status AWAITING_CUSTOMER = the transfer was rejected and the customer chooses: send the rest, pay the rest
   * in cash, or cancel. `rejectionCode` says why (NO_TRANSFER / WRONG_AMOUNT), `receivedMinor` what Operations confirmed as received.
   */
  rejectionCode: string | null;
  receivedMinor: number;
  /** What the customer still has to transfer (amount − received) while the transfer is not approved; null otherwise. */
  amountToSendMinor: number | null;
  /** A cash order that started as a short transfer: the part already paid by transfer (the cash due is after it). 0 otherwise. */
  transferPaidMinor: number;
}

export interface CustomerOrderDriverView {
  name: string;
  phone: string;
}

export interface CustomerOrderItemView {
  id: string;
  productId: string | null;
  productNameSnapshot: string | null;
  productNameArSnapshot: string | null;
  productImageUrlSnapshot: string | null;
  quantity: number;
  unitPriceMinor: number | null;
  actualAmountMinor: number | null;
  /** Explicit price state of a custom / Hatly Service item (`null` for a normal catalog item). */
  priceStatus: CustomItemPriceStatus | null;
  optionsSnapshot: Array<{ name: string; valueName: string; priceDeltaMinor: number }>;
  notes: string | null;
  pricingUnitSnapshot: string | null;
  requestedWeightGrams: number | null;
  actualWeightGrams: number | null;
  estimatedAmountMinor: number | null;
  finalAmountMinor: number | null;
  freeTextDescriptionSnapshot: string | null;
  imageUrlsSnapshot: string[] | null;
  voiceNoteUrlSnapshot: string | null;
  offerMechanismSnapshot: string | null;
  offerSpecialPriceMinorSnapshot: number | null;
}

export interface CustomerOrderSegmentView {
  id: string;
  groupType: string;
  vendorBranchId: string | null;
  /** Frozen at order time; the current name only for rows that pre-date snapshots. */
  vendorBranchName: string | null;
  vendorBranchNameAr: string | null;
  branchAddress: string | null;
  status: string;
  subtotalMinor: number | null;
  /**
   * Standalone Hatly Service milestone. All five are non-null only for an AD_HOC_SERVICE segment (`groupType`
   * above), frozen at order-creation time on `OrderVendorSegment` itself — never re-derived from the current
   * cart, which may no longer exist by the time the order is viewed. Genuinely new exposure: these columns
   * already existed on the entity (populated by OrderCreationService) but were never read/returned by this
   * customer-facing view before this milestone — a real, minimal, additive gap, not a new business rule.
   */
  adHocPlaceNameSnapshot: string | null;
  adHocServiceTypeSnapshot: string | null;
  adHocPickupLatitudeSnapshot: number | null;
  adHocPickupLongitudeSnapshot: number | null;
  adHocDestinationLatitudeSnapshot: number | null;
  adHocDestinationLongitudeSnapshot: number | null;
  items: CustomerOrderItemView[];
  /** Items taken off the order because they were unavailable (PD-016). Not part of `items`, so older apps never show them as live. */
  removedItems: Array<{ id: string; productNameSnapshot: string | null; productNameArSnapshot: string | null; freeTextDescriptionSnapshot: string | null; quantity: number; removedAmountMinor: number | null; removedAt: Date }>;
  offerDiscountTypeSnapshot: string | null;
  offerDiscountValueSnapshot: number | null;
  offerEligibleSubtotalMinorSnapshot: number | null;
  offerDiscountAmountMinor: number | null;
  couponCodeSnapshot: string | null;
  /** Why this vendor's part was rejected (shown to the customer); null unless the segment was rejected with a reason. */
  rejectionReason: string | null;
  /** What happened to this segment, oldest first — without naming staff. `actorRole`: VENDOR · HATLY (operations on the vendor's behalf) · SYSTEM. */
  history: SegmentHistoryEntry[];
  /** Operational — may change; never affects any amount. */
  expectedReadyAt: Date | null;
  preparationEstimateMinutes: number | null;
}

export interface OrderDeliveryBreakdownView {
  baseFeeMinor: number;
  additionalVendorFeeMinor: number;
  additionalVendorChargeMinor: number;
  vendorCount: number;
  /** PD-009: where the base fee came from (orders frozen before zones are all DISTANCE). */
  pricingSource: 'DISTANCE' | 'DELIVERY_ZONE';
  /** Null when the fee came from a Delivery Zone — no distance was part of the price. */
  distanceMeters: number | null;
  /** The fee frozen at creation. After a vendor cancels, `deliveryFeeMinor` on the order is the CURRENT fee. */
  frozenTotalFeeMinor: number;
  vendors: Array<{ vendorBranchId: string; distanceToCustomerMeters: number | null }>;
  /**
   * What the "additional" line counts: extra STORES of a store order, or extra PLACES of a Hatly request (PD-046, owner 2026-12-14: the
   * Hatly / Wasaly fee uses the same breakdown as a store order). `vendorCount` is then the number of places (1 when none were set).
   */
  additionalKind: 'STORES' | 'PLACES';
}

export interface CustomerOrderDetailsView {
  id: string;
  /** The customer-facing reference (`HT-100234`) — show this, never the id. */
  orderNumber: string;
  createdAt: Date;
  status: OrderStatus;
  fulfillmentType: string;
  /** The immutable delivery address snapshot (coordinates + the details the customer typed). Null for pickup. */
  deliveryAddressSnapshot: unknown;
  subtotalMinor: number;
  deliveryFeeMinor: number | null;
  discountMinor: number;
  totalMinor: number | null;
  /** True while at least one Hatly Service item still has no confirmed price; the total / amount due are then unknown (`null`), never 0. */
  hasPendingPricing: boolean;
  paymentMethod: string;
  electronicPaymentMethod: string | null;
  walletAmountMinor: number;
  /** PD-024: paid with Hatly credit. */
  creditAmountMinor: number;
  amountDueMinor: number | null;
  coupon: { code: string; offerName: string; discountMinor: number; vendorBranchId: string; orderVendorSegmentId: string | null } | null;
  deliveryBreakdown: OrderDeliveryBreakdownView | null;
  /** Hatly / Wasally only (PD-012): the frozen route, origin → destination, each with label, coordinates and source. */
  deliveryRoute: { service: string | null; origin: unknown; destination: unknown } | null;
  /**
   * PD-046: a Hatly request shopped from several places (set by Operations with the price). `extraChargeMinor` is already inside the order's
   * delivery fee; show it as its own line, like the extra-store fee of a store order. Null = one place.
   */
  hatlyPlaces: { places: number; extraPlaceFeeMinor: number; extraChargeMinor: number } | null;
  /** What has been given back so far, from the real ledgers — a refund is never shown as completed before it is. */
  refundSummary: OrderRefundSummary;
  /** Set when some — but not all — vendor parts were rejected: the rest of the order continues. */
  partialRejection: { rejectedSegmentCount: number; activeSegmentCount: number } | null;
  eta: OrderEtaView;
  timeline: OrderTimelineEntryView[];
  /** Whether the customer can cancel the whole order right now (the server rule; the app only offers it when true). */
  customerCanCancel: boolean;
  payment: CustomerOrderPaymentView | null;
  cancellationReason: string | null;
  /** VN-09: Operations price the request, the customer accepts it before this time (null = no price to accept). */
  priceConfirmation: { status: 'PRICING' | 'AWAITING_CUSTOMER' | 'ACCEPTED'; dueAt: string | null; confirmedAt: string | null; declineCancels: 'ORDER' | 'PART'; declineStores: string[]; declineSegmentIds: string[] } | null;
  /** PD-037: an order not held for acceptance — the price, once set, and the customer's optional acknowledgement. Null otherwise. */
  priceNotice: { status: 'PRICING' | 'PRICE_SET' | 'ACKNOWLEDGED'; readyAt: string | null; acknowledgedAt: string | null } | null;
  cancelledByRole: string | null;
  failureReason: string | null;
  failedAt: string | null;
  segments: CustomerOrderSegmentView[];
  /**
   * null until a Driver is actually assigned (via Delivery.driverId — never a client-supplied id, and never a live-tracking
   * field). Name/phone only, from the real assigned Driver's own User row.
   */
  driver: CustomerOrderDriverView | null;
}

/** Tracking (V1): what is happening now — status, ETA, timeline, per-vendor progress. No map, no driver location. */
export interface CustomerOrderTrackingView {
  orderId: string;
  /** The customer-facing reference (`HT-100234`) — show this, never the id. */
  orderNumber: string;
  status: OrderStatus;
  fulfillmentType: string;
  eta: OrderEtaView;
  timeline: OrderTimelineEntryView[];
  segments: Array<{
    id: string;
    vendorName: string | null;
    vendorNameAr: string | null;
    status: string;
    expectedReadyAt: Date | null;
    preparationEstimateMinutes: number | null;
  }>;
  payment: { method: string; electronicMethod: string | null; status: string | null; awaitingApproval: boolean };
  customerCanCancel: boolean;
  cancellationReason: string | null;
  /** VN-09: Operations price the request, the customer accepts it before this time (null = no price to accept). */
  priceConfirmation: { status: 'PRICING' | 'AWAITING_CUSTOMER' | 'ACCEPTED'; dueAt: string | null; confirmedAt: string | null; declineCancels: 'ORDER' | 'PART'; declineStores: string[]; declineSegmentIds: string[] } | null;
  /** PD-037: an order not held for acceptance — the price, once set, and the customer's optional acknowledgement. Null otherwise. */
  priceNotice: { status: 'PRICING' | 'PRICE_SET' | 'ACKNOWLEDGED'; readyAt: string | null; acknowledgedAt: string | null } | null;
}

export interface CustomerOrderListResult {
  data: CustomerOrderSummaryView[];
  page: number;
  limit: number;
  total: number;
}

/**
 * Builds the customer-facing view of their own orders — deliberately NOT the raw Order/OrderVendorSegment/Delivery/Driver/User
 * entities, mirroring VendorOrdersService's own established discipline. Everything historical (names, prices, options, address,
 * payment choice, coupon, delivery breakdown) comes from the order's own SNAPSHOTS, never from the current catalog; only the
 * operational fields (status, ETA, timeline, payment state) reflect live state.
 *
 * Fields deliberately NEVER read/returned: Delivery's `acceptDeadlineAt`/`reassignmentCount` (internal dispatch mechanics),
 * Driver's commission / verification / live location, Payment's `verifiedByUserId` (an internal admin actor id).
 *
 * Ownership is ALWAYS `Order.customerId === customerId` from the authenticated caller — never a client-supplied id. A
 * non-existent order and someone else's order both surface as NotFoundException.
 */
@Injectable()
export class CustomerOrdersService {
  constructor(
    @InjectRepository(Order) private readonly ordersRepository: Repository<Order>,
    @InjectRepository(VendorBranch) private readonly vendorBranchesRepository: Repository<VendorBranch>,
    @InjectRepository(Payment) private readonly paymentsRepository: Repository<Payment>,
    @InjectRepository(Delivery) private readonly deliveriesRepository: Repository<Delivery>,
    @InjectRepository(Driver) private readonly driversRepository: Repository<Driver>,
    @InjectRepository(OrderStatusEvent) private readonly statusEventsRepository: Repository<OrderStatusEvent>,
    private readonly orderEtaService: OrderEtaService,
  ) {}

  async listForCustomer(
    customerId: string,
    params: { page?: number; limit?: number; status?: OrderStatus; tab?: OrderListTab },
  ): Promise<CustomerOrderListResult> {
    const page = params.page && params.page > 0 ? params.page : DEFAULT_PAGE;
    const limit = params.limit && params.limit > 0 ? Math.min(params.limit, MAX_LIMIT) : DEFAULT_LIMIT;

    const where: { customerId: string; status?: OrderStatus | ReturnType<typeof In> } = { customerId };
    if (params.status) {
      where.status = params.status;
    } else if (params.tab) {
      where.status = In(ORDER_LIST_TAB_STATUSES[params.tab]);
    }

    const [orders, total] = await this.ordersRepository.findAndCount({
      where: where as never,
      relations: { segments: { items: true } },
      order: { createdAt: 'DESC' }, // newest first
      skip: (page - 1) * limit,
      take: limit,
    });

    const nameByBranchId = await this.loadBranchNames(
      orders.flatMap((o) => o.segments.filter((s) => s.vendorBranchId && !s.vendorNameSnapshot).map((s) => s.vendorBranchId!)),
    );

    const arByBranchId = await this.loadArabicNames(orders.flatMap((o) => o.segments.filter((s) => s.vendorBranchId).map((s) => s.vendorBranchId!)));
    const data: CustomerOrderSummaryView[] = [];
    for (const order of orders) {
      const items = order.segments.flatMap((s) => (s.items ?? []).filter((i) => !i.removedAt));
      const payment = order.paymentMethod === 'MANUAL_TRANSFER' ? await this.paymentsRepository.findOne({ where: { orderId: order.id } }) : null;
      data.push({
        id: order.id,
        orderNumber: order.orderNumber,
        createdAt: order.createdAt,
        status: order.status,
        totalMinor: order.totalMinor ?? null,
        paymentMethod: order.paymentMethod,
        electronicPaymentMethod: order.electronicPaymentMethod ?? null,
        awaitingPaymentApproval: this.awaitingApproval(order, payment),
        fulfillmentType: order.fulfillmentType,
        vendorBranchNames: order.segments
          .filter((s) => s.vendorBranchId)
          .map((s) => s.vendorNameSnapshot ?? nameByBranchId.get(s.vendorBranchId!) ?? 'Vendor'),
        vendorBranchNamesAr: order.segments.filter((s) => s.vendorBranchId).map((s) => arByBranchId.get(s.vendorBranchId!) ?? null),
        serviceRequestNames: order.segments.filter((s) => !s.vendorBranchId && (s.adHocPlaceNameSnapshot ?? '').trim()).map((s) => s.adHocPlaceNameSnapshot!.trim()),
        itemImageUrls: items.map((i) => i.productImageUrlSnapshot).filter((u): u is string => !!u).slice(0, 3),
        itemCount: items.length,
        eta: await this.orderEtaService.compute({
          status: order.status,
          fulfillmentType: order.fulfillmentType,
          estimatedTravelSeconds: order.estimatedTravelSeconds,
          segments: order.segments,
          paymentBlocksFulfilment: paymentBlocksFulfilment(order.paymentMethod, payment, order.amountDueMinor),
        }),
      });
    }

    return { data, page, limit, total };
  }

  async getForCustomer(customerId: string, orderId: string): Promise<CustomerOrderDetailsView> {
    const order = await this.loadOwned(customerId, orderId);

    const nameByBranchId = await this.loadBranchNames(
      order.segments.filter((s) => s.vendorBranchId && !s.vendorNameSnapshot).map((s) => s.vendorBranchId!),
    );
    const arByBranchId = await this.loadArabicNames(order.segments.filter((s) => s.vendorBranchId).map((s) => s.vendorBranchId!));

    // Only MANUAL_TRANSFER ever creates a Payment row (see OrderCreationService).
    const payment = await this.paymentsRepository.findOne({ where: { orderId } }); // F-06: a cash order may carry a confirmed short transfer
    const driver = await this.loadDriverView(orderId);
    const delivery = await this.deliveriesRepository.findOne({ where: { orderId } });
    const query = (sql: string, params?: unknown[]) => this.ordersRepository.query(sql, params);
    const [segmentHistory, refundSummary] = await Promise.all([loadSegmentHistory(query, orderId, 'PUBLIC'), loadRefundSummary(query, orderId)]);
    const rejectedSegments = order.segments.filter((s) => s.status === OrderVendorSegmentStatus.CANCELLED).length;
    const eta = await this.orderEtaService.compute({
      status: order.status,
      fulfillmentType: order.fulfillmentType,
      estimatedTravelSeconds: order.estimatedTravelSeconds,
      segments: order.segments,
      pickedUpAt: delivery?.pickedUpAt ?? null,
      paymentBlocksFulfilment: paymentBlocksFulfilment(order.paymentMethod, payment, order.amountDueMinor),
    });

    return {
      id: order.id,
      orderNumber: order.orderNumber,
      createdAt: order.createdAt,
      status: order.status,
      fulfillmentType: order.fulfillmentType,
      deliveryAddressSnapshot: order.deliveryAddressSnapshot ?? null,
      subtotalMinor: order.subtotalMinor,
      deliveryFeeMinor: order.deliveryFeeMinor ?? null,
      discountMinor: order.discountMinor,
      totalMinor: order.totalMinor ?? null,
      hasPendingPricing: order.hasPendingAdHocPricing === true,
      paymentMethod: order.paymentMethod,
      electronicPaymentMethod: order.electronicPaymentMethod ?? null,
      walletAmountMinor: Number(order.walletAmountMinor ?? 0),
      creditAmountMinor: Number(order.creditAmountMinor ?? 0),
      amountDueMinor: order.amountDueMinor ?? null,
      coupon: order.couponSnapshot ?? null,
      deliveryBreakdown: this.publicBreakdown(order.deliveryFeeBreakdownSnapshot),
      // Hatly / Wasally (PD-012): the route as it was frozen at checkout (origin → destination with labels); null for every other order.
      deliveryRoute: this.publicRoute(order.deliveryFeeBreakdownSnapshot),
      hatlyPlaces: this.hatlyPlaces(order.deliveryFeeBreakdownSnapshot),
      refundSummary,
      partialRejection:
        rejectedSegments > 0 && rejectedSegments < order.segments.length && order.status !== OrderStatus.CANCELLED
          ? { rejectedSegmentCount: rejectedSegments, activeSegmentCount: order.segments.length - rejectedSegments }
          : null,
      eta,
      timeline: await this.loadTimeline(orderId),
      customerCanCancel: customerCancellationBlock(order.status, order.segments, (await servicePurchaseRecordedFor((q, v) => this.ordersRepository.query(q, v), [order.id])).has(order.id)) === null,
      payment: this.paymentView(order, payment),
      cancellationReason: order.cancellationReason ?? null,
      priceConfirmation: priceConfirmationView(order, order.segments),
      priceNotice: priceNoticeView(order),
      cancelledByRole: order.cancelledByRole ?? null,
      failureReason: order.failureReason ?? null,
      failedAt: order.failedAt?.toISOString() ?? null,
      segments: order.segments.map((segment) => ({
        id: segment.id,
        groupType: segment.groupType,
        vendorBranchId: segment.vendorBranchId ?? null,
        vendorBranchName: segment.vendorNameSnapshot ?? (segment.vendorBranchId ? nameByBranchId.get(segment.vendorBranchId) ?? null : null),
        vendorBranchNameAr: segment.vendorBranchId ? arByBranchId.get(segment.vendorBranchId) ?? null : null,
        branchAddress: segment.branchAddressSnapshot ?? null,
        status: segment.status,
        subtotalMinor: segment.subtotalMinor ?? null,
        adHocPlaceNameSnapshot: segment.adHocPlaceNameSnapshot ?? null,
        adHocServiceTypeSnapshot: segment.adHocServiceTypeSnapshot ?? null,
        adHocPickupLatitudeSnapshot: segment.adHocPickupLatitudeSnapshot ?? null,
        adHocPickupLongitudeSnapshot: segment.adHocPickupLongitudeSnapshot ?? null,
        adHocDestinationLatitudeSnapshot: segment.adHocDestinationLatitudeSnapshot ?? null,
        adHocDestinationLongitudeSnapshot: segment.adHocDestinationLongitudeSnapshot ?? null,
        offerDiscountTypeSnapshot: segment.offerDiscountTypeSnapshot ?? null,
        offerDiscountValueSnapshot: segment.offerDiscountValueSnapshot ?? null,
        offerEligibleSubtotalMinorSnapshot: segment.offerEligibleSubtotalMinorSnapshot ?? null,
        offerDiscountAmountMinor: segment.offerDiscountAmountMinor ?? null,
        couponCodeSnapshot: segment.couponCodeSnapshot ?? null,
        history: segmentHistory.get(segment.id) ?? [],
        rejectionReason: [...(segmentHistory.get(segment.id) ?? [])].reverse().find((e) => e.toStatus === 'CANCELLED')?.reason ?? null,
        expectedReadyAt: segment.expectedReadyAt ?? null,
        preparationEstimateMinutes: segment.preparationEstimateMinutes ?? null,
        removedItems: segment.items.filter((item) => item.removedAt).map((item) => ({ id: item.id, productNameSnapshot: item.productNameSnapshot ?? null, productNameArSnapshot: item.productNameArSnapshot ?? null, freeTextDescriptionSnapshot: item.freeTextDescriptionSnapshot ?? null, quantity: item.quantity, removedAmountMinor: item.removedAmountMinor == null ? null : Number(item.removedAmountMinor), removedAt: item.removedAt! })),
        items: segment.items.filter((item) => !item.removedAt).map((item) => ({
          id: item.id,
          productId: item.productId ?? null,
          productNameSnapshot: item.productNameSnapshot ?? null,
          productNameArSnapshot: item.productNameArSnapshot ?? null,
          productImageUrlSnapshot: item.productImageUrlSnapshot ?? null,
          quantity: item.quantity,
          unitPriceMinor: item.unitPriceMinor ?? null,
          actualAmountMinor: item.actualAmountMinor ?? null,
          priceStatus: customItemPriceStatus(item),
          optionsSnapshot: item.optionsSnapshot ?? [],
          notes: item.notes ?? null,
          pricingUnitSnapshot: item.pricingUnitSnapshot ?? null,
          requestedWeightGrams: item.requestedWeightGrams ?? null,
          actualWeightGrams: item.actualWeightGrams ?? null,
          estimatedAmountMinor: item.estimatedAmountMinor ?? null,
          finalAmountMinor: item.finalAmountMinor ?? null,
          freeTextDescriptionSnapshot: item.freeTextDescriptionSnapshot ?? null,
          imageUrlsSnapshot: item.imageUrlsSnapshot ?? null,
            voiceNoteUrlSnapshot: item.voiceNoteUrlSnapshot ?? null,
          offerMechanismSnapshot: item.offerMechanismSnapshot ?? null,
          offerSpecialPriceMinorSnapshot: item.offerSpecialPriceMinorSnapshot ?? null,
        })),
      })),
      driver,
    };
  }

  async trackForCustomer(customerId: string, orderId: string): Promise<CustomerOrderTrackingView> {
    const order = await this.loadOwned(customerId, orderId);
    const nameByBranchId = await this.loadBranchNames(
      order.segments.filter((s) => s.vendorBranchId && !s.vendorNameSnapshot).map((s) => s.vendorBranchId!),
    );
    const arByBranchId = await this.loadArabicNames(order.segments.filter((s) => s.vendorBranchId).map((s) => s.vendorBranchId!));
    const payment = await this.paymentsRepository.findOne({ where: { orderId } }); // F-06: a cash order may carry a confirmed short transfer
    const delivery = await this.deliveriesRepository.findOne({ where: { orderId } });
    const paymentView = this.paymentView(order, payment);

    return {
      orderId: order.id,
      orderNumber: order.orderNumber,
      status: order.status,
      fulfillmentType: order.fulfillmentType,
      eta: await this.orderEtaService.compute({
        status: order.status,
        fulfillmentType: order.fulfillmentType,
        estimatedTravelSeconds: order.estimatedTravelSeconds,
        segments: order.segments,
        pickedUpAt: delivery?.pickedUpAt ?? null,
        paymentBlocksFulfilment: paymentBlocksFulfilment(order.paymentMethod, payment, order.amountDueMinor),
      }),
      timeline: await this.loadTimeline(orderId),
      segments: order.segments.map((s) => ({
        id: s.id,
        // Standalone Hatly Service milestone: an AD_HOC_SERVICE segment has neither a vendorNameSnapshot nor a
        // vendorBranchId — without this fallback, tracking would show a blank vendor name for it (matches the
        // exact `vendorName ?? adHocPlaceName` fallback the Flutter cart/checkout UI already uses).
        vendorNameAr: s.vendorBranchId ? arByBranchId.get(s.vendorBranchId) ?? null : null,
        vendorName:
          s.vendorNameSnapshot ?? (s.vendorBranchId ? nameByBranchId.get(s.vendorBranchId) ?? null : null) ?? s.adHocPlaceNameSnapshot ?? null,
        status: s.status,
        expectedReadyAt: s.expectedReadyAt ?? null,
        preparationEstimateMinutes: s.preparationEstimateMinutes ?? null,
      })),
      payment: {
        method: order.paymentMethod,
        electronicMethod: order.electronicPaymentMethod ?? null,
        status: paymentView.status,
        awaitingApproval: paymentView.awaitingApproval,
      },
      customerCanCancel: customerCancellationBlock(order.status, order.segments, (await servicePurchaseRecordedFor((q, v) => this.ordersRepository.query(q, v), [order.id])).has(order.id)) === null,
      cancellationReason: order.cancellationReason ?? null,
      priceConfirmation: priceConfirmationView(order, order.segments),
      priceNotice: priceNoticeView(order),
    };
  }

  private async loadOwned(customerId: string, orderId: string): Promise<Order> {
    const order = await this.ordersRepository.findOne({ where: { id: orderId }, relations: { segments: { items: true } } });
    if (!order || order.customerId !== customerId) {
      throw new NotFoundException('Order not found.');
    }
    return order;
  }

  private async loadTimeline(orderId: string): Promise<OrderTimelineEntryView[]> {
    return loadOrderTimeline(this.statusEventsRepository, orderId);
  }

  /** "Order created" is not "payment successful": a transfer nobody has approved yet is awaiting approval. */
  private awaitingApproval(order: Order, payment: Payment | null): boolean {
    return (
      order.paymentMethod === 'MANUAL_TRANSFER' &&
      !!payment &&
      payment.status !== PaymentStatus.PAID &&
      payment.status !== PaymentStatus.REJECTED
    );
  }

  private paymentView(order: Order, payment: Payment | null): CustomerOrderPaymentView {
    const method = order.paymentMethod;
    const status =
      method === 'MANUAL_TRANSFER'
        ? payment?.status ?? null
        : method === 'WALLET'
          ? 'PAID'
          : method === 'COD' || method === 'PAY_AT_DELIVERY'
            ? 'DUE_ON_DELIVERY'
            : null;
    return {
      method,
      status,
      amountMinor: payment?.amountMinor ?? null,
      electronicMethod: order.electronicPaymentMethod ?? null,
      walletAmountMinor: Number(order.walletAmountMinor ?? 0),
      creditAmountMinor: Number(order.creditAmountMinor ?? 0),
      amountDueMinor: order.amountDueMinor ?? null,
      awaitingApproval: this.awaitingApproval(order, payment),
      rejectionCode: payment?.rejectionCode ?? null,
      receivedMinor: Number(payment?.receivedMinor ?? 0),
      amountToSendMinor:
        method === 'MANUAL_TRANSFER' && payment && payment.amountMinor != null && payment.status !== PaymentStatus.PAID && payment.status !== PaymentStatus.REJECTED
          ? Math.max(0, Number(payment.amountMinor) - Number(payment.receivedMinor ?? 0))
          : null,
      transferPaidMinor:
        method !== 'MANUAL_TRANSFER' && payment?.method === 'MANUAL_TRANSFER' && payment.status === PaymentStatus.PAID ? Number(payment.amountMinor ?? 0) : 0,
    };
  }

  /** PD-046: the places Operations set on a Hatly request, when more than one (each extra place adds the extra-store fee). */
  private hatlyPlaces(snapshot: unknown): CustomerOrderDetailsView['hatlyPlaces'] {
    const x = (snapshot as { extraStops?: { places?: unknown; feeMinorUsed?: unknown; chargeMinor?: unknown } } | null)?.extraStops;
    const places = Number(x?.places);
    if (!x || !Number.isInteger(places) || places < 2) return null;
    return { places, extraPlaceFeeMinor: Number(x.feeMinorUsed ?? 0), extraChargeMinor: Number(x.chargeMinor ?? 0) };
  }

  private publicRoute(snapshot: unknown): { service: string | null; origin: unknown; destination: unknown } | null {
    const b = snapshot as { service?: string; route?: { origin?: unknown; destination?: unknown } } | null;
    if (!b?.route?.origin || !b.route.destination) return null;
    return { service: b.service ?? null, origin: b.route.origin, destination: b.route.destination };
  }

  /** The customer-safe subset of the frozen delivery breakdown (no internal route legs). Null for pickup orders. */
  private publicBreakdown(snapshot: unknown): OrderDeliveryBreakdownView | null {
    const adHoc = this.adHocBreakdown(snapshot);
    if (adHoc) return adHoc;
    const b = snapshot as Partial<DeliveryFeeBreakdown> | null;
    if (!b || !Array.isArray(b.vendorSequence) || typeof b.deliveryFeeMinor !== 'number') return null;
    const charge = Number(b.additionalVendorChargeMinor ?? 0);
    return {
      baseFeeMinor: b.deliveryFeeMinor - charge,
      additionalVendorFeeMinor: Number(b.additionalVendorFeeMinorUsed ?? 0),
      additionalVendorChargeMinor: charge,
      vendorCount: b.vendorSequence.length,
      pricingSource: b.pricingSource === 'DELIVERY_ZONE' ? 'DELIVERY_ZONE' : 'DISTANCE',
      distanceMeters: b.pricingSource === 'DELIVERY_ZONE' || b.roundedTotalDistanceMeters == null ? null : Number(b.roundedTotalDistanceMeters),
      frozenTotalFeeMinor: b.deliveryFeeMinor,
      vendors: b.vendorSequence.map((s) => ({ vendorBranchId: s.vendorBranchId, distanceToCustomerMeters: s.distanceToCustomerMeters })),
      additionalKind: 'STORES',
    };
  }

  /**
   * A Hatly / Wasaly request's fee in the same shape as a store order's: the fee charged for the trip (after the service multiplier) as the
   * base, the extra places Operations set (PD-046) as the additional line, and the trip distance. Null when the snapshot is not ad-hoc.
   */
  private adHocBreakdown(snapshot: unknown): OrderDeliveryBreakdownView | null {
    const b = snapshot as {
      vendorSequence?: unknown;
      chargeMinor?: unknown;
      pricingSource?: unknown;
      roundedDistanceMeters?: unknown;
      extraStops?: { places?: unknown; feeMinorUsed?: unknown; chargeMinor?: unknown };
    } | null;
    if (!b || Array.isArray(b.vendorSequence) || typeof b.chargeMinor !== 'number') return null;
    const places = Number(b.extraStops?.places);
    const extra = Number(b.extraStops?.chargeMinor ?? 0);
    const zone = b.pricingSource === 'DELIVERY_ZONE';
    const distance = Number(b.roundedDistanceMeters);
    return {
      baseFeeMinor: b.chargeMinor,
      additionalVendorFeeMinor: Number(b.extraStops?.feeMinorUsed ?? 0),
      additionalVendorChargeMinor: Number.isFinite(extra) ? extra : 0,
      vendorCount: Number.isInteger(places) && places >= 1 ? places : 1,
      pricingSource: zone ? 'DELIVERY_ZONE' : 'DISTANCE',
      distanceMeters: zone || b.roundedDistanceMeters == null || !Number.isFinite(distance) ? null : distance,
      frozenTotalFeeMinor: b.chargeMinor + (Number.isFinite(extra) ? extra : 0),
      vendors: [],
      additionalKind: 'PLACES',
    };
  }

  /** The store's Arabic name (vendor, else branch) per branch; branches without one are absent. */
  private async loadArabicNames(vendorBranchIds: string[]): Promise<Map<string, string>> {
    const ids = [...new Set(vendorBranchIds)];
    if (ids.length === 0) return new Map();
    const branches = await this.vendorBranchesRepository.find({ where: ids.map((id) => ({ id })), relations: { vendor: true } });
    const out = new Map<string, string>();
    for (const b of branches) {
      const ar = (b.vendor?.nameAr ?? b.nameAr ?? '').trim();
      if (ar) out.set(b.id, ar);
    }
    return out;
  }

  private async loadBranchNames(vendorBranchIds: string[]): Promise<Map<string, string>> {
    const ids = [...new Set(vendorBranchIds)];
    if (ids.length === 0) return new Map();
    const branches = await this.vendorBranchesRepository.find({
      where: ids.map((id) => ({ id })),
      relations: { vendor: true },
    });
    return new Map(branches.map((b) => [b.id, b.vendor?.name ?? b.name]));
  }

  /** name + phone, derived ONLY from the actual Driver assigned via Delivery.driverId. No live location is read or returned. */
  private async loadDriverView(orderId: string): Promise<CustomerOrderDriverView | null> {
    const delivery = await this.deliveriesRepository.findOne({ where: { orderId } });
    if (!delivery?.driverId) return null;

    const driver = await this.driversRepository.findOne({
      where: { id: delivery.driverId },
      relations: { user: true },
    });
    if (!driver?.user) return null;

    return { name: driver.user.fullName, phone: driver.user.phone };
  }
}

/** VN-09: where the customer's price acceptance stands. */
export function priceConfirmationView(
  order: { requiresPriceConfirmation?: boolean; priceConfirmationDueAt?: Date | null; priceConfirmedAt?: Date | null; addressCorrectionAwaiting?: boolean },
  segments: Parameters<typeof priceDeclineScope>[0] = [],
) {
  if (!order.requiresPriceConfirmation) return null;
  const status: 'PRICING' | 'AWAITING_CUSTOMER' | 'ACCEPTED' = order.priceConfirmedAt ? 'ACCEPTED' : order.priceConfirmationDueAt ? 'AWAITING_CUSTOMER' : 'PRICING';
  // Owner 2026-12-13: on an order from several stores a decline cancels only the stores with a custom request — the app says which.
  // PD-051: declining the new total of an address correction cancels the whole order.
  const scope = order.addressCorrectionAwaiting ? { partial: false, declinedStoreNames: [] as string[], declinedSegmentIds: [] as string[] } : priceDeclineScope(segments);
  return {
    status,
    dueAt: order.priceConfirmationDueAt?.toISOString() ?? null,
    confirmedAt: order.priceConfirmedAt?.toISOString() ?? null,
    declineCancels: scope.partial ? ('PART' as const) : ('ORDER' as const),
    declineStores: scope.declinedStoreNames,
    // The store parts a decline cancels — the apps name them from their own (Arabic / English) store names.
    declineSegmentIds: scope.declinedSegmentIds,
  };
}

/** PD-037: an order placed while the customer's acceptance was off — told the price, may acknowledge it (optional, no deadline). */
export function priceNoticeView(order: { priceAcknowledgementOnly?: boolean; priceReadyAt?: Date | null; priceAcknowledgedAt?: Date | null; status?: string }) {
  if (!order.priceAcknowledgementOnly) return null;
  const status: 'PRICING' | 'PRICE_SET' | 'ACKNOWLEDGED' = order.priceAcknowledgedAt ? 'ACKNOWLEDGED' : order.priceReadyAt ? 'PRICE_SET' : 'PRICING';
  // PD-042: an order that ended without a price (delivered — the goods were paid to the driver — or cancelled) no longer shows
  // "Hatly is pricing your request".
  if (status === 'PRICING' && order.status && ['DELIVERED', 'CANCELLED', 'FAILED_DELIVERY', 'COLLECTED'].includes(order.status)) return null;
  return { status, readyAt: order.priceReadyAt?.toISOString() ?? null, acknowledgedAt: order.priceAcknowledgedAt?.toISOString() ?? null };
}
