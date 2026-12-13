import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { Order, ExternalOrderDetails, DeliveryAddressSnapshot } from '../../orders/entities/order.entity';
import { OrderVendorSegment } from '../../orders/entities/order-vendor-segment.entity';
import { OrderItem } from '../../orders/entities/order-item.entity';
import { OrderStatusEvent } from '../../orders/entities/order-status-event.entity';
import { OrderStatus } from '../../orders/order-status.enum';
import { OrderVendorSegmentStatus } from '../../orders/order-vendor-segment-status.enum';
import { nextOrderNumber } from '../../orders/order-number';
import { recordSegmentEvent } from '../../orders/segment-events.util';
import { AdHocFulfilmentService } from '../../orders/ad-hoc-fulfilment.service';
import { CartGroupType } from '../../cart/cart-group-type.enum';
import { AdHocServiceType } from '../../cart/ad-hoc-service-type.enum';
import { FulfillmentType } from '../../cart/fulfillment-type.enum';
import { BusinessConfigService } from '../../business-config/business-config.service';
import { BusinessConfigKey } from '../../business-config/business-config-key.enum';
import { HatlyServicePricingService, RouteEndpoint } from '../../finance/hatly-service-pricing.service';
import { hubOf } from '../../delivery-fee/delivery-fee-calculation.service';
import { ServiceArea } from '../../service-areas/entities/service-area.entity';
import { haversineDistanceMeters } from '../../service-areas/service-area-resolver.service';
import { OpsAlertsService } from '../../notifications/ops-alerts.service';
import { Role } from '../../../common/enums/role.enum';
import { AdminOrderExtrasService, AdminCancelReason } from './admin-order-extras.service';

/** PD-039: the two system customers External / Direct orders belong to (created by migration 1700013700000). */
export const EXTERNAL_ORDERS_CUSTOMER_ID = '00000000-0000-4000-8000-00000000e001';
export const DIRECT_ORDERS_CUSTOMER_ID = '00000000-0000-4000-8000-00000000e002';
export const SYSTEM_CUSTOMER_IDS: readonly string[] = [EXTERNAL_ORDERS_CUSTOMER_ID, DIRECT_ORDERS_CUSTOMER_ID];

export type ExternalKind = 'EXTERNAL' | 'DIRECT';

export interface ExternalOrderPlaceInput {
  text?: string;
  latitude?: number | null;
  longitude?: number | null;
  vendorBranchId?: string | null;
  deliveryZoneId?: string | null;
}

export interface CreateExternalOrderInput {
  kind: ExternalKind;
  contactName?: string | null;
  contactPhone?: string | null;
  description?: string;
  pickup: ExternalOrderPlaceInput;
  dropoff: ExternalOrderPlaceInput;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bad = (message: string, code = 'VALIDATION_FAILED') => new BadRequestException({ message, details: { code } });

/** Text from the request body: null/undefined = '', any other non-string is a 400 (never a 500 from `.trim` on a number). */
function text(v: unknown): string {
  if (v == null) return '';
  if (typeof v !== 'string') throw bad('A text field has the wrong type.');
  return v.trim();
}

export function normalisePhone(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  const digits = String(raw).replace(/[\s\-()]/g, '');
  if (!digits) return null;
  if (!/^\+?\d{8,15}$/.test(digits)) throw bad('Enter a valid phone number (digits only, 8 to 15). — أدخل رقم هاتف صحيحًا.', 'INVALID_PHONE');
  return digits;
}

function point(lat: unknown, lng: unknown): { latitude: number; longitude: number } | null {
  if (lat == null || lng == null || lat === '' || lng === '') return null;
  const a = Number(lat), b = Number(lng);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a < -90 || a > 90 || b < -180 || b > 180) throw bad('The map point is not valid.', 'INVALID_LOCATION');
  return { latitude: a, longitude: b };
}

