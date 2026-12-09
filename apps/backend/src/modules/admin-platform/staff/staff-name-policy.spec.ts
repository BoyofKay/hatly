import { hideStaffNames, staffNameFilter, staffNameVisible, staffRank, STAFF_RANK } from './staff-name-policy';

const users: Record<string, { id: string; role: string; staff_level: string | null }> = {
  sa: { id: 'sa', role: 'SUPER_ADMIN', staff_level: null },
  ad: { id: 'ad', role: 'ADMIN', staff_level: 'ADMIN' },
  ad2: { id: 'ad2', role: 'ADMIN', staff_level: null },
  sup: { id: 'sup', role: 'ADMIN', staff_level: 'OPS_SUPERVISOR' },
  sup2: { id: 'sup2', role: 'ADMIN', staff_level: 'OPS_SUPERVISOR' },
  team: { id: 'team', role: 'ADMIN', staff_level: 'OPS_TEAM' },
  store: { id: 'store', role: 'VENDOR', staff_level: null },
  drv: { id: 'drv', role: 'DRIVER', staff_level: null },
};
const query = async (_sql: string, params?: unknown[]) => ((params?.[0] as string[]) ?? []).map((id) => users[id]).filter(Boolean);

async function sees(viewer: string, actor: string): Promise<boolean> {
  const f = await staffNameFilter(query, { id: viewer, role: users[viewer].role }, [actor]);
  const shown = f(actor, 'Name');
  return shown === 'Name' || shown === 'Hatly – Name';
}

describe('staff name policy (PD-028 A)', () => {
  it('ranks staff levels; a staff account without a level is an Admin', () => {
    expect(staffRank('SUPER_ADMIN', null)).toBe(STAFF_RANK.SUPER_ADMIN);
    expect(staffRank('ADMIN', null)).toBe(STAFF_RANK.ADMIN);
    expect(staffRank('ADMIN', 'OPS_TEAM')).toBe(STAFF_RANK.OPS_TEAM);
    expect(staffRank('VENDOR', null)).toBe(0);
  });

  it('the Super Admin sees everyone', async () => {
    for (const a of ['ad', 'sup', 'team', 'sa']) expect(await sees('sa', a)).toBe(true);
  });

  it('a supervisor sees lower levels and themselves, never the same or a higher level', async () => {
    expect(await sees('sup', 'team')).toBe(true);
    expect(await sees('sup', 'sup')).toBe(true);
    expect(await sees('sup', 'sup2')).toBe(false);
    expect(await sees('sup', 'ad')).toBe(false);
    expect(await sees('sup', 'sa')).toBe(false);
  });

  it('an admin sees supervisors and the team, not another admin', async () => {
    expect(await sees('ad', 'sup')).toBe(true);
    expect(await sees('ad', 'team')).toBe(true);
    expect(await sees('ad', 'ad2')).toBe(false);
  });

  it('the team sees only themselves', async () => {
    expect(await sees('team', 'team')).toBe(true);
    expect(await sees('team', 'sup')).toBe(false);
  });

  it('stores and drivers never see staff names, but names of non-staff are untouched', async () => {
    expect(await sees('store', 'team')).toBe(false);
    expect(await sees('drv', 'sa')).toBe(false);
    expect(await sees('team', 'store')).toBe(true);
    expect(await sees('store', 'drv')).toBe(true);
  });

  it('no viewer hides staff names; a system action (no actor) keeps its label', async () => {
    const f = await staffNameFilter(query, null, ['team', null]);
    expect(f('team', 'Name')).toBe('Hatly');
    expect(f(null, 'System')).toBe('System');
    expect(staffNameVisible(null, { id: 'x', role: 'DRIVER', rank: 0 })).toBe(true);
  });

  it('hideStaffNames uses the signed-in caller from the request context, and hides everything without one', async () => {
    const rows = () => [{ by: 'team', name: 'Team member' }, { by: 'store', name: 'Store staff' }, { by: null, name: 'System' }];
    const asSupervisor = { get: () => ({ viewer: { id: 'sup', role: 'ADMIN' } }) };
    expect((await hideStaffNames(query, asSupervisor, rows(), [['by', 'name']])).map((r) => r.name)).toEqual(['Hatly – Team member', 'Store staff', 'System']);
    const asStore = { get: () => ({ viewer: { id: 'store', role: 'VENDOR' } }) };
    expect((await hideStaffNames(query, asStore, rows(), [['by', 'name']])).map((r) => r.name)).toEqual(['Hatly', 'Store staff', 'System']);
    expect((await hideStaffNames(query, undefined, rows(), [['by', 'name']])).map((r) => r.name)).toEqual(['Hatly', 'Store staff', 'System']);
  });

  it('without a name given, the filter returns the person\'s own name when visible', async () => {
    const withNames = async (_sql: string, params?: unknown[]) => (await query(_sql, params)).map((u: any) => ({ ...u, full_name: u.id.toUpperCase() }));
    const f = await staffNameFilter(withNames, { id: 'ad', role: 'ADMIN' }, ['team', 'ad2']);
    expect(f('team')).toBe('Hatly – TEAM');
    expect(f('ad2')).toBe('Hatly');
  });

  it('a staff viewer whose own account cannot be read sees no staff names (fail closed)', async () => {
    const f = await staffNameFilter(query, { id: 'ghost', role: 'ADMIN' }, ['team']);
    expect(f('team', 'Name')).toBe('Hatly');
  });
});
