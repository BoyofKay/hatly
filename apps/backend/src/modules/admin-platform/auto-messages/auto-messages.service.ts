import { BadRequestException, Injectable, Logger, NotFoundException, OnApplicationBootstrap, OnModuleDestroy, Optional } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { REPORTING_TIMEZONE } from '../common/platform-sql';
import { NotificationOutboxService } from '../../notifications/outbox/notification-outbox.service';
import { DEEP_LINKS } from '../marketing/marketing.service';
import { UploadsService } from '../../uploads/uploads.service';

/**
 * PD-059 (owner 2026-12-24): automatic customer messages.
 *
 * Every few minutes the worker finds customers who are due a message and sends each one an inbox message (the app opens it with its
 * button) plus a push in the customer's language. Rules, in the owner's priority order:
 *   CART_1 (cart untouched 30 min) > VOUCHER_ENDING (an unused voucher ends within a day) > CART_2 (cart untouched 3 h)
 *   > FAVOURITE_OFFER (a favourite store starts an offer) > NEVER_ORDERED (signed up a day ago, no order) > IDLE (no order for 14 days).
 * RATING is not a push: the app asks for a rating in a popup the next time it opens (GET /customer/rating-prompt).
 *
 * Limits (owner): the daily limit counts promotional messages only (favourite offer, never ordered, idle and admin broadcasts); cart
 * reminders and the voucher-ending message never count. A cart reminder and a promotional message never go out on the same day. Nothing
 * automatic is sent in quiet hours (Cairo); due messages wait, and a cart reminder that is too late by then is dropped. A customer who
 * turned "Offers & reminders" off gets none. Each customer gets a message at most once per rule and subject (unique index).
 */
// The owner's priority order (2026-12-24): the rating popup first, as in the admin list.
export const AUTO_RULE_KEYS = ['RATING', 'CART_1', 'VOUCHER_ENDING', 'CART_2', 'FAVOURITE_OFFER', 'NEVER_ORDERED', 'IDLE'] as const;
export type AutoRuleKey = (typeof AUTO_RULE_KEYS)[number];
const PUSH_RULES: AutoRuleKey[] = ['CART_1', 'VOUCHER_ENDING', 'CART_2', 'FAVOURITE_OFFER', 'NEVER_ORDERED', 'IDLE'];
const PROMO_RULES = `('FAVOURITE_OFFER','NEVER_ORDERED','IDLE')`;
const CART_RULES = `('CART_1','CART_2')`;
const BATCH = 300;
const LOCK_KEY = 59059; // pg advisory lock: one worker at a time across instances
const TZ = REPORTING_TIMEZONE;
const TODAY = `(date_trunc('day', now() AT TIME ZONE '${TZ}') AT TIME ZONE '${TZ}')`;
const ANDROID_CHANNEL = 'offers_reminders';

interface Candidate {
  customer_id: string;
  subject: string;
  lang: string | null;
  store_en?: string | null;
  store_ar?: string | null;
  link?: string | null;
}

const bad = (message: string, code = 'VALIDATION_FAILED') => new BadRequestException({ message, details: { code } });

/** A customer who may receive automatic messages: real, active, opted in, with a phone registered for pushes. */
const ELIGIBLE = `u.role = 'CUSTOMER' AND NOT u.is_system_account AND u.is_active AND u.deleted_at IS NULL AND NOT u.marketing_push_opt_out
  AND EXISTS (SELECT 1 FROM device_tokens d WHERE d.user_id = u.id AND d.is_active AND d.deleted_at IS NULL)`;
/** Promotional messages this customer already received today (automatic ones and admin broadcasts). */
const PROMO_TODAY = `((SELECT count(*) FROM auto_message_sends s WHERE s.customer_user_id = u.id AND s.status = 'SENT' AND s.rule_key IN ${PROMO_RULES} AND s.created_at >= ${TODAY})
  + (SELECT count(*) FROM customer_inbox_messages m WHERE m.customer_user_id = u.id AND m.broadcast_id IS NOT NULL AND m.created_at >= ${TODAY}))`;
