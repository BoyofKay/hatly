import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { Permission } from '../../permissions/permission.enum';
import { PermissionsService } from '../../permissions/permissions.service';
import { BusinessConfigService } from '../../business-config/business-config.service';
import { BusinessConfigKey } from '../../business-config/business-config-key.enum';
import { staffRank } from '../staff/staff-name-policy';
import {
  Interval, KpiTargets, ScheduleSlot, median, overlapMinutes, percent, rate, scheduleProblem, shiftPunctuality, targetsProblem, totalMinutes, withDefaults,
} from './team-kpis';

/** A stretch of panel use ends this long after the last heartbeat (the panel beats about once a minute while someone is using it). */
export const IDLE_MINUTES = 10;
const MAX_DAYS = 31;
const TZ = 'Africa/Cairo';

interface Viewer { id: string; role: string }
export interface ShiftType { id: string; name: string; nameAr: string; start: string; end: string; people: number }
interface StaffRow { id: string; name: string; role: string; level: string | null; rank: number }

/**
 * PD-028 B, C, D — Team performance: who is online and on shift, time on the panel against the schedule, response to alerts, actions,
 * and driver response and delivery KPIs. Read-side SQL over existing records plus the two new tables (sessions, schedules).
 *
 * Who sees whom (PD-028 D): with "own performance" a staff member sees only themselves; with "team performance" also every staff member
 * at a LOWER level (the Super Admin sees everyone) and the drivers. Names shown are therefore always ones PD-028 A allows.
 */
@Injectable()
export class TeamMonitoringService {
  constructor(
    private readonly ds: DataSource,
    private readonly permissions: PermissionsService,
    private readonly config: BusinessConfigService,
  ) {}

  // ================================================================== presence

  /** Called by the panel about once a minute while the person is actually using it. Multi-copy safe (one open stretch per person). */
  async heartbeat(userId: string): Promise<void> {
    await this.ds.query(
      `UPDATE staff_activity_sessions SET ended_at = last_active_at, end_reason = 'IDLE'
        WHERE user_id = $1 AND ended_at IS NULL AND last_active_at < now() - make_interval(mins => $2)`,
      [userId, IDLE_MINUTES],
    );
    // A heartbeat still on its way when the person signed out must not reopen a session ("online" for 10 more minutes).
    const justLeft = await this.ds.query(
      `SELECT 1 FROM staff_activity_sessions WHERE user_id = $1 AND end_reason = 'LOGOUT' AND ended_at > now() - interval '10 seconds' LIMIT 1`,
      [userId],
    );
    if (justLeft.length) return;
    await this.ds.query(
      `INSERT INTO staff_activity_sessions (user_id) VALUES ($1)
       ON CONFLICT (user_id) WHERE ended_at IS NULL DO UPDATE SET last_active_at = now()
         WHERE staff_activity_sessions.last_active_at < now() - interval '30 seconds'`, // extra beats inside 30 s change nothing
      [userId],
    );
  }

  async signOut(userId: string): Promise<void> {
    await this.ds.query(
      `UPDATE staff_activity_sessions SET ended_at = now(), last_active_at = now(), end_reason = 'LOGOUT' WHERE user_id = $1 AND ended_at IS NULL`,
      [userId],
    );
  }

  // ================================================================== who may be seen

  async scope(viewer: Viewer): Promise<{ own: boolean; team: boolean; schedules: boolean; rank: number }> {
    const [own, team, schedules] = await Promise.all([
      this.permissions.actorHolds(viewer, Permission.VIEW_OWN_PERFORMANCE),
      this.permissions.actorHolds(viewer, Permission.VIEW_TEAM_PERFORMANCE),
      this.permissions.actorHolds(viewer, Permission.MANAGE_STAFF_SCHEDULES),
    ]);
    const me = await this.ds.query(`SELECT role::text AS role, staff_level FROM users WHERE id = $1`, [viewer.id]);
    const rank = me[0] ? staffRank(me[0].role, me[0].staff_level) : 0;
    return { own: own || team, team, schedules, rank };
  }

