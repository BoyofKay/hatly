import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { DataSource, In } from 'typeorm';
import { AdHocPurchaseRecord } from './entities/ad-hoc-purchase-record.entity';
import { OrderItem } from './entities/order-item.entity';
import { OrderVendorSegment } from './entities/order-vendor-segment.entity';
import { Order } from './entities/order.entity';
import { Delivery } from '../delivery/entities/delivery.entity';
import { FinancialEventService } from '../finance/financial-event.service';
import { FinancialEventDirection, FinancialEventType } from '../finance/financial-event-type.enum';
import { VendorStaffAuthorizationService } from '../vendors/vendor-staff-authorization.service';
import { DriverAuthorizationService } from '../delivery/driver-authorization.service';
import { applyOrderItemAmountDelta } from './apply-order-item-amount-delta.util';
import { settleAmountDue } from './settle-amount-due.util';
import { CartGroupType } from '../cart/cart-group-type.enum';
import { AdHocServiceType } from '../cart/ad-hoc-service-type.enum';
import { BusinessConfigKey } from '../business-config/business-config-key.enum';
import { OrderStatus } from './order-status.enum';
import { BusinessConfigService } from '../business-config/business-config.service';
import { NotificationOutboxService } from '../notifications/outbox/notification-outbox.service';
import { CUSTOMER_NOTIFICATION_FALLBACK_TEXT, CustomerNotificationType, recordOrderNotification } from '../notifications/customer-notification-events';

/**
 * Vendor/Driver Deferred Pricing for Custom CATALOG Items. Extends the
 * original AD_HOC_SERVICE-only "record a driver's actual purchase"
 * capability to ALSO cover a vendor-scoped Custom Item priced by
 * either the Vendor or the Driver — see `AdHocPurchaseRecord`'s own
 * updated doc comment.
 *
 * Two public entry points (`recordVendorPrice`/`recordDriverPurchase`)
 * share ONE private core (`recordCore`) — CONFIRMED, not two
 * duplicated implementations. They diverge only on: (a) which
 * authorization check runs, (b) what `recordedByRole`/actor field is
 * written, and (c) whether the `DRIVER_REIMBURSEMENT_OWED` financial
 * event fires afterward — a Vendor never advances any money, so a
 * Vendor-priced record must never create that event.
 *
 * Eligibility (checked in the shared core, identical for both paths):
 * the target `OrderItem` must have `productId === null` (a normal
 * catalog product can never be priced through this mechanism), and no
 * `AdHocPurchaseRecord` may already exist for it (the unique DB index
 * on `order_item_id` remains the actual, final concurrency guard — the
 * in-code check here just produces a clearer error than a raw
 * constraint violation).
 *
 * `OrderItem.unitPriceMinor` is NEVER written here — it stays exactly
 * whatever it was at checkout (`NULL` for a Custom Item), matching the
 * approved rule that it represents "what the customer saw at
 * checkout," never the final operational amount.
 */