/**
 * PD-039 (owner 2026-12-13): Operations record an order that did not come through the app — an EXTERNAL order (a store needs a Hatly driver)
 * or a DIRECT order (a customer ordered by phone / WhatsApp). It is an ordinary order with one Hatly service part, so automatic dispatch,
 * manual assign / reassign, the driver app, board tracking, cash collection and driver settlement all apply unchanged.
 *
 *  - Fee: the same route formula as a Hatly / Wasally request (From → To × the Hatly service multiplier, plus the hub surcharge).
 *    From = the pin, else the chosen registered store's location, else Hatly's default starting point. To = the pin, else the centre of
 *    the chosen neighbourhood / village, else the default destination.
 *  - EXTERNAL: delivery only (priced at 0 goods) — the driver collects the delivery fee; the goods money is settled between the store and
 *    the driver outside Hatly. Never part of a store settlement nor shown in the store's panel (the store is only a pickup point).
 *  - DIRECT: the goods are unpriced like a Hatly request — Operations enter the price, the price switch applies (with the switch ON,
 *    Operations accept or decline the price for the customer), cash on delivery only, goods + fee are Hatly's.
 */
@Injectable()
export class ExternalOrdersService {
  private readonly logger = new Logger(ExternalOrdersService.name);

  constructor(
    private readonly ds: DataSource,
    private readonly config: BusinessConfigService,
    private readonly pricing: HatlyServicePricingService,
    private readonly adHocFulfilment: AdHocFulfilmentService,
    private readonly extras: AdminOrderExtrasService,
    @Optional() private readonly opsAlerts?: OpsAlertsService,
  ) {}

