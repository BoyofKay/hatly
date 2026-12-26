import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { addCairoRange, assertMaxRange, REPORTING_TIMEZONE } from '../common/platform-sql';

/**
 * Insights, phase 1 of the analytics plan (owner 2026-12-23): dashboards built only from data Hatly already records — no app events,
 * no new running cost. Read-only, aggregate figures; no customer names, phones or addresses. Every range is in Cairo time and capped.
 *
 *  - funnel: carts → orders placed → accepted by the store → delivered → ordered again within 30 days, per service
 *  - cohorts: customers by the week of their first order, and the share ordering again in weeks 1, 2, 4 and 8
 *  - heatmap: orders per weekday × hour, with the average number of drivers on shift in that hour
 *  - zones: orders, customers, delivery fee and cancellations per delivery neighborhood / village
 *  - segments: every customer in one group by recency and frequency (new, loyal, active, at risk, lost, never ordered)
 *  - abandoned carts: carts with items left for over a day, and the stores they were for
 */
const TZ = REPORTING_TIMEZONE;
const APP_ORDER = `o.external_kind IS NULL`; // PD-039: External / Direct orders are not app customers
/** STORE, HATLY (هاتلي من مكان) or WASALY (وصّلي لمكان). */
const SERVICE = `coalesce((SELECT CASE s.ad_hoc_service_type_snapshot WHEN 'BUY_FROM_PLACE' THEN 'HATLY' WHEN 'DELIVER_TO_PLACE' THEN 'WASALY' END
                            FROM order_vendor_segments s WHERE s.order_id = o.id AND s.group_type = 'AD_HOC_SERVICE' AND s.deleted_at IS NULL LIMIT 1), 'STORE')`;
const DONE = `o.status IN ('DELIVERED', 'COLLECTED')`;

const n = (v: unknown) => (v == null ? 0 : Number(v));
const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);

function range(from?: string, to?: string, maxDays = 92): { from: string; to: string } {
  const today = new Date(new Date().toLocaleString('en-US', { timeZone: TZ }));
  const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const t = to || iso(today);
  const f = from || iso(new Date(today.getTime() - 29 * 86_400_000));
  assertMaxRange(f, t, maxDays);
  return { from: f, to: t };
}

@Injectable()
export class InsightsService {
  constructor(private readonly ds: DataSource) {}

  async funnel(from?: string, to?: string) {
    const r = range(from, to);
    const w: string[] = [APP_ORDER]; const p: unknown[] = [];
    addCairoRange(w, p, 'o.created_at', r.from, r.to);
    const rows: any[] = await this.ds.query(
      `WITH o AS (SELECT o.id, o.customer_id, o.status, o.created_at, ${SERVICE} AS service,
                         (o.status NOT IN ('PENDING', 'CANCELLED') OR EXISTS (SELECT 1 FROM order_status_events e WHERE e.order_id = o.id AND e.to_status = 'CONFIRMED')) AS accepted
                    FROM orders o WHERE ${w.join(' AND ')})
       SELECT service, count(*)::int AS placed, count(*) FILTER (WHERE accepted)::int AS accepted,
              count(*) FILTER (WHERE status IN ('DELIVERED', 'COLLECTED'))::int AS delivered,
              count(*) FILTER (WHERE status = 'CANCELLED')::int AS cancelled,
              count(*) FILTER (WHERE status IN ('DELIVERED', 'COLLECTED') AND EXISTS (
                SELECT 1 FROM orders x WHERE x.customer_id = o.customer_id AND x.external_kind IS NULL AND x.id <> o.id AND x.status <> 'CANCELLED'
                   AND x.created_at > o.created_at AND x.created_at <= o.created_at + interval '30 days'))::int AS reordered
         FROM o GROUP BY ROLLUP (service)`,
      p,
    );
    const wc: string[] = []; const pc: unknown[] = [];
    addCairoRange(wc, pc, 'c.created_at', r.from, r.to);
    const [carts] = await this.ds.query(
      `SELECT count(*) FILTER (WHERE EXISTS (SELECT 1 FROM cart_vendor_groups g JOIN cart_items i ON i.cart_vendor_group_id = g.id AND i.deleted_at IS NULL WHERE g.cart_id = c.id))::int AS with_items,
              count(*) FILTER (WHERE c.status = 'ORDERED')::int AS ordered
         FROM carts c WHERE c.deleted_at IS NULL AND ${wc.join(' AND ')}`,
      pc,
    );
    const view = (x: any) => ({
      service: x.service ?? 'ALL', placed: n(x.placed), accepted: n(x.accepted), delivered: n(x.delivered), cancelled: n(x.cancelled), reorderedIn30Days: n(x.reordered),
      acceptedPct: pct(n(x.accepted), n(x.placed)), deliveredPct: pct(n(x.delivered), n(x.placed)), reorderedPct: pct(n(x.reordered), n(x.delivered)),
    });
    const order = ['ALL', 'STORE', 'HATLY', 'WASALY'];
    return {
      ...r,
      carts: { withItems: n(carts?.with_items), ordered: n(carts?.ordered), orderedPct: pct(n(carts?.ordered), n(carts?.with_items)) },
      services: rows.map(view).sort((a, b) => order.indexOf(a.service) - order.indexOf(b.service)),
    };
  }

