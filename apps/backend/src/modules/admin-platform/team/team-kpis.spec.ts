import {
  DEFAULT_KPI_TARGETS, mergeIntervals, median, overlapMinutes, percent, rate, scheduleProblem, shiftPunctuality, targetsProblem, totalMinutes, withDefaults,
} from './team-kpis';

const m = (min: number) => min * 60000;

describe('team KPIs (PD-028 B, C, D)', () => {
  it('joins overlapping activity and counts minutes once', () => {
    expect(mergeIntervals([{ start: m(10), end: m(20) }, { start: m(0), end: m(12) }, { start: m(30), end: m(40) }])).toEqual([{ start: 0, end: m(20) }, { start: m(30), end: m(40) }]);
    expect(totalMinutes([{ start: 0, end: m(20) }, { start: m(10), end: m(30) }])).toBe(30);
  });

  it('measures time on the panel inside the scheduled shift', () => {
    const shift = [{ start: m(60), end: m(180) }];
    const active = [{ start: m(30), end: m(90) }, { start: m(120), end: m(240) }];
    expect(overlapMinutes(active, shift)).toBe(90);
  });

  it('marks a shift late only after the grace, and missed when there was no activity at all', () => {
    const shifts = [{ start: m(0), end: m(480) }, { start: m(1440), end: m(1920) }, { start: m(2880), end: m(3360) }];
    const active = [{ start: m(5), end: m(400) }, { start: m(1460), end: m(1900) }];
    expect(shiftPunctuality(shifts, active, 10)).toEqual({ shifts: 3, late: 1, missed: 1 });
  });

  it('does not judge a shift that has not started yet', () => {
    const later = Date.now() + m(60);
    expect(shiftPunctuality([{ start: later, end: later + m(60) }], [], 10)).toEqual({ shifts: 0, late: 0, missed: 0 });
  });

  it('median and percent', () => {
    expect(median([])).toBeNull();
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(percent(1, 3)).toBe(33.3);
    expect(percent(1, 0)).toBeNull();
  });

  it('rates against green and amber limits in the right direction', () => {
    const t = DEFAULT_KPI_TARGETS;
    expect(rate('staffAttendancePct', 95, t)).toBe('GREEN');
    expect(rate('staffAttendancePct', 80, t)).toBe('AMBER');
    expect(rate('staffAttendancePct', 50, t)).toBe('RED');
    expect(rate('driverAckSeconds', 45, t)).toBe('GREEN');
    expect(rate('driverAckSeconds', 100, t)).toBe('AMBER');
    expect(rate('driverAckSeconds', 300, t)).toBe('RED');
    expect(rate('driverAckSeconds', null, t)).toBeNull();
  });

  it('accepts the suggested targets and refuses a green limit worse than amber', () => {
    expect(targetsProblem(DEFAULT_KPI_TARGETS)).toBeNull();
    expect(targetsProblem({ ...DEFAULT_KPI_TARGETS, staffAttendancePct: { green: 70, amber: 80 } })).toMatch(/green limit/);
    expect(targetsProblem({ ...DEFAULT_KPI_TARGETS, driverAckSeconds: { green: 200, amber: 100 } })).toMatch(/green limit/);
    expect(targetsProblem({ ...DEFAULT_KPI_TARGETS, staffAlertsOnTimePct: { green: 120, amber: 80 } })).toMatch(/100/);
    expect(targetsProblem({ ...DEFAULT_KPI_TARGETS, lateGraceMinutes: -1 })).toMatch(/lateGraceMinutes/);
  });

  it('fills missing stored targets from the suggested defaults', () => {
    expect(withDefaults({ staffAttendancePct: { green: 95, amber: 85 } }).staffAttendancePct).toEqual({ green: 95, amber: 85 });
    expect(withDefaults(null)).toEqual(DEFAULT_KPI_TARGETS);
  });

  it('checks weekly schedules: times, overnight shifts and overlaps', () => {
    expect(scheduleProblem([{ weekday: 1, start: '09:00', end: '17:00' }, { weekday: 1, start: '18:00', end: '02:00' }])).toBeNull();
    expect(scheduleProblem([{ weekday: 1, start: '09:00', end: '17:00' }, { weekday: 1, start: '16:00', end: '20:00' }])).toMatch(/overlap/);
    expect(scheduleProblem([{ weekday: 1, start: '22:00', end: '06:00' }, { weekday: 2, start: '05:00', end: '09:00' }])).toMatch(/overlap/);
    expect(scheduleProblem([{ weekday: 6, start: '22:00', end: '06:00' }, { weekday: 0, start: '05:00', end: '09:00' }])).toMatch(/overlap/);
    expect(scheduleProblem([{ weekday: 1, start: '9:00', end: '17:00' }])).toMatch(/HH:MM/);
    expect(scheduleProblem([{ weekday: 7, start: '09:00', end: '17:00' }])).toMatch(/day/);
    expect(scheduleProblem([{ weekday: 1, start: '09:00', end: '09:00' }])).toMatch(/same time/);
  });
});
