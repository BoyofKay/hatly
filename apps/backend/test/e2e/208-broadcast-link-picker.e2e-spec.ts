/**
 * Owner 2026-12-23: the broadcast "Opens" box becomes a picker. The server accepts the new closed links (a store category, Hatly, Wasaly,
 * my addresses, all offers), lists stores / sectors / categories / items for the picker (marketing permission only, names and ids only)
 * and says in words what a link opens.
 */
import { bootWorld, World } from './support/world';
import { Actor, Scenario, VendorFixture, expectData } from './support/actors';
import { Permission } from '../../src/modules/permissions/permission.enum';

describe('E2E — broadcast link picker', () => {
  let world: World;
  let s: Scenario;
  let marketer: Actor;
  let v: VendorFixture;
  let item: { id: string };
  let sector: { id: string };
  let audienceId: string;
  const get = (a: Actor, p: string, query: Record<string, string> = {}) => world.api('get', `${p}?${new URLSearchParams(query)}`, { token: a.accessToken });
  const draft = (link: string) =>
    world.api('post', '/admin/broadcasts', {
      token: marketer.accessToken,
      body: { titleEn: 'Hi', titleAr: 'أهلًا', bodyEn: 'Have a look.', bodyAr: 'شوف.', audienceId, channels: ['INBOX'], deepLink: link },
    });

  beforeAll(async () => {
    world = await bootWorld();
    s = new Scenario(world);
    const area = await s.serviceArea({ radiusMeters: 50000 });
    v = await s.vendor({ name: 'Yaseen Picker Store', serviceAreaId: area.id, lat: 30.421, lng: 31.561 });
    item = await s.product(v, { priceMinor: 2500, inventoryMode: 'OPEN' });
    sector = await s.sector('Picker Sector');
    marketer = await s.admin([Permission.MANAGE_BROADCASTS, Permission.MARKETING_VIEW]);
    audienceId = expectData<any>(await world.api('post', '/admin/audiences', { token: marketer.accessToken, body: { name: 'All', rules: {} } }), 201).id;
  });
  afterAll(async () => {
    try {
      expect(world.unhandledServerErrors()).toEqual([]);
    } finally {
      await world.close();
    }
  });

  it('accepts every link the picker writes and refuses anything else', async () => {
    for (const link of ['home', 'vouchers', 'offers', 'hatly', 'wasaly', 'addresses', `vendor/${v.branchId}`, `category/${v.branchId}/${v.categoryId}`, `product/${item.id}`, `sector/${sector.id}`]) {
      const res = await draft(link);
      expect([link, res.status]).toEqual([link, 201]);
    }
    for (const bad of ['https://evil.example', 'category/x/y', `category/${v.branchId}`, 'wallet', `vendor/${v.branchId}/x`]) {
      const res = await draft(bad);
      expect([bad, res.status]).toEqual([bad, 400]);
      expect(res.body.error.details.code).toBe('INVALID_DEEP_LINK');
    }
  });

  it('lists stores, sectors, a store\'s categories and items — names and ids only — for marketing staff', async () => {
    const stores = expectData<any[]>(await get(marketer, '/admin/broadcasts/link-targets', { kind: 'stores', q: 'yaseen picker' }));
    expect(stores).toHaveLength(1);
    expect(stores[0]).toEqual(expect.objectContaining({ id: v.branchId, storeName: 'Yaseen Picker Store' }));
    expect(Object.keys(stores[0]).sort()).toEqual(['active', 'branchName', 'branchNameAr', 'id', 'storeName', 'storeNameAr']);
    const sectors = expectData<any[]>(await get(marketer, '/admin/broadcasts/link-targets', { kind: 'sectors' }));
    expect(sectors.map((r) => r.id)).toContain(sector.id);
    const cats = expectData<any[]>(await get(marketer, '/admin/broadcasts/link-targets', { kind: 'categories', branchId: v.branchId }));
    expect(cats.map((r) => r.id)).toContain(v.categoryId);
    const items = expectData<any[]>(await get(marketer, '/admin/broadcasts/link-targets', { kind: 'products', branchId: v.branchId }));
    expect(items.map((r) => r.id)).toEqual([item.id]);
    expect((await get(marketer, '/admin/broadcasts/link-targets', { kind: 'products' })).status).toBe(400);
    expect((await get(marketer, '/admin/broadcasts/link-targets', { kind: 'users' })).status).toBe(400);
    const outsider = await s.admin([Permission.VIEW_ORDERS]);
    expect((await get(outsider, '/admin/broadcasts/link-targets', { kind: 'stores' })).status).toBe(403);
  });

  it('says in words what a link opens, and flags a deleted or wrong target', async () => {
    const label = async (link: string) => expectData<any>(await get(marketer, '/admin/broadcasts/link-label', { link }));
    expect(await label('wasaly')).toEqual(expect.objectContaining({ en: 'Wasaly — deliver to a place', found: true }));
    expect((await label(`vendor/${v.branchId}`)).en).toMatch(/^Store: Yaseen Picker Store — /);
    expect((await label(`category/${v.branchId}/${v.categoryId}`)).en).toMatch(/^Category: .+ in Yaseen Picker Store — /);
    expect((await label(`product/${item.id}`)).en).toMatch(/\(Yaseen Picker Store\)$/);
    expect((await label(`sector/${sector.id}`)).en).toBe('Sector: Picker Sector');
    expect(await label('vendor/00000000-0000-4000-8000-000000000000')).toEqual(expect.objectContaining({ found: false }));
    expect(await label('nonsense')).toEqual(expect.objectContaining({ found: false }));
  });
});