  /** The staff accounts this viewer may see, themselves first. */
  async visibleStaff(viewer: Viewer): Promise<{ staff: StaffRow[]; team: boolean; schedules: boolean }> {
    const s = await this.scope(viewer);
    if (!s.own) throw new ForbiddenException({ message: 'You do not have access to performance.', details: { code: 'PERFORMANCE_ACCESS_REQUIRED' } });
    const rows: Array<{ id: string; full_name: string; role: string; staff_level: string | null }> = await this.ds.query(
      `SELECT id, full_name, role::text AS role, staff_level FROM users
        WHERE role IN ('ADMIN','SUPER_ADMIN') AND deleted_at IS NULL AND (is_active OR id = $1) ORDER BY full_name`,
      [viewer.id],
    );
    const isSuper = viewer.role === 'SUPER_ADMIN';
    const staff = rows
      .map((r) => ({ id: r.id, name: r.full_name, role: r.role, level: r.role === 'SUPER_ADMIN' ? 'SUPER_ADMIN' : r.staff_level ?? 'ADMIN', rank: staffRank(r.role, r.staff_level) }))
      .filter((r) => r.id === viewer.id || (s.team && (isSuper || r.rank < s.rank)))
      .sort((a, b) => (a.id === viewer.id ? -1 : b.id === viewer.id ? 1 : b.rank - a.rank || a.name.localeCompare(b.name)));
    return { staff, team: s.team, schedules: s.schedules };
  }

  private async assertCanSee(viewer: Viewer, userId: string): Promise<'STAFF' | 'DRIVER'> {
    const { staff, team } = await this.visibleStaff(viewer);
    if (staff.some((x) => x.id === userId)) return 'STAFF';
    if (team) {
      const d = await this.ds.query(`SELECT 1 FROM drivers WHERE user_id = $1`, [userId]);
      if (d.length) return 'DRIVER';
    }
    throw new NotFoundException({ message: 'Person not found.', details: { code: 'PERSON_NOT_FOUND' } });
  }

  // ================================================================== period

  /** Cairo calendar days `from`..`to` (inclusive, YYYY-MM-DD; default today) as an instant range. */
  async period(from?: string, to?: string): Promise<{ from: string; to: string; start: Date; end: Date }> {
    const day = /^\d{4}-\d{2}-\d{2}$/;
    if ((from && !day.test(from)) || (to && !day.test(to))) throw new BadRequestException({ message: 'Dates must be YYYY-MM-DD.', details: { code: 'INVALID_DATE' } });
    const [r] = await this.ds.query(
      `WITH d AS (SELECT COALESCE($1::date, (now() AT TIME ZONE '${TZ}')::date) AS f, COALESCE($2::date, $1::date, (now() AT TIME ZONE '${TZ}')::date) AS t)
       SELECT f::text AS f, t::text AS t, (f::timestamp AT TIME ZONE '${TZ}') AS s, LEAST(((t + 1)::timestamp AT TIME ZONE '${TZ}'), now()) AS e, (t - f) AS days FROM d`,
      [from ?? null, to ?? null],
    );
    if (r.days < 0 || r.days >= MAX_DAYS) throw new BadRequestException({ message: `Choose a period of 1 to ${MAX_DAYS} days.`, details: { code: 'INVALID_PERIOD' } });
    return { from: r.f, to: r.t, start: new Date(r.s), end: new Date(r.e) };
  }

  private async targets(): Promise<KpiTargets> {
    return withDefaults(await this.config.get<unknown>(BusinessConfigKey.STAFF_KPI_TARGETS, null));
  }

  // ================================================================== now

  async now(viewer: Viewer) {
    const { staff, team } = await this.visibleStaff(viewer);
    const ids = staff.map((s) => s.id);
    const sessions: Array<{ user_id: string; started_at: Date; last_active_at: Date }> = await this.ds.query(
      `SELECT user_id, started_at, last_active_at FROM staff_activity_sessions
        WHERE user_id = ANY($1::uuid[]) AND ended_at IS NULL AND last_active_at >= now() - make_interval(mins => $2)`,
      [ids, IDLE_MINUTES],
    );
    const firstToday: Array<{ user_id: string; first: Date }> = await this.ds.query(
      `SELECT user_id, min(started_at) AS first FROM staff_activity_sessions
        WHERE user_id = ANY($1::uuid[]) AND started_at >= ((now() AT TIME ZONE '${TZ}')::date::timestamp AT TIME ZONE '${TZ}') GROUP BY user_id`,
      [ids],
    );
    const onShift = await this.shiftsAt(ids, new Date());
    const live = new Map(sessions.map((s) => [s.user_id, s]));
    const first = new Map(firstToday.map((s) => [s.user_id, s.first]));
    const staffNow = staff.map((s) => {
      const ses = live.get(s.id);
      const shift = onShift.get(s.id) ?? null;
      return {
        id: s.id, name: s.name, level: s.level,
        online: !!ses, onlineSince: ses?.started_at ?? null, lastActiveAt: ses?.last_active_at ?? null,
        firstSignInToday: first.get(s.id) ?? null,
        scheduledNow: shift, // { start, end } of the shift running now, or null
        status: ses ? (shift ? 'ON_SHIFT' : 'ONLINE_OFF_SHIFT') : shift ? 'ABSENT_ON_SHIFT' : 'OFF',
      };
    });
    let drivers: unknown[] = [];
    if (team) {
      drivers = await this.ds.query(
        `SELECT d.user_id AS id, u.full_name AS name, d.is_online AS online, d.accepting_new_orders AS "acceptingOrders", d.last_seen_at AS "lastSeenAt",
                sh.started_at AS "shiftStartedAt",
                (SELECT count(*)::int FROM deliveries dl WHERE dl.driver_id = d.id AND dl.delivered_at IS NULL AND dl.assigned_at IS NOT NULL
                   AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.id = dl.order_id AND o.status::text IN ('DELIVERED','CANCELLED','FAILED_DELIVERY','COLLECTED'))) AS "activeDeliveries"
           FROM drivers d JOIN users u ON u.id = d.user_id
           LEFT JOIN driver_shifts sh ON sh.driver_id = d.id AND sh.ended_at IS NULL
          WHERE u.deleted_at IS NULL AND u.is_active AND d.verification_status = 'APPROVED'
          ORDER BY (sh.started_at IS NULL), d.is_online DESC, u.full_name`,
      );
    }
    return { staff: staffNow, drivers, team, idleMinutes: IDLE_MINUTES };
  }