  async create(staffUserId: string, input: CreateExternalOrderInput): Promise<{ orderId: string; orderNumber: string; deliveryFeeMinor: number }> {
    const kind = input?.kind;
    if (kind !== 'EXTERNAL' && kind !== 'DIRECT') throw bad('Choose the order type: External order or Direct order.');
    const description = text(input.description);
    if (!description) throw bad('Write what the driver should pick up or buy. — اكتب ما يجب أن يستلمه المندوب أو يشتريه.', 'DESCRIPTION_REQUIRED');
    if (description.length > 1000) throw bad('The description is limited to 1000 characters.');
    const contactName = text(input.contactName).slice(0, 120) || null;
    const contactPhone = normalisePhone(input.contactPhone);
    if (kind === 'DIRECT' && !contactPhone) throw bad('A Direct order needs the customer\'s phone number. — الطلب المباشر يحتاج رقم هاتف العميل.', 'PHONE_REQUIRED');
    const pickupText = text(input.pickup?.text).slice(0, 300);
    const dropoffText = text(input.dropoff?.text).slice(0, 300);
    const branchId = input.pickup?.vendorBranchId || null;
    if (branchId && !UUID_RE.test(branchId)) throw bad('Choose a store from the list.');
    const zoneId = input.dropoff?.deliveryZoneId || null;
    if (!zoneId || !UUID_RE.test(zoneId)) throw bad('Choose the drop-off neighbourhood or village. — اختر منطقة التسليم.', 'ZONE_REQUIRED');
    const pickupPin = point(input.pickup?.latitude, input.pickup?.longitude);
    const dropoffPin = point(input.dropoff?.latitude, input.dropoff?.longitude);

    const created = await this.ds.transaction(async (m) => {
      const [zone] = await m.query(
        `SELECT z.id, z.name, z.name_ar, z.zone_name, z.zone_name_ar, z.city, z.city_ar, z.governorate, z.governorate_ar, z.service_area_id, z.delivery_fee_minor,
                z.representative_latitude AS lat, z.representative_longitude AS lng
           FROM delivery_zones z JOIN service_areas a ON a.id = z.service_area_id
          WHERE z.id = $1 AND z.is_active AND z.parent_is_active AND a.is_active AND z.deleted_at IS NULL`,
        [zoneId],
      );
      if (!zone) throw bad('This neighbourhood is not active. Choose another one.', 'ZONE_NOT_ACTIVE');
      // PD-042 (owner 2026-12-13): the written drop-off address is optional — without it the driver sees the neighbourhood's name.
      const zoneLabel = zone.name_ar || zone.name;
      const dropoffLabel = dropoffText || (zone.zone_name_ar ? `${zone.zone_name_ar} | ${zoneLabel}` : zoneLabel);

      let branch: { id: string; name: string; latitude: number; longitude: number } | null = null;
      if (branchId) {
        const [b] = await m.query(
          `SELECT b.id, coalesce(v.name, b.name) AS name, b.latitude, b.longitude FROM vendor_branches b LEFT JOIN vendors v ON v.id = b.vendor_id
            WHERE b.id = $1 AND b.deleted_at IS NULL`,
          [branchId],
        );
        if (!b) throw bad('This store was not found.', 'BRANCH_NOT_FOUND');
        branch = { id: b.id, name: b.name, latitude: Number(b.latitude), longitude: Number(b.longitude) };
      }
      const fromLabel = pickupText || branch?.name || null;
      if (!fromLabel) throw bad('Write the pickup place, or choose a store. — اكتب مكان الاستلام أو اختر متجرًا.', 'PICKUP_REQUIRED');

      const defaultEnd = async (key: BusinessConfigKey): Promise<RouteEndpoint | null> => {
        const loc = await this.config.getServiceLocation(key, m);
        return loc ? { latitude: loc.latitude, longitude: loc.longitude, label: loc.label, source: 'DEFAULT' } : null;
      };
      const origin: RouteEndpoint | null =
        (pickupPin && { ...pickupPin, label: fromLabel, source: 'CUSTOMER' }) ||
        (branch && Number.isFinite(branch.latitude) && Number.isFinite(branch.longitude) ? { latitude: branch.latitude, longitude: branch.longitude, label: fromLabel, source: 'CUSTOMER' } : null) ||
        (await defaultEnd(BusinessConfigKey.HATLY_SERVICE_DEFAULT_PICKUP_LOCATION));
      if (!origin) throw bad('Hatly\'s default starting point is not set up. Add a pin for the pickup.', 'HATLY_DEFAULT_PICKUP_NOT_CONFIGURED');
      const centre = zone.lat != null && zone.lng != null ? { latitude: Number(zone.lat), longitude: Number(zone.lng) } : null;
      const destination: RouteEndpoint | null =
        (dropoffPin && { ...dropoffPin, label: dropoffLabel, source: 'ADDRESS' }) ||
        (centre && { ...centre, label: dropoffLabel, source: 'ADDRESS' }) ||
        (await defaultEnd(BusinessConfigKey.HATLY_SERVICE_DEFAULT_DESTINATION_LOCATION));
      if (!destination) throw bad('This neighbourhood has no centre point yet. Add a pin for the drop-off.', 'ADDRESS_LOCATION_UNKNOWN');
      if (haversineDistanceMeters(origin.latitude, origin.longitude, destination.latitude, destination.longitude) < 50) {
        throw bad('Pickup and drop-off are the same place. — مكان الاستلام والتسليم نفس المكان.', 'ROUTE_SAME_POINT');
      }

      const [area] = await m.find(ServiceArea, { where: { id: zone.service_area_id }, take: 1 });
      const serviceType = kind === 'DIRECT' ? AdHocServiceType.BUY_FROM_PLACE : AdHocServiceType.DELIVER_TO_PLACE;
      const charge = await this.pricing.calculateCharge({
        serviceType,
        origin,
        destination,
        deliveryZone: { id: zone.id, deliveryFeeMinor: Number(zone.delivery_fee_minor) },
        hub: area ? hubOf(area) : null,
      });
      const feeMinor = charge.chargeMinor;

      // DIRECT: unpriced goods (Operations enter the price) under the price switch, exactly like a Hatly request.
      const needsPricing = kind === 'DIRECT';
      const acceptanceRequired = needsPricing && (await this.config.isPriceConfirmationRequired(m));
      const totalMinor = needsPricing ? null : feeMinor;
      const details: ExternalOrderDetails = {
        pickup: { text: pickupText || branch?.name || '', latitude: pickupPin?.latitude ?? null, longitude: pickupPin?.longitude ?? null, vendorBranchId: branch?.id ?? null },
        dropoff: { text: dropoffLabel, latitude: dropoffPin?.latitude ?? null, longitude: dropoffPin?.longitude ?? null, deliveryZoneId: zone.id },
        description,
      };
      const address: DeliveryAddressSnapshot = {
        label: dropoffLabel,
        line1: dropoffLabel,
        ...(dropoffPin ? { latitude: dropoffPin.latitude, longitude: dropoffPin.longitude } : {}),
        deliveryZoneId: zone.id,
        deliveryZone: { id: zone.id, ...(zone.zone_name ? { zoneName: zone.zone_name } : {}), ...(zone.zone_name_ar ? { zoneNameAr: zone.zone_name_ar } : {}), name: zone.name, nameAr: zone.name_ar, city: zone.city, cityAr: zone.city_ar, governorate: zone.governorate, governorateAr: zone.governorate_ar },
      };

      const orderNumber = await nextOrderNumber(m);
      const order = await m.save(
        Order,
        m.create(Order, {
          customerId: kind === 'EXTERNAL' ? EXTERNAL_ORDERS_CUSTOMER_ID : DIRECT_ORDERS_CUSTOMER_ID,
          orderNumber,
          status: OrderStatus.PENDING,
          fulfillmentType: FulfillmentType.DELIVERY,
          orderNote: null,
          deliveryAddressSnapshot: address,
          subtotalMinor: 0,
          deliveryFeeMinor: feeMinor,
          discountMinor: 0,
          totalMinor,
          hasPendingAdHocPricing: needsPricing,
          requiresPriceConfirmation: needsPricing && acceptanceRequired,
          priceAcknowledgementOnly: needsPricing && !acceptanceRequired,
          deliveryFeeBreakdownSnapshot: charge as unknown as Order['deliveryFeeBreakdownSnapshot'],
          paymentMethod: 'COD',
          electronicPaymentMethod: null,
          walletAmountMinor: 0,
          creditAmountMinor: 0,
          amountDueMinor: totalMinor,
          externalKind: kind,
          externalContactName: contactName,
          externalContactPhone: contactPhone,
          externalDetails: details,
          createdByUserId: staffUserId,
        }),
      );

      const segment = await m.save(
        OrderVendorSegment,
        m.create(OrderVendorSegment, {
          orderId: order.id,
          groupType: CartGroupType.AD_HOC_SERVICE,
          vendorBranchId: null,
          adHocPlaceNameSnapshot: fromLabel,
          adHocServiceTypeSnapshot: serviceType,
          adHocPickupLatitudeSnapshot: origin.latitude,
          adHocPickupLongitudeSnapshot: origin.longitude,
          adHocDestinationLatitudeSnapshot: destination.latitude,
          adHocDestinationLongitudeSnapshot: destination.longitude,
          vendorNoteSnapshot: null,
          status: OrderVendorSegmentStatus.PENDING,
          subtotalMinor: 0,
          expectedReadyAt: null,
          preparationEstimateMinutes: null,
          vendorNameSnapshot: null,
          branchNameSnapshot: null,
          branchAddressSnapshot: null,
        }),
      );
      await recordSegmentEvent(m, { segmentId: segment.id, orderId: order.id, fromStatus: null, toStatus: segment.status, actorUserId: staffUserId, actorRole: Role.ADMIN, reason: kind === 'EXTERNAL' ? 'External order created by Operations' : 'Direct order created by Operations' });
      await m.save(
        OrderItem,
        m.create(OrderItem, {
          orderVendorSegmentId: segment.id,
          productId: null,
          productNameSnapshot: kind === 'EXTERNAL' ? 'External order' : 'Direct order',
          productNameArSnapshot: kind === 'EXTERNAL' ? 'طلب خارجي' : 'طلب مباشر',
          productImageUrlSnapshot: null,
          quantity: 1,
          unitPriceMinor: 0,
          optionsSnapshot: [],
          notes: null,
          freeTextDescriptionSnapshot: description,
          imageUrlsSnapshot: null,
          voiceNoteUrlSnapshot: null,
          // EXTERNAL: nothing to price (the goods money stays outside Hatly). DIRECT: pending until Operations enter the price.
          actualAmountMinor: needsPricing ? null : 0,
          pricingUnitSnapshot: null,
          requestedWeightGrams: null,
          estimatedAmountMinor: null,
          actualWeightGrams: null,
          finalAmountMinor: null,
        }),
      );
      await m.getRepository(OrderStatusEvent).insert({ orderId: order.id, fromStatus: null, toStatus: OrderStatus.PENDING, actorRole: Role.ADMIN, actorUserId: staffUserId });
      if (this.opsAlerts) await this.opsAlerts.raiseNewOrder(m, order);
      return { orderId: order.id, orderNumber, deliveryFeeMinor: feeMinor };
    });

    // No store accepts it: ready for a driver at once (best effort — the periodic pass retries).
    await this.adHocFulfilment.advanceOrder(created.orderId).catch((e) => this.logger.error(`External order ${created.orderId}: dispatch readiness failed: ${(e as Error).message}`));
    return created;
  }