  async cohorts(weeks = 12) {
    if (!Number.isInteger(weeks) || weeks < 4 || weeks > 26) throw new BadRequestException({ message: 'weeks must be 4 to 26.', details: { code: 'INVALID_WEEKS' } });
    const rows: any[] = await this.ds.query(
      `WITH o AS (SELECT o.customer_id, date_trunc('week', o.created_at AT TIME ZONE '${TZ}') AS wk FROM orders o
                   WHERE ${APP_ORDER} AND o.status <> 'CANCELLED' AND o.created_at > now() - make_interval(weeks => $1::int + 9)),
            first AS (SELECT o2.customer_id, min(date_trunc('week', o2.created_at AT TIME ZONE '${TZ}')) AS cohort
                        FROM orders o2 WHERE o2.external_kind IS NULL AND o2.status <> 'CANCELLED' GROUP BY o2.customer_id),
            c AS (SELECT f.customer_id, f.cohort FROM first f WHERE f.cohort >= date_trunc('week', now() AT TIME ZONE '${TZ}') - make_interval(weeks => $1::int - 1))
       SELECT c.cohort::date AS cohort, count(DISTINCT c.customer_id)::int AS size,
              count(DISTINCT o.customer_id) FILTER (WHERE o.wk = c.cohort + interval '1 week')::int AS w1,
              count(DISTINCT o.customer_id) FILTER (WHERE o.wk = c.cohort + interval '2 weeks')::int AS w2,
              count(DISTINCT o.customer_id) FILTER (WHERE o.wk = c.cohort + interval '4 weeks')::int AS w4,
              count(DISTINCT o.customer_id) FILTER (WHERE o.wk = c.cohort + interval '8 weeks')::int AS w8,
              (date_trunc('week', now() AT TIME ZONE '${TZ}')::date - c.cohort::date) / 7 AS age_weeks
         FROM c LEFT JOIN o ON o.customer_id = c.customer_id GROUP BY c.cohort ORDER BY c.cohort`,
      [weeks],
    );
    return rows.map((x) => {
      const age = n(x.age_weeks);
      const at = (k: number, v: unknown) => (age > k ? pct(n(v), n(x.size)) : null); // a week not over yet shows nothing, never 0
      return { weekStarting: x.cohort, customers: n(x.size), week1Pct: at(1, x.w1), week2Pct: at(2, x.w2), week4Pct: at(4, x.w4), week8Pct: at(8, x.w8) };
    });
  }

