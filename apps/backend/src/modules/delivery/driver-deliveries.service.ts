import { AdHocServiceType } from '../cart/ad-hoc-service-type.enum';
import { Injectable, NotFoundException, Optional } from '@nestjs/common';
import { FrozenRoute, readFrozenRoute } from '../orders/frozen-route';
import { DeliveryAddressSnapshot } from '../orders/entities/order.entity';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Not, Repository } from 'typeorm';
import { OrderStatus } from '../orders/order-status.enum';
import { Delivery } from './entities/delivery.entity';
import { VendorBranch } from '../vendors/entities/vendor-branch.entity';
import { externalLabels, pickupBranchNames } from '../admin-platform/orders/external-order-labels';
import { DriverAuthorizationService } from './driver-authorization.service';
import { CartGroupType } from '../cart/cart-group-type.enum';
import { FrozenRoutePoint } from '../orders/frozen-route';
import { haversineDistanceMeters } from '../service-areas/service-area-resolver.service';
import { BusinessConfigService } from '../business-config/business-config.service';
import { mayContinueWithoutPrice, totalsWithoutPrice } from '../orders/hatly-no-price';

/** `labelAr`: the Arabic form of `label` when it differs (External / Direct orders: store and neighbourhood names — owner 2026-12-13). */
type RoutePointView = FrozenRoutePoint & { address?: DeliveryAddressSnapshot | null; labelAr?: string | null };
/** A point picked from a saved address lies on it (the app sends the address's own pin or centre). */
const SAME_ADDRESS_METERS = 30;

/**
 * Builds the driver-facing view of a delivery. Three confirmed rules
 * enforced here, at the view-building layer:
 *   1. A driver only ever sees deliveries actually assigned to THEM
 *      (Delivery.driverId) — filtered at the query itself, not
 *      filtered after fetching everything.
 *   2. UNLIKE VendorOrdersService (Phase B), this view DOES include
 *      customer name/phone/delivery address — confirmed approved
 *      specifically for drivers, does not change the separate,
 *      still-standing Vendor restriction.
 *   3. UNLIKE VendorOrdersService, this view includes ALL of the
 *      order's segments (every vendor), not just one — a direct,
 *      necessary consequence of the already-approved Multi-Vendor
 *      design: a driver's job is to visit every vendor in the order,
 *      so restricting them to one segment (as vendors are restricted)
 *      would make multi-vendor delivery impossible to execute. This
 *      is not a new rule — it follows from Multi-Vendor's own already-
 *      approved shape once driver visibility was confirmed.
 */

export interface DriverDeliverySegmentItemView {
  id: string;
  productId: string | null;
  productNameSnapshot: string | null;
  productNameArSnapshot: string | null;
  quantity: number;
  optionsSnapshot: Array<{ name: string; valueName: string; priceDeltaMinor: number }>;
  notes: string | null;
  freeTextDescriptionSnapshot: string | null;
  imageUrlsSnapshot: string[] | null;
  voiceNoteUrlSnapshot: string | null;
  /**
   * PHASE I-A, CHUNK 5 addition. Same additive, read-only fix already
   * applied to VendorOrderItemView in Chunk 4 — previously absent
   * here too, which meant the Driver UI had no way to know which
   * items are WEIGHT-priced or what to record. Purely additive: no
   * calculation, no state change, no new business rule.
   */
  pricingUnitSnapshot: string | null;
  requestedWeightGrams: number | null;
  actualWeightGrams: number | null;
  /** VN-09: the price Operations entered (custom items), and the weight adjustment amounts. Read-only for the driver. */
  actualAmountMinor: number | null;
  estimatedAmountMinor: number | null;
  finalAmountMinor: number | null;
}

export interface DriverDeliverySegmentView {
  id: string;
  groupType: string;
  status: string;
  vendorBranchId: string | null;
  vendorBranchName: string | null;
  vendorBranchNameAr: string | null;
  vendorBranchAddress: string | null;
  vendorBranchLatitude: number | null;
  vendorBranchLongitude: number | null;
  adHocPlaceNameSnapshot: string | null;
  adHocServiceTypeSnapshot: string | null;
  adHocPickupLatitudeSnapshot: number | null;
  adHocPickupLongitudeSnapshot: number | null;
  adHocDestinationLatitudeSnapshot: number | null;
  adHocDestinationLongitudeSnapshot: number | null;
  vendorNoteSnapshot: string | null;
  /**
   * PD-027 (owner 2026-12-07): what the driver pays this store at pickup — its items less any discount the store pays itself. Shown on
   * every store order, with or without an offer. Null for a Hatly / Wasally part or a cancelled store.
   */
  payStoreMinor: number | null;
  /** When the driver marked this store picked up (multi-store orders: one store at a time). Null = not yet. */
  pickedUpAt: Date | null;
  /** F-17: true for a Wasaly part while the admin setting requires a pickup photo (PD-042: off by default) — a photo before "picked up". */
  pickupPhotoRequired: boolean;
  pickupPhotoUrls: string[];
  items: DriverDeliverySegmentItemView[];
}

