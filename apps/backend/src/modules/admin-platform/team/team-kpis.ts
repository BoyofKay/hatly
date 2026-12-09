/**
 * PD-028 B, C, D (owner decisions 2026-12-09): the pure arithmetic behind the Team performance screen — time on the panel against the
 * shift schedule, and green / amber / red ratings against targets the owner can edit. No database access here (unit-tested alone).
 */

export interface Interval { start: number; end: number } // epoch milliseconds, end > start

/** Sorted, non-overlapping copy of the intervals (touching ones are joined). */
export function mergeIntervals(list: Interval[]): Interval[] {
  const sorted = list.filter((i) => i.end > i.start).sort((a, b) => a.start - b.start);
  const out: Interval[] = [];
  for (const i of sorted) {
    const last = out[out.length - 1];
    if (last && i.start <= last.end) last.end = Math.max(last.end, i.end);
    else out.push({ ...i });
  }
  return out;
}

export function totalMinutes(list: Interval[]): number {
  return Math.round(mergeIntervals(list).reduce((sum, i) => sum + (i.end - i.start), 0) / 60000);
}

/** Minutes covered by both sets of intervals. */
export function overlapMinutes(a: Interval[], b: Interval[]): number {
  const x = mergeIntervals(a);
  const y = mergeIntervals(b);
  let i = 0;
  let j = 0;
  let ms = 0;
  while (i < x.length && j < y.length) {
    const start = Math.max(x[i].start, y[j].start);
    const end = Math.min(x[i].end, y[j].end);
    if (end > start) ms += end - start;
    if (x[i].end < y[j].end) i++;
    else j++;
  }
  return Math.round(ms / 60000);
}