  /** The scheduled shift (if any) each person is in at instant `at`. */
  private async shiftsAt(ids: string[], at: Date): Promise<Map<string, { start: Date; end: Date }>> {
    const day = new Date(at.getTime() - 86400000);
    const all = await this.scheduledShifts(ids, day, new Date(at.getTime() + 1));
    const out = new Map<string, { start: Date; end: Date }>();
    for (const s of all) if (s.start.getTime() <= at.getTime() && s.end.getTime() > at.getTime()) out.set(s.userId, { start: s.start, end: s.end });
    return out;
  }

  /** Scheduled shifts overlapping [start, end) as real instants (Cairo wall-clock, so daylight saving is handled by the database). */
  private async scheduledShifts(ids: string[], start: Date, end: Date): Promise<Array<{ userId: string; start: Date; end: Date }>> {
    if (!ids.length) return [];
    const rows: Array<{ user_id: string; s: Date; e: Date }> = await this.ds.query(
      `SELECT sc.user_id,
              ((g.day + sc.start_time) AT TIME ZONE '${TZ}') AS s,
              ((g.day + sc.end_time + CASE WHEN sc.end_time <= sc.start_time THEN interval '1 day' ELSE interval '0' END) AT TIME ZONE '${TZ}') AS e
         FROM generate_series((($1::timestamptz AT TIME ZONE '${TZ}')::date - 1)::timestamp, ($2::timestamptz AT TIME ZONE '${TZ}')::date::timestamp, interval '1 day') AS g(day)
         JOIN staff_schedules sc ON sc.weekday = extract(dow FROM g.day)::int AND sc.user_id = ANY($3::uuid[])`,
      [start, end, ids],
    );
    return rows
      .map((r) => ({ userId: r.user_id, start: new Date(r.s), end: new Date(r.e) }))
      .filter((r) => r.end > start && r.start < end);
  }

  // ================================================================== staff KPIs