  async heatmap(from?: string, to?: string) {
    const r = range(from, to);
    const w: string[] = [APP_ORDER]; const p: unknown[] = [];
    addCairoRange(w, p, 'o.created_at', r.from, r.to);
    const orders: any[] = await this.ds.query(
      `SELECT extract(isodow FROM o.created_at AT TIME ZONE '${TZ}')::int AS dow, extract(hour FROM o.created_at AT TIME ZONE '${TZ}')::int AS hour,
              count(*)::int AS orders, count(*) FILTER (WHERE o.status = 'CANCELLED')::int AS cancelled
         FROM orders o WHERE ${w.join(' AND ')} GROUP BY 1, 2`,
      p,
    );
    // Drivers on shift: each shift is spread over the hours it touched (one pass over the shifts), then averaged per weekday × hour.
    const drivers: any[] = await this.ds.query(
      `WITH b AS (SELECT ($1::date)::timestamp AT TIME ZONE '${TZ}' AS lo, least(now(), (($2::date + 1)::timestamp AT TIME ZONE '${TZ}')) AS hi),
            h AS (SELECT gs AS starts FROM b, generate_series(date_trunc('hour', b.lo), b.hi - interval '1 second', interval '1 hour') gs),
            s AS (SELECT s.driver_id, greatest(s.started_at, b.lo) AS a, least(coalesce(s.ended_at, now()), b.hi) AS z
                    FROM driver_shifts s, b WHERE s.started_at < b.hi AND coalesce(s.ended_at, now()) > b.lo),
            on_shift AS (SELECT gs AS starts, count(DISTINCT s.driver_id) AS n
                           FROM s, generate_series(date_trunc('hour', s.a), s.z - interval '1 microsecond', interval '1 hour') gs GROUP BY gs)
       SELECT extract(isodow FROM h.starts AT TIME ZONE '${TZ}')::int AS dow, extract(hour FROM h.starts AT TIME ZONE '${TZ}')::int AS hour,
              round(avg(coalesce(o.n, 0))::numeric, 1)::float AS drivers
         FROM h LEFT JOIN on_shift o ON o.starts = h.starts GROUP BY 1, 2`,
      [r.from, r.to],
    );
    const key = (d: number, h: number) => `${d}-${h}`;
    const dmap = new Map(drivers.map((x) => [key(x.dow, x.hour), Number(x.drivers)]));
    const omap = new Map(orders.map((x) => [key(x.dow, x.hour), x]));
    const cells = [];
    for (let d = 1; d <= 7; d++) for (let h = 0; h < 24; h++) {
      const o = omap.get(key(d, h));
      cells.push({ weekday: d, hour: h, orders: n(o?.orders), cancelled: n(o?.cancelled), driversOnShift: dmap.get(key(d, h)) ?? 0 });
    }
    return { ...r, cells };
  }

  async zones(from: string | undefined, to: string | undefined, financial: boolean) {
    const r = range(from, to);
    const w: string[] = [APP_ORDER, `o.fulfillment_type = 'DELIVERY'`]; const p: unknown[] = [];
    addCairoRange(w, p, 'o.created_at', r.from, r.to);
    const rows: any[] = await this.ds.query(
      `SELECT z.id, z.name, z.name_ar, z.city, z.city_ar, count(*)::int AS orders, count(DISTINCT o.customer_id)::int AS customers,
              count(*) FILTER (WHERE o.status = 'CANCELLED')::int AS cancelled, count(*) FILTER (WHERE ${DONE})::int AS delivered,
              round(avg(o.delivery_fee_minor) FILTER (WHERE ${DONE}))::bigint AS avg_fee
         FROM orders o LEFT JOIN delivery_zones z ON z.id::text = o.delivery_address_snapshot->>'deliveryZoneId'
        WHERE ${w.join(' AND ')}
        GROUP BY z.id, z.name, z.name_ar, z.city, z.city_ar ORDER BY orders DESC LIMIT 200`,
      p,
    );
    return {
      ...r,
      zones: rows.map((x) => ({
        zoneId: x.id ?? null, name: x.name ?? null, nameAr: x.name_ar ?? null, city: x.city ?? null, cityAr: x.city_ar ?? null,
        orders: n(x.orders), customers: n(x.customers), delivered: n(x.delivered), cancelledPct: pct(n(x.cancelled), n(x.orders)),
        avgDeliveryFeeMinor: financial && x.avg_fee != null ? n(x.avg_fee) : null,
      })),
    };
  }

  async segments() {
    const [s] = await this.ds.query(
      `WITH c AS (
         SELECT u.id, u.created_at,
                max(o.created_at) AS last_order, count(o.id) AS orders,
                count(o.id) FILTER (WHERE o.created_at > now() - interval '90 days') AS orders_90
           FROM users u LEFT JOIN orders o ON o.customer_id = u.id AND o.external_kind IS NULL AND o.status <> 'CANCELLED'
          WHERE u.role = 'CUSTOMER' AND NOT u.is_system_account AND u.is_active AND u.deleted_at IS NULL
          GROUP BY u.id, u.created_at)
       SELECT count(*)::int AS total,
              count(*) FILTER (WHERE orders = 0)::int AS never_ordered,
              count(*) FILTER (WHERE orders = 1 AND last_order > now() - interval '21 days')::int AS new,
              count(*) FILTER (WHERE orders > 1 AND orders_90 >= 4 AND last_order > now() - interval '21 days')::int AS loyal,
              count(*) FILTER (WHERE orders > 1 AND orders_90 < 4 AND last_order > now() - interval '21 days')::int AS active,
              count(*) FILTER (WHERE orders > 0 AND last_order <= now() - interval '21 days' AND last_order > now() - interval '60 days')::int AS at_risk,
              count(*) FILTER (WHERE orders > 0 AND last_order <= now() - interval '60 days')::int AS lost
         FROM c`,
    );
    return {
      total: n(s.total),
      segments: [
        { key: 'NEW', customers: n(s.new) }, { key: 'LOYAL', customers: n(s.loyal) }, { key: 'ACTIVE', customers: n(s.active) },
        { key: 'AT_RISK', customers: n(s.at_risk) }, { key: 'LOST', customers: n(s.lost) }, { key: 'NEVER_ORDERED', customers: n(s.never_ordered) },
      ],
    };
  }

