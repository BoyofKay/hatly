import { PromotionsService } from '../promotions/promotions.service';
import { recomputeDriverAvailability } from '../delivery/driver-capacity';
import { notificationTypeForStatus, recordOrderNotification } from '../notifications/customer-notification-events';
import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { Order } from './entities/order.entity';
import { OrderStatus } from './order-status.enum';
import { Role } from '../../common/enums/role.enum';
import { OrderFinancialEventsService } from '../finance/order-financial-events.service';
import { OrderItem } from './entities/order-item.entity';
import { OrderVendorSegment } from './entities/order-vendor-segment.entity';
import { OrderVendorSegmentStatus } from './order-vendor-segment-status.enum';
import { PricingUnit } from '../products/pricing-unit.enum';
import { Product } from '../products/entities/product.entity';
import { InventoryMode } from '../products/inventory-mode.enum';
import { BestSellingCacheService } from '../discovery/best-selling-cache.service';
import { Payment } from '../payments/entities/payment.entity';
import { DispatchAlert } from '../delivery/entities/dispatch-alert.entity';
import { Delivery } from '../delivery/entities/delivery.entity';
import { Driver } from '../delivery/entities/driver.entity';
import { restoreTrackedInventoryForSegments } from './tracked-inventory.util';
import { PaymentStatus } from '../payments/payment-status.enum';
import { ManualTransferRefundService } from '../payments/manual-transfer-refund.service';
import { PushNotificationService } from '../notifications/push-notification.service';
import { StaffAlertsService } from '../notifications/staff-alerts.service';
import { Permission } from '../permissions/permission.enum';
import { OrderPaymentGateService, priceHoldBlocks } from './order-payment-gate.service';
import { mayContinueWithoutPrice, totalsWithoutPrice, unpricedStoreCustomItemCount } from './hatly-no-price';
import { CUSTOMER_CANCELLABLE_ORDER_STATUSES, customerCancellationBlock, servicePurchaseRecordedFor } from './customer-cancellation-rule';
import { OrderStatusHistoryService } from './order-status-history.service';
import { OrderWalletRefundService } from './order-wallet-refund.service';
import { OfferConsumptionService } from '../offers/offer-consumption.service';
import { LoyaltyService } from '../loyalty/loyalty.service';
import { RequestContextService } from '../../common/request-context/request-context.service';
import { logBusinessEvent } from '../../common/logging/log-business-event';
import { BusinessEvent } from '../../common/logging/business-events';
import { FulfillmentType } from '../cart/fulfillment-type.enum';

/**
 * The order state machine.
 *
 * This is the ONLY place in the codebase permitted to change
 * `Order.status`. Controllers/other services must call
 * `transition()` — never assign `order.status = ...` directly.
 *
 * Rules encoded here:
 *  - Transitions are explicit and role-gated (spec section 12).
 *  - The server is the sole source of truth; the client only ever
 *    requests a transition, it never supplies the resulting state.
 *  - Every transition happens inside a DB transaction with a row lock
 *    on the order, so two concurrent requests (e.g. vendor accepts +
 *    customer cancels at the same instant) can't race each other.
 */

type TransitionRule = {
  from: OrderStatus;
  to: OrderStatus;
  allowedRoles: Role[];
};