  async staffKpis(viewer: Viewer, from?: string, to?: string) {
    const { staff, team } = await this.visibleStaff(viewer);
    const p = await this.period(from, to);
    const t = await this.targets();
    const ids = staff.map((s) => s.id);
    const clip = (i: Interval): Interval => ({ start: Math.max(i.start, p.start.getTime()), end: Math.min(i.end, p.end.getTime()) });

    const sessions: Array<{ user_id: string; s: Date; e: Date }> = await this.ds.query(
      `SELECT user_id, started_at AS s,
              CASE WHEN ended_at IS NOT NULL THEN ended_at WHEN last_active_at < now() - make_interval(mins => $4) THEN last_active_at ELSE now() END AS e
         FROM staff_activity_sessions
        WHERE user_id = ANY($1::uuid[]) AND started_at < $3 AND COALESCE(ended_at, now()) > $2`,
      [ids, p.start, p.end, IDLE_MINUTES],
    );
    const shifts = await this.scheduledShifts(ids, p.start, p.end);
    const alerts: Array<{ by: string; n: number; med: number | null; on_time: number }> = await this.ds.query(
      `SELECT acknowledged_by_user_id AS by, count(*)::int AS n,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM acknowledged_at - opened_at)) AS med,
              count(*) FILTER (WHERE acknowledged_at - opened_at <= make_interval(mins => $4))::int AS on_time
         FROM ops_alerts WHERE acknowledged_by_user_id = ANY($1::uuid[]) AND acknowledged_at >= $2 AND acknowledged_at < $3
        GROUP BY acknowledged_by_user_id`,
      [ids, p.start, p.end, t.alertOnTimeMinutes],
    );
    const actions: Array<{ actor: string; actions: number; orders: number }> = await this.ds.query(
      `WITH a AS (
         SELECT actor_user_id AS actor, NULL::uuid AS order_id FROM admin_audit_logs
          WHERE actor_user_id = ANY($1::uuid[]) AND created_at >= $2 AND created_at < $3 AND action NOT LIKE 'auth.%'
         UNION ALL
         SELECT actor_user_id, order_id FROM order_status_events WHERE actor_user_id = ANY($1::uuid[]) AND created_at >= $2 AND created_at < $3)
       SELECT actor, count(*)::int AS actions, count(DISTINCT order_id)::int AS orders FROM a GROUP BY actor`,
      [ids, p.start, p.end],
    );
    const alertBy = new Map(alerts.map((a) => [a.by, a]));
    const actBy = new Map(actions.map((a) => [a.actor, a]));

    const rows = staff.map((s) => {
      const act = sessions.filter((x) => x.user_id === s.id).map((x) => clip({ start: new Date(x.s).getTime(), end: new Date(x.e).getTime() }));
      const sch = shifts.filter((x) => x.userId === s.id).map((x) => clip({ start: x.start.getTime(), end: x.end.getTime() }));
      const scheduledMinutes = totalMinutes(sch);
      const onShiftMinutes = overlapMinutes(act, sch);
      const punctual = shiftPunctuality(shifts.filter((x) => x.userId === s.id).map((x) => ({ start: x.start.getTime(), end: x.end.getTime() })), act, t.lateGraceMinutes);
      const a = alertBy.get(s.id);
      const ackMinutes = a?.med === null || a?.med === undefined ? null : Math.round((Number(a.med) / 60) * 10) / 10;
      const onTimePct = a ? percent(a.on_time, a.n) : null;
      const attendancePct = scheduledMinutes > 0 ? percent(onShiftMinutes, scheduledMinutes) : null;
      return {
        id: s.id, name: s.name, level: s.level,
        activeMinutes: totalMinutes(act), scheduledMinutes, onShiftMinutes,
        attendancePct, attendanceRating: rate('staffAttendancePct', attendancePct, t),
        shifts: punctual.shifts, lateShifts: punctual.late, missedShifts: punctual.missed,
        lateRating: punctual.shifts ? rate('staffLateShifts', punctual.late + punctual.missed, t) : null,
        alertsAcknowledged: a?.n ?? 0, alertAckMedianMinutes: ackMinutes, alertAckRating: rate('staffAlertAckMinutes', ackMinutes, t),
        alertsOnTimePct: onTimePct, alertsOnTimeRating: rate('staffAlertsOnTimePct', onTimePct, t),
        actions: actBy.get(s.id)?.actions ?? 0, ordersHandled: actBy.get(s.id)?.orders ?? 0,
      };
    });

    // Whole-team view of alerts (only with team access): how many waited too long or are still unanswered.
    let teamAlerts: unknown = null;
    if (team) {
      const [x] = await this.ds.query(
        `SELECT count(*)::int AS opened,
                count(*) FILTER (WHERE acknowledged_at IS NOT NULL AND acknowledged_at - opened_at <= make_interval(mins => $3))::int AS on_time,
                count(*) FILTER (WHERE acknowledged_at IS NULL AND resolved_at IS NULL)::int AS waiting,
                percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM acknowledged_at - opened_at)) FILTER (WHERE acknowledged_at IS NOT NULL) AS med
           FROM ops_alerts WHERE opened_at >= $1 AND opened_at < $2`,
        [p.start, p.end, t.alertOnTimeMinutes],
      );
      const pct = percent(x.on_time, x.opened);
      const med = x.med === null ? null : Math.round((Number(x.med) / 60) * 10) / 10;
      teamAlerts = { opened: x.opened, onTime: x.on_time, waiting: x.waiting, onTimePct: pct, onTimeRating: rate('staffAlertsOnTimePct', pct, t), ackMedianMinutes: med, ackRating: rate('staffAlertAckMinutes', med, t) };
    }
    return { period: { from: p.from, to: p.to }, targets: t, staff: rows, teamAlerts };
  }

  // ================================================================== driver KPIs