export interface DriverDeliveryView {
  id: string; // Delivery.id
  orderId: string;
  /** The human order number (HT-…), never the internal id. */
  orderNumber: string;
  orderStatus: string;
  fulfillmentType: string;
  orderNote: string | null;
  /** Operations' note for the driver (owner decision 2026-11-27), or null. */
  operationsNote: string | null;
  paymentMethod: string;
  electronicPaymentMethod: string | null;
  totalMinor: number | null;
  /**
   * PD-042: true while a Hatly request has no price but may finish without one — "Pay the store: No price" and collect only
   * `collectFromCustomerMinor` (the delivery fee, after discounts / wallet). `totalMinor` / `amountDueMinor` are then the fee-only amounts.
   */
  priceMissing: boolean;
  /**
   * Driver Core + Dispatch Foundation milestone. The amount the driver must actually collect on delivery —
   * NEVER `totalMinor` (which can overstate it once wallet credit has already covered part of the order).
   * Already computed and stored server-side (`Order.amountDueMinor`, set at checkout/order-creation) — this
   * is purely additive exposure, no new financial ledger, no new calculation. Meaningful only for COD/
   * PAY_AT_DELIVERY; for MANUAL_TRANSFER the amount was already collected before dispatch (payment gating),
   * so a driver has nothing left to collect even though this field is still populated for completeness.
   */
  amountDueMinor: number | null;
  /**
   * PD-027 (owner 2026-12-07): what the driver collects from the customer — after every discount, Hatly wallet and Hatly credit. 0 when
   * the order was paid before delivery (electronic / transfer / wallet); null while the total is not known yet.
   */
  collectFromCustomerMinor: number | null;
  /** The sum of `payStoreMinor` of the order's stores (what the driver pays all the stores). */
  payStoresTotalMinor: number;
  /** Paid by the customer's Hatly wallet / Hatly credit (so the driver collects less than the order total). */
  walletPaidMinor: number;
  creditPaidMinor: number;
  customerName: string;
  customerPhone: string;
  /**
   * PD-039: EXTERNAL (a store needs a driver — collect only the delivery fee; the goods money is between the store and you) or DIRECT (a
   * customer who ordered by phone / WhatsApp). Null for app orders. For these orders `customerName` / `customerPhone` are the contact
   * Operations entered (empty when none was given).
   */
  externalKind: 'EXTERNAL' | 'DIRECT' | null;
  /** The order's frozen address snapshot, with the structured details drivers need to find the door. Null for a pickup order. */
  deliveryAddress: DeliveryAddressSnapshot | null;
  /** Hatly / Wasally orders (PD-012): where to go first and where to deliver — the frozen route. Null for every other order. */
  /** Each end may carry `address` (owner UAT 2026-11-29): the customer's address details when the end is one of their addresses. */
  serviceRoute: (FrozenRoute & { origin: RoutePointView; destination: RoutePointView }) | null;
  assignedAt: Date | null;
  acceptDeadlineAt: Date | null;
  /** R16: when this driver acknowledged the assignment (null = not yet). */
  acknowledgedAt: Date | null;
  pickedUpAt: Date | null;
  deliveredAt: Date | null;
  segments: DriverDeliverySegmentView[];
}

/** Order states after which a delivery is history for the driver. */
const FINISHED_ORDER_STATUSES = [OrderStatus.DELIVERED, OrderStatus.FAILED_DELIVERY, OrderStatus.CANCELLED, OrderStatus.COLLECTED];
/** How many finished deliveries the driver's list carries (newest first). Active ones are never cut. */
export const DRIVER_FINISHED_DELIVERIES_LIMIT = 200;

