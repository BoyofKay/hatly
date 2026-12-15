/**
 * Owner 2026-12-15, over real HTTP: one action opens or closes every active store branch; an inactive branch is left alone; only staff
 * with "Open or close branches" may do it.
 */
import { bootWorld, World } from './support/world';
import { Scenario, Actor, expectData } from './support/actors';

describe('E2E — open / close all stores at once', () => {
  let world: World;
  let s: Scenario;
  let superAdmin: Actor;

  beforeAll(async () => {
    world = await bootWorld();
    s = new Scenario(world);
    superAdmin = await s.superAdmin();
  });
  afterAll(async () => {
    await world?.close();
  });

  const branch = async (id: string) => expectData<any>(await world.api('get', `/admin/vendor-branches/${id}`, { token: superAdmin.accessToken }));

  it('closes and reopens every active branch; an inactive branch is not opened; the summary follows', async () => {
    const area = await s.serviceArea();
    const a = await s.vendor({ name: 'All-close A', serviceAreaId: area.id, lat: 30.421, lng: 31.561 });
    const b = await s.vendor({ name: 'All-close B', serviceAreaId: area.id, lat: 30.422, lng: 31.562 });
    const off = await s.vendor({ name: 'All-close Off', serviceAreaId: area.id, lat: 30.423, lng: 31.563 });
    expectData(await world.api('patch', `/admin/vendor-branches/${off.branchId}/close`, { token: superAdmin.accessToken }));
    expectData(await world.api('patch', `/admin/vendor-branches/${off.branchId}/deactivate`, { token: superAdmin.accessToken }));

    const closed = expectData<any>(await world.api('patch', '/admin/vendor-branches/open-all', { token: superAdmin.accessToken, body: { open: false } }));
    expect(closed.changed).toBeGreaterThanOrEqual(2);
    expect(closed.open).toBe(0);
    expect((await branch(a.branchId)).isOpen).toBe(false);
    expect((await branch(b.branchId)).isOpen).toBe(false);
    const summary = expectData<any>(await world.api('get', '/admin/vendor-branches/open-summary', { token: superAdmin.accessToken }));
    expect(summary).toMatchObject({ open: 0 });
    expect(summary.active).toBe(closed.active);

    const opened = expectData<any>(await world.api('patch', '/admin/vendor-branches/open-all', { token: superAdmin.accessToken, body: { open: true } }));
    expect(opened.open).toBe(opened.active);
    expect((await branch(a.branchId)).isOpen).toBe(true);
    expect((await branch(off.branchId)).isOpen).toBe(false); // inactive: left as it is
    // a repeat changes nothing
    expect(expectData<any>(await world.api('patch', '/admin/vendor-branches/open-all', { token: superAdmin.accessToken, body: { open: true } })).changed).toBe(0);
  });

  it('needs the "open or close branches" permission and a true / false value', async () => {
    const plain = await s.admin([]);
    expect((await world.api('patch', '/admin/vendor-branches/open-all', { token: plain.accessToken, body: { open: false } })).status).toBe(403);
    expect((await world.api('get', '/admin/vendor-branches/open-summary', { token: plain.accessToken })).status).toBe(403);
    expect((await world.api('patch', '/admin/vendor-branches/open-all', { token: superAdmin.accessToken, body: { open: 'no' } })).status).toBe(400);
  });
});