  async driverKpis(viewer: Viewer, from?: string, to?: string) {
    const s = await this.scope(viewer);
    if (!s.team) throw new ForbiddenException({ message: 'You do not have access to team performance.', details: { code: 'TEAM_PERFORMANCE_ACCESS_REQUIRED' } });
    const p = await this.period(from, to);
    const t = await this.targets();
    const rows: Array<Record<string, any>> = await this.ds.query(
      `WITH dl AS (
         SELECT driver_id,
                count(*) FILTER (WHERE acknowledged_at >= $1 AND acknowledged_at < $2)::int AS answered,
                percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM acknowledged_at - assigned_at))
                  FILTER (WHERE acknowledged_at >= $1 AND acknowledged_at < $2 AND assigned_at IS NOT NULL AND acknowledged_at >= assigned_at) AS ack_med,
                count(*) FILTER (WHERE delivered_at >= $1 AND delivered_at < $2)::int AS delivered,
                avg(extract(epoch FROM delivered_at - picked_up_at)) FILTER (WHERE delivered_at >= $1 AND delivered_at < $2 AND picked_up_at IS NOT NULL) AS trip
           FROM deliveries WHERE driver_id IS NOT NULL AND (acknowledged_at >= $1 OR delivered_at >= $1) GROUP BY driver_id),
       da AS (
         SELECT driver_id,
                count(*) FILTER (WHERE outcome IN ('DRIVER_TIMED_OUT','DRIVER_NOT_RESPONDING'))::int AS missed,
                count(*) FILTER (WHERE outcome = 'DRIVER_RELEASED')::int AS released
           FROM dispatch_attempts WHERE driver_id IS NOT NULL AND created_at >= $1 AND created_at < $2 GROUP BY driver_id),
       sh AS (
         SELECT driver_id, sum(extract(epoch FROM LEAST(COALESCE(ended_at, now()), $2) - GREATEST(started_at, $1)))::bigint AS secs
           FROM driver_shifts WHERE started_at < $2 AND COALESCE(ended_at, now()) > $1 GROUP BY driver_id)
       SELECT d.user_id AS id, u.full_name AS name, d.is_online AS online,
              COALESCE(sh.secs, 0) AS shift_secs, COALESCE(dl.answered, 0) AS answered, dl.ack_med, COALESCE(dl.delivered, 0) AS delivered, dl.trip,
              COALESCE(da.missed, 0) AS missed, COALESCE(da.released, 0) AS released
         FROM drivers d JOIN users u ON u.id = d.user_id
         LEFT JOIN dl ON dl.driver_id = d.id LEFT JOIN da ON da.driver_id = d.id LEFT JOIN sh ON sh.driver_id = d.id
        WHERE u.deleted_at IS NULL AND (d.verification_status = 'APPROVED' OR dl.driver_id IS NOT NULL OR sh.driver_id IS NOT NULL)
        ORDER BY COALESCE(dl.delivered, 0) DESC, u.full_name`,
      [p.start, p.end],
    );
    const drivers = rows.map((r) => {
      const offers = r.answered + r.missed;
      const responseRatePct = percent(r.answered, offers);
      const ackSeconds = r.ack_med === null ? null : Math.round(Number(r.ack_med));
      const deliveryMinutes = r.trip === null ? null : Math.round((Number(r.trip) / 60) * 10) / 10;
      return {
        id: r.id, name: r.name, online: r.online,
        shiftMinutes: Math.round(Number(r.shift_secs) / 60),
        offers, answered: r.answered, missed: r.missed, released: r.released,
        responseRatePct, responseRating: rate('driverResponseRatePct', responseRatePct, t),
        ackMedianSeconds: ackSeconds, ackRating: rate('driverAckSeconds', ackSeconds, t),
        delivered: r.delivered, deliveryMinutes, deliveryRating: rate('driverDeliveryMinutes', deliveryMinutes, t),
      };
    });
    return { period: { from: p.from, to: p.to }, targets: t, drivers };
  }

  // ================================================================== activity

