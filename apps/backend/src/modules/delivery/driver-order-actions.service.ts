import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AdHocPurchaseRecordService } from '../orders/ad-hoc-purchase-record.service';
import { OrderStateMachineService } from '../orders/order-state-machine.service';
import { OrderStatus } from '../orders/order-status.enum';
import { Order } from '../orders/entities/order.entity';
import { Role } from '../../common/enums/role.enum';
import { DriverAuthorizationService } from './driver-authorization.service';
import { DriverFailedDeliveryReason } from './driver-failed-delivery-reason.enum';
import { ProofOfDeliveryService } from './proof-of-delivery.service';
import { AutomaticDispatchService } from './automatic-dispatch.service';
import { WasalyPickupPhotoService } from './wasaly-pickup-photo.service';

/**
 * A thin wrapper — NOT a new state machine. The existing
 * OrderStateMachineService already has the correct, unmodified
 * transition table for driver actions (ASSIGNED_TO_DRIVER->PICKED_UP
 * ->ON_THE_WAY->DELIVERED, plus the reject/reassignment path); the
 * only thing missing was the ownership check, added here rather than
 * inside that service, per the approved instruction to keep the
 * existing transition table intact.
 */
@Injectable()
export class DriverOrderActionsService {
  constructor(
    private readonly driverAuthorizationService: DriverAuthorizationService,
    private readonly orderStateMachine: OrderStateMachineService,
    private readonly proofOfDeliveryService: ProofOfDeliveryService,
    private readonly automaticDispatchService: AutomaticDispatchService,
    @Optional() private readonly dataSource?: DataSource,
    @Optional() private readonly adHocPurchaseRecordService?: AdHocPurchaseRecordService,
    @Optional() private readonly wasalyPickupPhotos?: WasalyPickupPhotoService,
  ) {}

  async updateStatus(params: {
    userId: string;
    deliveryId: string;
    to: OrderStatus;
    cancellationReason?: string;
    failureReason?: string;
    proofPhotoUrl?: string;
    recipientName?: string;
  }): Promise<Order> {
    // Driver Core + Dispatch Foundation milestone: a DRIVER-supplied failure reason must come from the
    // controlled list — still optional (omitting it entirely is unchanged, existing behavior), but a value
    // that IS supplied and isn't one of the known reasons is rejected outright, same "fail closed on an
    // unrecognized value" discipline used everywhere else in this codebase. Only constrains THIS actor
    // (Role.DRIVER) — the ADMIN path through the exact same transition keeps its existing free-text reason.
    if (
      params.to === OrderStatus.FAILED_DELIVERY &&
      params.failureReason !== undefined &&
      !Object.values(DriverFailedDeliveryReason).includes(params.failureReason as DriverFailedDeliveryReason)
    ) {
      throw new BadRequestException({
        message: 'failureReason must be one of the recognized delivery-failure reasons.',
        details: { code: 'INVALID_FAILURE_REASON', allowed: Object.values(DriverFailedDeliveryReason) },
      });
    }

    const driver = await this.driverAuthorizationService.getDriverForUser(params.userId);
    const delivery = await this.driverAuthorizationService.assertOwnsDelivery(driver.id, params.deliveryId);

    // Retries are safe: a phone that lost the connection mid-request repeats it. If the order is ALREADY in the requested status and this
    // driver still owns the delivery, the change was applied the first time — answer with the order as it is. Nothing runs twice (no second
    // proof-of-delivery record, no second side effect), and the app does not have to guess whether its first attempt got through.
    if (this.dataSource) {
      const current = await this.dataSource.getRepository(Order).findOne({ where: { id: delivery.orderId } });
      if (current && current.status === params.to) return current;
    }

    // M4 — Proof of Delivery. Required and validated BEFORE the transition below ever
    // runs: a driver can never reach DELIVERED without first passing this check, since
    // `transition()` is simply never called otherwise (see ProofOfDeliveryService's own
    // top comment for why this ordering is what makes POD non-bypassable). Only gates
    // the DRIVER-invoked ON_THE_WAY->DELIVERED transition — no other transition, and no
    // other actor, is affected (ADMIN has no DELIVERED transition in the state machine).
    if (params.to === OrderStatus.DELIVERED) {
      await this.proofOfDeliveryService.recordForDelivery({
        driverUserId: params.userId,
        driverId: driver.id,
        deliveryId: delivery.id,
        orderId: delivery.orderId,
        photoUrl: params.proofPhotoUrl,
        recipientName: params.recipientName,
      });
    }

    // F-17: every Wasaly part still to be picked up needs at least one pickup photo first.
    if (params.to === OrderStatus.PICKED_UP && this.wasalyPickupPhotos && this.dataSource) {
      await this.wasalyPickupPhotos.assertPhotosTaken(this.dataSource, delivery.orderId);
    }

    const order = await this.orderStateMachine.transition({
      orderId: delivery.orderId,
      to: params.to,
      actorRole: Role.DRIVER,
      actingDriverId: driver.id, // ownership re-checked under the order lock — an admin may have reassigned meanwhile
      cancellationReason: params.cancellationReason,
      failureReason: params.failureReason,
    });
    // VN-09: the driver paid the shop for a Hatly request priced by Operations — "Hatly owes the driver" is recorded at pickup.
    if (params.to === OrderStatus.PICKED_UP && this.adHocPurchaseRecordService) {
      await this.adHocPurchaseRecordService.recordServiceReimbursementsAtPickup(delivery.orderId, driver.id);
    }
    return order;
  }

