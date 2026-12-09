import { TeamMonitoringService } from './team-monitoring.service';

const USERS = [
  { id: 'sup', full_name: 'Super', role: 'SUPER_ADMIN', staff_level: null },
  { id: 'adm', full_name: 'Admin', role: 'ADMIN', staff_level: 'ADMIN' },
  { id: 'sv1', full_name: 'Supervisor 1', role: 'ADMIN', staff_level: 'OPS_SUPERVISOR' },
  { id: 'sv2', full_name: 'Supervisor 2', role: 'ADMIN', staff_level: 'OPS_SUPERVISOR' },
  { id: 'tm1', full_name: 'Team 1', role: 'ADMIN', staff_level: 'OPS_TEAM' },
];

function build(grants: Record<string, string[]>) {
  const query = jest.fn(async (sql: string, params: any[] = []) => {
    if (sql.includes('SELECT role::text AS role, staff_level FROM users WHERE id = $1')) return USERS.filter((u) => u.id === params[0]);
    if (sql.includes('FROM users') && sql.includes("role IN ('ADMIN','SUPER_ADMIN')")) return USERS;
    if (sql.includes('FROM drivers WHERE user_id')) return [];
    return [];
  });
  const ds = { query, transaction: jest.fn(async (cb: any) => cb({ query })) };
  const permissions = { actorHolds: jest.fn(async (u: any, p: string) => u.role === 'SUPER_ADMIN' || (grants[u.id] ?? []).includes(p)) };
  return { svc: new TeamMonitoringService(ds as any, permissions as any, { get: async (_k: string, d: unknown) => d } as any), query };
}

describe('Team performance access (PD-028 D)', () => {
  it('with "own performance" only, a staff member sees only themselves', async () => {
    const { svc } = build({ sv1: ['VIEW_OWN_PERFORMANCE'] });
    expect((await svc.visibleStaff({ id: 'sv1', role: 'ADMIN' })).staff.map((s) => s.id)).toEqual(['sv1']);
  });

  it('with "team performance", only LOWER levels are added — never the same level or above', async () => {
    const { svc } = build({ sv1: ['VIEW_TEAM_PERFORMANCE'] });
    expect((await svc.visibleStaff({ id: 'sv1', role: 'ADMIN' })).staff.map((s) => s.id)).toEqual(['sv1', 'tm1']);
  });

  it('the Super Admin sees everyone', async () => {
    const { svc } = build({});
    expect((await svc.visibleStaff({ id: 'sup', role: 'SUPER_ADMIN' })).staff.map((s) => s.id).sort()).toEqual(USERS.map((u) => u.id).sort());
  });

  it('without either permission access is refused', async () => {
    const { svc } = build({});
    await expect(svc.visibleStaff({ id: 'tm1', role: 'ADMIN' })).rejects.toMatchObject({ status: 403 });
  });

  it('activity of a colleague at the same level is refused as not found', async () => {
    const { svc } = build({ sv1: ['VIEW_TEAM_PERFORMANCE'] });
    await expect(svc.activity({ id: 'sv1', role: 'ADMIN' }, { userId: 'sv2' })).rejects.toMatchObject({ status: 404 });
  });

  it('schedules can be set only for lower levels', async () => {
    const { svc } = build({ adm: ['MANAGE_STAFF_SCHEDULES'] });
    await expect(svc.setWeek({ id: 'adm', role: 'ADMIN' }, 'adm', [])).rejects.toMatchObject({ status: 403 });
    await expect(svc.setWeek({ id: 'adm', role: 'ADMIN' }, 'sup', [])).rejects.toMatchObject({ status: 403 });
    await expect(svc.setWeek({ id: 'adm', role: 'ADMIN' }, 'sv1', [{ weekday: 1, shiftTypeId: 'x' }, { weekday: 1, shiftTypeId: 'y' }])).rejects.toMatchObject({ status: 400 });
  });

  it('the schedule view lists only lower levels (Super Admin: everyone)', async () => {
    const { svc } = build({ sv1: ['MANAGE_STAFF_SCHEDULES'] });
    expect((await svc.scheduleGrid({ id: 'sv1', role: 'ADMIN' })).people.map((p) => p.id)).toEqual(['tm1']);
    expect((await svc.scheduleGrid({ id: 'sup', role: 'SUPER_ADMIN' })).people).toHaveLength(USERS.length);
  });

  it('a shift with an unknown shift id is refused', async () => {
    const { svc } = build({ adm: ['MANAGE_STAFF_SCHEDULES'] });
    await expect(svc.setWeek({ id: 'adm', role: 'ADMIN' }, 'tm1', [{ weekday: 2, shiftTypeId: 'nope' }])).rejects.toMatchObject({ status: 400 });
  });

  it('schedules need the schedules permission', async () => {
    const { svc } = build({ adm: ['VIEW_TEAM_PERFORMANCE'] });
    await expect(svc.setWeek({ id: 'adm', role: 'ADMIN' }, 'tm1', [])).rejects.toMatchObject({ status: 403 });
    await expect(svc.saveShiftType({ id: 'adm', role: 'ADMIN' }, null, { name: 'Morning', nameAr: 'صباحي', start: '09:00', end: '17:00' })).rejects.toMatchObject({ status: 403 });
    await expect(svc.scheduleGrid({ id: 'adm', role: 'ADMIN' })).rejects.toMatchObject({ status: 403 });
  });

  it('driver KPIs need team performance', async () => {
    const { svc } = build({ tm1: ['VIEW_OWN_PERFORMANCE'] });
    await expect(svc.driverKpis({ id: 'tm1', role: 'ADMIN' })).rejects.toMatchObject({ status: 403 });
  });
});