  async abandonedCarts(financial: boolean) {
    const rows: any[] = await this.ds.query(
      `WITH a AS (SELECT c.id, c.customer_id FROM carts c
                   WHERE c.status = 'ACTIVE' AND c.deleted_at IS NULL AND c.updated_at < now() - interval '1 day' AND c.updated_at > now() - interval '30 days'
                     AND EXISTS (SELECT 1 FROM cart_vendor_groups g JOIN cart_items i ON i.cart_vendor_group_id = g.id AND i.deleted_at IS NULL WHERE g.cart_id = c.id)),
            items AS (SELECT a.id AS cart_id, a.customer_id, g.vendor_branch_id, i.quantity * coalesce(p.price_minor, 0) AS value
                        FROM a JOIN cart_vendor_groups g ON g.cart_id = a.id JOIN cart_items i ON i.cart_vendor_group_id = g.id AND i.deleted_at IS NULL LEFT JOIN products p ON p.id = i.product_id)
       SELECT b.id AS branch_id, coalesce(b.name_ar, b.name) AS name_ar, b.name, count(DISTINCT items.cart_id)::int AS carts, sum(items.value)::bigint AS value
         FROM items LEFT JOIN vendor_branches b ON b.id = items.vendor_branch_id
        GROUP BY b.id, b.name, b.name_ar ORDER BY carts DESC, value DESC LIMIT 15`,
    );
    const [t] = await this.ds.query(
      `SELECT count(*)::int AS carts, count(DISTINCT c.customer_id)::int AS customers,
              coalesce(sum((SELECT sum(i.quantity * coalesce(p.price_minor, 0)) FROM cart_vendor_groups g JOIN cart_items i ON i.cart_vendor_group_id = g.id AND i.deleted_at IS NULL LEFT JOIN products p ON p.id = i.product_id WHERE g.cart_id = c.id)), 0)::bigint AS value
         FROM carts c
        WHERE c.status = 'ACTIVE' AND c.deleted_at IS NULL AND c.updated_at < now() - interval '1 day' AND c.updated_at > now() - interval '30 days'
          AND EXISTS (SELECT 1 FROM cart_vendor_groups g JOIN cart_items i ON i.cart_vendor_group_id = g.id AND i.deleted_at IS NULL WHERE g.cart_id = c.id)`,
    );
    return {
      carts: n(t.carts), customers: n(t.customers), valueMinor: financial ? n(t.value) : null,
      stores: rows.map((x) => ({ branchId: x.branch_id ?? null, name: x.name ?? null, nameAr: x.name_ar ?? null, carts: n(x.carts), valueMinor: financial ? n(x.value) : null })),
    };
  }

  /**
   * Phase 2 (owner 2026-12-23): the customer app's journey, from its own events (app_events). For each step, how many app visits
   * (sessions) reached it in the range: a visit counts once per step. Empty until apps that send events are out.
   */
  async journey(from?: string, to?: string) {
    const r = range(from, to);
    const w: string[] = []; const p: unknown[] = [];
    addCairoRange(w, p, 'e.occurred_at', r.from, r.to);
    const steps = ['app_open', 'store_view', 'product_view', 'add_to_cart', 'checkout_view', 'delivery_fee_shown', 'order_placed'];
    const [t] = await this.ds.query(
      `SELECT count(DISTINCT e.session_id)::int AS sessions, count(DISTINCT e.session_id) FILTER (WHERE e.app LIKE 'customer-ios%')::int AS ios,
              count(DISTINCT e.session_id) FILTER (WHERE e.app LIKE 'customer-android%')::int AS android, count(DISTINCT e.customer_id)::int AS customers
         FROM app_events e WHERE ${w.join(' AND ')}`,
      p,
    );
    p.push(steps);
    const rows: any[] = await this.ds.query(
      `SELECT e.name, count(DISTINCT e.session_id)::int AS sessions
         FROM app_events e WHERE ${w.join(' AND ')} AND e.name = ANY($${p.length}) GROUP BY e.name`,
      p,
    );
    const by = new Map(rows.map((x) => [x.name, x]));
    const total = n(t?.sessions);
    return {
      ...r,
      sessions: total, iosSessions: n(t?.ios), androidSessions: n(t?.android), signedInCustomers: n(t?.customers),
      steps: steps.map((name) => ({ step: name, sessions: n(by.get(name)?.sessions), pctOfVisits: pct(n(by.get(name)?.sessions), total) })),
    };
  }