const TRANSITIONS: TransitionRule[] = [
  // PHASE 4 DISPATCH CHANGE: Role.VENDOR/VENDOR_MANAGER removed from
  // the three "advance" transitions below (PENDING→CONFIRMED,
  // CONFIRMED→PREPARING, PREPARING→READY_FOR_PICKUP). Confirmed
  // technical defect found in the Phase D design review: these
  // Order-level transitions were a Phase 1 leftover from before the
  // Multi-Vendor segment model existed, and remained live and
  // completely unprotected (no ownership check) even after Phase B
  // built the correct, ownership-checked segment-level path
  // (OrderVendorSegmentStateMachineService) — any vendor could still
  // bypass the whole segment model via this generic endpoint. Vendor
  // accept/prepare/ready actions now exclusively use the segment-level
  // flow; these three transitions are SYSTEM-ONLY (Role.ADMIN),
  // matching the exact convention already established for
  // READY_FOR_PICKUP→ASSIGNED_TO_DRIVER below ("system/assignment
  // service also uses this") — OrderReadinessService (Phase 4) calls
  // these with actorRole=ADMIN once all segments are ready, never a
  // real vendor request.
  { from: OrderStatus.PENDING, to: OrderStatus.CONFIRMED, allowedRoles: [Role.ADMIN] },
  // PHASE 3 STEP 4 CHANGE: Role.CUSTOMER removed from this transition.
  // Confirmed business rule: a customer cannot self-cancel a submitted
  // order — cancellation goes through Support, who acts via ADMIN (or
  // the vendor, for their own segment's portion) using this same
  // transition. No new cancellation-request subsystem was introduced,
  // per the approved instruction — this one-line removal is the whole
  // change.
  { from: OrderStatus.PENDING, to: OrderStatus.CANCELLED, allowedRoles: [Role.VENDOR, Role.VENDOR_MANAGER, Role.ADMIN] },

  { from: OrderStatus.CONFIRMED, to: OrderStatus.PREPARING, allowedRoles: [Role.ADMIN] },
  { from: OrderStatus.CONFIRMED, to: OrderStatus.CANCELLED, allowedRoles: [Role.VENDOR, Role.VENDOR_MANAGER, Role.ADMIN] },

  { from: OrderStatus.PREPARING, to: OrderStatus.READY_FOR_PICKUP, allowedRoles: [Role.ADMIN] },
  { from: OrderStatus.PREPARING, to: OrderStatus.CANCELLED, allowedRoles: [Role.VENDOR, Role.VENDOR_MANAGER, Role.ADMIN] },

  { from: OrderStatus.READY_FOR_PICKUP, to: OrderStatus.ASSIGNED_TO_DRIVER, allowedRoles: [Role.ADMIN, Role.SUPER_ADMIN] }, // system/assignment service also uses this
  // CONFIRMED BUSINESS DECISION: Vendor/Vendor Manager may cancel an
  // order at READY_FOR_PICKUP too — previously ADMIN-only at this one
  // stage, an asymmetry with every earlier stage (PENDING/CONFIRMED/
  // PREPARING already permit VENDOR/VENDOR_MANAGER). This is the only
  // transition changed by that decision — the ASSIGNED_TO_DRIVER
  // transition directly below is untouched (dispatch/assignment
  // authority is a separate concern from cancellation authority).
  { from: OrderStatus.READY_FOR_PICKUP, to: OrderStatus.CANCELLED, allowedRoles: [Role.VENDOR, Role.VENDOR_MANAGER, Role.ADMIN] },
  // U2 (approved): the customer collected a PICKUP order at the branch — confirmed by that branch's vendor staff, an
  // Admin (MANAGE_ORDER_ISSUES) as support fallback; the same actors who may cancel it here. Terminal, like DELIVERED.
  // Only for a PICKUP order (enforced in applyTransition, under the order lock).
  { from: OrderStatus.READY_FOR_PICKUP, to: OrderStatus.COLLECTED, allowedRoles: [Role.VENDOR, Role.VENDOR_MANAGER, Role.ADMIN] },

  { from: OrderStatus.ASSIGNED_TO_DRIVER, to: OrderStatus.PICKED_UP, allowedRoles: [Role.DRIVER] },
  // R3: the goods have not left the vendor yet — Operations may cancel, and the customer may (through CustomerOrderCancellationService).
  { from: OrderStatus.ASSIGNED_TO_DRIVER, to: OrderStatus.CANCELLED, allowedRoles: [Role.ADMIN] },
  // R17 (decision register 2026-11-06): only Operations releases an assignment — drivers have no release/reject (they call Operations).
  { from: OrderStatus.ASSIGNED_TO_DRIVER, to: OrderStatus.READY_FOR_PICKUP, allowedRoles: [Role.ADMIN] }, // admin release / reassignment

  { from: OrderStatus.PICKED_UP, to: OrderStatus.ON_THE_WAY, allowedRoles: [Role.DRIVER] },
  // PHASE F addition. CONFIRMED: FAILED_DELIVERY is distinct from
  // CANCELLED. Permitted from the two stages where a driver physically
  // holds the order (PICKED_UP, ON_THE_WAY) — a technical choice of
  // WHICH states can reach it (not specified in the approved rules),
  // flagged here rather than silently assumed. Terminal — no
  // transition is defined out of FAILED_DELIVERY, same shape as
  // DELIVERED/CANCELLED.
  { from: OrderStatus.PICKED_UP, to: OrderStatus.FAILED_DELIVERY, allowedRoles: [Role.DRIVER, Role.ADMIN] },
  { from: OrderStatus.ON_THE_WAY, to: OrderStatus.FAILED_DELIVERY, allowedRoles: [Role.DRIVER, Role.ADMIN] },

  { from: OrderStatus.ON_THE_WAY, to: OrderStatus.DELIVERED, allowedRoles: [Role.DRIVER] },
];

/**
 * SUPER_ADMIN is a strict superset of ADMIN everywhere else in the system (PermissionsGuard
 * bypasses every permission for it). The transition table lists ADMIN for the operational
 * transitions but only named SUPER_ADMIN once (READY_FOR_PICKUP→ASSIGNED_TO_DRIVER), so the most
 * privileged role was refused ("Role SUPER_ADMIN is not allowed to perform this transition")
 * for an order cancellation that any ADMIN could perform — found by the Group 8 journeys.
 */
function roleMayUseRule(rule: TransitionRule, role: Role): boolean {
  return rule.allowedRoles.includes(role) || (role === Role.SUPER_ADMIN && rule.allowedRoles.includes(Role.ADMIN));
}

/**
 * Approved customer-cancellation rule (PD-005): a customer may cancel their own order only while it is PENDING or
 * CONFIRMED — never once it is PREPARING or later.
 */
export const CUSTOMER_CANCELLABLE_STATUSES = CUSTOMER_CANCELLABLE_ORDER_STATUSES;

export type OrderTransitionParams = {
    orderId: string;
    /**
     * Set ONLY by CustomerOrderCancellationService. The customer role has no rule in TRANSITIONS, so a customer can never
     * move an order through the generic `PATCH /orders/:id/status`; this flag is the one door, and it opens only for
     * PENDING/CONFIRMED → CANCELLED (re-checked here, under the order lock, as the last line of defence).
     */
    customerCancellation?: boolean;
    to: OrderStatus;
    actorRole: Role;
    cancellationReason?: string;
    /**
     * Atomic Manual Transfer Refund on Order Cancellation (Chunk B2).
     * Optional and purely additive — every pre-existing caller that
     * omits it (e.g. `transitionIfPossible`'s own internal retry path)
     * continues to work exactly as before. The ONLY current use is as
     * the refund event's real actor identity when a PAID Manual
     * Transfer must be refunded during cancellation — CONFIRMED never
     * a fake/system actor, since it's threaded straight from the
     * already-authenticated user who triggered this transition
     * (`orders.controller.ts`'s own `@CurrentUser()`), not invented
     * here.
     */
    actorUserId?: string;
    /**
     * Failed Delivery Metadata (Chunk 1). Optional and purely additive
     * — every existing caller that omits it continues to work exactly
     * as before. Only meaningful when `to === FAILED_DELIVERY`; stored
     * as `null` when omitted, never validated/required here.
     */
    failureReason?: string;
    /**
     * Operational Completion milestone — set when a DRIVER acts on an order as the driver of its delivery. Ownership was
     * checked before the transaction, but an admin reassignment could commit in between (the driver would then move an
     * order that is no longer theirs — reproduced: a PICKED_UP order whose delivery names ANOTHER driver). Re-checked here,
     * under the order lock and then the delivery row lock (Order → Delivery, the established lock order).
     */
    actingDriverId?: string;
  };