/** How a staff member's activity compares with each scheduled shift: started late (after the grace) or missed it entirely. */
export function shiftPunctuality(shifts: Interval[], activity: Interval[], lateGraceMinutes: number): { shifts: number; late: number; missed: number } {
  const acts = mergeIntervals(activity);
  let late = 0;
  let missed = 0;
  let counted = 0;
  const now = Date.now();
  for (const s of shifts) {
    if (s.start > now) continue; // a shift that has not begun yet is not judged
    counted++;
    const first = acts.find((a) => a.end > s.start && a.start < s.end);
    if (!first) missed++;
    else if (first.start > s.start + lateGraceMinutes * 60000) late++;
  }
  return { shifts: counted, late, missed };
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const v = [...values].sort((a, b) => a - b);
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

export function percent(part: number, whole: number): number | null {
  return whole > 0 ? Math.round((part / whole) * 1000) / 10 : null;
}

// ------------------------------------------------------------------ targets

export type Rating = 'GREEN' | 'AMBER' | 'RED';

/** Each KPI with a target: whether a higher value is better, and the suggested starting limits (owner: "just suggest, I edit later"). */
export const KPI_DEFINITIONS = {
  staffAttendancePct: { higherIsBetter: true, green: 90, amber: 75, unit: '%' },
  staffLateShifts: { higherIsBetter: false, green: 0, amber: 2, unit: 'shifts' },
  staffAlertAckMinutes: { higherIsBetter: false, green: 2, amber: 5, unit: 'min' },
  staffAlertsOnTimePct: { higherIsBetter: true, green: 90, amber: 75, unit: '%' },
  driverResponseRatePct: { higherIsBetter: true, green: 90, amber: 75, unit: '%' },
  driverAckSeconds: { higherIsBetter: false, green: 60, amber: 120, unit: 's' },
  driverDeliveryMinutes: { higherIsBetter: false, green: 25, amber: 35, unit: 'min' },
} as const;

export type KpiKey = keyof typeof KPI_DEFINITIONS;
export type KpiTargets = Record<KpiKey, { green: number; amber: number }> & { alertOnTimeMinutes: number; lateGraceMinutes: number };

export const DEFAULT_KPI_TARGETS: KpiTargets = {
  ...(Object.fromEntries(Object.entries(KPI_DEFINITIONS).map(([k, d]) => [k, { green: d.green, amber: d.amber }])) as Record<KpiKey, { green: number; amber: number }>),
  alertOnTimeMinutes: 5, // an alert counts as "on time" when acknowledged within this
  lateGraceMinutes: 10, // starting a shift up to this late is not "late"
};

/** Stored targets merged over the defaults, so a target added later always has a value. */
export function withDefaults(stored: unknown): KpiTargets {
  const s = (stored && typeof stored === 'object' ? stored : {}) as Partial<KpiTargets>;
  const out = { ...DEFAULT_KPI_TARGETS } as KpiTargets;
  for (const k of Object.keys(KPI_DEFINITIONS) as KpiKey[]) {
    const v = s[k];
    if (v && typeof v.green === 'number' && typeof v.amber === 'number') out[k] = { green: v.green, amber: v.amber };
  }
  if (typeof s.alertOnTimeMinutes === 'number') out.alertOnTimeMinutes = s.alertOnTimeMinutes;
  if (typeof s.lateGraceMinutes === 'number') out.lateGraceMinutes = s.lateGraceMinutes;
  return out;
}

/** Why a set of targets is refused, or null when it is valid (green must be the better side of amber). */
export function targetsProblem(t: unknown): string | null {
  if (!t || typeof t !== 'object') return 'Targets must be an object.';
  const v = t as Record<string, any>;
  for (const [k, d] of Object.entries(KPI_DEFINITIONS)) {
    const x = v[k];
    if (!x || !Number.isFinite(x.green) || !Number.isFinite(x.amber) || x.green < 0 || x.amber < 0) return `${k}: green and amber must be numbers of 0 or more.`;
    if (d.unit === '%' && (x.green > 100 || x.amber > 100)) return `${k}: a percentage cannot be above 100.`;
    if (d.higherIsBetter ? x.green < x.amber : x.green > x.amber) return `${k}: the green limit must be better than the amber limit.`;
  }
  for (const k of ['alertOnTimeMinutes', 'lateGraceMinutes']) {
    if (!Number.isInteger(v[k]) || v[k] < 0 || v[k] > 240) return `${k} must be a whole number of minutes from 0 to 240.`;
  }
  return null;
}

export function rate(key: KpiKey, value: number | null, targets: KpiTargets): Rating | null {
  if (value === null || value === undefined) return null;
  const { higherIsBetter } = KPI_DEFINITIONS[key];
  const { green, amber } = targets[key];
  if (higherIsBetter) return value >= green ? 'GREEN' : value >= amber ? 'AMBER' : 'RED';
  return value <= green ? 'GREEN' : value <= amber ? 'AMBER' : 'RED';
}

// ------------------------------------------------------------------ schedules

export interface ScheduleSlot { weekday: number; start: string; end: string } // weekday 0 = Sunday; "HH:MM" Cairo time

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/** Why a weekly schedule is refused, or null. Overnight shifts (end before start) run into the next day. Slots may not overlap. */
export function scheduleProblem(slots: ScheduleSlot[]): string | null {
  if (!Array.isArray(slots) || slots.length > 28) return 'A schedule has at most 28 shifts a week.';
  const week = 7 * 1440;
  const spans: Array<[number, number]> = [];
  for (const s of slots) {
    if (!Number.isInteger(s?.weekday) || s.weekday < 0 || s.weekday > 6) return 'Each shift needs a day of the week.';
    if (!TIME.test(s.start) || !TIME.test(s.end)) return 'Times must be written as HH:MM.';
    if (s.start === s.end) return 'A shift cannot start and end at the same time.';
    const a = s.weekday * 1440 + toMin(s.start);
    let b = s.weekday * 1440 + toMin(s.end);
    if (b <= a) b += 1440;
    spans.push([a, b]);
  }
  const all = spans.flatMap(([a, b]) => (b > week ? [[a, week], [0, b - week]] : [[a, b]])).sort((x, y) => x[0] - y[0]);
  for (let i = 1; i < all.length; i++) if (all[i][0] < all[i - 1][1]) return 'Two shifts overlap.';
  return null;
}
