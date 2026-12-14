/**
 * PD-022 (owner decisions 2026-12-05), over real HTTP and a real database:
 *  A — a discount for chosen stores is a Store offer: a new promotion for chosen stores is refused; one made earlier keeps working and
 *      can still be edited.
 *  B — a branch can be marked "has its own drivers"; it starts unchecked and changes nothing else yet.
 *  E — a campaign can include codes / deals / vouchers: it switches on the ones it started at its start and off at its end, never touching
 *      one that was already running, and reports their uses.
 */
import { bootWorld, World } from './support/world';
import { Scenario, Actor, VendorFixture, expectData } from './support/actors';
import { Permission } from '../../src/modules/permissions/permission.enum';
import { MarketingService } from '../../src/modules/admin-platform/marketing/marketing.service';

describe('E2E — discounts and vouchers revamp (PD-022)', () => {
  let world: World;
  let s: Scenario;
  let ops: Actor;
  let vendor: VendorFixture;
  const day = 86_400_000;
  const deal = (extra: Record<string, unknown>) => ({
    name: 'Deal', nameAr: 'خصم', kind: 'AUTOMATIC', target: 'ITEMS', discountType: 'PERCENTAGE', discountValue: 10, scopeType: 'ALL',
    startsAt: new Date(Date.now() - day).toISOString(), endsAt: new Date(Date.now() + 30 * day).toISOString(), ...extra,
  });
  const promoActive = async (id: string) => (await world.ds.query(`SELECT is_active FROM promotions WHERE id = $1`, [id]))[0].is_active;
  const tickUntil = async (id: string, status: string) => {
    for (let i = 0; i < 30; i++) {
      await world.app.get(MarketingService).tick();
      if ((await world.ds.query(`SELECT status FROM campaigns WHERE id = $1`, [id]))[0].status === status) return;
      await new Promise((r) => setTimeout(r, 100));
    }
  };

  beforeAll(async () => {
    world = await bootWorld();
    s = new Scenario(world);
    ops = await s.superAdmin();
    const area = await s.serviceArea({ radiusMeters: 50000 });
    vendor = await s.vendor({ name: 'Revamp Store', serviceAreaId: area.id, lat: 30.421, lng: 31.561 });
  });
  afterAll(async () => {
    try {
      expect(world.unhandledServerErrors()).toEqual([]);
    } finally {
      await world.close();
    }
  });

  it('A (PD-047 amends PD-022 A): codes and deals may again be for chosen stores; unknown stores and an empty choice are refused', async () => {
    const other2 = await s.vendor({ name: 'Revamp Store 2', serviceAreaId: (await s.serviceArea({ radiusMeters: 50000 })).id, lat: 30.422, lng: 31.562 });
    const made = expectData<any>(await world.api('post', '/admin/promotions', { token: ops.accessToken, body: deal({ name: 'Store deal', scopeType: 'BRANCHES', scopeIds: [vendor.branchId] }) }), 201);
    expect(made).toMatchObject({ scopeType: 'BRANCHES', scopeIds: [vendor.branchId], appliesHatlyService: false, appliesWasallyService: false });
    const other = expectData<any>(await world.api('post', '/admin/promotions', { token: ops.accessToken, body: deal({ name: 'All stores' }) }), 201);
    expect(other).toMatchObject({ appliesHatlyService: true, appliesWasallyService: true }); // as before: all stores also covers the services
    const switched = expectData<any>(await world.api('put', `/admin/promotions/${other.id}`, { token: ops.accessToken, body: deal({ name: 'All stores', scopeType: 'BRANCHES', scopeIds: [vendor.branchId], appliesHatlyService: true }) }));
    expect(switched).toMatchObject({ scopeType: 'BRANCHES', appliesHatlyService: true, appliesWasallyService: false });
    const unknown = await world.api('post', '/admin/promotions', { token: ops.accessToken, body: deal({ scopeType: 'BRANCHES', scopeIds: ['00000000-0000-4000-8000-000000000000'] }) });
    expect(JSON.stringify(unknown.body)).toContain('PROMO_SCOPE_INVALID');
    const nothing = await world.api('post', '/admin/promotions', { token: ops.accessToken, body: deal({ scopeType: 'NONE', appliesHatlyService: false, appliesWasallyService: false }) });
    expect(JSON.stringify(nothing.body)).toContain('PROMO_SCOPE_EMPTY');
    const itemsOnServices = await world.api('post', '/admin/promotions', { token: ops.accessToken, body: deal({ scopeType: 'NONE', appliesWasallyService: true }) });
    expect(JSON.stringify(itemsOnServices.body)).toContain('PROMO_SERVICES_FEE_ONLY'); // no item price on Hatly / Wasaly requests
    const outside = await world.api('post', '/admin/promotions', { token: ops.accessToken, body: deal({ scopeType: 'BRANCHES', scopeIds: [vendor.branchId], storeShares: [{ vendorBranchId: other2.branchId, sharePercent: 50 }] }) });
    expect(JSON.stringify(outside.body)).toContain('PROMO_STORE_SHARE_OUT_OF_SCOPE');
    const servicesOnly = expectData<any>(await world.api('post', '/admin/promotions', { token: ops.accessToken, body: deal({ name: 'Wasaly only', target: 'DELIVERY_FEE', scopeType: 'NONE', appliesWasallyService: true, appliesHatlyService: false }) }), 201);
    expect(servicesOnly).toMatchObject({ scopeType: 'NONE', scopeIds: [], appliesWasallyService: true, appliesHatlyService: false });
    await world.ds.query(`UPDATE promotions SET is_active = false WHERE id = ANY($1)`, [[made.id, other.id, servicesOnly.id]]);
  });

  it('B: "has its own drivers" starts unchecked and can be set on the branch', async () => {
    const [before] = await world.ds.query(`SELECT has_own_drivers FROM vendor_branches WHERE id = $1`, [vendor.branchId]);
    expect(before.has_own_drivers).toBe(false);
    const b = expectData<any>(await world.api('patch', `/admin/vendor-branches/${vendor.branchId}`, { token: ops.accessToken, body: { hasOwnDrivers: true } }));
    expect(b.hasOwnDrivers).toBe(true);
    expect((await world.api('patch', `/admin/vendor-branches/${vendor.branchId}`, { token: ops.accessToken, body: { hasOwnDrivers: 'yes' } })).status).toBe(400);
    expectData(await world.api('patch', `/admin/vendor-branches/${vendor.branchId}`, { token: ops.accessToken, body: { hasOwnDrivers: false } }));
  });

  it('E: a campaign switches ITS codes/deals on and off on its dates, leaves a running one alone, and counts their uses', async () => {
    const planner = await s.admin([Permission.MANAGE_CAMPAIGNS, Permission.MANAGE_OFFERS, Permission.MARKETING_VIEW]);
    const approver = await s.admin([Permission.CAMPAIGN_APPROVE, Permission.MARKETING_VIEW]);
    const paused = expectData<any>(await world.api('post', '/admin/promotions', { token: ops.accessToken, body: deal({ name: 'Weekend code', kind: 'CODE', code: 'WEEKEND22' }) }), 201);
    expectData(await world.api('patch', `/admin/promotions/${paused.id}/active`, { token: ops.accessToken, body: { active: false } }));
    const running = expectData<any>(await world.api('post', '/admin/promotions', { token: ops.accessToken, body: deal({ name: 'Always on' }) }), 201);

    const camp = expectData<any>(await world.api('post', '/admin/campaigns', { token: planner.accessToken, body: { nameEn: 'Weekend', nameAr: 'الويكند', startsAt: new Date(Date.now() + 60_000).toISOString(), endsAt: new Date(Date.now() + 3_600_000).toISOString() } }), 201);
    expect((await world.api('put', `/admin/campaigns/${camp.id}/items`, { token: planner.accessToken, body: { items: [{ type: 'PROMOTION', id: '00000000-0000-4000-8000-000000000000' }] } })).status).toBe(404);
    const withItems = expectData<any>(await world.api('put', `/admin/campaigns/${camp.id}/items`, { token: planner.accessToken, body: { items: [{ type: 'PROMOTION', id: paused.id }, { type: 'PROMOTION', id: running.id }] } }));
    expect(withItems.items.map((i: any) => i.label).sort()).toEqual(['Always on', 'Weekend code']);
    expectData(await world.api('post', `/admin/campaigns/${camp.id}/submit`, { token: planner.accessToken }), 201);
    expectData(await world.api('post', `/admin/campaigns/${camp.id}/approve`, { token: approver.accessToken }), 201);

    await world.ds.query(`UPDATE campaigns SET starts_at = now() - interval '1 minute' WHERE id = $1`, [camp.id]);
    await tickUntil(camp.id, 'RUNNING');
    expect(await promoActive(paused.id)).toBe(true);
    expect(await promoActive(running.id)).toBe(true);

    const perf = expectData<any>(await world.api('get', `/admin/campaigns/${camp.id}/performance`, { token: approver.accessToken }));
    expect(perf.promotions).toEqual({ uses: 0, reversed: 0, netDiscountMinor: 0 });

    await world.ds.query(`UPDATE campaigns SET ends_at = now() - interval '1 second' WHERE id = $1`, [camp.id]);
    await tickUntil(camp.id, 'COMPLETED');
    expect(await promoActive(paused.id)).toBe(false); // the campaign started it → switched off again
    expect(await promoActive(running.id)).toBe(true); // already running before → untouched
  });
});
