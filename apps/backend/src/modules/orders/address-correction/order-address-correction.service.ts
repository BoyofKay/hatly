import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { DataSource, EntityManager, In } from 'typeorm';
import { Order, DeliveryAddressSnapshot } from '../entities/order.entity';
import { OrderVendorSegment } from '../entities/order-vendor-segment.entity';
import { OrderStatus } from '../order-status.enum';
import { OrderVendorSegmentStatus } from '../order-vendor-segment-status.enum';
import { FulfillmentType } from '../../cart/fulfillment-type.enum';
import { CartGroupType } from '../../cart/cart-group-type.enum';
import { AdHocServiceType } from '../../cart/ad-hoc-service-type.enum';
import { VendorBranch } from '../../vendors/entities/vendor-branch.entity';
import { ServiceArea } from '../../service-areas/entities/service-area.entity';
import { DeliveryZone } from '../../delivery-zones/entities/delivery-zone.entity';
import { AddressMode } from '../../addresses/address-mode';
import { AddressValidationService } from '../checkout/address-validation.service';
import { CheckoutPlannerService, customerPricingPoint } from '../checkout/checkout-planner.service';
import { DeliveryFeeCalculationService, hubOf } from '../../delivery-fee/delivery-fee-calculation.service';
import { HatlyServicePricingService, RouteEndpoint } from '../../finance/hatly-service-pricing.service';
import { PromotionsService } from '../../promotions/promotions.service';
import { BusinessConfigService } from '../../business-config/business-config.service';
import { OrderWalletRefundService } from '../order-wallet-refund.service';
import { ManualTransferRefundService } from '../../payments/manual-transfer-refund.service';
import { NotificationOutboxService } from '../../notifications/outbox/notification-outbox.service';
import { CustomerNotificationType, recordOrderNotification } from '../../notifications/customer-notification-events';
import { NameViewer, staffNameFilter } from '../../admin-platform/staff/staff-name-policy';

const n = (v: unknown): number => (v == null ? 0 : Number(v));

/** Before pickup: nothing has left a store or the "From" place yet. */
const CORRECTABLE_STATUSES: OrderStatus[] = [OrderStatus.PENDING, OrderStatus.CONFIRMED, OrderStatus.PREPARING, OrderStatus.READY_FOR_PICKUP, OrderStatus.ASSIGNED_TO_DRIVER];

export interface AddressCorrectionInput {
  deliveryZoneId: string;
  /** The corrected address text; empty = keep the customer's text. */
  line1?: string | null;
  /** The map pin is right: keep it (it prices the order). Otherwise it is removed and the neighborhood centre prices the order. */
  keepPin?: boolean;
  reason: string;
  /** The preview's results: when given, saving is refused if they changed since (the operator confirmed those amounts). */
  expectedNewNetFeeMinor?: number | null;
  expectedNewTotalMinor?: number | null;
}

export interface AddressCorrectionResult {
  correctionId: string | null;
  orderId: string;
  orderNumber: string;
  oldZone: { id: string | null; name: string | null; nameAr: string | null };
  newZone: { id: string; name: string | null; nameAr: string | null };
  /** Before deals. */
  oldFeeMinor: number | null;
  newFeeMinor: number | null;
  oldFeeDiscountMinor: number;
  newFeeDiscountMinor: number;
  /** What the customer pays for delivery (after the delivery deal). */
  oldNetFeeMinor: number | null;
  newNetFeeMinor: number | null;
  oldTotalMinor: number | null;
  newTotalMinor: number | null;
  /** ACCEPT: the customer must accept the new total; NOTICE: the customer is told; NONE: what the customer pays did not change / is not known yet. */
  customerStep: 'ACCEPT' | 'NOTICE' | 'NONE';
  /** Money given back now (wallet / Hatly credit / transfer), when the total went down. */
  refundedMinor: number;
  /** Added to the cash the driver collects, when the total went up on a cash order. */
  extraCashMinor: number;
  pinKept: boolean;
}

class PreviewRollback extends Error {
  constructor(readonly result: AddressCorrectionResult) {
    super('preview');
  }
}