const CART_TODAY = `EXISTS (SELECT 1 FROM auto_message_sends s WHERE s.customer_user_id = u.id AND s.status = 'SENT' AND s.rule_key IN ${CART_RULES} AND s.created_at >= ${TODAY})`;
const NOT_SENT = (rule: string) => `NOT EXISTS (SELECT 1 FROM auto_message_sends x WHERE x.rule_key = '${rule}' AND x.customer_user_id = u.id AND x.subject_key = cand.subject)`;

@Injectable()
export class AutoMessagesService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(AutoMessagesService.name);
  private timer?: NodeJS.Timeout;
  private busy = false;

  constructor(
    private readonly ds: DataSource,
    @Optional() private readonly outbox?: NotificationOutboxService,
    @Optional() private readonly uploads?: UploadsService,
  ) {}

  onApplicationBootstrap(): void {
    if (process.env.JOBS_WORKER_ENABLED === 'false' || process.env.FEATURE_AUTO_MESSAGES === 'false') return;
    this.timer = setInterval(() => void this.tick(), Number(process.env.AUTO_MESSAGES_INTERVAL_MS ?? 300000));
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  // ------------------------------------------------------------------ worker

  /** One pass. Returns how many messages went out per rule (for tests and the log). */
  async tick(): Promise<Record<string, number>> {
    const sent: Record<string, number> = {};
    if (this.busy) return sent;
    this.busy = true;
    const runner = this.ds.createQueryRunner();
    let locked = false;
    try {
      await runner.connect();
      [{ locked }] = await runner.query(`SELECT pg_try_advisory_lock(${LOCK_KEY}) AS locked`);
      if (!locked) return sent;
      const settings = await this.settings();
      if (settings.paused) return sent;
      const [{ h }] = await this.ds.query(`SELECT extract(hour FROM now() AT TIME ZONE '${TZ}')::int AS h`);
      if (inQuiet(h, settings.quiet_start_hour, settings.quiet_end_hour)) return sent;
      const rules = new Map<string, any>((await this.ds.query(`SELECT * FROM auto_message_rules`)).map((r: any) => [r.key, r]));
      for (const key of PUSH_RULES) {
        const rule = rules.get(key);
        if (!rule?.enabled) continue;
        const candidates = await this.candidates(key, rule, rules, settings.daily_promo_limit);
        let n = 0;
        for (const c of candidates) if (await this.deliver(rule, c, 'SENT')) n++;
        if (n > 0) sent[key] = n;
      }
      if (Object.keys(sent).length) this.logger.log(`automatic messages sent ${JSON.stringify(sent)}`);
    } catch (e) {
      this.logger.error(`automatic messages pass failed: ${(e as Error).message}`);
    } finally {
      if (locked) await runner.query(`SELECT pg_advisory_unlock(${LOCK_KEY})`).catch(() => undefined);
      await runner.release();
      this.busy = false;
    }
    return sent;
  }

  /** Customers due this rule now, one per customer, after the opt-out, same-day and daily-limit checks. */
  private async candidates(key: AutoRuleKey, rule: any, rules: Map<string, any>, limit: number): Promise<Candidate[]> {
    const delay = Number(rule.delay_minutes);
    const promoGate = `${PROMO_TODAY} < ${Number(limit)} AND NOT ${CART_TODAY}`;
    const cartGate = `${PROMO_TODAY} = 0`;
    const store = `coalesce(v.name, g.place, 'Hatly')`;
    const storeAr = `coalesce(v.name_ar, v.name, g.place, 'هاتلي')`;
    switch (key) {
      case 'CART_1':
      case 'CART_2': {
        // The cart's last change; a new change restarts the reminders (it is part of the subject).
        const until = key === 'CART_1' ? Math.max(delay + 1, Number(rules.get('CART_2')?.delay_minutes ?? 180)) : 24 * 60;
        return this.ds.query(
          `WITH cart AS (
             SELECT ca.id, ca.customer_id, greatest(ca.updated_at, max(ci.updated_at), max(g.updated_at)) AS last_at
               FROM carts ca
               JOIN cart_vendor_groups g ON g.cart_id = ca.id AND g.deleted_at IS NULL
               JOIN cart_items ci ON ci.cart_vendor_group_id = g.id AND ci.deleted_at IS NULL
              WHERE ca.status = 'ACTIVE' AND ca.deleted_at IS NULL
              GROUP BY ca.id),
           cand AS (
             SELECT c.customer_id, c.id || ':' || floor(extract(epoch FROM c.last_at))::bigint AS subject, c.id AS cart_id, c.last_at
               FROM cart c WHERE c.last_at <= now() - make_interval(mins => $1) AND c.last_at > now() - make_interval(mins => $2))
           SELECT DISTINCT ON (cand.customer_id) cand.customer_id, cand.subject, u.preferred_language AS lang,
                  ${store} AS store_en, ${storeAr} AS store_ar
             FROM cand
             JOIN users u ON u.id = cand.customer_id
             LEFT JOIN LATERAL (SELECT g.vendor_branch_id, g.ad_hoc_place_name AS place FROM cart_vendor_groups g
                                 WHERE g.cart_id = cand.cart_id AND g.deleted_at IS NULL ORDER BY g.created_at LIMIT 1) g ON true
             LEFT JOIN vendor_branches b ON b.id = g.vendor_branch_id
             LEFT JOIN vendors v ON v.id = b.vendor_id
            WHERE ${ELIGIBLE} AND ${NOT_SENT(key)} AND ${cartGate}
              AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.customer_id = u.id AND o.created_at >= cand.last_at)
            ORDER BY cand.customer_id LIMIT ${BATCH}`,
          [delay, until],
        );
      }
      case 'VOUCHER_ENDING':
        return this.ds.query(
          `WITH cand AS (
             SELECT c.assigned_customer_id AS customer_id, c.id::text AS subject,
                    CASE WHEN p.benefit = 'CREDIT' THEN c.expires_at ELSE least(c.expires_at, p.ends_at) END AS ends_at
               FROM promotion_codes c JOIN promotions p ON p.id = c.promotion_id
              WHERE c.assigned_customer_id IS NOT NULL AND c.redeemed_order_id IS NULL AND c.disabled_at IS NULL AND p.is_active)
           SELECT DISTINCT ON (cand.customer_id) cand.customer_id, cand.subject, u.preferred_language AS lang
             FROM cand JOIN users u ON u.id = cand.customer_id
            WHERE cand.ends_at > now() AND cand.ends_at <= now() + make_interval(mins => $1) AND ${ELIGIBLE} AND ${NOT_SENT(key)}
            ORDER BY cand.customer_id, cand.ends_at LIMIT ${BATCH}`,
          [delay],
        );
      case 'FAVOURITE_OFFER':
        // A favourite store started an offer (open to everyone, no code) within the rule's window.
        return this.ds.query(
          `WITH cand AS (
             SELECT f.customer_id, o.id::text AS subject, b.id AS branch_id, v.name AS store_en, coalesce(v.name_ar, v.name) AS store_ar,
                    greatest(o.start_at, o.created_at) AS began
               FROM offers o
               JOIN vendor_branches b ON b.id = o.vendor_branch_id AND b.is_active AND b.deleted_at IS NULL
               JOIN vendors v ON v.id = b.vendor_id AND v.is_active AND v.deleted_at IS NULL
               JOIN favorites f ON f.vendor_id = v.id AND f.deleted_at IS NULL
              WHERE o.is_active AND o.deleted_at IS NULL AND o.audience_id IS NULL AND o.coupon_code IS NULL
                AND o.start_at <= now() AND (o.end_at IS NULL OR o.end_at > now())
                AND greatest(o.start_at, o.created_at) > now() - make_interval(mins => $1))
           SELECT DISTINCT ON (cand.customer_id) cand.customer_id, cand.subject, u.preferred_language AS lang, cand.store_en, cand.store_ar,
                  'vendor/' || cand.branch_id AS link
             FROM cand JOIN users u ON u.id = cand.customer_id
            WHERE ${ELIGIBLE} AND ${NOT_SENT(key)} AND ${promoGate}
            ORDER BY cand.customer_id, cand.began DESC LIMIT ${BATCH}`,
          [delay],
        );
      case 'NEVER_ORDERED':
        return this.ds.query(
          `SELECT u.id AS customer_id, 'first' AS subject, u.preferred_language AS lang
             FROM users u CROSS JOIN LATERAL (SELECT 'first'::text AS subject) cand
            WHERE u.created_at <= now() - make_interval(mins => $1) AND u.created_at > now() - interval '30 days'
              AND ${ELIGIBLE} AND ${NOT_SENT(key)} AND ${promoGate}
              AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.customer_id = u.id)
            ORDER BY u.created_at LIMIT ${BATCH}`,
          [delay],
        );
      case 'IDLE':
        // Once per quiet spell: the subject is the customer's latest order, so a new order starts a new spell.
        return this.ds.query(
          `WITH cand AS (
             SELECT DISTINCT ON (o.customer_id) o.customer_id, o.id::text AS subject, o.created_at
               FROM orders o ORDER BY o.customer_id, o.created_at DESC)
           SELECT cand.customer_id, cand.subject, u.preferred_language AS lang
             FROM cand JOIN users u ON u.id = cand.customer_id
            WHERE cand.created_at <= now() - make_interval(mins => $1)
              AND EXISTS (SELECT 1 FROM orders d WHERE d.customer_id = u.id AND d.status = 'DELIVERED')
              AND ${ELIGIBLE} AND ${NOT_SENT(key)} AND ${promoGate}
            ORDER BY cand.created_at DESC LIMIT ${BATCH}`,
          [delay],
        );
      default:
        return [];
    }
  }

  /** Records the send, writes the inbox message and queues the push, all in one transaction. False when already sent. */
  private async deliver(rule: any, c: Candidate, status: 'SENT' | 'TEST'): Promise<boolean> {
    return this.ds.transaction(async (m: EntityManager) => {
      const subject = status === 'TEST' ? `test:${Date.now()}` : c.subject;
      const rows = await m.query(
        `INSERT INTO auto_message_sends (rule_key, customer_user_id, subject_key, status) VALUES ($1, $2, $3, $4)
         ON CONFLICT DO NOTHING RETURNING id`,
        [rule.key, c.customer_id, subject.slice(0, 80), status],
      );
      if (rows.length === 0) return false;
      const fill = (t: string, ar: boolean) => t.split('{store}').join((ar ? c.store_ar : c.store_en) ?? (ar ? 'هاتلي' : 'Hatly'));
      const text = { title_en: fill(rule.title_en, false), title_ar: fill(rule.title_ar, true), body_en: fill(rule.body_en, false), body_ar: fill(rule.body_ar, true) };
      const link = rule.deep_link ?? c.link ?? null;
      const [msg] = await m.query(
        `INSERT INTO customer_inbox_messages (customer_user_id, title_en, title_ar, body_en, body_ar, deep_link, pushed_at)
         VALUES ($1, $2, $3, $4, $5, $6, now()) RETURNING id`,
        [c.customer_id, text.title_en.slice(0, 60), text.title_ar.slice(0, 60), text.body_en.slice(0, 240), text.body_ar.slice(0, 240), link],
      );
      await m.query(`UPDATE auto_message_sends SET inbox_message_id = $2 WHERE id = $1`, [rows[0].id, msg.id]);
      if (this.outbox) {
        const en = c.lang === 'en';
        const image = notificationImageUrl(rule.image_url);
        await this.outbox.enqueue(m, {
          eventKey: `auto:${rows[0].id}`, recipientUserId: c.customer_id, recipientKind: 'CUSTOMER', channel: 'PUSH', category: 'AUTO_MESSAGE', severity: 'INFO',
          title: en ? text.title_en : text.title_ar, body: en ? text.body_en : text.body_ar,
          data: { type: 'BROADCAST', messageId: msg.id, channel: ANDROID_CHANNEL, ...(image ? { imageUrl: image } : {}) },
        });
      }
      return true;
    });
  }

  // ------------------------------------------------------------------ admin

  async settings(): Promise<any> {
    const [s] = await this.ds.query(`SELECT daily_promo_limit, quiet_start_hour, quiet_end_hour, paused, updated_at FROM auto_message_settings WHERE id = 1`);
    return s;
  }

  /** Settings, every rule, and its results over the last 30 days: sent, opened, and customers who ordered within 24 h of the message. */
  async overview() {
    const rules = await this.ds.query(
      `SELECT r.key, r.enabled, r.delay_minutes AS "delayMinutes", r.title_en AS "titleEn", r.title_ar AS "titleAr", r.body_en AS "bodyEn",
              r.body_ar AS "bodyAr", r.image_url AS "imageUrl", r.deep_link AS "deepLink", r.updated_at AS "updatedAt",
              coalesce(st.sent, 0)::int AS sent, coalesce(st.opened, 0)::int AS opened, coalesce(st.ordered, 0)::int AS ordered
         FROM auto_message_rules r
         LEFT JOIN LATERAL (
           SELECT count(*) FILTER (WHERE s.status IN ('SENT','SHOWN','DISMISSED')) AS sent,
                  count(*) FILTER (WHERE m.read_at IS NOT NULL OR s.status = 'SHOWN') AS opened,
                  count(*) FILTER (WHERE s.status <> 'TEST' AND EXISTS (SELECT 1 FROM orders o WHERE o.customer_id = s.customer_user_id
                                     AND o.created_at > s.created_at AND o.created_at <= s.created_at + interval '24 hours')) AS ordered
             FROM auto_message_sends s LEFT JOIN customer_inbox_messages m ON m.id = s.inbox_message_id
            WHERE s.rule_key = r.key AND s.created_at > now() - interval '30 days') st ON true`,
    );
    const order = new Map<string, number>(AUTO_RULE_KEYS.map((k, i) => [k, i]));
    rules.sort((a: any, b: any) => (order.get(a.key) ?? 99) - (order.get(b.key) ?? 99));
    const s = await this.settings();
    const [{ optedOut }] = await this.ds.query(`SELECT count(*)::int AS "optedOut" FROM users WHERE role = 'CUSTOMER' AND marketing_push_opt_out AND deleted_at IS NULL`);
    return {
      settings: { dailyPromoLimit: s.daily_promo_limit, quietStartHour: s.quiet_start_hour, quietEndHour: s.quiet_end_hour, paused: s.paused, updatedAt: s.updated_at },
      customersOptedOut: optedOut,
      rules,
    };
  }

  async updateSettings(input: { dailyPromoLimit?: number; quietStartHour?: number; quietEndHour?: number; paused?: boolean }, actorId: string) {
    const int = (v: unknown, lo: number, hi: number, name: string) => {
      if (!Number.isInteger(v) || (v as number) < lo || (v as number) > hi) throw bad(`${name} must be a whole number from ${lo} to ${hi}.`);
      return v as number;
    };
    const sets: string[] = [];
    const vals: unknown[] = [];
    const set = (col: string, v: unknown) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
    if (input.dailyPromoLimit !== undefined) set('daily_promo_limit', int(input.dailyPromoLimit, 0, 10, 'Daily limit'));
    if (input.quietStartHour !== undefined) set('quiet_start_hour', int(input.quietStartHour, 0, 23, 'Quiet hours start'));
    if (input.quietEndHour !== undefined) set('quiet_end_hour', int(input.quietEndHour, 0, 23, 'Quiet hours end'));
    if (input.paused !== undefined) {
      if (typeof input.paused !== 'boolean') throw bad('Pause must be true or false.');
      set('paused', input.paused);
    }
    if (sets.length === 0) throw bad('Nothing to change.');
    vals.push(actorId);
    await this.ds.query(`UPDATE auto_message_settings SET ${sets.join(', ')}, updated_by_user_id = $${vals.length}, updated_at = now() WHERE id = 1`, vals);
    return (await this.overview()).settings;
  }

  async updateRule(key: string, input: Record<string, unknown>, actorId: string) {
    if (!(AUTO_RULE_KEYS as readonly string[]).includes(key)) throw new NotFoundException({ message: 'Unknown automatic message.', details: { code: 'NOT_FOUND' } });
    const sets: string[] = [];
    const vals: unknown[] = [key];
    const set = (col: string, v: unknown) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
    const text = (name: string, col: string, max: number) => {
      const v = input[name];
      if (v === undefined) return;
      if (typeof v !== 'string' || !v.trim() || v.trim().length > max) throw bad(`${name} is required and at most ${max} characters.`);
      set(col, v.trim());
    };
    if (input.enabled !== undefined) {
      if (typeof input.enabled !== 'boolean') throw bad('enabled must be true or false.');
      set('enabled', input.enabled);
    }
    if (input.delayMinutes !== undefined) {
      const d = input.delayMinutes;
      if (!Number.isInteger(d) || (d as number) < 1 || (d as number) > 129600) throw bad('The timing must be between 1 minute and 90 days.');
      set('delay_minutes', d);
    }
    text('titleEn', 'title_en', 60);
    text('titleAr', 'title_ar', 60);
    text('bodyEn', 'body_en', 240);
    text('bodyAr', 'body_ar', 240);
    if (input.imageUrl !== undefined) {
      const v = input.imageUrl;
      if (v !== null && (typeof v !== 'string' || !/^https:\/\/\S{1,490}$/.test(v))) throw bad('The picture must be an https link.', 'BAD_IMAGE');
      set('image_url', v);
    }
    if (input.deepLink !== undefined) {
      const v = input.deepLink;
      if (v !== null && (typeof v !== 'string' || !DEEP_LINKS.test(v))) throw bad('Choose where the message leads from the list.', 'BAD_LINK');
      set('deep_link', v);
    }
    if (sets.length === 0) throw bad('Nothing to change.');
    vals.push(actorId);
    const rows = await this.ds.query(`UPDATE auto_message_rules SET ${sets.join(', ')}, updated_by_user_id = $${vals.length}, updated_at = now() WHERE key = $1 RETURNING key`, vals);
    if (rows.length === 0) throw new NotFoundException({ message: 'Unknown automatic message.', details: { code: 'NOT_FOUND' } });
    return (await this.overview()).rules.find((r: any) => r.key === key);
  }

  /** Stores the picture through the project's upload provider (which checks the real bytes), as a JPEG, and sets it on the rule. */
  async uploadImage(key: string, file: { buffer: Buffer; mimetype: string; size: number }, actorId: string) {
    if (!(PUSH_RULES as string[]).includes(key)) throw bad('Only push messages can have a picture.');
    // Owner 2026-12-24: JPEG, PNG or WebP may be uploaded; it is always stored as a JPEG (shown by every phone), at most 1 MB.
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) {
      throw bad('Use a JPEG, PNG or WebP picture.', 'UNSUPPORTED_IMAGE_TYPE');
    }
    if (file.size > 5 * 1024 * 1024) throw bad('The picture must be 5 MB or less.', 'IMAGE_TOO_LARGE');
    if (!this.uploads) throw bad('Uploads are not available.', 'UPLOADS_UNAVAILABLE');
    const upload = await this.uploads.upload(file.buffer.toString('base64'), 'auto-message.jpg', actorId, { format: 'jpeg' });
    await this.ds.query(`UPDATE auto_message_rules SET image_url = $2, updated_by_user_id = $3, updated_at = now() WHERE key = $1`, [key, upload.url, actorId]);
    return (await this.overview()).rules.find((r: any) => r.key === key);
  }

  /** Sends one rule's message now to the customer account with this phone, ignoring timing, limits and quiet hours (not counted). */
  async testSend(key: string, phone: string) {
    if (!(PUSH_RULES as string[]).includes(key)) throw bad('Only push messages can be test-sent.');
    const digits = String(phone ?? '').replace(/\D/g, '');
    if (digits.length < 9) throw bad('Enter the phone number of a customer account.');
    const [u] = await this.ds.query(
      `SELECT id, preferred_language AS lang FROM users WHERE role = 'CUSTOMER' AND deleted_at IS NULL AND regexp_replace(phone, '\\D', '', 'g') LIKE '%' || $1 ORDER BY created_at LIMIT 1`,
      [digits.slice(-10)],
    );
    if (!u) throw new NotFoundException({ message: 'No customer account has this phone number.', details: { code: 'CUSTOMER_NOT_FOUND' } });
    const [rule] = await this.ds.query(`SELECT * FROM auto_message_rules WHERE key = $1`, [key]);
    await this.deliver(rule, { customer_id: u.id, subject: 'test', lang: u.lang, store_en: 'Store name', store_ar: 'اسم المتجر' }, 'TEST');
    const [{ phones }] = await this.ds.query(`SELECT count(*)::int AS phones FROM device_tokens WHERE user_id = $1 AND is_active AND deleted_at IS NULL`, [u.id]);
    return { sent: true, phonesRegistered: phones };
  }

  // ------------------------------------------------------------------ customer

  async preferences(customerId: string) {
    const [u] = await this.ds.query(`SELECT marketing_push_opt_out FROM users WHERE id = $1`, [customerId]);
    return { offersAndReminders: !u?.marketing_push_opt_out };
  }

  async setPreferences(customerId: string, offersAndReminders: unknown) {
    if (typeof offersAndReminders !== 'boolean') throw bad('offersAndReminders must be true or false.');
    await this.ds.query(`UPDATE users SET marketing_push_opt_out = $2, updated_at = now() WHERE id = $1`, [customerId, !offersAndReminders]);
    return { offersAndReminders };
  }

  /**
   * The order to ask a rating for when the app opens (owner: a popup, no push): the customer's latest delivered order, delivered at least
   * the rule's minutes ago and within the last 3 days, with no store rating yet and never asked before. Null when there is none.
   */
  async ratingPrompt(customerId: string) {
    const [rule] = await this.ds.query(`SELECT enabled, delay_minutes, title_en, title_ar, body_en, body_ar FROM auto_message_rules WHERE key = 'RATING'`);
    if (!rule?.enabled) return null;
    const [o] = await this.ds.query(
      `SELECT o.id, o.order_number, e.created_at AS delivered_at
         FROM orders o
         JOIN LATERAL (SELECT max(created_at) AS created_at FROM order_status_events WHERE order_id = o.id AND to_status = 'DELIVERED') e ON true
        WHERE o.customer_id = $1 AND o.status = 'DELIVERED'
          AND e.created_at <= now() - make_interval(mins => $2) AND e.created_at > now() - interval '3 days'
          AND NOT EXISTS (SELECT 1 FROM vendor_ratings r JOIN order_vendor_segments sg ON sg.id = r.order_vendor_segment_id WHERE sg.order_id = o.id)
          AND NOT EXISTS (SELECT 1 FROM auto_message_sends s WHERE s.rule_key = 'RATING' AND s.customer_user_id = $1 AND s.subject_key = o.id::text)
        ORDER BY e.created_at DESC LIMIT 1`,
      [customerId, Number(rule.delay_minutes)],
    );
    if (!o) return null;
    return { orderId: o.id, orderNumber: o.order_number, titleEn: rule.title_en, titleAr: rule.title_ar, bodyEn: rule.body_en, bodyAr: rule.body_ar };
  }

  /** The app showed the rating popup for this order (or the customer closed it): never ask again for it. */
  async ratingPromptSeen(customerId: string, orderId: string, dismissed: boolean) {
    const [o] = await this.ds.query(`SELECT id FROM orders WHERE id = $1 AND customer_id = $2`, [orderId, customerId]);
    if (!o) throw new NotFoundException({ message: 'Order not found.', details: { code: 'NOT_FOUND' } });
    await this.ds.query(
      `INSERT INTO auto_message_sends (rule_key, customer_user_id, subject_key, status) VALUES ('RATING', $1, $2, $3)
       ON CONFLICT (rule_key, customer_user_id, subject_key) DO UPDATE SET status = EXCLUDED.status`,
      [customerId, orderId, dismissed ? 'DISMISSED' : 'SHOWN'],
    );
    return { ok: true };
  }
}

/**
 * A notification picture must be a full https address (phones download it themselves). An uploaded picture is stored as the server's own
 * short reference (`/uploads/files/<name>`), so it is completed with this server's public API address (PROD_PUBLIC_API_URL on Production,
 * STAGING_PUBLIC_API_URL on QA, or PUBLIC_API_URL). Null when there is no picture or no https address can be made.
 */
export function notificationImageUrl(stored: string | null | undefined, env: NodeJS.ProcessEnv = process.env): string | null {
  if (!stored) return null;
  if (stored.startsWith('https://')) return stored;
  if (!stored.startsWith('/')) return null;
  const api = env.PUBLIC_API_URL ?? env.PROD_PUBLIC_API_URL ?? env.STAGING_PUBLIC_API_URL;
  if (!api) return null;
  try {
    const origin = new URL(api).origin;
    return origin.startsWith('https://') ? `${origin}${stored}` : null;
  } catch {
    return null;
  }
}

/** Quiet hours [start, end) in Cairo, possibly across midnight; start = end means no quiet hours. */
export function inQuiet(hour: number, start: number, end: number): boolean {
  if (start === end) return false;
  return start > end ? hour >= start || hour < end : hour >= start && hour < end;
}