@Injectable()
export class OrderStateMachineService {
  private readonly logger = new Logger(OrderStateMachineService.name);

  constructor(
    @InjectRepository(Order)
    private readonly ordersRepository: Repository<Order>,
    private readonly dataSource: DataSource,
    private readonly orderFinancialEventsService: OrderFinancialEventsService,
    private readonly bestSellingCacheService: BestSellingCacheService,
    private readonly offerConsumptionService: OfferConsumptionService,
    private readonly loyaltyService: LoyaltyService,
    private readonly manualTransferRefundService: ManualTransferRefundService,
    // Customer Push Notifications (Chunk A).
    private readonly pushNotificationService: PushNotificationService,
    private readonly requestContextService: RequestContextService,
    private readonly orderPaymentGateService: OrderPaymentGateService,
    private readonly orderStatusHistoryService: OrderStatusHistoryService,
    private readonly orderWalletRefundService: OrderWalletRefundService,
    // Staff inbox (Admin/Vendor notification centre). Optional so unit tests that build this service by hand keep working unchanged.
    @Optional() private readonly staffAlerts?: StaffAlertsService,
    @Optional() private readonly promotionsService?: PromotionsService,
  ) {}

  /**
   * Runs the transition in its own transaction, then the post-commit side effects (business log, financial events,
   * best-selling cache, push notification).
   */
  async transition(params: OrderTransitionParams): Promise<Order> {
    let applied: { order: Order; fromStatus: OrderStatus } | undefined;
    await this.dataSource.transaction(async (manager) => {
      applied = await this.applyTransition(manager, params);
    });
    await this.runAfterCommit(applied!.order, applied!.fromStatus, params);
    return applied!.order;
  }

  /**
   * Same transition, but on a transaction the CALLER owns (used when cancelling the last vendor segment must cancel
   * the order atomically with it). Nothing is emitted here: the caller MUST invoke `afterCommit()` once its
   * transaction has committed — and never if it rolled back.
   */
  async transitionInTransaction(
    manager: EntityManager,
    params: OrderTransitionParams,
  ): Promise<{ order: Order; afterCommit: () => Promise<void> }> {
    const applied = await this.applyTransition(manager, params);
    return { order: applied.order, afterCommit: () => this.runAfterCommit(applied.order, applied.fromStatus, params) };
  }