  /**
   * Owner 2026-12-07: on an order from several stores the driver marks each store "picked up" as he leaves it. The order becomes
   * PICKED_UP (and the driver may then mark "on the way") only when the last store is marked — through the usual transition, so every
   * existing pickup rule (payment gate, weights, Hatly owes the driver, timestamps) still runs once. Repeats are harmless.
   */
  async pickUpStore(params: { userId: string; deliveryId: string; segmentId: string }): Promise<{ orderStatus: string; storesLeft: number }> {
    if (!this.dataSource) throw new BadRequestException({ message: 'Not available.', details: { code: 'NOT_AVAILABLE' } });
    const driver = await this.driverAuthorizationService.getDriverForUser(params.userId);
    const delivery = await this.driverAuthorizationService.assertOwnsDelivery(driver.id, params.deliveryId);
    const left = await this.dataSource.transaction(async (m) => {
      const [order] = await m.query(`SELECT id, status FROM orders WHERE id = $1 FOR UPDATE`, [delivery.orderId]);
      if (!order) throw new BadRequestException({ message: 'Order not found.', details: { code: 'ORDER_NOT_FOUND' } });
      const [seg] = await m.query(
        `SELECT id, status, picked_up_at FROM order_vendor_segments WHERE id = $1 AND order_id = $2 AND deleted_at IS NULL`,
        [params.segmentId, delivery.orderId],
      );
      if (!seg) throw new BadRequestException({ message: 'This store is not part of the order.', details: { code: 'SEGMENT_NOT_IN_ORDER' } });
      if (seg.status === 'CANCELLED') throw new BadRequestException({ message: 'This store part was cancelled.', details: { code: 'SEGMENT_CANCELLED' } });
      if (!seg.picked_up_at) {
        // Early dispatch: the order is "assigned" only once EVERY store is ready, but a store that is already ready can hand over its part
        // while another store is still preparing — so the driver is not kept waiting at the first store. The last store is always picked up
        // on an assigned order (that is the step that turns the whole order PICKED_UP, with its usual checks).
        const earlyStatuses: string[] = [OrderStatus.PENDING, OrderStatus.CONFIRMED, OrderStatus.PREPARING, OrderStatus.READY_FOR_PICKUP];
        let allowed = order.status === OrderStatus.ASSIGNED_TO_DRIVER;
        if (!allowed && earlyStatuses.includes(order.status) && seg.status === 'READY_FOR_PICKUP') {
          const [o] = await m.query(
            `SELECT count(*)::int AS n FROM order_vendor_segments WHERE order_id = $1 AND id <> $2 AND deleted_at IS NULL AND status <> 'CANCELLED' AND picked_up_at IS NULL`,
            [delivery.orderId, seg.id],
          );
          allowed = Number(o?.n ?? 0) > 0;
        }
        if (!allowed) {
          throw new BadRequestException({ message: 'This store can be picked up once it is ready (the last store once the whole order is assigned to you), and not after the order is on the way.', details: { code: 'INVALID_STATUS_FOR_PICKUP', status: order.status } });
        }
        // F-17: a Wasaly part needs at least one pickup photo first.
        if (this.wasalyPickupPhotos) await this.wasalyPickupPhotos.assertPhotosTaken(m, delivery.orderId, seg.id);
        const [w] = await m.query(
          `SELECT count(*)::int AS n FROM order_items WHERE order_vendor_segment_id = $1 AND removed_at IS NULL AND pricing_unit_snapshot = 'WEIGHT' AND actual_weight_grams IS NULL`,
          [seg.id],
        );
        if (Number(w?.n ?? 0) > 0) {
          throw new BadRequestException({ message: 'Record the actual weight of the weighed items of this store first.', details: { code: 'WEIGHT_NOT_RECORDED' } });
        }
        await m.query(`UPDATE order_vendor_segments SET picked_up_at = now() WHERE id = $1`, [seg.id]);
      }
      const [r] = await m.query(
        `SELECT count(*)::int AS n FROM order_vendor_segments WHERE order_id = $1 AND deleted_at IS NULL AND status <> 'CANCELLED' AND picked_up_at IS NULL`,
        [delivery.orderId],
      );
      return { left: Number(r?.n ?? 0), status: order.status as string };
    });
    if (left.left === 0 && left.status === OrderStatus.ASSIGNED_TO_DRIVER) {
      const order = await this.updateStatus({ userId: params.userId, deliveryId: params.deliveryId, to: OrderStatus.PICKED_UP });
      return { orderStatus: order.status, storesLeft: 0 };
    }
    return { orderStatus: left.status, storesLeft: left.left };
  }
}