  /** Contact, description and the typed pickup / drop-off text can be corrected until the driver picks the order up (the route and fee stay). */
  async update(staffUserId: string, orderId: string, input: { contactName?: string | null; contactPhone?: string | null; description?: string; pickupText?: string; dropoffText?: string }) {
    if (!UUID_RE.test(orderId)) throw new NotFoundException('Order not found.');
    return this.ds.transaction(async (m: EntityManager) => {
      const order = await m.findOne(Order, { where: { id: orderId }, lock: { mode: 'pessimistic_write' } });
      if (!order || !order.externalKind) throw new NotFoundException('Order not found.');
      if (![OrderStatus.PENDING, OrderStatus.CONFIRMED, OrderStatus.PREPARING, OrderStatus.READY_FOR_PICKUP, OrderStatus.ASSIGNED_TO_DRIVER].includes(order.status)) {
        throw new ConflictException({ message: 'The driver already picked this order up — it can no longer be edited.', details: { code: 'STATE_CONFLICT', status: order.status } });
      }
      const details: ExternalOrderDetails = { ...(order.externalDetails as ExternalOrderDetails) };
      const patch: { externalContactName?: string | null; externalContactPhone?: string | null; deliveryAddressSnapshot?: DeliveryAddressSnapshot; externalDetails?: ExternalOrderDetails } = {};
      if (input.contactName !== undefined) patch.externalContactName = text(input.contactName).slice(0, 120) || null;
      if (input.contactPhone !== undefined) {
        const phone = normalisePhone(input.contactPhone);
        if (order.externalKind === 'DIRECT' && !phone) throw bad('A Direct order needs the customer\'s phone number.', 'PHONE_REQUIRED');
        patch.externalContactPhone = phone;
      }
      if (input.description !== undefined) {
        const d = text(input.description);
        if (!d || d.length > 1000) throw bad('Write the description (up to 1000 characters).', 'DESCRIPTION_REQUIRED');
        details.description = d;
        await m.query(
          `UPDATE order_items i SET free_text_description_snapshot = $2 FROM order_vendor_segments g WHERE g.id = i.order_vendor_segment_id AND g.order_id = $1`,
          [orderId, d],
        );
      }
      if (input.pickupText !== undefined && text(input.pickupText)) details.pickup = { ...details.pickup, text: text(input.pickupText).slice(0, 300) };
      if (input.dropoffText !== undefined && text(input.dropoffText)) {
        details.dropoff = { ...details.dropoff, text: text(input.dropoffText).slice(0, 300) };
        const snap = { ...(order.deliveryAddressSnapshot as DeliveryAddressSnapshot), line1: details.dropoff.text, label: details.dropoff.text };
        patch.deliveryAddressSnapshot = snap;
      }
      patch.externalDetails = details;
      await m.update(Order, { id: orderId }, patch as never);
      this.logger.log(`External order ${order.orderNumber} edited by ${staffUserId}`);
      return { orderId };
    });
  }