  private async applyTransition(
    manager: EntityManager,
    params: OrderTransitionParams,
  ): Promise<{ order: Order; fromStatus: OrderStatus }> {
    let fromStatus: OrderStatus | undefined;
    // Row-level lock: any concurrent transition attempt on this order
    // blocks here until this transaction commits or rolls back.
    const order = await manager.findOne(Order, {
      where: { id: params.orderId },
      lock: { mode: 'pessimistic_write' },
    });

    if (!order) {
      throw new NotFoundException('Order not found.');
    }

    if (params.actingDriverId !== undefined) {
      const delivery = await manager.findOne(Delivery, { where: { orderId: order.id }, lock: { mode: 'pessimistic_write' } });
      if (!delivery || delivery.driverId !== params.actingDriverId) {
        // Same answer as the driver ownership checks (DriverAuthorizationService): this is not (any longer) their delivery.
        throw new NotFoundException('Delivery not found.');
      }
    }

    const rule = TRANSITIONS.find(
      (t) => t.from === order.status && t.to === params.to,
    );

    if (!rule) {
      // A code and both statuses, so an app can say it in its own words (owner 2026-12-13: "تعذر تحديث الحالة" was not helpful).
      throw new BadRequestException({
        message: `Cannot transition order from ${order.status} to ${params.to}.`,
        details: { code: 'INVALID_TRANSITION', from: order.status, to: params.to },
      });
    }

    // The customer's own cancellation, decided HERE under the order lock (never trusted from the caller): PENDING / CONFIRMED as before, and —
    // PD-014 — READY_FOR_PICKUP for an order made only of Hatly / Wasally service segments (no vendor, no driver yet). If a driver was
    // assigned first the status is already ASSIGNED_TO_DRIVER and this is refused; if this wins, assignment sees CANCELLED and is refused.
    let customerMayCancel = false;
    if (params.customerCancellation === true && params.actorRole === Role.CUSTOMER && params.to === OrderStatus.CANCELLED) {
      // R3 / R40, re-checked HERE under the order lock (never trusted from the caller).
      const orderSegments = await manager.find(OrderVendorSegment, { where: { orderId: order.id } });
      const purchased = await servicePurchaseRecordedFor((sql, values) => manager.query(sql, values), [order.id]);
      customerMayCancel = customerCancellationBlock(order.status, orderSegments, purchased.has(order.id)) === null;
    }

    if (!roleMayUseRule(rule, params.actorRole) && !customerMayCancel) {
      throw new BadRequestException(
        `Role ${params.actorRole} is not allowed to perform this transition.`,
      );
    }

    // Fulfilment guards (U2), under the order lock so no endpoint can bypass them: a PICKUP order is collected by its customer
    // and is never handed to a driver (PD-006.C); only a PICKUP order can be COLLECTED (a delivery order ends DELIVERED).
    if (params.to === OrderStatus.ASSIGNED_TO_DRIVER && order.fulfillmentType === FulfillmentType.PICKUP) {
      throw new ConflictException({
        message: 'A pickup order is collected by the customer at the branch — it is never assigned to a driver.',
        details: { code: 'PICKUP_ORDER_NOT_DISPATCHABLE' },
      });
    }
    if (params.to === OrderStatus.COLLECTED && order.fulfillmentType !== FulfillmentType.PICKUP) {
      throw new ConflictException({
        message: 'Only a pickup order can be marked collected — a delivery order is completed by its driver.',
        details: { code: 'NOT_A_PICKUP_ORDER' },
      });
    }

    // PAYMENT GATING (PD-006): a MANUAL_TRANSFER order cannot be prepared or dispatched before its payment is approved. Enforced
    // here, under the order lock, so no client (app, vendor, admin, dispatch) can bypass it.
    // F-14 (owner 2026-12-10, overrides the PD-006 "the store may still accept" amendment): nor be accepted (CONFIRMED) — by the store
    // or by Operations acting for it — until the payment is settled.
    if (params.to === OrderStatus.CONFIRMED || params.to === OrderStatus.PREPARING || params.to === OrderStatus.ASSIGNED_TO_DRIVER) {
      await this.orderPaymentGateService.assertFulfilmentMayProceed(manager, order);
    }

    // PHASE G addition (Weighted Products, decision 10 — CLOSED, do
    // not reopen): actual weight must be recorded "before the order
    // is finally treated as picked up." Gated here, inside the same
    // locked transaction, so no concurrent path can slip past it.
    // Only WEIGHT items are checked — a PIECE item (pricingUnitSnapshot
    // null or PIECE) is never blocked. Non-cancelled segments only —
    // a cancelled segment's items were never going to be picked up.
    // PD-037: an order not held for acceptance still needs every price entered by Operations before it leaves the shop, so the
    // driver's repayment ("Hatly owes the driver", recorded at pickup — PD-017 A.5) and the cash to collect are known.
    // PD-038 (owner 2026-12-13): the driver is sent before the price is known in both switch positions, so the pickup waits for every
    // price and — switch ON — for the customer's acceptance (or Operations accepting on the customer's behalf).
    // PD-042 (owner 2026-12-13): with the switch OFF when the order was placed, a Hatly request may leave the shop without a price — only a
    // registered store's custom item still blocks (its store cannot even mark it Ready unpriced). Switch ON: unchanged (PD-038).
    const unpricedBlocksPickup =
      (params.to === OrderStatus.PICKED_UP || params.to === OrderStatus.COLLECTED) &&
      order.hasPendingAdHocPricing &&
      (order.requiresPriceConfirmation ||
        (order.priceAcknowledgementOnly && !mayContinueWithoutPrice(order, await unpricedStoreCustomItemCount((q, v) => manager.query(q, v), order.id))));
    if (unpricedBlocksPickup) {
      throw new ConflictException({
        message: 'Hatly Operations have not entered the price yet. Call Operations before leaving the shop. — لم يُدخل فريق عمليات هاتلي السعر بعد. اتصل بالعمليات قبل مغادرة المحل.',
        details: { code: 'PRICE_NOT_ENTERED', orderId: order.id },
      });
    }
    if ((params.to === OrderStatus.PICKED_UP || params.to === OrderStatus.COLLECTED) && priceHoldBlocks(order)) {
      throw new ConflictException({
        message: 'The customer has not accepted the price yet. Wait, or call Operations, before leaving the shop. — لم يوافق العميل على السعر بعد. انتظر أو اتصل بالعمليات قبل مغادرة المحل.',
        details: { code: 'PRICE_NOT_CONFIRMED', orderId: order.id },
      });
    }
    // U2: a pickup order leaves the vendor at COLLECTED — the same "finally picked up" moment, so the same gate applies.
    if (params.to === OrderStatus.PICKED_UP || params.to === OrderStatus.COLLECTED) {
      const segments = await manager.find(OrderVendorSegment, { where: { orderId: order.id } });
      const activeSegmentIds = segments
        .filter((s) => s.status !== OrderVendorSegmentStatus.CANCELLED)
        .map((s) => s.id);

      if (activeSegmentIds.length > 0) {
        const items = await manager
          .createQueryBuilder(OrderItem, 'item')
          .where('item.order_vendor_segment_id IN (:...segmentIds)', { segmentIds: activeSegmentIds })
          .getMany();

        const missingWeight = items.some(
          (i) => !i.removedAt && i.pricingUnitSnapshot === PricingUnit.WEIGHT && i.actualWeightGrams == null,
        );
        if (missingWeight) {
          throw new BadRequestException({
            message: `All weighed items must have their actual weight recorded before the order can be marked ${
              params.to === OrderStatus.COLLECTED ? 'collected' : 'picked up'
            }.`,
            details: { code: 'WEIGHT_NOT_RECORDED' },
          });
        }
      }
    }

    // Owner 2026-12-07: a multi-store order is picked up store by store (DriverOrderActionsService.pickUpStore). The order itself becomes
    // PICKED_UP with its last store — or at once (older driver apps, single-store orders): every store not marked yet is marked now.
    if (params.to === OrderStatus.PICKED_UP) {
      await manager.query(
        `UPDATE order_vendor_segments SET picked_up_at = now() WHERE order_id = $1 AND picked_up_at IS NULL AND status <> 'CANCELLED' AND deleted_at IS NULL`,
        [order.id],
      );
    }

    // PD-042: delivered while its Hatly request is still unpriced (allowed only when the order may continue without a price) — the goods
    // count as 0 and the totals are closed now, so the cash collected (the delivery fee) and the driver's settlement are known.
    // Orders placed before either price flag existed (PD-017 A.4) keep their old flow and are not touched here.
    if (params.to === OrderStatus.DELIVERED && order.hasPendingAdHocPricing && (order.priceAcknowledgementOnly || order.requiresPriceConfirmation)) {
      const storeUnpriced = await unpricedStoreCustomItemCount((q, v) => manager.query(q, v), order.id);
      const totals = mayContinueWithoutPrice(order, storeUnpriced) ? totalsWithoutPrice(order) : null;
      if (!totals) {
        throw new ConflictException({
          message: 'Hatly Operations have not entered the price yet. Call Operations. — لم يُدخل فريق عمليات هاتلي السعر بعد. اتصل بالعمليات.',
          details: { code: 'PRICE_NOT_ENTERED', orderId: order.id },
        });
      }
      order.totalMinor = totals.totalMinor;
      if (order.amountDueMinor == null) order.amountDueMinor = totals.amountDueMinor;
      order.hasPendingAdHocPricing = false;
    }

    fromStatus = order.status;
    order.status = params.to;

    // Failed Delivery Metadata (Chunk 1). CONFIRMED per the approved
    // Design Review: FAILED_DELIVERY uses a controlled Admin-
    // resolution model, not automatic reversal — this block is
    // deliberately ONLY metadata (why/when), with no inventory
    // restoration, no Flash Sale reversal, no Manual Transfer
    // refund, no Wallet/Loyalty side effect, no financial event.
    // `failedAt` is always `new Date()` — the actual transition-
    // execution time, never a client-supplied value.
    if (params.to === OrderStatus.FAILED_DELIVERY) {
      order.failureReason = params.failureReason ?? null;
      order.failedAt = new Date();
    }

    if (params.to === OrderStatus.CANCELLED) {
      order.cancellationReason = params.cancellationReason ?? null;
      order.cancelledByRole = params.actorRole;

      // Inventory Restoration on Order Cancellation. Inside this
      // SAME locked transaction — CONFIRMED, same atomic boundary as
      // everything else in this CANCELLED block; no second/eventually-
      // consistent job introduced. Runs BEFORE the Flash Sale
      // reversal below, matching the approved ordering, though the
      // two are independent of each other (inventory vs. promotional
      // allocation are separate systems, same as the decrement side).
      await this.restoreTrackedInventory(manager, order.id);

      // Atomic Manual Transfer Refund on Order Cancellation (Chunk
      // B2). Inside this SAME locked transaction — CONFIRMED, both
      // the Payment lookup and the resulting FinancialEvent write go
      // through `manager` (via Chunk B1's additive
      // FinancialEventService.record(params, manager) and this
      // chunk's equally additive ManualTransferRefundService.
      // recordRefund(params, manager)) — never a second, independent
      // transaction. Refund amount is ALWAYS `Payment.amountMinor`
      // (the amount actually transferred and Admin-verified), NEVER
      // `Order.totalMinor` — CONFIRMED intentional even when a
      // Custom Request's later-recorded price has since grown the
      // Order's total, since that growth was never collected via
      // this Manual Transfer at all. No new business rule is
      // introduced by this check — a PAID payment with
      // `hasPendingAdHocPricing = true` was already possible before
      // this chunk (Manual Transfer approval never enforced pricing
      // completion); this chunk only decides what to refund, not
      // when a transfer may be marked PAID.
      // F-06: a transfer Operations confirmed only in part (waiting for the customer's choice, or for the review of the rest) is settled
      // first as PAID for the confirmed amount, so the refund below returns exactly the money that really arrived.
      await this.manualTransferRefundService.settleShortTransferOnCancel(order.id, manager, params.actorUserId ?? null);
      const manualTransferPayment = await manager.getRepository(Payment).findOne({ where: { orderId: order.id } });
      // amountMinor can still be null here (PAID never backfills it —
      // see Payment.amountMinor's own comment): skip the automatic
      // refund rather than fabricating an amount, same "never invent a
      // number" discipline used everywhere else in this codebase.
      //
      // PD-002: earlier PARTIAL vendor cancellations may already have refunded part of the payment (one refund event
      // per cancelled segment). The whole-order refund is therefore "what was paid, minus what was already
      // refunded" — the full paid amount when there were no partial refunds (exactly the previous behaviour), the
      // remainder otherwise — so the customer is never refunded the same money twice.
      if (
        manualTransferPayment &&
        manualTransferPayment.status === PaymentStatus.PAID &&
        manualTransferPayment.amountMinor != null
      ) {
        await this.manualTransferRefundService.recordRemainingRefund(
          {
            paymentId: manualTransferPayment.id,
            // A system cancellation (the transfer-review window) has no user: the ledger's actor column holds user ids only.
            actorUserId: params.actorUserId ?? null,
            reason: 'Order cancelled — Manual Transfer refund recorded automatically.',
          },
          manager,
        );
      }
      // PD-004: a transfer nobody has verified yet (PENDING / CLAIMED / UNDER_REVIEW) may still be approved — the customer
      // may already have sent the money. No refund event now; the WHOLE amount becomes the customer's pending refund
      // entitlement, settled when the transfer is approved (→ refund) or rejected (→ nothing).
      else if (
        manualTransferPayment &&
        manualTransferPayment.status !== PaymentStatus.PAID &&
        manualTransferPayment.status !== PaymentStatus.REJECTED
      ) {
        await this.manualTransferRefundService.recordPendingRefundForCancelledOrder(order.id, manager);
      }

      // Wallet-paid money goes back to the WALLET (one idempotent ORDER_REFUND credit; PAID transfers refund as above).
      await this.orderWalletRefundService.refundExcess(manager, {
        order,
        owedAfterMinor: 0,
        idempotencyKey: `order-refund:${order.id}:cancel`,
        reason: 'Order cancelled — wallet payment returned to the wallet.',
        actorUserId: params.actorUserId ?? null,
      });

      // PD-002: once the whole order is cancelled nothing is owed any more — the delivery fee is 0 and the order's
      // effective totals are zeroed, so `total = subtotal + deliveryFee - discount` still holds. (Segments and items
      // keep their own frozen amounts as the historical record, and Payment.amountMinor stays the amount paid.)
      order.subtotalMinor = 0;
      order.discountMinor = 0;
      order.deliveryFeeMinor = order.deliveryFeeMinor == null ? null : 0;
      order.totalMinor = order.totalMinor == null ? null : 0;
      order.amountDueMinor = order.amountDueMinor == null ? null : 0;

      // Offers Final System — Flash Sale cancellation reversal
      // (FINAL approved rule). Inside this SAME locked transaction —
      // CONFIRMED "transaction-safe," no second transaction
      // introduced. Reuses the existing state machine's own
      // CANCELLED transition as the trigger, per the explicit
      // instruction not to invent a new cancellation state.
      await this.offerConsumptionService.reverseFlashSaleConsumptionForOrder(manager, order.id);
      // PD-014: the discount/coupon entitlement of every still-unreversed segment discount goes back with the order (once — see
      // OfferConsumptionService.reverseSubtotalDiscountConsumptionForOrder).
      await this.offerConsumptionService.reverseSubtotalDiscountConsumptionForOrder(manager, order.id);
      // Hatly promotions (2026-11-27): the uses go back with the order (code usable again, limits and budget restored).
      await this.promotionsService?.reverseForOrder(manager, order.id);

      // A cancelled order no longer waits for a driver: its open dispatch alerts are resolved (they would otherwise keep the operations
      // banner lit and be retried for an order nobody will deliver).
      await manager
        .createQueryBuilder()
        .update(DispatchAlert)
        .set({ resolvedAt: () => 'now()' })
        .where('order_id = :orderId AND resolved_at IS NULL', { orderId: order.id })
        .execute();
    }

    // Loyalty Earning (Chunk C). Inside this SAME locked transaction
    // — CONFIRMED, unlike BestSellingCacheService/
    // OrderFinancialEventsService's own "outside, logged not
    // re-thrown" convention below: Loyalty earning is itself a real
    // financial ledger write, so it must commit together with the
    // DELIVERED status change or not exist at all. See
    // LoyaltyService.awardOrderEarning's own comment for the full
    // eligible-spending calculation and duplicate-earning
    // protection.
    // U2 (approved): a collected pickup order earns exactly like a delivered one.
    if (params.to === OrderStatus.DELIVERED || params.to === OrderStatus.COLLECTED) {
      await this.loyaltyService.awardOrderEarning(manager, order.id);
      // Owner 2026-12-21: one successful order verifies the customer for deals and vouchers (Settings switch, on unless turned off).
      if (this.promotionsService && order.customerId) await this.promotionsService.verifyByDeliveredOrder(manager, order.customerId);
    }

    // The delivery's own timestamps (exposed to the driver app as pickedUpAt/deliveredAt) were
    // never written by anything, so they stayed null for every delivery — found by the Group 8
    // journeys. Recorded in the same transaction as the status change; an order with no
    // delivery row (e.g. an admin-moved order) simply matches zero rows.
    if (params.to === OrderStatus.PICKED_UP || params.to === OrderStatus.DELIVERED) {
      await manager
        .createQueryBuilder()
        .update(Delivery)
        .set(params.to === OrderStatus.PICKED_UP ? { pickedUpAt: new Date(), acknowledgedAt: () => 'COALESCE(acknowledged_at, now())' } : { deliveredAt: new Date() })
        .where('order_id = :orderId', { orderId: order.id })
        .execute();
    }

    // Assignment marks the driver unavailable (DeliveryAssignmentService) but nothing ever marked
    // them available again, so after ONE delivery a driver could never be dispatched again — the
    // second order of the day sat at READY_FOR_PICKUP forever (found by the Group 8 journeys).
    // R18: a driver may hold several orders up to their capacity; their availability is recomputed when one ends or is handed back.
    // (Cancelling from READY_FOR_PICKUP frees nobody: no driver holds the order then — a delivery row left behind by an earlier
    // release names a driver who may be on another order by now, and must not be marked available again.)
    const driverHoldsOrder = fromStatus !== OrderStatus.READY_FOR_PICKUP;
    const releasesDriver =
      params.to === OrderStatus.DELIVERED ||
      params.to === OrderStatus.FAILED_DELIVERY ||
      (params.to === OrderStatus.CANCELLED && driverHoldsOrder) ||
      (fromStatus === OrderStatus.ASSIGNED_TO_DRIVER && params.to === OrderStatus.READY_FOR_PICKUP);
    if (releasesDriver) {
      // R18: the order leaves the driver — recompute their spare capacity (other active orders still count).
      const holders: Array<{ driver_id: string }> = await manager.query(`SELECT driver_id FROM deliveries WHERE order_id = $1 AND driver_id IS NOT NULL`, [order.id]);
      await recomputeDriverAvailability(manager, holders.map((h) => h.driver_id), { excludeOrderId: order.id });
    }

    // An order that has ended needs no driver any more: its open dispatch alerts ("no eligible driver", "not acknowledged", …) are closed
    // with it, so they never sit in Operations' "needs attention" list for an order nobody can act on.
    if (params.to === OrderStatus.CANCELLED || params.to === OrderStatus.DELIVERED || params.to === OrderStatus.COLLECTED) {
      await manager.query(`UPDATE dispatch_alerts SET resolved_at = now(), updated_at = now() WHERE order_id = $1 AND resolved_at IS NULL`, [order.id]);
    }

    // R45: a cancellation while a driver is assigned — Operations tell the driver to stop and decide, case by case, whether a trip that had
    // already started deserves compensation (a Hatly operational expense, never automatic, never a deduction from the driver).
    if (fromStatus === OrderStatus.ASSIGNED_TO_DRIVER && params.to === OrderStatus.CANCELLED && this.staffAlerts) {
      await this.staffAlerts.alert(manager, {
        eventKey: `order:${order.id}:cancelled-after-assignment`, category: 'OPS_CANCELLED_AFTER_ASSIGNMENT', requiredAction: 'CONTACT_DRIVER',
        recipients: (await this.staffAlerts.recipientsHolding(manager, [Permission.ASSIGN_REASSIGN_ORDERS, Permission.OVERRIDE_DISPATCH])).filter((id) => id !== params.actorUserId),
        orderId: order.id, orderNumber: order.orderNumber,
      });
    }

    // R16: once the order leaves ASSIGNED_TO_DRIVER (picked up, released by Operations, cancelled) an open "not acknowledged" alert is moot.
    if (fromStatus === OrderStatus.ASSIGNED_TO_DRIVER) {
      await manager
        .createQueryBuilder()
        .update(DispatchAlert)
        .set({ resolvedAt: () => 'now()' })
        .where("order_id = :orderId AND reason = 'ACKNOWLEDGEMENT_OVERDUE' AND resolved_at IS NULL", { orderId: order.id })
        .execute();
    }

    const saved = await manager.save(order);
    // The timeline row is written in the SAME transaction as the status change, so history can never disagree with the status.
    await this.orderStatusHistoryService.record(manager, {
      orderId: order.id,
      from: fromStatus,
      to: params.to,
      actorRole: params.actorRole,
      actorUserId: params.actorUserId ?? null,
    });
    // The customer's in-app notification is written in this same transaction (so it can never disagree with the status), but in
    // a savepoint and idempotently: a failure here is logged and never blocks the transition (see recordOrderNotification).
    const notificationType = notificationTypeForStatus(params.to, saved.fulfillmentType);
    if (notificationType) await recordOrderNotification(manager, saved, notificationType);
    await this.notifyStaff(manager, saved, params);
    return { order: saved, fromStatus: fromStatus };
  }

