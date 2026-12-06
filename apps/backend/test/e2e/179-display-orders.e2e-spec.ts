/**
 * Owner request 2026-12-05 — display orders set in the admin panel are the order customers see:
 *  - the neighborhoods / villages inside one delivery zone (the order they are listed in when the zone is saved);
 *  - an item's option groups (a reorder endpoint; admins with MANAGE_CATALOG only);
 *  - a store's default ("All") item list follows the admin menu: category by category, then the items inside each category.
 */
import { randomUUID } from 'crypto';
import { bootWorld, World } from './support/world';
import { Scenario, Actor, VendorFixture, expectData } from './support/actors';
import { Permission } from '../../src/modules/permissions/permission.enum';

describe('E2E — admin display orders (zones, option groups, store menu)', () => {
  let world: World;
  let s: Scenario;
  let superAdmin: Actor;
  let area: { id: string; lat: number; lng: number };
  let vendor: VendorFixture;

  beforeAll(async () => {
    world = await bootWorld();
    s = new Scenario(world);
    superAdmin = await s.superAdmin();
    area = await s.serviceArea({ radiusMeters: 50000 });
    vendor = await s.vendor({ name: 'Orders Store', serviceAreaId: area.id, lat: 30.421, lng: 31.561 });
  });
  afterAll(async () => {
    try {
      expect(world.unhandledServerErrors()).toEqual([]);
    } finally {
      await world.close();
    }
  });

  describe('villages inside a delivery zone', () => {
    const tag = randomUUID().slice(0, 6);
    const zoneName = `Order Zone ${tag}`;
    const zoneNameAr = `منطقة الترتيب ${tag}`;
    const child = (name: string, nameAr: string, id?: string) => ({ ...(id ? { id } : {}), name: `${name} ${tag}`, nameAr: `${nameAr} ${tag}`, deliveryFeeMinor: 1500, isActive: true });
    const save = (neighborhoods: unknown[], original = false) =>
      world.api('post', '/admin/delivery-zones/group/save', {
        token: superAdmin.accessToken,
        body: {
          ...(original ? { originalServiceAreaId: area.id, originalZoneName: zoneName, originalZoneNameAr: zoneNameAr } : {}),
          serviceAreaId: area.id, zoneName, zoneNameAr, displayOrder: 3, isActive: true, neighborhoods,
        },
      });
    const customerOrder = async () => {
      const c = await s.customer();
      const list = expectData<any[]>(await world.api('get', '/delivery-zones', { token: c.accessToken }));
      return list.filter((z) => z.zoneNameAr === zoneNameAr).map((z) => z.nameAr.replace(` ${tag}`, ''));
    };

    it('customers see the villages in the order the admin listed them (not alphabetical), and a re-save reorders them', async () => {
      // The zone needs an exemplar row in this service area for its governorate / city labels.
      expectData(await world.api('post', '/admin/delivery-zones', { token: superAdmin.accessToken, body: {
        serviceAreaId: area.id, governorate: 'Sharqia', governorateAr: 'الشرقية', city: 'Belbeis', cityAr: 'بلبيس',
        zoneName: `Seed ${tag}`, zoneNameAr: `بذرة ${tag}`, name: `Seed ${tag}`, nameAr: `بذرة ${tag}`, deliveryFeeMinor: 1500,
      } }), 201);
      const saved = expectData<any[]>(await save([child('Yasmin', 'ياسمين'), child('Alef', 'ألف'), child('Mim', 'ميم')]), 201);
      expect(await customerOrder()).toEqual(['ياسمين', 'ألف', 'ميم']);

      const id = (ar: string) => saved.find((z) => z.nameAr === `${ar} ${tag}`).id;
      expectData(await save([child('Mim', 'ميم', id('ميم')), child('Yasmin', 'ياسمين', id('ياسمين')), child('Alef', 'ألف', id('ألف'))], true), 201);
      expect(await customerOrder()).toEqual(['ميم', 'ياسمين', 'ألف']);
    });
  });

  describe('option groups of an item', () => {
    const admin = (who: Actor, method: 'get' | 'post' | 'put', path: string, body?: unknown) => world.api(method, `/admin${path}`, { token: who.accessToken, body });
    const group = (productId: string, name: string) =>
      admin(superAdmin, 'post', `/products/${productId}/options`, { name, nameAr: `${name} ع`, values: [{ name: `${name} 1`, priceDeltaMinor: 0 }] });

    it('the admin order is the order on the item page; a new group goes last', async () => {
      const p = await s.product(vendor, { priceMinor: 10000 });
      const size = expectData<any>(await group(p.id, 'Size'), 201);
      const extras = expectData<any>(await group(p.id, 'Extras'), 201);
      const sauce = expectData<any>(await group(p.id, 'Sauce'), 201);
      const itemOrder = async () => expectData<any>(await world.api('get', `/products/${p.id}`)).options.map((o: any) => o.name);
      expect(await itemOrder()).toEqual(['Size', 'Extras', 'Sauce']);

      const reordered = expectData<any[]>(await admin(superAdmin, 'put', `/products/${p.id}/options/order`, { ids: [sauce.id, size.id, extras.id] }));
      expect(reordered.map((o) => o.name)).toEqual(['Sauce', 'Size', 'Extras']);
      expect(await itemOrder()).toEqual(['Sauce', 'Size', 'Extras']);

      expectData(await group(p.id, 'Drink'), 201);
      expect(await itemOrder()).toEqual(['Sauce', 'Size', 'Extras', 'Drink']);
      const adminList = expectData<any[]>(await admin(superAdmin, 'get', `/products/${p.id}/options`));
      expect(adminList.map((o) => o.name)).toEqual(['Sauce', 'Size', 'Extras', 'Drink']);
    });

    it('a partial, foreign or duplicated list is refused and nothing moves; only catalog admins may reorder', async () => {
      const p = await s.product(vendor, { priceMinor: 10000 });
      const a = expectData<any>(await group(p.id, 'A'), 201);
      const b = expectData<any>(await group(p.id, 'B'), 201);
      for (const ids of [[a.id], [a.id, randomUUID()], [a.id, a.id, b.id]]) {
        expect((await admin(superAdmin, 'put', `/products/${p.id}/options/order`, { ids })).status).toBe(400);
      }
      expect((await admin(superAdmin, 'put', `/products/${randomUUID()}/options/order`, { ids: [a.id, b.id] })).status).toBe(404);
      const outsider = await s.admin([Permission.VIEW_ORDERS]);
      expect((await admin(outsider, 'put', `/products/${p.id}/options/order`, { ids: [b.id, a.id] })).status).toBe(403);
      const customer = await s.customer();
      expect((await admin(customer, 'put', `/products/${p.id}/options/order`, { ids: [b.id, a.id] })).status).toBe(403);
      expect(expectData<any>(await world.api('get', `/products/${p.id}`)).options.map((o: any) => o.name)).toEqual(['A', 'B']);
    });
  });

  describe('option values of a group (owner request 2026-12-06)', () => {
    const admin = (who: Actor, method: 'get' | 'post' | 'put', path: string, body?: unknown) => world.api(method, `/admin${path}`, { token: who.accessToken, body });
    const valueNames = async (productId: string) =>
      expectData<any>(await world.api('get', `/products/${productId}`)).options[0].values.map((v: any) => v.name);

    it('values keep the order they are entered, a new one goes last, and the admin order is the item page order', async () => {
      const p = await s.product(vendor, { priceMinor: 10000 });
      const g = expectData<any>(await admin(superAdmin, 'post', `/products/${p.id}/options`, {
        name: 'Size', nameAr: 'الحجم', values: [{ name: 'L', priceDeltaMinor: 4500 }, { name: 'S', priceDeltaMinor: 0 }, { name: 'M', priceDeltaMinor: 2500 }],
      }), 201);
      expect(await valueNames(p.id)).toEqual(['L', 'S', 'M']);
      const withXl = expectData<any>(await admin(superAdmin, 'post', `/product-options/${g.id}/values`, { name: 'XL', priceDeltaMinor: 6000 }), 201);
      expect(withXl.values.map((v: any) => v.name)).toEqual(['L', 'S', 'M', 'XL']);
      const id = (n: string) => withXl.values.find((v: any) => v.name === n).id;
      const reordered = expectData<any>(await admin(superAdmin, 'put', `/product-options/${g.id}/values/order`, { ids: [id('S'), id('M'), id('L'), id('XL')] }));
      expect(reordered.values.map((v: any) => v.name)).toEqual(['S', 'M', 'L', 'XL']);
      expect(await valueNames(p.id)).toEqual(['S', 'M', 'L', 'XL']);
      expect((await admin(superAdmin, 'put', `/product-options/${g.id}/values/order`, { ids: [id('S'), id('M')] })).status).toBe(400);
      const outsider = await s.admin([Permission.VIEW_ORDERS]);
      expect((await admin(outsider, 'put', `/product-options/${g.id}/values/order`, { ids: [id('XL'), id('S'), id('M'), id('L')] })).status).toBe(403);
      expect(await valueNames(p.id)).toEqual(['S', 'M', 'L', 'XL']);
    });

    it('the one-time arrangement: cheapest first, same price by the description, unknown names unified across the store', async () => {
      const store = await s.vendor({ name: `Koshary ${randomUUID().slice(0, 6)}`, serviceAreaId: area.id, lat: 30.425, lng: 31.565 });
      const make = async (descriptionAr: string | null, values: Array<[string, string, number]>) => {
        const p = await s.product(store, { priceMinor: 3000 });
        await world.ds.query(`UPDATE products SET description_ar = $2, description = NULL WHERE id = $1`, [p.id, descriptionAr]);
        expectData(await admin(superAdmin, 'post', `/products/${p.id}/options`, {
          name: 'Extras', nameAr: 'إضافات', allowsMultiple: true, maxSelections: values.length,
          values: values.map(([name, nameAr, priceDeltaMinor]) => ({ name, nameAr, priceDeltaMinor })),
        }), 201);
        return p.id as string;
      };
      const extras: Array<[string, string, number]> = [
        ['Tomato Sauce', 'صلصة', 1000], ['Toast', 'عيش توست', 1000], ['Lentils', 'عدس', 1000], ['Hot Sauce', 'شطة', 1000], ['Chickpeas', 'حمص', 1000],
      ];
      const described = await make('رز ومكرونة وعدس وحمص مع صلصة وشطة', extras);
      const undescribed = await make(null, [...extras].reverse());
      const sized = await make(null, [['L', 'كبير', 4500], ['S', 'صغير', 0], ['M', 'وسط', 2500]]);
      const { OptionValueOrder1700012000000 } = await import('../../src/database/migrations/1700012000000-OptionValueOrder');
      const qr = world.ds.createQueryRunner();
      try { await new OptionValueOrder1700012000000().up(qr); } finally { await qr.release(); }
      const expected = ['Lentils', 'Chickpeas', 'Tomato Sauce', 'Hot Sauce', 'Toast'];
      expect(await valueNames(described)).toEqual(expected);
      expect(await valueNames(undescribed)).toEqual(expected);
      expect(await valueNames(sized)).toEqual(['S', 'M', 'L']);
    });

    it("the admin item list shows each item's photo count (older single picture counts as one)", async () => {
      const store = await s.vendor({ name: `Photos ${randomUUID().slice(0, 6)}`, serviceAreaId: area.id, lat: 30.425, lng: 31.565 });
      const none = await s.product(store, { priceMinor: 1000 });
      const legacy = await s.product(store, { priceMinor: 1000 });
      await world.ds.query(`UPDATE products SET image_url = 'https://example.com/a.jpg' WHERE id = $1`, [legacy.id]);
      const list = expectData<any[]>(await admin(superAdmin, 'get', `/products?vendorBranchId=${store.branchId}`));
      const count = (id: string) => list.find((p) => p.id === id)?.photoCount;
      expect(count(none.id)).toBe(0);
      expect(count(legacy.id)).toBe(1);
    });
  });

  describe("a store's default item list", () => {
    it('follows the admin menu: category by category, then the items inside each one (never interleaved)', async () => {
      const store = await s.vendor({ name: `Menu Order ${randomUUID().slice(0, 6)}`, serviceAreaId: area.id, lat: 30.425, lng: 31.565 });
      const cat = async (name: string, sortOrder: number) =>
        (await world.ds.query(`INSERT INTO product_categories (vendor_branch_id, name, sort_order, is_active) VALUES ($1, $2, $3, true) RETURNING id`, [store.branchId, name, sortOrder]))[0].id as string;
      const drinks = await cat('Drinks', 1);
      const mains = await cat('Mains', 0);
      let added = 0;
      const item = async (name: string, categoryId: string, sortOrder: number) => {
        const p = await s.product(store, { priceMinor: 5000, name } as any);
        added += 1; // explicit, distinct "added" times (one minute apart, in the order written below)
        await world.ds.query(`UPDATE products SET category_id = $2, sort_order = $3, name = $4, created_at = now() - make_interval(mins => $5) WHERE id = $1`,
          [p.id, categoryId, sortOrder, name, 100 - added]);
      };
      await item('Tea', drinks, 0);
      await item('Kofta', mains, 1);
      await item('Coffee', drinks, 1);
      await item('Kebab', mains, 0);
      // The fixture's own category comes first in the menu (sort 0, newest) — only this test's items are compared.
      const list = expectData<any[]>(await world.api('get', `/vendor-branches/${store.branchId}/products?limit=50`));
      const names = list.map((p) => p.name).filter((n) => ['Tea', 'Kofta', 'Coffee', 'Kebab'].includes(n));
      expect(names).toEqual(['Kebab', 'Kofta', 'Tea', 'Coffee']);
      // "Newest" is a real choice: the most recently added item first, whatever its category.
      const newest = expectData<any[]>(await world.api('get', `/vendor-branches/${store.branchId}/products?limit=50&sort=newest`));
      expect(newest.map((p) => p.name).filter((n) => ['Tea', 'Kofta', 'Coffee', 'Kebab'].includes(n))).toEqual(['Kebab', 'Coffee', 'Kofta', 'Tea']);
      const categories = expectData<any[]>(await world.api('get', `/vendor-branches/${store.branchId}/categories`));
      expect(categories.map((c) => c.name).filter((n) => n === 'Mains' || n === 'Drinks')).toEqual(['Mains', 'Drinks']);
    });
  });
});