  /** Who did what, when, on which order — one person's actions, or everything Hatly staff and drivers did on one order. */
  async activity(viewer: Viewer, q: { userId?: string; orderId?: string; orderNumber?: string; from?: string; to?: string; before?: string; limit?: number }) {
    const limit = Math.min(Math.max(Number(q.limit) || 100, 1), 200);
    const before = q.before ? new Date(q.before) : null;
    if (!q.orderId && q.orderNumber?.trim()) {
      // The order number customers and staff see (HT-100234); an unknown number simply matches nothing.
      const [o] = await this.ds.query(`SELECT id FROM orders WHERE order_number = $1`, [q.orderNumber.trim().toUpperCase().slice(0, 20)]);
      q = { ...q, orderId: o?.id ?? '00000000-0000-0000-0000-000000000000' };
    }
    if (before && Number.isNaN(before.getTime())) throw new BadRequestException({ message: 'Invalid cursor.', details: { code: 'INVALID_CURSOR' } });
    let actors: string[];
    let withDrivers = false;
    if (q.userId) {
      await this.assertCanSee(viewer, q.userId);
      actors = [q.userId];
    } else {
      const { staff, team } = await this.visibleStaff(viewer);
      if (q.orderId && !team) throw new ForbiddenException({ message: 'You do not have access to team performance.', details: { code: 'TEAM_PERFORMANCE_ACCESS_REQUIRED' } });
      actors = staff.map((s) => s.id);
      withDrivers = team && !!q.orderId; // on one order, drivers' steps are listed too (checked in SQL, not as a growing id list)
    }
    const p = await this.period(q.from, q.to);
    const rows: Array<Record<string, any>> = await this.ds.query(
      `SELECT * FROM (
         SELECT e.created_at AS at, e.actor_user_id AS actor, 'ORDER_STATUS' AS kind, e.to_status AS action, e.from_status AS detail,
                e.order_id, o.order_number
           FROM order_status_events e JOIN orders o ON o.id = e.order_id
          WHERE (e.actor_user_id = ANY($1::uuid[]) OR ($7::boolean AND EXISTS (SELECT 1 FROM drivers dr WHERE dr.user_id = e.actor_user_id))) AND e.created_at >= $2 AND e.created_at < $3 AND ($4::uuid IS NULL OR e.order_id = $4)
         UNION ALL
         SELECT a.created_at, a.actor_user_id, 'ACTION', CASE WHEN a.metadata ? 'route' THEN COALESCE(a.metadata->>'method', '') || ' ' || (a.metadata->>'route') ELSE a.action END,
                a.outcome, o.id, o.order_number
           FROM admin_audit_logs a
           LEFT JOIN orders o ON a.target_type = 'orders' AND a.target_id ~* '^[0-9a-f-]{36}$' AND o.id = a.target_id::uuid
          WHERE a.actor_user_id = ANY($1::uuid[]) AND a.created_at >= $2 AND a.created_at < $3 AND ($4::uuid IS NULL OR o.id = $4)
         UNION ALL
         SELECT al.acknowledged_at, al.acknowledged_by_user_id, 'ALERT_ACKNOWLEDGED', al.category,
                round(extract(epoch FROM al.acknowledged_at - al.opened_at))::text, al.order_id, al.order_number
           FROM ops_alerts al
          WHERE al.acknowledged_by_user_id = ANY($1::uuid[]) AND al.acknowledged_at >= $2 AND al.acknowledged_at < $3 AND ($4::uuid IS NULL OR al.order_id = $4)
       ) x WHERE ($5::timestamptz IS NULL OR x.at < $5) ORDER BY x.at DESC LIMIT $6`,
      [actors, p.start, p.end, q.orderId ?? null, before, limit, withDrivers],
    );
    const names: Array<{ id: string; full_name: string }> = rows.length
      ? await this.ds.query(`SELECT id, full_name FROM users WHERE id = ANY($1::uuid[])`, [[...new Set(rows.map((r) => r.actor))]])
      : [];
    const nameOf = new Map(names.map((n) => [n.id, n.full_name]));
    return {
      period: { from: p.from, to: p.to },
      items: rows.map((r) => ({ at: r.at, actorId: r.actor, actorName: nameOf.get(r.actor) ?? null, kind: r.kind, action: r.action, detail: r.detail, orderId: r.order_id, orderNumber: r.order_number })),
      nextBefore: rows.length === limit ? rows[rows.length - 1].at : null,
    };
  }

  // ================================================================== schedules and targets

  // ------------------------------------------------------------------ named shifts (owner feedback 2026-12-09)

  private async requireSchedules(viewer: Viewer): Promise<{ rank: number }> {
    const s = await this.scope(viewer);
    if (!s.schedules) throw new ForbiddenException({ message: 'You do not have access to staff schedules.', details: { code: 'SCHEDULES_ACCESS_REQUIRED' } });
    return { rank: s.rank };
  }

  async listShiftTypes(viewer: Viewer): Promise<ShiftType[]> {
    await this.requireSchedules(viewer);
    return this.readShiftTypes();
  }

  private async readShiftTypes(): Promise<ShiftType[]> {
    const rows: Array<Record<string, any>> = await this.ds.query(
      `SELECT t.id, t.name, t.name_ar, to_char(t.start_time, 'HH24:MI') AS s, to_char(t.end_time, 'HH24:MI') AS e,
              (SELECT count(DISTINCT user_id)::int FROM staff_schedules sc WHERE sc.shift_type_id = t.id) AS people
         FROM staff_shift_types t ORDER BY t.sort_order, t.start_time, t.name`,
    );
    return rows.map((r) => ({ id: r.id, name: r.name, nameAr: r.name_ar, start: r.s, end: r.e, people: r.people }));
  }