  /**
   * Staff notifications of this transition, in the same transaction (a row exists iff the change committed; StaffAlertsService never throws):
   * a cancelled order tells the staff of every vendor branch whose part was still active — or cancelled in this very transaction — to stop
   * preparing; a failed delivery tells Operations staff who resolve order issues. The person who made the change is not told about it.
   */
  private async notifyStaff(manager: EntityManager, order: Order, params: OrderTransitionParams): Promise<void> {
    if (!this.staffAlerts) return;
    if (params.to === OrderStatus.CANCELLED) {
      const branches: Array<{ vendor_branch_id: string }> = await manager.query(
        `SELECT DISTINCT vendor_branch_id FROM order_vendor_segments
          WHERE order_id = $1 AND group_type = 'CATALOG' AND vendor_branch_id IS NOT NULL AND (status <> 'CANCELLED' OR updated_at >= now())`,
        [order.id],
      );
      for (const b of branches) {
        await this.staffAlerts.alert(manager, {
          eventKey: `order:${order.id}:cancelled:${b.vendor_branch_id}`, category: 'VENDOR_PART_CANCELLED', requiredAction: 'STOP_PREPARING',
          recipients: await this.staffAlerts.vendorRecipients(manager, b.vendor_branch_id), excludeUserId: params.actorUserId ?? null,
          orderId: order.id, orderNumber: order.orderNumber, vendorBranchId: b.vendor_branch_id,
        });
      }
    }
    if (params.to === OrderStatus.FAILED_DELIVERY) {
      await this.staffAlerts.alert(manager, {
        eventKey: `order:${order.id}:failed-delivery`, category: 'OPS_FAILED_DELIVERY', requiredAction: 'RESOLVE_FAILED_DELIVERY',
        recipients: await this.staffAlerts.recipientsHolding(manager, [Permission.MANAGE_ORDER_ISSUES]), excludeUserId: params.actorUserId ?? null,
        orderId: order.id, orderNumber: order.orderNumber,
      });
    }
  }

