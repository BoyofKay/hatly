import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { CustomerNotification } from './entities/customer-notification.entity';
import { CUSTOMER_NOTIFICATION_FALLBACK_TEXT, CustomerNotificationType } from './customer-notification-events';
import { NOTIFICATIONS_DEFAULT_LIMIT, NOTIFICATIONS_MAX_LIMIT, NOTIFICATIONS_MAX_PAGE } from './dto/list-notifications-query.dto';

export interface CustomerNotificationView {
  id: string;
  /** ORDER: about one of the customer's orders. MESSAGE: a Hatly broadcast message (only listed with `include=messages`). */
  kind: 'ORDER' | 'MESSAGE';
  type: string;
  orderId: string | null;
  orderNumber: string | null;
  /** English fallback text; the app localizes from `type`. A MESSAGE carries its own text in both languages. */
  title: string;
  body: string;
  titleAr?: string;
  bodyAr?: string;
  deepLink?: string | null;
  isRead: boolean;
  readAt: Date | null;
  createdAt: Date;
}

/**
 * The customer's own notifications. EVERY query is scoped by the authenticated caller's id — a client-supplied customer id is
 * never accepted — and a notification that belongs to someone else is indistinguishable from one that does not exist (404),
 * so ids cannot be probed.
 */
@Injectable()
export class CustomerNotificationsService {
  constructor(@InjectRepository(CustomerNotification) private readonly repo: Repository<CustomerNotification>) {}

  async list(customerId: string, params: { page?: number; limit?: number }, includeMessages = false) {
    const limit = Math.min(Math.max(params.limit ?? NOTIFICATIONS_DEFAULT_LIMIT, 1), NOTIFICATIONS_MAX_LIMIT);
    const page = Math.min(Math.max(params.page ?? 1, 1), NOTIFICATIONS_MAX_PAGE);
    if (!includeMessages) {
      const [rows, total] = await this.repo.findAndCount({
        where: { customerId },
        order: { createdAt: 'DESC', id: 'DESC' },
        skip: (page - 1) * limit,
        take: limit,
      });
      return { data: rows.map((r) => this.view(r)), page, limit, total, unreadCount: await this.unreadCount(customerId) };
    }
    // Order notifications and broadcast messages in one feed, newest first (both tables are indexed by customer + created_at).
    const feed = `SELECT 'ORDER' AS kind, id, created_at FROM customer_notifications WHERE customer_id = $1
                  UNION ALL SELECT 'MESSAGE', id, created_at FROM customer_inbox_messages WHERE customer_user_id = $1`;
    const [{ total }] = await this.repo.query(`SELECT count(*)::int AS total FROM (${feed}) f`, [customerId]);
    const ids: Array<{ kind: 'ORDER' | 'MESSAGE'; id: string }> = await this.repo.query(
      `SELECT kind, id FROM (${feed}) f ORDER BY created_at DESC, id DESC LIMIT $2 OFFSET $3`, [customerId, limit, (page - 1) * limit],
    );
    const orderIds = ids.filter((x) => x.kind === 'ORDER').map((x) => x.id);
    const messageIds = ids.filter((x) => x.kind === 'MESSAGE').map((x) => x.id);
    const orders = orderIds.length ? await this.repo.findBy({ id: In(orderIds), customerId }) : [];
    const messages: any[] = messageIds.length
      ? await this.repo.query(`SELECT * FROM customer_inbox_messages WHERE id = ANY($1) AND customer_user_id = $2`, [messageIds, customerId])
      : [];
    const byId = new Map<string, CustomerNotificationView>([
      ...orders.map((r) => [r.id, this.view(r)] as const),
      ...messages.map((m) => [m.id, this.messageView(m)] as const),
    ]);
    const data = ids.map((x) => byId.get(x.id)).filter((v): v is CustomerNotificationView => !!v);
    return { data, page, limit, total, unreadCount: await this.unreadCount(customerId, true) };
  }

  async unreadCount(customerId: string, includeMessages = false): Promise<number> {
    const orders = await this.repo.count({ where: { customerId, isRead: false } });
    if (!includeMessages) return orders;
    const [{ n }] = await this.repo.query(`SELECT count(*)::int AS n FROM customer_inbox_messages WHERE customer_user_id = $1 AND read_at IS NULL`, [customerId]);
    return orders + n;
  }

  /** Idempotent: marking an already-read notification read again changes nothing (readAt keeps its first value). */
  async markRead(customerId: string, id: string): Promise<CustomerNotificationView> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new NotFoundException({ message: 'Notification not found.', details: { code: 'NOTIFICATION_NOT_FOUND' } });
    await this.repo
      .createQueryBuilder()
      .update(CustomerNotification)
      .set({ isRead: true, readAt: () => 'now()' })
      .where('id = :id AND customer_id = :customerId AND is_read = false', { id, customerId })
      .execute();
    const row = await this.repo.findOne({ where: { id, customerId } });
    if (!row) {
      // a broadcast message (the same ids space: UUIDs never collide) — still only the caller's own
      const res = await this.repo.query(
        `UPDATE customer_inbox_messages SET read_at = coalesce(read_at, now()) WHERE id = $1 AND customer_user_id = $2 RETURNING *`, [id, customerId],
      );
      // an UPDATE … RETURNING answers [rows, count] through this driver
      const [m] = Array.isArray(res[0]) ? res[0] : res;
      if (m) return this.messageView(m);
    }
    if (!row) throw new NotFoundException({ message: 'Notification not found.', details: { code: 'NOTIFICATION_NOT_FOUND' } });
    return this.view(row);
  }

  async markAllRead(customerId: string, includeMessages = false): Promise<{ updated: number }> {
    const result = await this.repo
      .createQueryBuilder()
      .update(CustomerNotification)
      .set({ isRead: true, readAt: () => 'now()' })
      .where('customer_id = :customerId AND is_read = false', { customerId })
      .execute();
    let messages = 0;
    if (includeMessages) {
      const rows = await this.repo.query(`UPDATE customer_inbox_messages SET read_at = now() WHERE customer_user_id = $1 AND read_at IS NULL RETURNING id`, [customerId]);
      messages = Array.isArray(rows[0]) ? rows[0].length : rows.length;
    }
    return { updated: (result.affected ?? 0) + messages };
  }

  private view(row: CustomerNotification): CustomerNotificationView {
    const text = CUSTOMER_NOTIFICATION_FALLBACK_TEXT[row.type as CustomerNotificationType] ?? { title: 'Order update', body: 'There is an update on your order.' };
    return {
      id: row.id,
      kind: 'ORDER',
      type: row.type,
      orderId: row.orderId,
      orderNumber: row.orderNumber,
      title: text.title,
      body: text.body,
      isRead: row.isRead,
      readAt: row.readAt,
      createdAt: row.createdAt,
    };
  }

  private messageView(m: any): CustomerNotificationView {
    return {
      id: m.id,
      kind: 'MESSAGE',
      type: 'BROADCAST',
      orderId: null,
      orderNumber: null,
      title: m.title_en,
      body: m.body_en,
      titleAr: m.title_ar,
      bodyAr: m.body_ar,
      deepLink: m.deep_link ?? null,
      isRead: Boolean(m.read_at),
      readAt: m.read_at ?? null,
      createdAt: m.created_at,
    };
  }
}