  async saveShiftType(viewer: Viewer, id: string | null, input: { name: string; nameAr: string; start: string; end: string }): Promise<ShiftType[]> {
    await this.requireSchedules(viewer);
    const name = (input.name ?? '').trim();
    const nameAr = (input.nameAr ?? '').trim();
    if (!name || !nameAr || name.length > 60 || nameAr.length > 60) throw new BadRequestException({ message: 'Give the shift an English and an Arabic name (up to 60 letters).', details: { code: 'INVALID_SHIFT' } });
    const problem = scheduleProblem([{ weekday: 0, start: input.start, end: input.end }]);
    if (problem) throw new BadRequestException({ message: problem, details: { code: 'INVALID_SHIFT' } });
    await this.ds.transaction(async (m) => {
      await m.query(`LOCK TABLE staff_shift_types IN SHARE ROW EXCLUSIVE MODE`);
      const dup = await m.query(`SELECT 1 FROM staff_shift_types WHERE lower(name) = lower($1) AND ($2::uuid IS NULL OR id <> $2)`, [name, id]);
      if (dup.length) throw new BadRequestException({ message: 'A shift with this name already exists.', details: { code: 'SHIFT_NAME_TAKEN' } });
      if (!id) {
        await m.query(`INSERT INTO staff_shift_types (name, name_ar, start_time, end_time, updated_by_user_id) VALUES ($1, $2, $3, $4, $5)`, [name, nameAr, input.start, input.end, viewer.id]);
        return;
      }
      const done = await m.query(`UPDATE staff_shift_types SET name = $2, name_ar = $3, start_time = $4, end_time = $5, updated_by_user_id = $6, updated_at = now() WHERE id = $1 RETURNING id`, [id, name, nameAr, input.start, input.end, viewer.id]);
      if (!done.length) throw new NotFoundException({ message: 'Shift not found.', details: { code: 'SHIFT_NOT_FOUND' } });
      // Every day that uses this shift follows the new times.
      await m.query(`UPDATE staff_schedules SET start_time = $2, end_time = $3, updated_by_user_id = $4, updated_at = now() WHERE shift_type_id = $1`, [id, input.start, input.end, viewer.id]);
      // A new time can make an overnight shift run into the next day's shift for someone: refuse rather than save overlapping days.
      const people: Array<{ user_id: string }> = await m.query(`SELECT DISTINCT user_id FROM staff_schedules WHERE shift_type_id = $1`, [id]);
      for (const p of people) {
        const days: Array<{ weekday: number; s: string; e: string }> = await m.query(`SELECT weekday, to_char(start_time, 'HH24:MI') AS s, to_char(end_time, 'HH24:MI') AS e FROM staff_schedules WHERE user_id = $1`, [p.user_id]);
        if (scheduleProblem(days.map((d) => ({ weekday: Number(d.weekday), start: d.s, end: d.e })))) {
          throw new BadRequestException({ message: 'With these times this shift would overlap another shift of someone who uses it. Change their week first.', details: { code: 'SHIFT_WOULD_OVERLAP' } });
        }
      }
    });
    return this.readShiftTypes();
  }

  async deleteShiftType(viewer: Viewer, id: string): Promise<ShiftType[]> {
    await this.requireSchedules(viewer);
    const used = await this.ds.query(`SELECT 1 FROM staff_schedules WHERE shift_type_id = $1 LIMIT 1`, [id]);
    if (used.length) throw new BadRequestException({ message: 'This shift is assigned to people. Take it off their weeks first.', details: { code: 'SHIFT_IN_USE' } });
    try {
      await this.ds.query(`DELETE FROM staff_shift_types WHERE id = $1`, [id]);
    } catch (e: any) {
      // Assigned by someone else in the meantime (the link refuses the delete).
      if (e?.code === '23503') throw new BadRequestException({ message: 'This shift is assigned to people. Take it off their weeks first.', details: { code: 'SHIFT_IN_USE' } });
      throw e;
    }
    return this.readShiftTypes();
  }