@Injectable()
export class DriverDeliveriesService {
  constructor(
    @InjectRepository(Delivery) private readonly deliveriesRepository: Repository<Delivery>,
    @InjectRepository(VendorBranch) private readonly vendorBranchesRepository: Repository<VendorBranch>,
    private readonly driverAuthorizationService: DriverAuthorizationService,
    // PD-042: whether the Wasaly pickup photo is required follows the admin setting (default off).
    @Optional() private readonly config?: BusinessConfigService,
  ) {}

  /**
   * Security milestone — bounded. Every ACTIVE delivery is always returned; finished ones (delivered / failed / cancelled / collected)
   * only the newest DRIVER_FINISHED_DELIVERIES_LIMIT. The list used to return the driver's whole history — each row carrying a past
   * customer's name, phone and address — growing forever with every delivery (data minimisation + per-request cost).
   */
  async listForUser(userId: string, scope: 'active' | 'finished' | 'all' = 'all'): Promise<DriverDeliveryView[]> {
    const driver = await this.driverAuthorizationService.getDriverForUser(userId);
    const relations = { order: { customer: true, segments: { items: true } } };
    const [active, finished] = await Promise.all([
      scope === 'finished' ? Promise.resolve([] as Delivery[]) : this.deliveriesRepository.find({
        // A READY_FOR_PICKUP order is waiting for a driver: a delivery row may still name the driver it was RELEASED from (hand-back or
        // timeout), who is no longer on the order and must not see it — nor the customer's name, phone and address on it.
        where: { driverId: driver.id, order: { status: Not(In([...FINISHED_ORDER_STATUSES, OrderStatus.READY_FOR_PICKUP])) } },
        relations,
        order: { createdAt: 'DESC' },
      }),
      scope === 'active' ? Promise.resolve([] as Delivery[]) : this.deliveriesRepository.find({
        where: { driverId: driver.id, order: { status: In(FINISHED_ORDER_STATUSES) } },
        relations,
        order: { createdAt: 'DESC' },
        take: DRIVER_FINISHED_DELIVERIES_LIMIT,
      }),
    ]);
    const deliveries = [...active, ...finished].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return this.buildViews(deliveries);
  }

  /**
   * `options.implicitAcknowledgement` (default true): driver-app builds WITHOUT an acknowledge button (≤ 1.0.0+5) acknowledge by opening
   * the assignment — backward compatibility (R38). Builds that send `X-Hatly-Driver-Ack: explicit` acknowledge only with the button
   * (`POST …/acknowledge`, R16), so opening the order never acknowledges it for them.
   */
  async getForUser(userId: string, deliveryId: string, options: { implicitAcknowledgement?: boolean } = {}): Promise<DriverDeliveryView> {
    const driver = await this.driverAuthorizationService.getDriverForUser(userId);
    await this.driverAuthorizationService.assertOwnsDelivery(driver.id, deliveryId);
    if (options.implicitAcknowledgement !== false) await this.markAcknowledged(deliveryId, driver.id);

    const delivery = await this.deliveriesRepository.findOne({
      where: { id: deliveryId, driverId: driver.id },
      relations: { order: { customer: true, segments: { items: true } } },
    });
    if (!delivery || (delivery.order.status === OrderStatus.READY_FOR_PICKUP && !delivery.earlyAssignedAt)) {
      // Same reason as the list: a released driver is no longer on the order.
      throw new NotFoundException('Delivery not found.');
    }
    return (await this.buildViews([delivery]))[0];
  }

  /** R16: explicit acknowledgement (newer driver apps). Same effect as opening the assignment; returns the delivery. */
  async acknowledgeForUser(userId: string, deliveryId: string): Promise<DriverDeliveryView> {
    const driver = await this.driverAuthorizationService.getDriverForUser(userId);
    await this.driverAuthorizationService.assertOwnsDelivery(driver.id, deliveryId);
    await this.markAcknowledged(deliveryId, driver.id);
    return this.getForUser(userId, deliveryId, { implicitAcknowledgement: false });
  }