/**
 * PD-051 (owner 2026-12-17). Operations with CORRECT_ORDER_ADDRESS correct the delivery address of an order before pickup (any payment
 * method). The delivery fee is recalculated exactly as at checkout for the new neighborhood ("System recalculates"), and so is the
 * order's delivery-fee deal (eligibility included). The customer then accepts the new total or is told, following the price acceptance
 * switch (PD-037). Refunds follow the existing paths (wallet / Hatly credit / transfer, PD-004); a higher total on a cash order is
 * collected by the driver. Not automated (a person decides): a higher total on an order paid in full in advance.
 */
@Injectable()
export class OrderAddressCorrectionService {
  private readonly logger = new Logger(OrderAddressCorrectionService.name);

  constructor(
    private readonly ds: DataSource,
    private readonly addressValidation: AddressValidationService,
    private readonly planner: CheckoutPlannerService,
    private readonly deliveryFees: DeliveryFeeCalculationService,
    private readonly hatlyPricing: HatlyServicePricingService,
    private readonly promotions: PromotionsService,
    private readonly config: BusinessConfigService,
    private readonly walletRefunds: OrderWalletRefundService,
    private readonly transferRefunds: ManualTransferRefundService,
    private readonly outbox: NotificationOutboxService,
  ) {}

  /** What the correction would do, without saving anything (everything runs and is then rolled back). */
  async preview(orderId: string, input: AddressCorrectionInput, actorUserId: string): Promise<AddressCorrectionResult> {
    try {
      await this.ds.transaction(async (m) => {
        const result = await this.run(m, orderId, input, actorUserId, true);
        throw new PreviewRollback(result);
      });
    } catch (e) {
      if (e instanceof PreviewRollback) return e.result;
      throw e;
    }
    throw new Error('unreachable');
  }

  async apply(orderId: string, input: AddressCorrectionInput, actorUserId: string): Promise<AddressCorrectionResult> {
    return this.ds.transaction((m) => this.run(m, orderId, input, actorUserId, false));
  }

  /** The neighborhoods a customer can choose today (the same list as the customer app), for the correction picker. */
  async zones() {
    const zones = await this.ds.getRepository(DeliveryZone).find({
      where: { isActive: true, isSelectable: true, parentIsActive: true },
      relations: { serviceArea: true },
      order: { governorateAr: 'ASC', cityAr: 'ASC', displayOrder: 'ASC', zoneNameAr: 'ASC', areaOrder: 'ASC', nameAr: 'ASC' },
    });
    return zones
      .filter((z) => z.serviceArea?.isActive)
      .map((z) => ({ id: z.id, name: z.name, nameAr: z.nameAr, zoneName: z.zoneName ?? null, zoneNameAr: z.zoneNameAr ?? null, city: z.city, cityAr: z.cityAr, deliveryFeeMinor: Number(z.deliveryFeeMinor) }));
  }

  async history(orderId: string, viewer?: NameViewer | null) {
    const rows = await this.ds.query(
      `SELECT c.id, c.reason, c.old_address, c.new_address, c.old_fee_minor, c.new_fee_minor, c.old_fee_discount_minor, c.new_fee_discount_minor,
              c.old_total_minor, c.new_total_minor, c.customer_step, c.refunded_minor, c.created_at, c.actor_user_id, u.full_name AS actor_name
         FROM order_address_corrections c LEFT JOIN users u ON u.id = c.actor_user_id WHERE c.order_id = $1 ORDER BY c.created_at DESC`,
      [orderId],
    );
    // PD-028 A: a staff name only where this viewer may see it; otherwise "Hatly".
    const nameOf = await staffNameFilter((sql, params) => this.ds.query(sql, params), viewer, rows.map((r: any) => r.actor_user_id));
    const zone = (a: any) => ({ id: a?.deliveryZoneId ?? null, name: a?.deliveryZone?.name ?? null, nameAr: a?.deliveryZone?.nameAr ?? null });
    return rows.map((r: any) => ({
      id: r.id,
      reason: r.reason,
      actorName: nameOf(r.actor_user_id, r.actor_name ?? null),
      createdAt: r.created_at,
      oldZone: zone(r.old_address),
      newZone: zone(r.new_address),
      oldLine1: r.old_address?.line1 ?? null,
      newLine1: r.new_address?.line1 ?? null,
      pinRemoved: r.old_address?.latitude != null && r.new_address?.latitude == null,
      oldFeeMinor: r.old_fee_minor == null ? null : n(r.old_fee_minor),
      newFeeMinor: r.new_fee_minor == null ? null : n(r.new_fee_minor),
      oldFeeDiscountMinor: n(r.old_fee_discount_minor),
      newFeeDiscountMinor: n(r.new_fee_discount_minor),
      oldTotalMinor: r.old_total_minor == null ? null : n(r.old_total_minor),
      newTotalMinor: r.new_total_minor == null ? null : n(r.new_total_minor),
      customerStep: r.customer_step,
      refundedMinor: n(r.refunded_minor),
    }));
  }