  /** The week of every staff member this person may schedule (lower levels; the Super Admin: everyone). Read-only view; edits go through setWeek. */
  async scheduleGrid(viewer: Viewer) {
    const { rank } = await this.requireSchedules(viewer);
    const rows: Array<{ id: string; full_name: string; role: string; staff_level: string | null; is_active: boolean }> = await this.ds.query(
      `SELECT id, full_name, role::text AS role, staff_level, is_active FROM users WHERE role IN ('ADMIN','SUPER_ADMIN') AND deleted_at IS NULL ORDER BY full_name`,
    );
    const people = rows
      .map((r) => ({ id: r.id, name: r.full_name, level: r.role === 'SUPER_ADMIN' ? 'SUPER_ADMIN' : r.staff_level ?? 'ADMIN', rank: staffRank(r.role, r.staff_level), active: r.is_active }))
      .filter((p) => viewer.role === 'SUPER_ADMIN' || p.rank < rank)
      .sort((a, b) => Number(b.active) - Number(a.active) || b.rank - a.rank || a.name.localeCompare(b.name));
    const days: Array<{ user_id: string; weekday: number; shift_type_id: string | null; s: string; e: string }> = people.length
      ? await this.ds.query(
          `SELECT user_id, weekday, shift_type_id, to_char(start_time, 'HH24:MI') AS s, to_char(end_time, 'HH24:MI') AS e FROM staff_schedules WHERE user_id = ANY($1::uuid[]) ORDER BY weekday, start_time`,
          [people.map((p) => p.id)],
        )
      : [];
    return {
      shiftTypes: await this.readShiftTypes(),
      people: people.map((p) => ({
        id: p.id, name: p.name, level: p.level, active: p.active,
        week: days.filter((d) => d.user_id === p.id).map((d) => ({ weekday: Number(d.weekday), shiftTypeId: d.shift_type_id, start: d.s, end: d.e })),
      })),
    };
  }

  /** Replaces a person's week: at most one named shift per day (no entry = day off). Staff BELOW the editor's level only (Super Admin: anyone). */
  async setWeek(viewer: Viewer, userId: string, days: Array<{ weekday: number; shiftTypeId: string }>) {
    const { rank } = await this.requireSchedules(viewer);
    const [target] = await this.ds.query(`SELECT role::text AS role, staff_level FROM users WHERE id = $1 AND deleted_at IS NULL`, [userId]);
    const targetRank = target ? staffRank(target.role, target.staff_level) : 0;
    if (!targetRank) throw new NotFoundException({ message: 'Staff member not found.', details: { code: 'PERSON_NOT_FOUND' } });
    if (viewer.role !== 'SUPER_ADMIN' && targetRank >= rank) {
      throw new ForbiddenException({ message: 'You can set schedules only for staff below your level.', details: { code: 'STAFF_LEVEL_TOO_HIGH' } });
    }
    if (!Array.isArray(days) || new Set(days.map((d) => d.weekday)).size !== days.length) {
      throw new BadRequestException({ message: 'Choose at most one shift per day.', details: { code: 'INVALID_SCHEDULE' } });
    }
    const types = new Map((await this.readShiftTypes()).map((t) => [t.id, t]));
    const slots: ScheduleSlot[] = [];
    for (const d of days) {
      const t = types.get(d.shiftTypeId);
      if (!t) throw new BadRequestException({ message: 'Unknown shift.', details: { code: 'SHIFT_NOT_FOUND' } });
      slots.push({ weekday: d.weekday, start: t.start, end: t.end });
    }
    const problem = scheduleProblem(slots);
    if (problem) throw new BadRequestException({ message: problem === 'Two shifts overlap.' ? 'Two days overlap: an overnight shift runs into the next day\'s shift.' : problem, details: { code: 'INVALID_SCHEDULE' } });
    await this.ds.transaction(async (m) => {
      await m.query(`DELETE FROM staff_schedules WHERE user_id = $1`, [userId]);
      for (const d of days) {
        const t = types.get(d.shiftTypeId)!;
        await m.query(
          `INSERT INTO staff_schedules (user_id, weekday, start_time, end_time, shift_type_id, updated_by_user_id) VALUES ($1, $2, $3, $4, $5, $6)`,
          [userId, d.weekday, t.start, t.end, t.id, viewer.id],
        );
      }
    });
    return (await this.scheduleGrid(viewer)).people.find((p) => p.id === userId) ?? null;
  }

  async getTargets(viewer: Viewer): Promise<KpiTargets> {
    const s = await this.scope(viewer);
    if (!s.own && !s.schedules) throw new ForbiddenException({ message: 'You do not have access to performance.', details: { code: 'PERFORMANCE_ACCESS_REQUIRED' } });
    return this.targets();
  }

  async setTargets(viewer: Viewer, value: unknown): Promise<KpiTargets> {
    const s = await this.scope(viewer);
    if (!s.schedules) throw new ForbiddenException({ message: 'You do not have access to performance targets.', details: { code: 'SCHEDULES_ACCESS_REQUIRED' } });
    const problem = targetsProblem(value);
    if (problem) throw new BadRequestException({ message: problem, details: { code: 'INVALID_TARGETS' } });
    const clean = withDefaults(value);
    await this.config.set(BusinessConfigKey.STAFF_KPI_TARGETS, clean, viewer.id, 'Team performance targets (PD-028 C)');
    return clean;
  }
}
