import { ConflictException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { Order } from '../../orders/entities/order.entity';
import { OrderStatus } from '../../orders/order-status.enum';
import { AdHocFulfilmentService } from '../../orders/ad-hoc-fulfilment.service';
import { OrderVendorSegmentStateMachineService } from '../../orders/order-vendor-segment-state-machine.service';
import { OrderVendorSegmentStatus } from '../../orders/order-vendor-segment-status.enum';
import { AdminOrderExtrasService, ADMIN_CANCELLABLE_STATUSES } from './admin-order-extras.service';
import { Role } from '../../../common/enums/role.enum';
import { OrderVendorSegment } from '../../orders/entities/order-vendor-segment.entity';
import { priceDeclineScope } from '../../orders/price-decline-scope';
import { OrderItem } from '../../orders/entities/order-item.entity';
import { OrderItemRemovalService } from '../../orders/exceptions/order-item-removal.service';
import { StaffAlertsService } from '../../notifications/staff-alerts.service';
import { In } from 'typeorm';
import { CUSTOMER_NOTIFICATION_FALLBACK_TEXT, CustomerNotificationType, recordOrderNotification } from '../../notifications/customer-notification-events';
import { NotificationOutboxService } from '../../notifications/outbox/notification-outbox.service';

/** What a decline (or the time running out) did: the whole order, or only the custom items (and any store part left with nothing). */
export type PriceDeclineResult = { orderId: string; scope: 'ORDER' | 'PART'; cancelledSegmentIds: string[]; removedItemIds: string[] };

/**
 * Owner UAT 2026-11-28 (VN-09). An order placed with an unpriced request (Hatly, or a store's custom request) is priced by Operations;
 * the customer then ACCEPTS the total (the order continues: store accept → preparation → driver) or DECLINES it (the order is cancelled).
 * Not accepted before `price_confirmation_due_at` (Admin setting, default 10 minutes) = cancelled automatically, through the ordinary
 * Operations cancellation (same state machine, same money handling). A cash-on-delivery order — unpriced orders are COD-only (C5).
 */
@Injectable()
export class PriceConfirmationService implements OnModuleInit, OnModuleDestroy {
  static readonly INTERVAL_MS = 30_000;
  private static readonly LOCK_KEY = 760031;
  private readonly logger = new Logger(PriceConfirmationService.name);
  private timer?: NodeJS.Timeout;
  private running?: Promise<unknown>;

  constructor(
    private readonly ds: DataSource,
    private readonly orders: AdminOrderExtrasService,
    private readonly adHocFulfilment: AdHocFulfilmentService,
    private readonly segments: OrderVendorSegmentStateMachineService,
    private readonly config: ConfigService,
    private readonly removal: OrderItemRemovalService,
    private readonly alerts: StaffAlertsService,
    private readonly outbox: NotificationOutboxService,
  ) {}

  onModuleInit(): void {
    if (this.config.get<string>('env') === 'test') return;
    this.timer = setInterval(() => {
      if (this.running) return;
      this.running = this.cancelExpired()
        .catch((e) => this.logger.error(`Price confirmation sweep failed: ${(e as Error).message}`))
        .finally(() => (this.running = undefined));
    }, PriceConfirmationService.INTERVAL_MS);
    this.timer.unref?.();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.running;
  }

  async accept(customerId: string, orderId: string): Promise<{ orderId: string; priceConfirmedAt: string }> {
    return this.acceptAs(orderId, { customerId });
  }

  /**
   * PD-038 (owner 2026-12-13): Operations accept the price for the customer — the customer agreed by phone or WhatsApp, or a Direct order
   * whose customer has no app. Same rules and same effect as the customer's own tap; the staff member is recorded.
   */
  async acceptForCustomer(staffUserId: string, orderId: string): Promise<{ orderId: string; priceConfirmedAt: string }> {
    return this.acceptAs(orderId, { staffUserId });
  }

  /** PD-038: Operations record the customer's decline — the order is cancelled exactly as when the customer declines in the app. */
  async declineForCustomer(staffUserId: string, orderId: string, note?: string): Promise<PriceDeclineResult> {
    const order = await this.ds.getRepository(Order).findOne({ where: { id: orderId } });
    if (!order) throw new NotFoundException('Order not found.');
    if (order.priceConfirmedAt) {
      throw new ConflictException({ message: 'The price was already accepted.', details: { code: 'PRICE_ALREADY_ACCEPTED' } });
    }
    this.assertOpen(order);
    const text = typeof note === 'string' ? note.trim().slice(0, 300) : '';
    return this.cancelForPrice(orderId, { id: staffUserId, role: Role.ADMIN }, 'PRICE_DECLINED', `Operations recorded that the customer declined the price${text ? ` (${text})` : ''}`);
  }

  private async acceptAs(orderId: string, by: { customerId?: string; staffUserId?: string }): Promise<{ orderId: string; priceConfirmedAt: string }> {
    const at = await this.ds.transaction(async (m) => {
      const order = await m.findOne(Order, { where: { id: orderId }, lock: { mode: 'pessimistic_write' } });
      if (!order || (by.customerId !== undefined && order.customerId !== by.customerId)) throw new NotFoundException('Order not found.');
      if (order.priceConfirmedAt) return order.priceConfirmedAt; // a repeated tap: already accepted
      this.assertOpen(order);
      const now = new Date();
      if (order.priceConfirmationDueAt!.getTime() < now.getTime()) {
        throw new ConflictException({ message: 'The time to accept this price has passed; the order is being cancelled.', details: { code: 'PRICE_CONFIRMATION_EXPIRED' } });
      }
      await m.update(Order, { id: orderId }, { priceConfirmedAt: now, priceConfirmedByUserId: by.staffUserId ?? null, addressCorrectionAwaiting: false });
      return now;
    });
    // The order continues: a Hatly / Wasally part becomes ready for a driver (after the usual payment gate); a store part can be accepted.
    await this.adHocFulfilment.advanceOrder(orderId).catch((e) => this.logger.warn(`advance after price acceptance failed for ${orderId}: ${(e as Error).message}`));
    // A store on automatic acceptance (R12) accepts now if it is still waiting (orders placed before PD-038 were held at placement).
    const auto: Array<{ id: string }> = await this.ds.query(
      `SELECT g.id FROM order_vendor_segments g JOIN vendor_branches b ON b.id = g.vendor_branch_id
        WHERE g.order_id = $1 AND g.status = 'PENDING' AND (b.acceptance_mode = 'AUTO' OR (b.acceptance_mode IS NULL AND b.auto_accept_enabled = true))`,
      [orderId],
    );
    for (const { id } of auto) {
      await this.segments
        .transition({ segmentId: id, to: OrderVendorSegmentStatus.CONFIRMED, actorUserId: null, actorRole: Role.ADMIN, system: true, reason: 'Automatic acceptance (branch setting) after the customer accepted the price' })
        .catch((e) => this.logger.warn(`auto-accept after price acceptance failed for segment ${id}: ${(e as Error).message}`));
    }
    return { orderId, priceConfirmedAt: at.toISOString() };
  }

  /**
   * PD-037: the customer acknowledges the price of an order that was not held for acceptance. Optional and without a time limit; it
   * changes nothing in the order's flow — it is only recorded (shown in the timeline). A repeated tap returns the first time.
   */
  async acknowledge(customerId: string, orderId: string): Promise<{ orderId: string; priceAcknowledgedAt: string }> {
    const at = await this.ds.transaction(async (m) => {
      const order = await m.findOne(Order, { where: { id: orderId }, lock: { mode: 'pessimistic_write' } });
      if (!order || order.customerId !== customerId) throw new NotFoundException('Order not found.');
      if (!order.priceAcknowledgementOnly) {
        throw new ConflictException({ message: 'This order has no price to acknowledge.', details: { code: 'NO_PRICE_TO_ACKNOWLEDGE' } });
      }
      if (order.priceAcknowledgedAt) return order.priceAcknowledgedAt;
      if (order.status === OrderStatus.CANCELLED) {
        throw new ConflictException({ message: 'This order is cancelled.', details: { code: 'ORDER_CANCELLED' } });
      }
      if (!order.priceReadyAt) {
        throw new ConflictException({ message: 'Hatly is still pricing your order.', details: { code: 'PRICE_NOT_READY' } });
      }
      const now = new Date();
      await m.update(Order, { id: orderId }, { priceAcknowledgedAt: now });
      return now;
    });
    return { orderId, priceAcknowledgedAt: at.toISOString() };
  }

  async decline(customerId: string, orderId: string): Promise<PriceDeclineResult> {
    const order = await this.ds.getRepository(Order).findOne({ where: { id: orderId } });
    if (!order || order.customerId !== customerId) throw new NotFoundException('Order not found.');
    if (order.priceConfirmedAt) {
      throw new ConflictException({ message: 'You already accepted this price.', details: { code: 'PRICE_ALREADY_ACCEPTED' } });
    }
    this.assertOpen(order);
    return this.cancelForPrice(orderId, { id: null, role: Role.ADMIN }, 'PRICE_DECLINED', 'the customer declined the price');
  }

  /**
   * Owner 2026-12-13 (second test): a decline / expiry takes away ONLY the custom items. In a store part that also has menu items, just those
   * items leave (the same money path as "continue without the unavailable items": the amount leaves the part and the order, the delivery fee
   * stays, wallet / transfer payments of the amount are returned — PD-003/004/016) and the store is told to prepare without them. A store
   * part with nothing but custom items is cancelled as a store rejecting it (PD-002). The whole order is cancelled when no menu item would
   * be left, and for a Hatly / Wasaly request.
   */
  private async cancelForPrice(orderId: string, actor: { id: string | null; role: Role }, code: 'PRICE_DECLINED' | 'PRICE_NOT_CONFIRMED', reason: string): Promise<PriceDeclineResult> {
    const segments = await this.ds.getRepository(OrderVendorSegment).find({ where: { orderId }, relations: { items: true } });
    const scope = priceDeclineScope(segments);
    // PD-051: the new total of an address correction was declined (or not accepted in time): the whole order is cancelled.
    const correction = (await this.ds.getRepository(Order).findOne({ where: { id: orderId } }))?.addressCorrectionAwaiting === true;
    if (!scope.partial || correction) {
      await this.orders.cancel(orderId, actor, code, reason);
      return { orderId, scope: 'ORDER', cancelledSegmentIds: [], removedItemIds: [] };
    }
    // `CODE: details` (as a whole-order cancellation): the apps show their own sentence for the code, never these English details.
    const partReason = `${code}: ${code === 'PRICE_DECLINED' ? 'price declined' : 'price not accepted in time'} — ${reason}`;
    const afterOrderCancelled: Array<() => Promise<void>> = [];
    const removedItemIds: string[] = [];
    await this.ds.transaction(async (m) => {
      // Every part concerned first, then the order: the lock order of a store rejecting its part, so the two never wait on each other.
      const touched = [...scope.cancelSegmentIds, ...scope.removeItems.map((r) => r.segmentId)].sort();
      for (const id of touched) await m.findOne(OrderVendorSegment, { where: { id }, lock: { mode: 'pessimistic_write' } });
      const locked = await m.findOne(Order, { where: { id: orderId }, lock: { mode: 'pessimistic_write' } });
      // The customer may have accepted in the meantime — then nothing changes.
      if (!locked || locked.priceConfirmedAt) {
        throw new ConflictException({ message: 'The price was already accepted.', details: { code: 'PRICE_ALREADY_ACCEPTED' } });
      }
      // A second decline at the same moment (a double tap, the customer and Operations, the expiry sweep) finds the first one done: the
      // order no longer waits for a price. Nothing is taken off twice.
      if (!locked.requiresPriceConfirmation) {
        throw new ConflictException({ message: 'This price was already declined.', details: { code: 'NO_PRICE_TO_CONFIRM' } });
      }
      for (const { segmentId, itemIds } of scope.removeItems) {
        const order = await m.findOneOrFail(Order, { where: { id: orderId } });
        const segment = await m.findOneOrFail(OrderVendorSegment, { where: { id: segmentId } });
        const items = (await m.find(OrderItem, { where: { id: In(itemIds), orderVendorSegmentId: segmentId } })).filter((i) => !i.removedAt);
        if (items.length === 0) continue;
        const outcome = await this.removal.removeItems(m, { order, segment, items, exceptionId: null, actorUserId: actor.id, cause: 'PRICE_DECLINED' });
        if (!outcome.ok) {
          // A case the approved money rules do not settle (e.g. a second transfer refund on this part): nothing is changed, a person decides.
          throw new ConflictException({ message: `The custom items could not be removed automatically: ${outcome.message} Operations will handle this order.`, details: { code: 'PRICE_DECLINE_NEEDS_REVIEW', reason: outcome.code } });
        }
        removedItemIds.push(...items.map((i) => i.id));
        await this.alerts.alert(m, {
          eventKey: `price-decline:${orderId}:items-removed:${segmentId}`, category: 'VENDOR_ITEMS_REMOVED', recipients: await this.alerts.vendorRecipients(m, segment.vendorBranchId),
          orderId, orderNumber: order.orderNumber, vendorBranchId: segment.vendorBranchId ?? null, requiredAction: 'PREPARE_WITHOUT_ITEMS', note: null,
        });
      }
      for (const segmentId of scope.cancelSegmentIds) {
        const r = await this.segments.transitionInTransaction(m, {
          segmentId,
          to: OrderVendorSegmentStatus.CANCELLED,
          actorUserId: actor.id,
          actorRole: actor.role,
          system: actor.id === null,
          reason: partReason,
        });
        if (r.afterOrderCancelled) afterOrderCancelled.push(r.afterOrderCancelled);
      }
      // Owner 2026-12-13: when the time ran out, the customer did not see it happen — they are told the custom items were removed.
      if (code === 'PRICE_NOT_CONFIRMED' && removedItemIds.length > 0) {
        const type = CustomerNotificationType.ORDER_CUSTOM_ITEMS_REMOVED;
        if (await recordOrderNotification(m, { id: locked.id, customerId: locked.customerId, orderNumber: locked.orderNumber }, type)) {
          const text = CUSTOMER_NOTIFICATION_FALLBACK_TEXT[type];
          await this.outbox.enqueue(m, {
            eventKey: `customer:custom-items-removed:${locked.id}`, recipientUserId: locked.customerId, recipientKind: 'CUSTOMER', channel: 'PUSH', category: type, severity: 'INFO',
            title: text.title, body: text.body, data: { type, orderId: locked.id },
          });
        }
      }
      // What remains is menu items only, whose prices were known at checkout: no acceptance is waited for any more.
      await m.update(Order, { id: orderId }, { requiresPriceConfirmation: false, priceConfirmationDueAt: null, addressCorrectionAwaiting: false });
    });
    for (const run of afterOrderCancelled) await run();
    // The order continues without waiting any more: a store part can be accepted / made ready, a driver found.
    await this.segments.afterPartCancelled(orderId).catch((e) => this.logger.warn(`advance after partial decline failed for ${orderId}: ${(e as Error).message}`));
    return { orderId, scope: 'PART', cancelledSegmentIds: scope.cancelSegmentIds, removedItemIds };
  }

  private assertOpen(order: Order): void {
    if (!order.requiresPriceConfirmation) {
      throw new ConflictException({ message: 'This order has no price to accept.', details: { code: 'NO_PRICE_TO_CONFIRM' } });
    }
    if (!order.priceConfirmationDueAt) {
      throw new ConflictException({ message: 'Hatly is still pricing your order.', details: { code: 'PRICE_NOT_READY' } });
    }
    if (!ADMIN_CANCELLABLE_STATUSES.includes(order.status)) {
      throw new ConflictException({ message: `This order is ${order.status}.`, details: { code: 'STATE_CONFLICT', status: order.status } });
    }
  }

  /** Cancels the orders whose price was not accepted in time. Small batches; an advisory lock keeps two instances apart. */
  async cancelExpired(): Promise<{ cancelled: string[]; skipped: number }> {
    const result = { cancelled: [] as string[], skipped: 0 };
    const runner = this.ds.createQueryRunner();
    await runner.connect();
    try {
      const [{ locked }] = await runner.query(`SELECT pg_try_advisory_lock($1) AS locked`, [PriceConfirmationService.LOCK_KEY]);
      if (!locked) return result;
      try {
        const due: Array<{ id: string }> = await runner.query(
          `SELECT id FROM orders
            WHERE requires_price_confirmation = true AND price_confirmed_at IS NULL AND price_confirmation_due_at IS NOT NULL
              AND price_confirmation_due_at < now() AND status::text = ANY($1)
            ORDER BY price_confirmation_due_at ASC LIMIT 25`,
          [ADMIN_CANCELLABLE_STATUSES],
        );
        for (const { id } of due) {
          try {
            await this.cancelForPrice(id, { id: null, role: Role.ADMIN }, 'PRICE_NOT_CONFIRMED', 'the customer did not accept the price in time');
            result.cancelled.push(id);
          } catch (e) {
            result.skipped++;
            this.logger.warn(`Price confirmation expiry skipped order ${id}: ${(e as Error).message}`);
          }
        }
      } finally {
        await runner.query(`SELECT pg_advisory_unlock($1)`, [PriceConfirmationService.LOCK_KEY]);
      }
    } finally {
      await runner.release();
    }
    return result;
  }
}