  /** Per screen: views, visits that saw it, and how often it was the LAST screen of a visit that placed no order ("left here"). */
  async screens(from?: string, to?: string) {
    const r = range(from, to);
    const w: string[] = [`e.name = 'screen_view'`, 'e.screen IS NOT NULL']; const p: unknown[] = [];
    addCairoRange(w, p, 'e.occurred_at', r.from, r.to);
    const rows: any[] = await this.ds.query(
      `WITH v AS (SELECT e.session_id, e.screen,
                         row_number() OVER (PARTITION BY e.session_id ORDER BY e.occurred_at DESC, e.id DESC) AS rn
                    FROM app_events e WHERE ${w.join(' AND ')}),
            ordered AS (SELECT DISTINCT o.session_id FROM app_events o WHERE o.name = 'order_placed' AND o.session_id IN (SELECT session_id FROM v))
       SELECT v.screen, count(*)::int AS views, count(DISTINCT v.session_id)::int AS sessions,
              count(*) FILTER (WHERE v.rn = 1 AND NOT EXISTS (SELECT 1 FROM ordered x WHERE x.session_id = v.session_id))::int AS exits
         FROM v GROUP BY v.screen ORDER BY sessions DESC LIMIT 60`,
      p,
    );
    return { ...r, screens: rows.map((x) => ({ screen: x.screen, views: n(x.views), sessions: n(x.sessions), leftHere: n(x.exits), leftHerePct: pct(n(x.exits), n(x.sessions)) })) };
  }

  /**
   * Owner 2026-12-26: which customer app build each signed-up customer uses, per platform. A customer's build is the latest one the
   * server saw from them (push registration, app visit or order — the x-hatly-app header "customer-android/76"); customers never seen
   * with it (very old builds, or signed up on the web) count as unknown. `active30d` = seen in the last 30 days.
   */
  async appVersions() {
    const rows: any[] = await this.ds.query(
      `WITH seen AS (
         SELECT t.user_id AS customer_id, t.client_app AS app, coalesce(t.last_seen_at, t.updated_at) AS at FROM device_tokens t WHERE t.client_app IS NOT NULL
         UNION ALL SELECT e.customer_id, e.app, e.occurred_at FROM app_events e WHERE e.customer_id IS NOT NULL AND e.app IS NOT NULL
         UNION ALL SELECT o.customer_id, o.client_app, o.created_at FROM orders o WHERE o.client_app IS NOT NULL),
       latest AS (
         SELECT DISTINCT ON (s.customer_id) s.customer_id, s.app, s.at FROM seen s
          WHERE s.app ~ '^customer-(android|ios)/[0-9]{1,10}$' ORDER BY s.customer_id, s.at DESC)
       SELECT CASE WHEN l.app IS NULL THEN 'unknown' WHEN l.app LIKE 'customer-ios/%' THEN 'ios' ELSE 'android' END AS platform,
              NULLIF(substring(l.app from '/([0-9]+)$'), '')::bigint AS build,
              count(*)::int AS customers, count(*) FILTER (WHERE l.at > now() - interval '30 days')::int AS active
         FROM users u LEFT JOIN latest l ON l.customer_id = u.id
        WHERE u.role = 'CUSTOMER' AND u.deleted_at IS NULL AND NOT u.is_system_account
        GROUP BY 1, 2 ORDER BY 1, 2 DESC NULLS LAST`,
    );
    const pick = (platform: string) => rows.filter((r) => r.platform === platform).map((r) => ({ build: Number(r.build), customers: n(r.customers), active30d: n(r.active) }));
    return {
      android: pick('android'),
      ios: pick('ios'),
      unknown: n(rows.find((r) => r.platform === 'unknown')?.customers),
      total: rows.reduce((a, r) => a + n(r.customers), 0),
    };
  }
}