  /**
   * Records the CURRENT driver's acknowledgement once (first time only, only while the order is ASSIGNED_TO_DRIVER to this driver)
   * and closes that order's ACKNOWLEDGEMENT_OVERDUE alert in the same statement. Idempotent; never changes the assignment.
   */
  private async markAcknowledged(deliveryId: string, driverId: string): Promise<void> {
    await this.deliveriesRepository.manager.query(
      `WITH ack AS (
         UPDATE deliveries d SET acknowledged_at = now()
           FROM orders o
          WHERE d.id = $1 AND d.driver_id = $2 AND d.acknowledged_at IS NULL AND o.id = d.order_id AND (o.status = 'ASSIGNED_TO_DRIVER' OR (d.early_assigned_at IS NOT NULL AND o.status::text IN ('PENDING','CONFIRMED','PREPARING','READY_FOR_PICKUP')))
        RETURNING d.order_id
       )
       UPDATE dispatch_alerts SET resolved_at = now(), updated_at = now()
        WHERE order_id IN (SELECT order_id FROM ack) AND reason = 'ACKNOWLEDGEMENT_OVERDUE' AND resolved_at IS NULL`,
      [deliveryId, driverId],
    );
  }

  private async buildViews(deliveries: Delivery[]): Promise<DriverDeliveryView[]> {
    const branchIds = [
      ...new Set(
        deliveries
          .flatMap((d) => d.order.segments)
          .filter((s) => s.groupType === CartGroupType.CATALOG && s.vendorBranchId)
          .map((s) => s.vendorBranchId!),
      ),
    ];
    const branches =
      branchIds.length > 0
        ? await this.vendorBranchesRepository.find({ where: branchIds.map((id) => ({ id })), relations: { vendor: true } })
        : [];
    const branchById = new Map(branches.map((b) => [b.id, b]));

    // F-17: pickup photos of the Wasaly parts (one query for the whole list).
    const orderIds = deliveries.map((d) => d.order.id);
    const photoRows: Array<{ seg: string; url: string }> = orderIds.length === 0 ? [] : await this.deliveriesRepository.manager.query(
      `SELECT order_vendor_segment_id AS seg, photo_url AS url FROM order_pickup_photos WHERE order_id = ANY($1) AND photo_url IS NOT NULL ORDER BY created_at`,
      [orderIds],
    );
    const photosBySegment = new Map<string, string[]>();
    for (const r of photoRows) photosBySegment.set(r.seg, [...(photosBySegment.get(r.seg) ?? []), r.url]);
    const photoRequired = this.config ? await this.config.isWasalyPickupPhotoRequired() : false;

    // Owner UAT 2026-11-29: the driver sees the customer's address details ON the route end that is one of the customer's addresses —
    // the delivery address (source ADDRESS), or a customer-chosen point that is one of their saved addresses.
    const routes = new Map(deliveries.map((d) => [d.id, readFrozenRoute(d.order.deliveryFeeBreakdownSnapshot)]));
    const customerIds = [...new Set(deliveries.filter((d) => routes.get(d.id)).map((d) => d.order.customerId))];
    const saved: Array<Record<string, any>> = customerIds.length === 0 ? [] : await this.deliveriesRepository.manager.query(
      `SELECT a.customer_id, a.label, a.line1, a.latitude, a.longitude, a.instructions, a.building_number, a.floor, a.apartment, a.landmark,
              z.name, z.name_ar, z.zone_name_ar, z.city, z.city_ar, z.governorate, z.governorate_ar, z.id AS zone_id,
              z.representative_latitude, z.representative_longitude
         FROM addresses a LEFT JOIN delivery_zones z ON z.id = a.delivery_zone_id
        WHERE a.customer_id = ANY($1) AND a.is_active = true AND a.deleted_at IS NULL`,
      [customerIds],
    );
    const savedSnapshot = (a: Record<string, any>): DeliveryAddressSnapshot => ({
      label: a.label ?? undefined,
      line1: a.line1 ?? '',
      ...(a.latitude != null && a.longitude != null ? { latitude: Number(a.latitude), longitude: Number(a.longitude) } : {}),
      ...(a.zone_id ? { deliveryZoneId: a.zone_id, deliveryZone: { id: a.zone_id, name: a.name, nameAr: a.name_ar, zoneNameAr: a.zone_name_ar, city: a.city, cityAr: a.city_ar, governorate: a.governorate, governorateAr: a.governorate_ar } as any } : {}),
      instructions: a.instructions ?? undefined,
      buildingNumber: a.building_number ?? undefined,
      floor: a.floor ?? undefined,
      apartment: a.apartment ?? undefined,
      landmark: a.landmark ?? undefined,
    });
    // Owner 2026-12-13: External / Direct orders read in the driver's language (store name, neighbourhood name).
    const externalBranches = await pickupBranchNames(
      (q, v) => this.deliveriesRepository.manager.query(q, v),
      deliveries.map((d) => d.order.externalDetails?.pickup?.vendorBranchId ?? '').filter(Boolean),
    );
    const extLabels = new Map(deliveries.map((d) => [d.id, externalLabels(d.order, externalBranches)]));
    const extAddress = (d: Delivery): DeliveryAddressSnapshot | null => {
      const ext = extLabels.get(d.id);
      const a = d.order.deliveryAddressSnapshot ?? null;
      // the stored line is only the neighbourhood's (Arabic) name when Operations typed no address: the app shows the area by language
      return ext && a ? { ...a, label: ext.typedDropoff || undefined, line1: ext.typedDropoff } : a;
    };
    const withAddress = (point: FrozenRoutePoint, d: Delivery): RoutePointView => {
      const ext = extLabels.get(d.id);
      if (ext) {
        const names = point.source === 'ADDRESS' ? ext.dropoff : ext.pickup;
        return { ...point, label: names.en || point.label, labelAr: names.ar || null, ...(point.source === 'ADDRESS' ? { address: extAddress(d) } : {}) };
      }
      if (point.source === 'ADDRESS') return { ...point, address: d.order.deliveryAddressSnapshot ?? null };
      if (point.source !== 'CUSTOMER') return point;
      const match = saved.find((a) => {
        if (a.customer_id !== d.order.customerId) return false;
        const lat = a.latitude ?? a.representative_latitude;
        const lng = a.longitude ?? a.representative_longitude;
        return lat != null && lng != null && haversineDistanceMeters(point.latitude, point.longitude, Number(lat), Number(lng)) <= SAME_ADDRESS_METERS;
      });
      return match ? { ...point, address: savedSnapshot(match) } : point;
    };

    const isCash = (m: string) => m === 'COD' || m === 'PAY_AT_DELIVERY';
    const payStore = (segment: { groupType: string; status: string; vendorBranchId?: string | null; subtotalMinor?: number | null; storePaidDiscountMinor?: number | null }) =>
      segment.groupType === 'CATALOG' && segment.vendorBranchId && segment.status !== 'CANCELLED' && segment.subtotalMinor != null
        ? Math.max(0, Number(segment.subtotalMinor) - Number(segment.storePaidDiscountMinor ?? 0))
        : null;
    // PD-042: a Hatly request that may finish without a price (switch OFF when placed, only Hatly parts unpriced): the driver pays the shop
    // himself ("No price") and collects the delivery fee — the same amounts the server closes the order with at delivery.
    const noPrice = (o: Delivery['order']) => {
      const storeUnpriced = (o.segments ?? []).filter((g) => g.groupType !== CartGroupType.AD_HOC_SERVICE && g.status !== 'CANCELLED')
        .reduce((n, g) => n + (g.items ?? []).filter((i) => !i.removedAt && !i.productId && i.actualAmountMinor == null).length, 0);
      return mayContinueWithoutPrice(o, storeUnpriced) ? totalsWithoutPrice(o) : null;
    };
    return deliveries.map((delivery) => ({
      id: delivery.id,
      orderId: delivery.orderId,
      orderNumber: delivery.order.orderNumber,
      orderStatus: delivery.order.status,
      fulfillmentType: delivery.order.fulfillmentType,
      orderNote: delivery.order.orderNote ?? null,
      operationsNote: delivery.order.operationsNoteForDriver ?? null,
      paymentMethod: delivery.order.paymentMethod,
      electronicPaymentMethod: delivery.order.electronicPaymentMethod ?? null,
      ...(() => {
        const np = noPrice(delivery.order);
        const totalMinor = np ? np.totalMinor : delivery.order.totalMinor ?? null;
        const amountDueMinor = np ? np.amountDueMinor : delivery.order.amountDueMinor ?? null;
        return {
          priceMissing: np !== null,
          totalMinor,
          amountDueMinor,
          collectFromCustomerMinor: isCash(String(delivery.order.paymentMethod))
            ? amountDueMinor != null ? Number(amountDueMinor) : totalMinor != null ? Number(totalMinor) : null
            : 0,
        };
      })(),
      payStoresTotalMinor: delivery.order.segments.reduce((t, seg) => t + (payStore(seg) ?? 0), 0),
      walletPaidMinor: Number(delivery.order.walletAmountMinor ?? 0),
      creditPaidMinor: Number(delivery.order.creditAmountMinor ?? 0),
      customerName: delivery.order.externalKind ? delivery.order.externalContactName ?? '' : delivery.order.customer.fullName,
      customerPhone: delivery.order.externalKind ? delivery.order.externalContactPhone ?? '' : delivery.order.customer.phone,
      externalKind: delivery.order.externalKind ?? null,
      deliveryAddress: extAddress(delivery),
      serviceRoute: (() => {
        const r = routes.get(delivery.id);
        return r ? { ...r, origin: withAddress(r.origin, delivery), destination: withAddress(r.destination, delivery) } : null;
      })(),
      assignedAt: delivery.assignedAt ?? null,
      acceptDeadlineAt: delivery.acceptDeadlineAt ?? null,
      acknowledgedAt: delivery.acknowledgedAt ?? null,
      pickedUpAt: delivery.pickedUpAt ?? null,
      deliveredAt: delivery.deliveredAt ?? null,
      segments: delivery.order.segments.map((segment) => {
        const branch = segment.vendorBranchId ? branchById.get(segment.vendorBranchId) : undefined;
        return {
          id: segment.id,
          groupType: segment.groupType,
          status: segment.status,
          vendorBranchId: segment.vendorBranchId ?? null,
          vendorBranchName: branch?.name ?? null,
          // Owner 2026-12-13: the Arabic name for the Arabic view (branch's own, else the store's; null = only the English name exists).
          vendorBranchNameAr: branch?.nameAr || branch?.vendor?.nameAr || (segment.groupType === CartGroupType.AD_HOC_SERVICE ? extLabels.get(delivery.id)?.pickup.ar || null : null),
          vendorBranchAddress: branch?.address ?? null,
          vendorBranchLatitude: branch?.latitude ?? null,
          vendorBranchLongitude: branch?.longitude ?? null,
          adHocPlaceNameSnapshot: (segment.groupType === CartGroupType.AD_HOC_SERVICE ? extLabels.get(delivery.id)?.pickup.en : null) || (segment.adHocPlaceNameSnapshot ?? null),
          adHocServiceTypeSnapshot: segment.adHocServiceTypeSnapshot ?? null,
          adHocPickupLatitudeSnapshot: segment.adHocPickupLatitudeSnapshot ?? null,
          adHocPickupLongitudeSnapshot: segment.adHocPickupLongitudeSnapshot ?? null,
          adHocDestinationLatitudeSnapshot: segment.adHocDestinationLatitudeSnapshot ?? null,
          adHocDestinationLongitudeSnapshot: segment.adHocDestinationLongitudeSnapshot ?? null,
          vendorNoteSnapshot: segment.vendorNoteSnapshot ?? null,
          payStoreMinor: payStore(segment),
          pickedUpAt: segment.pickedUpAt ?? null,
          // F-17: a Wasaly item is photographed by the driver before "picked up".
          pickupPhotoRequired: photoRequired && !delivery.order.externalKind && segment.groupType === CartGroupType.AD_HOC_SERVICE && segment.adHocServiceTypeSnapshot === AdHocServiceType.DELIVER_TO_PLACE,
          pickupPhotoUrls: photosBySegment.get(segment.id) ?? [],
          items: (segment.items ?? []).filter((item) => !item.removedAt).map((item) => ({
            id: item.id,
            productId: item.productId ?? null,
            productNameSnapshot: item.productNameSnapshot ?? null,
            productNameArSnapshot: item.productNameArSnapshot ?? null,
            quantity: item.quantity,
            optionsSnapshot: item.optionsSnapshot ?? [],
            notes: item.notes ?? null,
            freeTextDescriptionSnapshot: item.freeTextDescriptionSnapshot ?? null,
            imageUrlsSnapshot: item.imageUrlsSnapshot ?? null,
            voiceNoteUrlSnapshot: item.voiceNoteUrlSnapshot ?? null,
            pricingUnitSnapshot: item.pricingUnitSnapshot ?? null,
            requestedWeightGrams: item.requestedWeightGrams ?? null,
            actualWeightGrams: item.actualWeightGrams ?? null,
            actualAmountMinor: item.actualAmountMinor ?? null,
            estimatedAmountMinor: item.estimatedAmountMinor ?? null,
            finalAmountMinor: item.finalAmountMinor ?? null,
          })),
        };
      }),
    }));
  }
}
