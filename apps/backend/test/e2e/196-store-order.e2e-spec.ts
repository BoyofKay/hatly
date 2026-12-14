/**
 * PD-045 (owner 2026-12-14), over real HTTP against real PostgreSQL: one admin-arranged order for all stores.
 *  - before anything is arranged, a sector's stores keep today's order (newest first);
 *  - the admin saves the order from the Vendors list; with no sort chosen, each sector shows its stores in that order, and stores
 *    never arranged follow, newest first;
 *  - "Newest", "Highest rated" and "Offers" still work when the customer picks them;
 *  - only MANAGE_VENDORS may arrange; an id that is not a store is refused and nothing changes.
 */
import { bootWorld, World } from './support/world';
import { Scenario, expectData } from './support/actors';
import { Permission } from '../../src/modules/permissions/permission.enum';

describe('E2E — PD-045 admin-arranged store order', () => {
  let world: World;
  let s: Scenario;
  let sectorA: string;
  let sectorB: string;
  const v: Record<string, { vendorId: string; branchId: string }> = {};

  const listed = async (sectorId: string, sort?: string) =>
    expectData<any[]>(await world.api('get', '/vendors', { query: { sectorId, limit: '50', ...(sort ? { sort } : {}) } })).map((x) => x.vendorName ?? x.name);
  const names = (rows: any[]) => rows.map((x) => x.name);

  beforeAll(async () => {
    world = await bootWorld();
    s = new Scenario(world);
    const area = await s.serviceArea({ radiusMeters: 50000 });
    sectorA = (await s.sector('Restaurants A')).id;
    sectorB = (await s.sector('Pharmacy B')).id;
    // created in this order, so "newest first" is Delta, Gamma, Beta, Alpha
    for (const [name, sector] of [['Alpha', sectorA], ['Beta', sectorA], ['Gamma', sectorA], ['Delta', sectorB]] as const) {
      v[name] = await s.vendor({ name, serviceAreaId: area.id, lat: 30.3, lng: 31.5 });
      await s.assignSector(v[name] as any, sector);
    }
  });

  it('nothing arranged yet: newest first, as before', async () => {
    expect(await listed(sectorA)).toEqual(['Gamma', 'Beta', 'Alpha']);
  });

  it('the admin order is the default in every sector; unarranged stores follow newest first; picked sorts still work', async () => {
    const admin = await s.admin([Permission.MANAGE_VENDORS], 'Store Arranger');
    // one order for all stores (across sectors); Beta is left out → not arranged
    const saved = expectData<any[]>(await world.api('post', '/admin/vendors/reorder', { token: admin.accessToken, body: { ids: [v.Delta.vendorId, v.Alpha.vendorId, v.Gamma.vendorId] } }), 201);
    expect(names(saved).slice(0, 3)).toEqual(['Delta', 'Alpha', 'Gamma']);
    expect(saved.slice(0, 3).map((x) => x.displayOrder)).toEqual([1, 2, 3]);

    expect(await listed(sectorA)).toEqual(['Alpha', 'Gamma', 'Beta']);
    expect(await listed(sectorB)).toEqual(['Delta']);
    expect(await listed(sectorA, 'newest')).toEqual(['Gamma', 'Beta', 'Alpha']);
    expect((await world.api('get', '/vendors', { query: { sectorId: sectorA, sort: 'offers' } })).status).toBe(200);
    expect((await world.api('get', '/vendors', { query: { sectorId: sectorA, sort: 'highestRated' } })).status).toBe(200);

    // the admin list shows the same order (arranged first)
    const adminList = names(expectData<any[]>(await world.api('get', '/admin/vendors', { token: admin.accessToken })));
    expect(adminList.slice(0, 3)).toEqual(['Delta', 'Alpha', 'Gamma']);

    // a later save that leaves a store out turns it back to "not arranged"
    expectData(await world.api('post', '/admin/vendors/reorder', { token: admin.accessToken, body: { ids: [v.Beta.vendorId, v.Alpha.vendorId] } }), 201);
    expect(await listed(sectorA)).toEqual(['Beta', 'Alpha', 'Gamma']);
  });

  it('only MANAGE_VENDORS may arrange; an unknown id is refused and nothing changes', async () => {
    const viewer = await s.admin([Permission.VIEW_ORDERS], 'Not Arranger');
    expect((await world.api('post', '/admin/vendors/reorder', { token: viewer.accessToken, body: { ids: [v.Gamma.vendorId] } })).status).toBe(403);
    const admin = await s.admin([Permission.MANAGE_VENDORS], 'Store Arranger 2');
    const res = await world.api('post', '/admin/vendors/reorder', { token: admin.accessToken, body: { ids: [v.Gamma.vendorId, '00000000-0000-4000-8000-000000000000'] } });
    expect(res.status).toBe(400);
    expect(await listed(sectorA)).toEqual(['Beta', 'Alpha', 'Gamma']);
  });
});