@Injectable()
export class AdHocPurchaseRecordService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly financialEventService: FinancialEventService,
    private readonly vendorStaffAuthorizationService: VendorStaffAuthorizationService,
    private readonly driverAuthorizationService: DriverAuthorizationService,
    @Optional() private readonly businessConfigService?: BusinessConfigService,
    @Optional() private readonly outbox?: NotificationOutboxService,
  ) {}

  private readonly logger = new Logger(AdHocPurchaseRecordService.name);

  /**
   * Vendor/Pharmacy pricing. Authorization: the item's own segment's
   * `vendorBranchId` must be among the branches this Vendor Staff user
   * is authorized for (`VendorStaffAuthorizationService.
   * getOwnedBranchIds` — the exact same check already used elsewhere
   * for Vendor-facing order operations, not a new mechanism). Never
   * fires `DRIVER_REIMBURSEMENT_OWED`.
   */
  async recordVendorPrice(orderItemId: string, amountMinor: number, vendorStaffUserId: string): Promise<AdHocPurchaseRecord> {
    const { record } = await this.dataSource.transaction(async (manager) => {
      const item = await this.lockEligibleItem(manager, orderItemId);
      const segment = await manager.findOne(OrderVendorSegment, { where: { id: item.orderVendorSegmentId } });
      if (!segment) {
        throw new NotFoundException('Order segment not found.');
      }
      const ownedBranchIds = await this.vendorStaffAuthorizationService.getOwnedBranchIds(vendorStaffUserId);
      if (!segment.vendorBranchId || !ownedBranchIds.includes(segment.vendorBranchId)) {
        throw new NotFoundException('Order item not found.');
      }

      const newRecord = await this.recordCore(manager, item, segment, amountMinor, {
        recordedByRole: 'VENDOR',
        recordedByUserId: vendorStaffUserId,
        recordedByDriverId: null,
      });
      return { record: newRecord };
    });

    // CONFIRMED: no financial event of any kind — the Vendor never
    // advances any money, so nothing is owed back to anyone.
    return record;
  }

  /**
   * Driver purchase pricing — preserves the EXISTING External Hatly
   * Service behavior exactly (same DRIVER_REIMBURSEMENT_OWED event,
   * same idempotency key shape, fired outside the transaction, never
   * duplicated). Authorization: the Driver must own the Delivery for
   * this item's Order (`DriverAuthorizationService.getDriverForUser` +
   * a direct ownership check against that Order's own Delivery row —
   * the same ownership guarantee `assertOwnsDelivery` already provides
   * elsewhere in this codebase, applied here via the Order rather than
   * a client-supplied deliveryId, since the caller only knows the
   * OrderItem it wants to price).
   */
  async recordDriverPurchase(orderItemId: string, amountMinor: number, driverUserId: string): Promise<AdHocPurchaseRecord> {
    const driver = await this.driverAuthorizationService.getDriverForUser(driverUserId);
    // Owner decision 2026-11-28 (VN-09): prices are entered by Operations only (on behalf of the store until the vendor app exists).
    // The driver no longer enters or changes a price; a different price at the shop is reported to Operations by phone.
    throw new ForbiddenException({
      message: 'Prices are entered by Hatly Operations. If the price at the shop is different, call Operations.',
      details: { code: 'PRICE_SET_BY_OPERATIONS', driverId: driver.id },
    });
    // Kept on purpose until the vendor app exists (VN-09): unreachable by design.
    /* eslint-disable no-unreachable */
    const { record, orderId } = await this.dataSource.transaction(async (manager) => {
      const item = await this.lockEligibleItem(manager, orderItemId);
      const segment = await manager.findOne(OrderVendorSegment, { where: { id: item.orderVendorSegmentId } });
      if (!segment) {
        throw new NotFoundException('Order segment not found.');
      }
      const delivery = await manager.findOne(Delivery, { where: { orderId: segment.orderId } });
      if (!delivery || delivery.driverId !== driver.id) {
        throw new NotFoundException('Order item not found.');
      }

      const newRecord = await this.recordCore(manager, item, segment, amountMinor, {
        recordedByRole: 'DRIVER',
        recordedByUserId: null,
        recordedByDriverId: driver.id,
      });
      return { record: newRecord, orderId: segment.orderId };
    });

    // Outside the transaction, deliberately — matches the pre-existing
    // behavior exactly. Never duplicated: idempotent on orderItemId,
    // the same natural key AdHocPurchaseRecord itself is unique on.
    await this.financialEventService.record({
      type: FinancialEventType.DRIVER_REIMBURSEMENT_OWED,
      direction: FinancialEventDirection.PAYABLE,
      idempotencyKey: `hatly-service-reimbursement:${orderItemId}`,
      amountMinor,
      orderId,
      driverId: driver.id,
      reason: 'Driver purchased an item with their own money — Hatly owes this amount back.',
    });

    return record;
    /* eslint-enable no-unreachable */
  }

  /**
   * Hatly Service price confirmation by Hatly operations (admin-side). A Hatly Service order is created with an explicit
   * PENDING price; this replaces it with the confirmed amount through the SAME core the Driver and Vendor paths use, so the
   * subtotal, total and amount due are recomputed authoritatively on the backend (never by the client) and the single
   * `ad_hoc_purchase_records` row per item (unique on `order_item_id`) is the audit trail: who confirmed, when, how much.
   *
   *  - Authorization is enforced at the controller (`MANAGE_HATLY_SERVICE_PRICING`).
   *  - Only an item of an AD_HOC_SERVICE (Hatly Service) segment, on an order that is not yet finished/cancelled.
   *  - Atomic (one transaction) and concurrency-safe (order + item row locks; unique index as the final guard).
   *  - Idempotent: repeating the SAME confirmation (same item, same amount) returns the existing record with
   *    `alreadyApplied: true` and changes nothing. A DIFFERENT amount for an already-priced item is refused (409) — a recorded
   *    price is historical evidence and is never rewritten.
   *  - Fires DRIVER_REIMBURSEMENT_OWED only for a Hatly request priced AFTER its driver picked it up (PD-042: the switch was OFF and
   *    the driver left the shop without a price) — the same entry pickup would have recorded, so the driver is credited for the goods.
   */
  async confirmHatlyServicePrice(
    orderItemId: string,
    amountMinor: number,
    adminUserId: string,
    zeroPriceReason?: string | null,
    places?: number | null,
  ): Promise<{ record: AdHocPurchaseRecord; alreadyApplied: boolean }> {
    // Owner 2026-12-13: Operations may enter 0 (free item, the store gave it, nothing to buy…) but only with a written reason.
    const reason = typeof zeroPriceReason === 'string' ? zeroPriceReason.trim().slice(0, 500) : '';
    if (!Number.isInteger(amountMinor) || amountMinor < 0) {
      throw new BadRequestException({ message: 'amountMinor must be 0 or a positive integer.', details: { code: 'INVALID_FINAL_AMOUNT' } });
    }
    if (amountMinor === 0 && reason.length < 5) {
      throw new BadRequestException({ message: 'A price of 0 needs a reason of at least 5 characters.', details: { code: 'ZERO_PRICE_REASON_REQUIRED' } });
    }
    const result = await this.dataSource.transaction(async (manager) => {
      const item = await this.lockOrderThenItem(manager, orderItemId);
      if (item.productId !== null && item.productId !== undefined) {
        throw new BadRequestException({ message: 'Only a product-less custom item can have a recorded final price.', details: { code: 'NOT_A_CUSTOM_ITEM' } });
      }
      const segment = await manager.findOne(OrderVendorSegment, { where: { id: item.orderVendorSegmentId } });
      if (!segment) {
        throw new NotFoundException('Order segment not found.');
      }
      // VN-09 (owner 2026-11-28): Operations also price a store's custom request, on behalf of the store.
      const order = await manager.findOne(Order, { where: { id: segment.orderId } });
      if (!order) {
        throw new NotFoundException('Order not found.');
      }
      if ([OrderStatus.DELIVERED, OrderStatus.CANCELLED, OrderStatus.FAILED_DELIVERY].includes(order.status)) {
        throw new ConflictException({
          message: 'The price can no longer be confirmed for an order that is finished or cancelled.',
          details: { code: 'ORDER_NOT_PRICEABLE', status: order.status },
        });
      }

      if (item.actualAmountMinor != null) {
        const existing = await manager.findOne(AdHocPurchaseRecord, { where: { orderItemId: item.id } });
        if (existing && existing.recordedByRole === 'ADMIN' && Number(existing.amountMinor) === amountMinor) {
          // PD-046: a repeat with a different number of places is not silently dropped.
          const stored = Number((order.deliveryFeeBreakdownSnapshot as { extraStops?: { places?: number } } | null)?.extraStops?.places ?? 1);
          if (places != null && places !== stored) this.placesAlreadySet(stored);
          return { record: existing, alreadyApplied: true };
        }
        throw new ConflictException({
          message: 'A final price has already been recorded for this item and cannot be changed.',
          details: { code: 'PURCHASE_ALREADY_RECORDED' },
        });
      }

      // PD-046: the number of places is set with the price, BEFORE the price is recorded, so the totals are finished with the new fee.
      if (places != null) await this.applyHatlyPlaces(manager, order, segment, places, adminUserId);

      const record = await this.recordCore(manager, item, segment, amountMinor, {
        recordedByRole: 'ADMIN',
        recordedByUserId: adminUserId,
        recordedByDriverId: null,
      }, amountMinor === 0 ? reason : null);
      // PD-042: priced after the driver already left the shop — "Hatly owes the driver" is recorded below (same key as at pickup).
      const [carried]: Array<{ order_id: string; driver_id: string }> = await manager.query(
        `SELECT d.order_id, d.driver_id FROM order_vendor_segments s
           JOIN deliveries d ON d.order_id = s.order_id AND d.deleted_at IS NULL AND d.driver_id IS NOT NULL
          WHERE s.id = $1 AND s.group_type::text = 'AD_HOC_SERVICE' AND (d.picked_up_at IS NOT NULL OR s.picked_up_at IS NOT NULL)
          LIMIT 1`,
        [segment.id],
      );
      return { record, alreadyApplied: false, carried: carried ?? null };
    });
    const { carried, ...out } = result as typeof result & { carried?: { order_id: string; driver_id: string } | null };
    if (carried) await this.recordServiceReimbursementsAtPickup(carried.order_id, carried.driver_id);
    return out;
  }

  /**
   * PD-046 (owner 2026-12-14): the number of places set on its own, without a price — e.g. a request delivered without a price (PD-042).
   * Only before any price of the request is recorded (either switch position): a total the customer already saw or was told never
   * changes behind them — with a price, the count goes with the price. Who set it and when is kept in the breakdown.
   */
  async setHatlyPlaces(orderItemId: string, places: number, actorUserId?: string): Promise<{ places: number; deliveryFeeMinor: number | null }> {
    return this.dataSource.transaction(async (manager) => {
      const item = await this.lockOrderThenItem(manager, orderItemId);
      const segment = await manager.findOne(OrderVendorSegment, { where: { id: item.orderVendorSegmentId } });
      const order = segment ? await manager.findOne(Order, { where: { id: segment.orderId } }) : null;
      if (!segment || !order) throw new NotFoundException('Order not found.');
      if ([OrderStatus.DELIVERED, OrderStatus.CANCELLED, OrderStatus.FAILED_DELIVERY].includes(order.status)) {
        throw new ConflictException({ message: 'The number of places can no longer be set on a finished order.', details: { code: 'ORDER_NOT_PRICEABLE', status: order.status } });
      }
      const [priced] = await manager.query(
        `SELECT 1 FROM order_items i JOIN order_vendor_segments s ON s.id = i.order_vendor_segment_id WHERE s.order_id = $1 AND i.actual_amount_minor IS NOT NULL LIMIT 1`,
        [order.id],
      );
      if (priced) {
        throw new ConflictException({ message: 'A price was already given to the customer; the number of places is set before or with the price.', details: { code: 'HATLY_PLACES_AFTER_PRICE' } });
      }
      await this.applyHatlyPlaces(manager, order, segment, places, actorUserId);
      return { places, deliveryFeeMinor: order.deliveryFeeMinor == null ? null : Number(order.deliveryFeeMinor) };
    });
  }

  /**
   * PD-046 (owner 2026-12-14): a Hatly request ("هاتلي من مكان") is one place per request; when the customer asks for more, Operations set
   * how many places with the price. Each place after the first adds the "Additional vendor delivery fee" (the same setting as an extra
   * store in a store order) to the delivery fee, after the Hatly multiplier. Recorded in the order's delivery breakdown (`extraStops`), so
   * the admin, the customer and the driver split all read the same facts. Set once, with the price (a recorded price is final).
   * Follows the price switch: the customer accepts (switch ON) or is told (switch OFF) the total with the price, as for the price itself.
   */
  private async applyHatlyPlaces(manager: DataSource['manager'], order: Order, segment: OrderVendorSegment, places: number, actorUserId?: string): Promise<void> {
    if (!Number.isInteger(places) || places < 1 || places > 10) {
      throw new BadRequestException({ message: 'The number of places must be between 1 and 10.', details: { code: 'HATLY_PLACES_INVALID' } });
    }
    const isHatly = segment.groupType === CartGroupType.AD_HOC_SERVICE && segment.adHocServiceTypeSnapshot === AdHocServiceType.BUY_FROM_PLACE && !order.externalKind;
    const breakdown = (order.deliveryFeeBreakdownSnapshot ?? null) as (Record<string, unknown> & { chargeMinor?: unknown; extraStops?: { places?: number; chargeMinor?: number } }) | null;
    if (!isHatly || !breakdown || typeof breakdown.chargeMinor !== 'number' || order.deliveryFeeMinor == null) {
      throw new BadRequestException({ message: 'The number of places can be set only on a Hatly request.', details: { code: 'HATLY_PLACES_NOT_ALLOWED' } });
    }
    const feeMinor = Number(await this.businessConfigService!.getRequired<number>(BusinessConfigKey.REGISTERED_VENDOR_ADDITIONAL_VENDOR_FEE_MINOR, manager));
    const chargeMinor = Math.max(0, Math.round(feeMinor)) * (places - 1);
    // Set once per request: a request with several items is priced item by item, and a later item must not wipe the count.
    if (breakdown.extraStops?.places != null) {
      if (breakdown.extraStops.places !== places) this.placesAlreadySet(breakdown.extraStops.places);
      return;
    }
    // Owner 2026-12-14: "1" is recorded too — Operations confirm the request is from one place (no extra), and the count is then final.
    const delta = chargeMinor;
    const next = { ...breakdown, extraStops: { places, feeMinorUsed: Math.max(0, Math.round(feeMinor)), chargeMinor, setByUserId: actorUserId ?? null, setAt: new Date().toISOString() } };
    const patch: Partial<Order> = { deliveryFeeBreakdownSnapshot: next as Order['deliveryFeeBreakdownSnapshot'], deliveryFeeMinor: Number(order.deliveryFeeMinor) + delta };
    if (order.totalMinor != null) patch.totalMinor = Number(order.totalMinor) + delta;
    if (order.amountDueMinor != null) patch.amountDueMinor = Math.max(0, Number(order.amountDueMinor) + delta);
    await manager.update(Order, { id: order.id }, patch as Parameters<typeof manager.update<Order>>[2]);
    Object.assign(order, patch);
  }

  private placesAlreadySet(places: number): never {
    throw new ConflictException({
      message: `The number of places is already set (${places}) and cannot be changed.`,
      details: { code: 'HATLY_PLACES_ALREADY_SET', places },
    });
  }

  /**
   * Locks the Order row FIRST, then the OrderItem, always in that order — every pricing path (driver, vendor, operations)
   * and every concurrent price on a sibling item of the same order therefore serialize on the order, so the read-modify-write of
   * the order's subtotal/total in `applyOrderItemAmountDelta` can never lose an update, and two paths can never deadlock by
   * taking the two locks in opposite orders. Returns the locked item (not yet checked for eligibility).
   */
  private async lockOrderThenItem(manager: DataSource['manager'], orderItemId: string): Promise<OrderItem> {
    const probe = await manager.findOne(OrderItem, { where: { id: orderItemId } });
    if (!probe) {
      throw new NotFoundException('Order item not found.');
    }
    const probeSegment = await manager.findOne(OrderVendorSegment, { where: { id: probe.orderVendorSegmentId } });
    if (!probeSegment) {
      throw new NotFoundException('Order segment not found.');
    }
    await manager.findOne(Order, { where: { id: probeSegment.orderId }, lock: { mode: 'pessimistic_write' } });
    const item = await manager.findOne(OrderItem, { where: { id: orderItemId }, lock: { mode: 'pessimistic_write' } });
    if (!item) {
      throw new NotFoundException('Order item not found.');
    }
    return item;
  }

  /**
   * Loads the OrderItem under row locks (concurrency-safe — two simultaneous pricing attempts for the same item serialize
   * here, so the "already priced" check below can never both pass) and verifies eligibility. Never returns a normal catalog
   * product's item, never one that's already priced.
   */
  private async lockEligibleItem(manager: DataSource['manager'], orderItemId: string): Promise<OrderItem> {
    const item = await this.lockOrderThenItem(manager, orderItemId);
    if (item.productId !== null && item.productId !== undefined) {
      throw new BadRequestException({
        message: 'Only a product-less custom item can have a recorded final price.',
        details: { code: 'NOT_A_CUSTOM_ITEM' },
      });
    }
    if (item.actualAmountMinor != null) {
      throw new ConflictException({
        message: 'A final price has already been recorded for this item and cannot be changed.',
        details: { code: 'PURCHASE_ALREADY_RECORDED' },
      });
    }
    return item;
  }

  private async recordCore(
    manager: DataSource['manager'],
    item: OrderItem,
    segment: OrderVendorSegment,
    amountMinor: number,
    recorder: { recordedByRole: 'DRIVER' | 'VENDOR' | 'ADMIN'; recordedByDriverId: string | null; recordedByUserId: string | null },
    zeroPriceReason: string | null = null,
  ): Promise<AdHocPurchaseRecord> {
    // Only Operations may record 0, and only with a reason (checked by the caller); every other path stays strictly positive.
    const zeroAllowed = recorder.recordedByRole === 'ADMIN' && amountMinor === 0 && !!zeroPriceReason;
    if (!Number.isInteger(amountMinor) || (amountMinor <= 0 && !zeroAllowed)) {
      throw new BadRequestException({
        message: 'amountMinor must be a positive integer.',
        details: { code: 'INVALID_FINAL_AMOUNT' },
      });
    }

    // Still-required defense in depth alongside the row lock above —
    // the unique DB index on order_item_id remains the actual, final
    // protection against two concurrent inserts.
    const existing = await manager.findOne(AdHocPurchaseRecord, { where: { orderItemId: item.id } });
    if (existing) {
      throw new ConflictException({
        message: 'A final price has already been recorded for this item and cannot be changed.',
        details: { code: 'PURCHASE_ALREADY_RECORDED' },
      });
    }

    const newRecord = await manager.save(
      AdHocPurchaseRecord,
      manager.create(AdHocPurchaseRecord, {
        orderItemId: item.id,
        amountMinor,
        zeroPriceReason: amountMinor === 0 ? zeroPriceReason : null,
        recordedByRole: recorder.recordedByRole,
        recordedByDriverId: recorder.recordedByDriverId,
        recordedByUserId: recorder.recordedByUserId,
      }),
    );

    // OrderItem.unitPriceMinor is NEVER touched here — see this
    // service's own top comment.
    item.actualAmountMinor = amountMinor;
    await manager.save(OrderItem, item);

    const order = await manager.findOne(Order, { where: { id: segment.orderId } });
    if (!order) {
      throw new NotFoundException('Order not found.');
    }
    // A never-priced item's previous contribution was always 0 —
    // CONFIRMED, `actualAmountMinor` was null before this call, so the
    // full recorded amount IS the delta, same "first-time price" logic
    // already traced for the weight-finalization case.
    await applyOrderItemAmountDelta(manager, segment, order, amountMinor);

    await this.refreshPendingPricingFlag(manager, item.orderVendorSegmentId);
    await this.finalizeTotalsIfComplete(manager, segment.orderId);
    // UAT 2026-11-28 (VN-13): a price added to an order whose total was already known (a store custom request next to products) moves the
    // amount to collect too. Unpriced orders are cash on delivery only (C5): no wallet part.
    await settleAmountDue(manager, order, undefined, { idempotencyKey: `order-refund:${order.id}:price:${item.id}`, reason: 'price recorded' });
    await this.startPriceConfirmationIfReady(manager, segment.orderId);

    return newRecord;
  }

  /**
   * Hatly Service orders are created with `totalMinor` / `amountDueMinor` NULL ("pending": the price of the request is not known
   * yet — never a fabricated 0). `applyOrderItemAmountDelta` deliberately keeps a NULL total NULL, so without this step the
   * total would stay unknown forever even after every item was priced. Once NO item is pending any more and the delivery fee
   * is known, the authoritative total is `subtotal + deliveryFee - discount` and the amount due is `total - walletApplied`
   * (a Hatly Service order is COD-only, so the wallet part is 0). Never touches an order whose total is already known, and
   * never invents one while anything is still pending or the fee is unknown.
   */
  /**
   * VN-09: once every unpriced item of an order that requires it has its price, the customer is asked to accept the total within the
   * configured time (default 10 minutes). Inbox + push in the same transaction. Runs once per order (only while no deadline is set).
   */
  private async startPriceConfirmationIfReady(manager: DataSource['manager'], orderId: string): Promise<void> {
    const order = await manager.findOne(Order, { where: { id: orderId } });
    // PD-037: an order not held for acceptance — the customer is told the price once (no deadline); acknowledging it is optional.
    if (order?.priceAcknowledgementOnly) {
      if (order.priceReadyAt || order.hasPendingAdHocPricing) return;
      await manager.update(Order, { id: orderId }, { priceReadyAt: new Date() });
      const setType = CustomerNotificationType.ORDER_PRICE_SET;
      const added = await recordOrderNotification(manager, { id: order.id, customerId: order.customerId, orderNumber: order.orderNumber }, setType, `price-set:${order.id}`);
      if (added && this.outbox) {
        const text = CUSTOMER_NOTIFICATION_FALLBACK_TEXT[setType];
        await this.outbox.enqueue(manager, {
          eventKey: `customer:price-set:${order.id}`, recipientUserId: order.customerId, recipientKind: 'CUSTOMER', channel: 'PUSH', category: setType, severity: 'INFO',
          title: text.title, body: text.body, data: { type: setType, orderId: order.id },
        });
      }
      return;
    }
    if (!order || !order.requiresPriceConfirmation || order.priceConfirmedAt || order.priceConfirmationDueAt || order.hasPendingAdHocPricing) return;
    const minutes = (await this.businessConfigService?.getPriceConfirmationWindowMinutes(manager)) ?? 10;
    const due = new Date(Date.now() + minutes * 60_000);
    await manager.update(Order, { id: orderId }, { priceConfirmationDueAt: due, addressCorrectionAwaiting: false }); // PD-051: a new price cycle, not a correction
    const type = CustomerNotificationType.ORDER_PRICE_READY;
    const inserted = await recordOrderNotification(manager, { id: order.id, customerId: order.customerId, orderNumber: order.orderNumber }, type, `price:${order.id}`);
    if (inserted && this.outbox) {
      const text = CUSTOMER_NOTIFICATION_FALLBACK_TEXT[type];
      await this.outbox.enqueue(manager, {
        eventKey: `customer:price-ready:${order.id}`, recipientUserId: order.customerId, recipientKind: 'CUSTOMER', channel: 'PUSH', category: type, severity: 'INFO',
        title: text.title, body: text.body, data: { type, orderId: order.id },
      });
    }
  }

  /**
   * The driver still pays the shop for a Hatly request out of their own money. Before VN-09 that was recorded when the driver entered the
   * price; now Operations enter it, so the same "Hatly owes the driver" entry is recorded when the driver picks the order up — same amount,
   * same idempotency key, so it is never recorded twice. Only Hatly (AD_HOC_SERVICE) items priced by Operations.
   */
  async recordServiceReimbursementsAtPickup(orderId: string, driverId: string): Promise<number> {
    const rows: Array<{ order_item_id: string; amount_minor: string }> = await this.dataSource.query(
      `SELECT r.order_item_id, r.amount_minor FROM ad_hoc_purchase_records r
         JOIN order_items i ON i.id = r.order_item_id
         JOIN order_vendor_segments g ON g.id = i.order_vendor_segment_id
        WHERE g.order_id = $1 AND g.group_type = 'AD_HOC_SERVICE' AND r.recorded_by_role = 'ADMIN' AND i.removed_at IS NULL
          AND r.amount_minor > 0`,
      [orderId],
    );
    for (const r of rows) {
      await this.financialEventService.record({
        type: FinancialEventType.DRIVER_REIMBURSEMENT_OWED,
        direction: FinancialEventDirection.PAYABLE,
        idempotencyKey: `hatly-service-reimbursement:${r.order_item_id}`,
        amountMinor: Number(r.amount_minor),
        orderId,
        driverId,
        reason: 'Driver bought the Hatly request with their own money (price entered by Operations) — Hatly owes this amount back.',
      });
    }
    return rows.length;
  }

  private async finalizeTotalsIfComplete(manager: DataSource['manager'], orderId: string): Promise<void> {
    const order = await manager.findOne(Order, { where: { id: orderId } });
    if (!order || order.totalMinor != null || order.hasPendingAdHocPricing) return;
    if (order.deliveryFeeMinor == null) return;
    const totalMinor = order.subtotalMinor + order.deliveryFeeMinor - (order.discountMinor ?? 0);
    order.totalMinor = totalMinor;
    if (order.amountDueMinor == null) {
      order.amountDueMinor = Math.max(0, totalMinor - (order.walletAmountMinor ?? 0));
    }
    await manager.save(Order, order);
  }

  /**
   * Unchanged from the pre-existing implementation — re-checks every
   * product-less item across the whole order (not just this segment)
   * and flips `Order.hasPendingAdHocPricing` to false once all of them
   * have a recorded amount. Deliberately does NOT redesign this field
   * or attempt to compute a final `totalMinor` beyond what
   * `applyOrderItemAmountDelta` already does.
   */
  private async refreshPendingPricingFlag(manager: DataSource['manager'], orderVendorSegmentId: string): Promise<void> {
    const segment = await manager.findOne(OrderVendorSegment, { where: { id: orderVendorSegmentId } });
    if (!segment) {
      throw new NotFoundException('Order segment not found.');
    }

    const allItemsInOrder = await manager
      .createQueryBuilder(OrderItem, 'item')
      .innerJoin(OrderVendorSegment, 'segment', 'segment.id = item.order_vendor_segment_id')
      .where('segment.order_id = :orderId', { orderId: segment.orderId })
      .getMany();

    const stillPending = allItemsInOrder.some(
      (i) => (i.productId === null || i.productId === undefined) && i.actualAmountMinor == null,
    );

    await manager.update(Order, { id: segment.orderId }, { hasPendingAdHocPricing: stillPending });
  }

  /**
   * Admin Order Detail View (Chunk 2a). Read-only — CONFIRMED, no
   * business behavior added, no record created/altered. Mirrors
   * `refreshPendingPricingFlag`'s own existing join pattern (OrderItem
   * -> OrderVendorSegment -> Order) to find every item belonging to
   * this order, then returns whatever AdHocPurchaseRecord rows exist
   * for those items (an item with no recorded price simply has none
   * — never fabricated here).
   */
  async findByOrderId(orderId: string): Promise<AdHocPurchaseRecord[]> {
    const manager = this.dataSource.manager;
    const items = await manager
      .createQueryBuilder(OrderItem, 'item')
      .innerJoin(OrderVendorSegment, 'segment', 'segment.id = item.order_vendor_segment_id')
      .where('segment.order_id = :orderId', { orderId })
      .getMany();
    const itemIds = items.map((i) => i.id);
    if (itemIds.length === 0) return [];
    return manager.find(AdHocPurchaseRecord, { where: { orderItemId: In(itemIds) } });
  }
}