  private async runAfterCommit(updatedOrder: Order, fromStatus: OrderStatus, params: OrderTransitionParams): Promise<void> {
    // Business-event log (Group 4). Fired ONLY after the status-change
    // transaction above has actually committed — `updatedOrder` at this
    // point reflects real, durable state, never a value that could
    // still be rolled back. This is the single chokepoint for every
    // `Order.status` write in the codebase, so it's also the single
    // place a `order.state_transition` event is ever emitted — no
    // duplicate logging at any of this method's many callers.
    // Ordinary rejected-transition attempts (invalid rule, wrong role,
    // WEIGHT_NOT_RECORDED, etc.) are deliberately NOT logged as a
    // business event here — they never reach this line at all (the
    // transaction throws first), and they're already visible via the
    // standard HTTP 4xx request log (LoggingInterceptor) without adding
    // ERROR-level noise for routine business rejections.
    logBusinessEvent(this.logger, 'log', BusinessEvent.ORDER_STATE_TRANSITION, () => this.requestContextService.getCorrelationId(), {
      orderId: updatedOrder.id,
      from: fromStatus,
      to: params.to,
      actorRole: params.actorRole,
      actorUserId: params.actorUserId ?? null,
    });

    // Outside the status-change transaction, deliberately — the
    // status change above has already committed and succeeded
    // regardless of what happens next. Financial-event recognition is
    // a separate, system-driven concern with its own idempotency
    // (FinancialEventService.record()) — never allowed to roll back
    // the actual status transition. Mirrors the established pattern
    // from OrderVendorSegmentStateMachineService's post-transition
    // readiness/dispatch hook (Phase D).
    //
    // PHASE F CORRECTION (handoff review): the try/catch below is
    // required, not optional — without it, a failure inside
    // handleTransition() (e.g. a transient DB error while writing a
    // FinancialEvent) would propagate out of transition() itself,
    // meaning the CALLER (e.g. a driver marking an order picked up)
    // would receive an error response for an action that had, in
    // fact, already succeeded. That contradicted the documented
    // contract ("financial-event recognition must never block the
    // actual status transition") even though it never rolled back the
    // DB write. Logged, never re-thrown — mirrors the existing
    // GoogleMapsProvider.logger.error() convention. Nothing is lost:
    // a later successful call recognizes exactly what this one would
    // have, never a duplicate, thanks to that same idempotency.
    try {
      await this.orderFinancialEventsService.handleTransition(updatedOrder, params.to);
    } catch (error) {
      this.logger.error(
        `Financial event recognition failed for order ${params.orderId} (status now ${params.to}): ${(error as Error).message}`,
      );
    }

    // PHASE G addition (Discovery & Ranking — Best Selling). Same
    // "outside the transaction, logged not re-thrown" convention as
    // the financial-event call directly above — a derived cache
    // update must never block or roll back the driver's actual
    // DELIVERED action. See BestSellingCacheService's own comment for
    // why this is guaranteed to run at most once per order.
    // U2 (approved): a collected pickup order is a completed sale too.
    if (params.to === OrderStatus.DELIVERED || params.to === OrderStatus.COLLECTED) {
      try {
        await this.bestSellingCacheService.recordDeliveredSales(updatedOrder.id);
      } catch (error) {
        this.logger.error(
          `Best Selling cache update failed for order ${params.orderId}: ${(error as Error).message}`,
        );
      }
    }

    // Customer Push Notifications (Chunk A). Same "outside the
    // transaction, logged not re-thrown" convention as the two hooks
    // directly above — the status change has already committed
    // regardless of what happens here. PushNotificationService's own
    // methods already never rethrow (see that service's own
    // comments), so this try/catch is an extra, deliberate layer of
    // safety, not a substitute for it. Only the five approved MVP
    // events (Product Scope Review) trigger a send; every other
    // transition (PREPARING, READY_FOR_PICKUP, ASSIGNED_TO_DRIVER,
    // PICKED_UP, and the ASSIGNED_TO_DRIVER→READY_FOR_PICKUP
    // reassignment/reversion) intentionally sends nothing.
    try {
      switch (params.to) {
        case OrderStatus.CONFIRMED:
          await this.pushNotificationService.sendOrderConfirmedNotification(
            updatedOrder.customerId,
            updatedOrder.id,
          );
          break;
        case OrderStatus.CANCELLED:
          await this.pushNotificationService.sendOrderCancelledNotification(
            updatedOrder.customerId,
            updatedOrder.id,
          );
          break;
        case OrderStatus.ON_THE_WAY:
          await this.pushNotificationService.sendOrderOnTheWayNotification(
            updatedOrder.customerId,
            updatedOrder.id,
          );
          break;
        case OrderStatus.DELIVERED:
          await this.pushNotificationService.sendOrderDeliveredNotification(
            updatedOrder.customerId,
            updatedOrder.id,
          );
          break;
        case OrderStatus.FAILED_DELIVERY:
          await this.pushNotificationService.sendOrderFailedDeliveryNotification(
            updatedOrder.customerId,
            updatedOrder.id,
          );
          break;
        case OrderStatus.COLLECTED: // U2 (approved)
          await this.pushNotificationService.sendOrderCollectedNotification(updatedOrder.customerId, updatedOrder.id);
          break;
        default:
          break;
      }
    } catch (error) {
      this.logger.error(
        `Customer push notification failed for order ${params.orderId} (status now ${params.to}): ${(error as Error).message}`,
      );
    }

  }