  private async run(m: EntityManager, orderId: string, input: AddressCorrectionInput, actorUserId: string, preview: boolean): Promise<AddressCorrectionResult> {
    const reason = String(input.reason ?? '').trim();
    if (reason.length < 3) throw new BadRequestException({ message: 'Write why the address is corrected.', details: { code: 'ADDRESS_CORRECTION_REASON_REQUIRED' } });
    const order = await m.findOne(Order, { where: { id: orderId }, lock: { mode: 'pessimistic_write' } });
    if (!order) throw new NotFoundException('Order not found.');
    const refuse = (code: string, message: string) => new ConflictException({ message, details: { code } });
    if (order.fulfillmentType === FulfillmentType.PICKUP) throw refuse('ADDRESS_CORRECTION_PICKUP', 'A pickup order has no delivery address.');
    if (order.externalKind) throw refuse('ADDRESS_CORRECTION_EXTERNAL', 'External and Direct orders are edited from their own form.');
    if (!CORRECTABLE_STATUSES.includes(order.status)) throw refuse('ADDRESS_CORRECTION_TOO_LATE', 'The address can be corrected only before the order is picked up.');
    const segments = await m.find(OrderVendorSegment, { where: { orderId } });
    const live = segments.filter((s) => s.status !== OrderVendorSegmentStatus.CANCELLED);
    const [picked] = await m.query(`SELECT 1 FROM deliveries WHERE order_id = $1 AND picked_up_at IS NOT NULL AND deleted_at IS NULL LIMIT 1`, [orderId]);
    if (picked || live.some((s) => s.pickedUpAt)) throw refuse('ADDRESS_CORRECTION_TOO_LATE', 'The address can be corrected only before the order is picked up.');
    const old = (order.deliveryAddressSnapshot ?? null) as DeliveryAddressSnapshot | null;
    if (!old) throw refuse('ADDRESS_CORRECTION_NO_ADDRESS', 'This order has no delivery address.');
    // PD-041: while the customer is deciding on a custom price, a decline removes only the custom items — a correction would turn it into
    // a whole-order cancel, so it waits for their answer (or Operations accept / decline for them first).
    if (order.requiresPriceConfirmation && !order.priceConfirmedAt && order.priceConfirmationDueAt && !order.addressCorrectionAwaiting) {
      throw refuse('ADDRESS_CORRECTION_PRICE_ANSWER_PENDING', 'The customer has not answered the price yet. Correct the address after they accept or decline.');
    }

    // ---- the corrected address -----------------------------------------------------------------------------------------------
    const line1 = typeof input.line1 === 'string' && input.line1.trim() ? input.line1.trim().slice(0, 300) : old.line1;
    const hadPin = old.latitude != null && old.longitude != null;
    const keepPin = input.keepPin === true && hadPin;
    const draft: DeliveryAddressSnapshot = { ...old, line1, deliveryZoneId: input.deliveryZoneId };
    delete (draft as Partial<DeliveryAddressSnapshot>).deliveryZone;
    // The chosen neighborhood decides the zone (a GPS address would otherwise be located by its pin again).
    draft.mode = AddressMode.MANUAL;
    if (keepPin) {
      draft.pinConfirmed = true; // Operations checked the pin: it prices the order (PD-035)
    } else {
      delete draft.latitude;
      delete draft.longitude;
      delete draft.pinConfirmed;
    }
    if (input.deliveryZoneId === old.deliveryZoneId && line1 === old.line1 && keepPin === hadPin) {
      throw refuse('ADDRESS_CORRECTION_UNCHANGED', 'Nothing changes: choose another neighborhood, write a new address, or remove the map pin.');
    }

    const adHoc = live.find((s) => s.groupType === CartGroupType.AD_HOC_SERVICE) ?? null;
    const branchIds = live.filter((s) => s.groupType === CartGroupType.CATALOG && s.vendorBranchId).map((s) => s.vendorBranchId!);
    const branches = branchIds.length ? await m.find(VendorBranch, { where: { id: In(branchIds) }, relations: { vendor: true } }) : [];
    const eligibility = await this.addressValidation.checkEligibility(draft, adHoc ? [] : branches, { zoneAuthoritative: true });
    if (!eligibility.serviceable || !eligibility.deliveryZone) {
      throw new BadRequestException({ message: eligibility.message ?? 'This neighborhood is not delivered to.', details: { code: eligibility.code ?? 'ADDRESS_NOT_SERVICEABLE' } });
    }
    const { deliveryFeeMinor: _zoneFee, centerLatitude: _lat, centerLongitude: _lng, ...zone } = eligibility.deliveryZone;
    const address: DeliveryAddressSnapshot = { ...draft, deliveryZoneId: zone.id, deliveryZone: zone, governorate: zone.governorateAr, city: zone.cityAr };
    const [area] = eligibility.serviceAreaId ? await m.find(ServiceArea, { where: { id: eligibility.serviceAreaId }, take: 1 }) : [];
    const hub = area ? hubOf(area) : null;

    // ---- the new delivery fee (before deals), exactly as at checkout ---------------------------------------------------------------
    const oldBreakdown = (order.deliveryFeeBreakdownSnapshot ?? null) as Record<string, any> | null;
    let breakdown: Record<string, any> | null = oldBreakdown;
    let feeMinor: number;
    /** PD-046: the extra-places charge is added on top — delivery deals cover the first place only. */
    let extraStopsMinor = 0;
    let segmentEnds: { pickup?: RouteEndpoint; destination?: RouteEndpoint } = {};
    if (adHoc) {
      const route = oldBreakdown?.route as { origin?: RouteEndpoint; destination?: RouteEndpoint } | undefined;
      if (!route?.origin || !route?.destination) throw refuse('ADDRESS_CORRECTION_NO_ROUTE', 'The route of this request is not recorded, so its fee cannot be recalculated.');
      const end = await this.planner.addressEnd(address, m);
      if (!end) throw refuse('ADDRESS_CORRECTION_NO_POINT', 'The new neighborhood has no centre point yet; set it in Delivery zones first.');
      const origin = route.origin.source === 'ADDRESS' ? end : route.origin;
      const destination = route.destination.source === 'ADDRESS' ? end : route.destination;
      if (route.origin.source === 'ADDRESS') segmentEnds.pickup = end;
      if (route.destination.source === 'ADDRESS') segmentEnds.destination = end;
      const charge = await this.hatlyPricing.calculateCharge({
        serviceType: adHoc.adHocServiceTypeSnapshot ?? AdHocServiceType.BUY_FROM_PLACE,
        origin,
        destination,
        deliveryZone: eligibility.deliveryZone,
        hub,
        ...(address.mode ? { addressMode: address.mode } : {}),
      });
      // PD-046: extra places Operations already set stay as they are.
      const extra = oldBreakdown?.extraStops ?? null;
      breakdown = { ...charge, ...(extra ? { extraStops: extra } : {}) };
      feeMinor = charge.chargeMinor + n(extra?.chargeMinor);
      extraStopsMinor = n(extra?.chargeMinor);
    } else {
      if (branches.length === 0) throw refuse('ADDRESS_CORRECTION_NO_STORE', 'This order has no store left to price the delivery from.');
      const point = customerPricingPoint(address, eligibility);
      const b = point
        ? await this.deliveryFees.calculate(branches, { latitude: point.latitude, longitude: point.longitude }, { hub, customerPointSource: point.source })
        : await this.deliveryFees.calculateForZone(branches, eligibility.deliveryZone);
      breakdown = b as unknown as Record<string, any>;
      feeMinor = b.deliveryFeeMinor;
    }

    // ---- the delivery deal, decided again ----------------------------------------------------------------------------------------
    const oldDiscount = n(order.deliveryFeeDiscountMinor);
    const oldNet = order.deliveryFeeMinor == null ? null : n(order.deliveryFeeMinor);
    const oldGross = oldNet == null ? null : oldNet + oldDiscount;
    const sectors = new Map(branches.map((b) => [b.id, b.marketplaceSectorId ?? null]));
    const itemDiscounts: Array<{ seg: string; d: string }> = await m.query(
      `SELECT order_vendor_segment_id AS seg, coalesce(sum(offer_discount_amount_minor), 0) AS d FROM order_items WHERE order_vendor_segment_id = ANY($1) AND removed_at IS NULL GROUP BY 1`,
      [live.map((s) => s.id)],
    );
    const itemDiscountBySeg = new Map(itemDiscounts.map((r) => [r.seg, n(r.d)]));
    const deal = await this.promotions.redecideDeliveryDeal(m, {
      orderId,
      customerId: order.customerId,
      groups: live.map((s) => ({
        service: s.groupType === CartGroupType.AD_HOC_SERVICE ? (s.adHocServiceTypeSnapshot === AdHocServiceType.DELIVER_TO_PLACE ? ('WASALLY' as const) : ('HATLY' as const)) : null,
        vendorBranchId: s.vendorBranchId ?? null,
        sectorId: s.vendorBranchId ? sectors.get(s.vendorBranchId) ?? null : null,
        subtotalMinor: s.subtotalMinor == null ? null : Math.max(0, n(s.subtotalMinor) - n(s.offerDiscountAmountMinor) - (itemDiscountBySeg.get(s.id) ?? 0)),
      })),
      deliveryFeeMinor: feeMinor - extraStopsMinor,
      existingStoreDiscountMinor: Math.max(0, n(order.discountMinor) - n(order.promotionDiscountMinor)),
      deliveryZone: { id: zone.id, key: eligibility.serviceAreaId && zone.zoneNameAr ? `${eligibility.serviceAreaId}|${zone.zoneNameAr}` : null },
    });
    const newNet = feeMinor - deal.discountMinor;
    const delta = oldNet == null ? 0 : newNet - oldNet;

    // ---- money -------------------------------------------------------------------------------------------------------------------
    const oldTotal = order.totalMinor == null ? null : n(order.totalMinor);
    const newTotal = oldTotal == null ? null : oldTotal + delta;
    const paidInAdvance = order.paymentMethod === 'WALLET' || order.paymentMethod === 'MANUAL_TRANSFER' || order.paymentMethod === 'ONLINE';
    if (delta > 0 && newTotal != null && paidInAdvance) {
      throw refuse(
        'ADDRESS_CORRECTION_PREPAID_INCREASE',
        `The new delivery fee is higher by ${(delta / 100).toFixed(2)} EGP and this order was paid in full in advance, so the extra cannot be collected automatically. Call the customer, or cancel the order.`,
      );
    }
    const differs = (expected: number | null | undefined, actual: number | null) => expected !== undefined && (expected ?? null) !== actual;
    if (!preview && (differs(input.expectedNewNetFeeMinor, newNet) || differs(input.expectedNewTotalMinor, newTotal))) {
      throw refuse('ADDRESS_CORRECTION_CHANGED', 'The fee or total changed since the preview (a deal, a payment or another correction). Preview again.');
    }
    const correctionId: string = (await m.query(`SELECT gen_random_uuid() AS id`))[0].id;
    // The promotions snapshot keeps its items deals; its delivery-fee deal is the one decided now.
    const snapshotApplied = ((order.promotionSnapshot as { applied?: Array<{ target?: string }> } | null)?.applied ?? []).filter((a) => a.target !== 'DELIVERY_FEE');
    const allApplied = [...snapshotApplied, ...deal.applied];
    order.deliveryAddressSnapshot = address;
    order.deliveryFeeBreakdownSnapshot = breakdown;
    order.deliveryFeeMinor = newNet;
    order.deliveryFeeDiscountMinor = deal.discountMinor;
    order.deliveryFeeDiscountBearer = deal.bearer;
    order.promotionSnapshot = allApplied.length > 0 ? { ...(order.promotionSnapshot ?? {}), applied: allApplied } : null;
    order.totalMinor = newTotal;
    // PD-050: the address was checked by a person — the "check the address" note is closed.
    if (order.addressCheck) order.addressCheck = { ...order.addressCheck, review: false, correctedAt: new Date().toISOString(), correctionId };

    let refundedMinor = 0;
    let extraCashMinor = 0;
    if (newTotal != null) {
      if (delta < 0) {
        refundedMinor += await this.walletRefunds.refundExcess(m, {
          order,
          owedAfterMinor: newTotal,
          idempotencyKey: `order-refund:${order.id}:address-correction:${correctionId}`,
          reason: 'Delivery address corrected by Operations — the lower delivery fee is returned.',
          actorUserId,
        });
      }
      const prepaid = await this.walletRefunds.prepaidStillPayingMinor(m, order);
      if (order.amountDueMinor != null || delta !== 0) {
        const before = order.amountDueMinor == null ? null : n(order.amountDueMinor);
        order.amountDueMinor = Math.max(0, newTotal - prepaid);
        if (before != null && order.amountDueMinor > before) extraCashMinor = order.amountDueMinor - before;
      }
    } else if (order.amountDueMinor != null) {
      order.amountDueMinor = Math.max(0, n(order.amountDueMinor) + delta);
    }

    // ---- the customer: accept or be told (PD-037 switch), only when what they pay changed --------------------------------------------
    let customerStep: AddressCorrectionResult['customerStep'] = 'NONE';
    const pricingStillOpen =
      (order.requiresPriceConfirmation && !order.priceConfirmedAt && !order.priceConfirmationDueAt) || (order.priceAcknowledgementOnly && !order.priceReadyAt);
    if (delta !== 0 && newTotal != null && !pricingStillOpen) {
      const now = new Date();
      // A lower total is only told (nothing to lose by not answering). A higher one follows the rule the order was placed under (PD-037:
      // each order keeps its rule); an order that never needed a price answer follows the switch as it is now.
      const acceptRule = order.requiresPriceConfirmation ? true : order.priceAcknowledgementOnly ? false : await this.config.isPriceConfirmationRequired(m);
      if (delta > 0 && acceptRule) {
        customerStep = 'ACCEPT';
        const minutes = await this.config.getPriceConfirmationWindowMinutes(m);
        order.requiresPriceConfirmation = true;
        order.priceConfirmedAt = null;
        order.priceConfirmedByUserId = null;
        order.priceConfirmationDueAt = new Date(now.getTime() + minutes * 60_000);
        order.priceAcknowledgementOnly = false;
        order.addressCorrectionAwaiting = true;
      } else {
        customerStep = 'NOTICE';
        order.priceAcknowledgementOnly = true;
        order.priceReadyAt = now;
        order.priceAcknowledgedAt = null;
      }
    }
    await m.save(Order, order);

    // The driver goes to the corrected place (a Hatly / Wasaly part keeps its route points on the part too).
    if (adHoc && (segmentEnds.pickup || segmentEnds.destination)) {
      const patch: Record<string, number> = {};
      if (segmentEnds.pickup) Object.assign(patch, { adHocPickupLatitudeSnapshot: segmentEnds.pickup.latitude, adHocPickupLongitudeSnapshot: segmentEnds.pickup.longitude });
      if (segmentEnds.destination) Object.assign(patch, { adHocDestinationLatitudeSnapshot: segmentEnds.destination.latitude, adHocDestinationLongitudeSnapshot: segmentEnds.destination.longitude });
      await m.update(OrderVendorSegment, { id: adHoc.id }, patch);
    }

    if (newTotal != null && delta < 0) {
      // A transfer: the lower amount is refunded (verified transfer) or the entitlement set (not verified yet) — PD-004.
      const payment: Array<{ id: string; status: string }> = await m.query(`SELECT id, status FROM payments WHERE order_id = $1 FOR UPDATE`, [orderId]);
      if (payment[0]) {
        if (payment[0].status === 'PAID') {
          refundedMinor += await this.transferRefunds.recordRefundForReducedTotal(
            {
              orderId,
              owedAfterMinor: newTotal,
              segmentId: null,
              idempotencyKey: `manual-transfer-refund:${payment[0].id}:address-correction:${correctionId}`,
              actorUserId,
              reason: 'Delivery address corrected by Operations — Manual Transfer refund of the lower delivery fee, recorded automatically.',
            },
            m,
          );
        } else {
          await this.transferRefunds.reconcileReducedTotal({ orderId, owedAfterMinor: newTotal, segmentId: null, actorUserId, reason: 'Delivery address corrected by Operations.' }, m);
        }
      }
    }

    await m.query(
      `INSERT INTO order_address_corrections (id, order_id, actor_user_id, reason, old_address, new_address, old_fee_minor, new_fee_minor, old_fee_discount_minor,
              new_fee_discount_minor, old_total_minor, new_total_minor, customer_step, refunded_minor)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [correctionId, orderId, actorUserId, reason.slice(0, 300), JSON.stringify(old), JSON.stringify(address), oldGross, feeMinor, oldDiscount, deal.discountMinor, oldTotal, newTotal, customerStep, refundedMinor],
    );

    if (!preview && customerStep !== 'NONE') {
      const type = customerStep === 'ACCEPT' ? CustomerNotificationType.ORDER_PRICE_READY : CustomerNotificationType.ORDER_PRICE_SET;
      if (await recordOrderNotification(m, { id: order.id, customerId: order.customerId, orderNumber: order.orderNumber }, type, `address-correction:${correctionId}`)) {
        const fee = (newNet / 100).toFixed(2);
        await this.outbox.enqueue(m, {
          eventKey: `customer:address-correction:${correctionId}`, recipientUserId: order.customerId, recipientKind: 'CUSTOMER', channel: 'PUSH', category: type, severity: 'INFO',
          title: customerStep === 'ACCEPT' ? 'Your delivery address was corrected' : 'Your delivery address was corrected',
          body: customerStep === 'ACCEPT'
            ? `The delivery fee is now ${fee} EGP. Open your order to accept the new total; it is cancelled if not accepted in time.`
            : `The delivery fee is now ${fee} EGP. Your order continues — open it to see the new total.`,
          data: { type, orderId: order.id },
        });
      }
    }
    if (!preview) this.logger.log(`Address of order ${order.orderNumber} corrected (${correctionId}): fee ${oldNet} -> ${newNet}, step ${customerStep}`);

    return {
      correctionId: preview ? null : correctionId,
      orderId,
      orderNumber: order.orderNumber,
      oldZone: { id: old.deliveryZoneId ?? null, name: (old.deliveryZone as any)?.name ?? null, nameAr: (old.deliveryZone as any)?.nameAr ?? null },
      newZone: { id: zone.id, name: (zone as any).name ?? null, nameAr: (zone as any).nameAr ?? null },
      oldFeeMinor: oldGross,
      newFeeMinor: feeMinor,
      oldFeeDiscountMinor: oldDiscount,
      newFeeDiscountMinor: deal.discountMinor,
      oldNetFeeMinor: oldNet,
      newNetFeeMinor: newNet,
      oldTotalMinor: oldTotal,
      newTotalMinor: newTotal,
      customerStep,
      refundedMinor,
      extraCashMinor,
      pinKept: keepPin,
    };
  }
}