  /** Cancelled by Operations only — the same administrative cancellation as any order (driver released, history kept). */
  async cancel(staff: { id: string; role: string }, orderId: string, reasonCode: AdminCancelReason, reasonText?: string) {
    const [o] = await this.ds.query(`SELECT external_kind FROM orders WHERE id = $1`, [UUID_RE.test(orderId) ? orderId : null]);
    if (!o?.external_kind) throw new NotFoundException('Order not found.');
    return this.extras.cancel(orderId, staff, reasonCode, reasonText);
  }

  /** Registered stores for the pickup list (name and area only). */
  async pickupStores() {
    const rows = await this.ds.query(
      `SELECT b.id, coalesce(v.name, b.name) AS name, coalesce(nullif(v.name_ar, ''), nullif(b.name_ar, '')) AS name_ar, b.name AS branch_name, b.name_ar AS branch_name_ar
         FROM vendor_branches b LEFT JOIN vendors v ON v.id = b.vendor_id
        WHERE b.deleted_at IS NULL AND b.is_active ORDER BY coalesce(v.name, b.name) LIMIT 500`,
    );
    return rows.map((r: any) => ({ id: r.id, name: r.name, nameAr: r.name_ar ?? null, branchName: r.branch_name, branchNameAr: r.branch_name_ar ?? null }));
  }
}