  /** Exposed for UI hints (e.g. which action buttons to show) — never used to bypass the transition() check itself. */
  getAllowedNextStatuses(current: OrderStatus, role: Role): OrderStatus[] {
    return TRANSITIONS.filter((t) => t.from === current && roleMayUseRule(t, role)).map(
      (t) => t.to,
    );
  }

  /**
   * PHASE 4 addition. A non-throwing variant of transition() — returns
   * the current Order (unchanged) instead of throwing when the rule
   * doesn't match, i.e. the order isn't at the expected `from` status.
   * Exists specifically for OrderReadinessService, which needs to
   * attempt a sequential chain of system-driven transitions without
   * knowing in advance which one the order currently needs (and must
   * stay safe/idempotent if called again after an earlier call already
   * advanced the order — a real possibility when multiple segments
   * reach READY_FOR_PICKUP near-simultaneously). Uses the exact same
   * transition() method underneath — no duplicated locking/rule logic.
   */
  async transitionIfPossible(params: {
    orderId: string;
    to: OrderStatus;
    actorRole: Role;
  }): Promise<Order | null> {
    try {
      return await this.transition(params);
    } catch (error) {
      if (error instanceof BadRequestException) {
        const order = await this.ordersRepository.findOne({ where: { id: params.orderId } });
        return order ?? null;
      }
      throw error;
    }
  }

