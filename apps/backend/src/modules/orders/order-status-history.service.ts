import { Injectable } from '@nestjs/common';
import { EntityManager, Repository } from 'typeorm';
import { OrderStatusEvent } from './entities/order-status-event.entity';

export interface OrderTimelineEntry {
  status: string;
  at: Date;
  actorRole: string | null;
  /** Admin view only (PD-028 A): who did it. Never filled for the customer view. */
  actorUserId?: string | null;
  /** Admin view only: the staff name the viewer may see, or null (shown as "Hatly"). */
  actorName?: string | null;
}

/** The order's status history, oldest first — the ONE definition of a timeline, shared by the customer and admin views. */
export async function loadOrderTimeline(
  repository: Pick<Repository<OrderStatusEvent>, 'find'> & { manager?: { query?: (sql: string, params?: unknown[]) => Promise<any[]> } },
  orderId: string,
  options: { withActors?: boolean } = {},
): Promise<OrderTimelineEntry[]> {
  const withActors = options.withActors === true;
  const events = await repository.find({ where: { orderId }, order: { createdAt: 'ASC' } });
  let timeline: OrderTimelineEntry[] = events.map((e) => ({
    status: e.toStatus,
    at: e.createdAt,
    actorRole: e.actorRole ?? null,
    ...(withActors ? { actorUserId: e.actorUserId ?? null } : {}),
  }));
  const query = repository.manager?.query?.bind(repository.manager);
  if (!query) return timeline;
  // UAT 2026-11-28: the order's own milestones besides status changes, in the same list (customer and admin).
  const [facts] = await query(
    `SELECT o.price_confirmed_at, o.price_confirmed_by_user_id,
            (SELECT max(r.created_at) FROM ad_hoc_purchase_records r JOIN order_items i ON i.id = r.order_item_id
               JOIN order_vendor_segments g ON g.id = i.order_vendor_segment_id
              WHERE g.order_id = o.id AND r.recorded_by_role IN ('ADMIN', 'VENDOR')) AS priced_at,
            (SELECT r.recorded_by_user_id FROM ad_hoc_purchase_records r JOIN order_items i ON i.id = r.order_item_id
               JOIN order_vendor_segments g ON g.id = i.order_vendor_segment_id
              WHERE g.order_id = o.id AND r.recorded_by_role IN ('ADMIN', 'VENDOR') ORDER BY r.created_at DESC LIMIT 1) AS priced_by,
            (SELECT count(*) FROM order_vendor_segments g WHERE g.order_id = o.id AND g.group_type <> 'AD_HOC_SERVICE')::int AS store_parts,
            o.requires_price_confirmation, o.price_acknowledgement_only, o.price_acknowledged_at
       FROM orders o WHERE o.id = $1`,
    [orderId],
  ).catch(() => [undefined]);
  if (!facts) return timeline;
  // A Hatly / Wasally order has no store: the store steps happen by themselves and mean nothing to anyone — hidden.
  if (facts.store_parts === 0) timeline = timeline.filter((e) => !['CONFIRMED', 'PREPARING', 'READY_FOR_PICKUP'].includes(e.status));
  const extra: OrderTimelineEntry[] = [];
  if ((facts.requires_price_confirmation || facts.price_acknowledgement_only) && facts.priced_at) extra.push({ status: 'PRICE_SET', at: new Date(facts.priced_at), actorRole: 'ADMIN', ...(withActors ? { actorUserId: facts.priced_by ?? null } : {}) });
  // PD-038: Operations may accept for the customer — shown as an Operations step (with who, on the admin timeline).
  if (facts.price_confirmed_at) extra.push({ status: 'PRICE_ACCEPTED', at: new Date(facts.price_confirmed_at), actorRole: facts.price_confirmed_by_user_id ? 'ADMIN' : 'CUSTOMER', ...(withActors && facts.price_confirmed_by_user_id ? { actorUserId: facts.price_confirmed_by_user_id } : {}) });
  // PD-037: the customer's optional acknowledgement of a price that did not need accepting.
  if (facts.price_acknowledged_at) extra.push({ status: 'PRICE_ACKNOWLEDGED', at: new Date(facts.price_acknowledged_at), actorRole: 'CUSTOMER' });
  const refunds = await query(
    `SELECT p.sent_at, p.customer_notified_at, p.sent_by_user_id, p.customer_notified_by_user_id FROM refund_payouts p JOIN financial_events e ON e.id = p.financial_event_id WHERE e.order_id = $1`,
    [orderId],
  ).catch(() => []);
  for (const r of refunds) {
    if (r.sent_at) extra.push({ status: 'REFUND_SENT', at: new Date(r.sent_at), actorRole: 'ADMIN', ...(withActors ? { actorUserId: r.sent_by_user_id ?? null } : {}) });
    if (r.customer_notified_at) extra.push({ status: 'REFUND_PROOF_SENT', at: new Date(r.customer_notified_at), actorRole: 'ADMIN', ...(withActors ? { actorUserId: r.customer_notified_by_user_id ?? null } : {}) });
  }
  return [...timeline, ...extra].sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
}

/**
 * Appends one `order_status_events` row per status change, on the caller's transaction, so the customer timeline can never
 * disagree with the order status it describes.
 */
@Injectable()
export class OrderStatusHistoryService {
  async record(
    manager: EntityManager,
    params: { orderId: string; from: string | null; to: string; actorRole?: string | null; actorUserId?: string | null },
  ): Promise<void> {
    await manager.getRepository(OrderStatusEvent).insert({
      orderId: params.orderId,
      fromStatus: params.from,
      toStatus: params.to,
      actorRole: params.actorRole ?? null,
      actorUserId: params.actorUserId ?? null,
    });
  }
}