  /**
   * Inventory Restoration on Order Cancellation. Restores TRACKED
   * catalog inventory decremented at order creation
   * (`OrderCreationService.enforceAndDecrementInventory`) — the exact
   * mirror-image atomic update, never a read-modify-write. Uses the
   * SAME `requestedAmount` formula that method used to decrement in
   * the first place (`requestedWeightGrams` for a WEIGHT item,
   * `quantity` for a PIECE item) — CONFIRMED this is the exact
   * quantity that was actually decremented, since `OrderItem.
   * requestedWeightGrams`/`quantity`/`pricingUnitSnapshot` are frozen
   * snapshots taken at that same order-creation moment, never
   * recalculated from `actualWeightGrams`/`finalAmountMinor` (which
   * reflect a LATER, separate weighing event that never affected the
   * original decrement).
   *
   * Custom items (`productId === null`) are skipped entirely — never
   * inferred from freeTextDescription/imageUrls/actualAmountMinor/
   * AdHocPurchaseRecord, since none of those ever affected inventory
   * in the first place.
   *
   * Checks the product's CURRENT `inventoryMode === TRACKED` before
   * restoring — the same live condition
   * `enforceAndDecrementInventory` itself checks (symmetric
   * behavior: whatever the live inventory-mode check permits on the
   * way in is exactly what's checked on the way back out).
   *
   * IDEMPOTENCY: relies entirely on the existing state-machine
   * guarantee — CONFIRMED, no new column/migration. This method is
   * only ever reached from inside the CANCELLED block of
   * `transition()`, which itself only runs after the Order row is
   * locked (`pessimistic_write`) AND a valid transition rule is found
   * in `ORDER_TRANSITIONS`. No rule exists with `from: CANCELLED`
   * anywhere in that table, so a second attempt to cancel an
   * already-CANCELLED order (concurrent or retried) fails the rule
   * lookup and throws `BadRequestException` before this method is
   * ever called a second time for the same order — the row lock
   * ensures a concurrent second attempt blocks until the first
   * commits, then observes the already-CANCELLED status and fails
   * the same way.
   */
  private async restoreTrackedInventory(manager: EntityManager, orderId: string): Promise<void> {
    const segments = await manager.find(OrderVendorSegment, { where: { orderId } });
    // A segment the vendor already cancelled on its own had its stock restored at that moment
    // (OrderVendorSegmentStateMachineService); restoring it again here would double-count.
    const segmentIds = segments.filter((s) => s.status !== OrderVendorSegmentStatus.CANCELLED).map((s) => s.id);
    await restoreTrackedInventoryForSegments(manager, segmentIds);
  }
}
