/**
 * `GET /home/product-sections` — the single aggregation behind the Customer Home product rows — over real HTTP against real PostgreSQL
 * and real Redis. The reference for "the sections mean what they always meant" is the composition the Customer app used to do itself
 * (sectors → 3 vendor lists → 18 per-vendor product requests → client-side qualification), ported here and driven through the EXISTING
 * public endpoints; the aggregation must produce the same products in the same order.
 * PD-058 (owner 2026-12-24): the Featured row keeps that definition, but the product rows now draw from EVERY store customers can open,
 * "Most ordered" counts the delivered orders of the last 30 days, a store's "Offers" section feeds the Offers row, items carry their store's
 * name, and a separate "Recommended" row lists the stores the admin chose.
 */
import { PostgresQueryRunner } from 'typeorm/driver/postgres/PostgresQueryRunner';
import { bootWorld, World } from './support/world';
import { Scenario, Actor, VendorFixture, expectData } from './support/actors';
import { boundary } from './support/external-boundary';
import { REDIS_CLIENT } from '../../src/common/redis/redis.constants';
import { HomeSectionsCache } from '../../src/modules/home-products/home-sections.cache';
import { HomeProductSectionsService } from '../../src/modules/home-products/home-product-sections.service';

const HOUR = 3600_000;
const window = () => ({ startAt: new Date(Date.now() - HOUR).toISOString(), endAt: new Date(Date.now() + 24 * HOUR).toISOString() });
const SECTIONS = ['OFFERS', 'MOST_ORDERED', 'NEW'] as const;

describe('E2E — Home product sections aggregation', () => {
  let world: World;
  let s: Scenario;
  let superAdmin: Actor;
  let areaA: { id: string };
  let areaB: { id: string };
  let zoneA: { id: string };
  let zoneB: { id: string };
  const v: Record<string, VendorFixture> = {};
  const p: Record<string, { id: string; priceMinor: number }> = {};
  let queryLog: string[] = [];
  let customerId: string;
  const testOrderIds: string[] = [];
  /** `n` delivered orders that included the product (`daysAgo` old; `cancelledPart` = the store's part of the order was cancelled). */
  const delivered = async (key: string, vendorKey: string, n: number, opts: { daysAgo?: number; cancelledPart?: boolean } = {}) => {
    for (let i = 0; i < n; i++) {
      const [order] = await world.ds.query(
        `INSERT INTO orders (customer_id, subtotal_minor, order_number, status, created_at) VALUES ($1, 1000, $2, 'DELIVERED', now() - ($3 || ' days')::interval) RETURNING id`,
        [customerId, `HP-${key}-${i}-${Math.random().toString(36).slice(2, 8)}`, String(opts.daysAgo ?? 1)],
      );
      testOrderIds.push(order.id);
      const [segment] = await world.ds.query(
        `INSERT INTO order_vendor_segments (order_id, group_type, vendor_branch_id${opts.cancelledPart ? ', status' : ''}) VALUES ($1, 'CATALOG', $2${opts.cancelledPart ? ", 'CANCELLED'" : ''}) RETURNING id`,
        [order.id, v[vendorKey].branchId],
      );
      await world.ds.query(`INSERT INTO order_items (order_vendor_segment_id, product_id, quantity) VALUES ($1, $2, 1)`, [segment.id, p[key].id]);
    }
  };
  const realQuery = PostgresQueryRunner.prototype.query;

  const get = (path: string) => world.api('get', path);
  const sections = async (qs = '') => {
    const res = await get(`/home/product-sections${qs}`);
    return { res, body: res.body.data, cache: res.headers['x-home-cache'] };
  };
  const ids = (body: any, id: string) => body.sections.find((x: any) => x.id === id).products.map((x: any) => x.id);
  const clearHomeCache = async () => {
    const keys = await world.redis.keys('home:sections:*');
    if (keys.length) await world.redis.del(...keys);
  };
  const admin = (method: 'patch' | 'post', path: string, body: Record<string, unknown> = {}) =>
    world.api(method, path, { token: superAdmin.accessToken, body });

  /** The composition the Customer app used to do on its own (home_providers.dart), over the existing public endpoints. */
  async function legacyComposition() {
    const sectors: any[] = expectData<any[]>(await get('/sectors'));
    const ordered = [...sectors].sort((a, b) => a.sortOrder - b.sortOrder || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)).slice(0, 3);
    const lists = await Promise.all(ordered.map(async (sec) => expectData<any[]>(await get(`/vendors?sectorId=${sec.id}`))));
    const seen = new Set<string>();
    const unique = lists.flat().filter((x) => seen.add(x.id));
    unique.sort((a, b) => b.ratingCount - a.ratingCount || b.ratingAverage - a.ratingAverage || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const ranked = unique.slice(0, 6);
    const now = Date.now();
    const compose = (perVendor: any[][], qualifies: (x: any) => boolean, max: number) => {
      const out: any[] = [];
      const dedupe = new Set<string>();
      const longest = Math.max(0, ...perVendor.map((l) => l.length));
      for (let i = 0; i < longest && out.length < max; i++) {
        for (const list of perVendor) {
          const x = list[i];
          if (!x || !qualifies(x) || !dedupe.add(x.id)) continue;
          out.push(x);
          if (out.length >= max) break;
        }
      }
      return out;
    };
    const fetch = async (qs: string) => Promise.all(ranked.map(async (r) => expectData<any[]>(await get(`/vendor-branches/${r.id}/products?${qs}&availableOnly=true&limit=3`))));
    const [best, newest, offers] = await Promise.all([fetch('sort=bestSelling'), fetch('sort=newest'), fetch('hasOffers=true')]);
    return {
      vendors: ranked.map((r) => r.id),
      OFFERS: compose(offers, (x) => x.activeOffer != null, Infinity).map((x) => x.id),
      MOST_ORDERED: compose(best, (x) => Number(x.deliveredQuantityCount) > 0 || Number(x.deliveredWeightGramsCount) > 0, 10).map((x) => x.id),
      NEW: compose(newest, (x) => now - new Date(x.createdAt).getTime() < 30 * 24 * HOUR, 10).map((x) => x.id),
    };
  }

  beforeAll(async () => {
    world = await bootWorld();
    s = new Scenario(world);
    await s.configureDeliveryPricing();
    superAdmin = await s.superAdmin();
    areaA = await s.serviceArea({ name: 'Area A', radiusMeters: 5000 });
    areaB = await s.serviceArea({ name: 'Area B', lat: 27.0, lng: 29.0, radiusMeters: 5000 });
    zoneA = await s.deliveryZone({ serviceAreaId: areaA.id, name: 'Zone A', feeMinor: 1000 });
    zoneB = await s.deliveryZone({ serviceAreaId: areaB.id, name: 'Zone B', feeMinor: 1200 });

    // 4 sectors; only the first three (by name) feed Home
    const secA = await s.sector('Sec A');
    const secB = await s.sector('Sec B');
    const secC = await s.sector('Sec C');
    const secD = await s.sector('Sec D (not in the first three)');
    const mk = async (key: string, sector: { id: string }, area: { id: string }, lat: number, lng: number) => {
      v[key] = await s.vendor({ name: `HP ${key}`, serviceAreaId: area.id, lat, lng });
      await s.assignSector(v[key], sector.id);
    };
    await mk('a1', secA, areaA, 30.421, 31.561);
    await mk('a2', secA, areaA, 30.422, 31.562);
    await mk('b1', secB, areaA, 30.423, 31.563);
    await mk('c1', secC, areaB, 27.001, 29.001); // the only vendor in the other service area
    await mk('d1', secD, areaA, 30.424, 31.564);

    for (const key of Object.keys(v)) {
      for (let i = 1; i <= 4; i++) p[`${key}-${i}`] = await s.product(v[key], { name: `${key} product ${i}`, priceMinor: 1000 * i, inventoryMode: 'OPEN' });
    }
    // ratings decide the vendor ranking: b1 > a1 > a2 > c1 > d1
    const rate = (key: string, count: number, sum: number) => world.ds.query('UPDATE vendor_branches SET rating_count = $2, rating_sum_stars = $3 WHERE id = $1', [v[key].branchId, count, sum]);
    await rate('b1', 20, 90);
    await rate('a1', 10, 40);
    await rate('a2', 5, 20);
    await rate('c1', 1, 5);
    // PD-058: "most ordered" = delivered orders of the last 30 days (d1 is outside the three sectors but IS a store customers can open)
    customerId = (await s.customer('HP orders')).id;
    await delivered('d1-1', 'd1', 5);
    await delivered('a1-1', 'a1', 3);
    await delivered('b1-1', 'b1', 2);
    await delivered('a1-2', 'a1', 1);
    await delivered('c1-1', 'c1', 1);
    await delivered('a2-1', 'a2', 10, { daysAgo: 45 }); // too old
    await delivered('a2-3', 'a2', 10, { cancelledPart: true }); // the store's part was cancelled
    // all-time delivered counts no longer decide the row; created_at → "new" (some products are old)
    await world.ds.query('UPDATE products SET delivered_quantity_count = 9 WHERE id = $1', [p['a1-1'].id]);
    await world.ds.query('UPDATE products SET delivered_quantity_count = 5 WHERE id = $1', [p['a1-2'].id]);
    await world.ds.query('UPDATE products SET delivered_quantity_count = 7 WHERE id = $1', [p['b1-1'].id]);
    await world.ds.query('UPDATE products SET delivered_quantity_count = 3 WHERE id = $1', [p['c1-1'].id]);
    await world.ds.query('UPDATE products SET delivered_quantity_count = 50 WHERE id = $1', [p['d1-1'].id]); // d1 is outside the three sectors
    await world.ds.query("UPDATE products SET created_at = now() - interval '45 days' WHERE id = ANY($1::uuid[])", [[p['a1-1'].id, p['a2-1'].id, p['b1-2'].id]]);
    // one unavailable product that would otherwise rank first for new
    await admin('patch', `/admin/products/${p['a1-4'].id}/deactivate`);
    // offers: a flash sale on one product of a2, a branch-wide subtotal discount on b1
    await admin('post', '/admin/offers', { vendorBranchId: v.a2.branchId, name: 'Flash', mechanism: 'FLASH_SALE', specialPriceMinor: 500, productIds: [p['a2-2'].id], ...window() });
    await admin('post', '/admin/offers', { vendorBranchId: v.b1.branchId, name: 'Ten', mechanism: 'SUBTOTAL_DISCOUNT', discountType: 'PERCENTAGE', discountValue: 1000, ...window() });
    await clearHomeCache();
  });
  beforeEach(async () => {
    boundary.reset();
    queryLog = [];
    PostgresQueryRunner.prototype.query = function (this: unknown, query: string, ...rest: unknown[]) {
      queryLog.push(query);
      return (realQuery as any).call(this, query, ...rest);
    } as typeof realQuery;
    await clearHomeCache();
  });
  afterEach(() => {
    PostgresQueryRunner.prototype.query = realQuery;
  });
  afterAll(async () => {
    try {
      expect(world.unhandledServerErrors()).toEqual([]);
    } finally {
      await world.close();
    }
  });

  describe('contract', () => {
    it('is public, versioned, and returns the three sections in Home order with the fields a product card reads', async () => {
      const { res, body } = await sections();
      expect(res.status).toBe(200);
      expect(body).toMatchObject({ contractVersion: 1, scope: { deliveryZoneId: null } });
      expect(new Date(body.generatedAt).getTime()).toBeGreaterThan(Date.now() - 60_000);
      expect(body.sections.map((x: any) => x.id)).toEqual(['OFFERS', 'MOST_ORDERED', 'NEW']);
      expect(body.sections.every((x: any) => x.status === 'OK')).toBe(true);
      for (const x of body.sections) expect(Object.keys(x).sort()).toEqual(['id', 'products', 'status']);
      const product = body.sections.find((x: any) => x.id === 'MOST_ORDERED').products[0];
      expect(Object.keys(product).sort()).toEqual(
        ['activeOffer', 'categoryId', 'createdAt', 'deliveredQuantityCount', 'deliveredWeightGramsCount', 'description', 'descriptionAr', 'id', 'imageUrl', 'inOffersCategory', 'inventoryMode', 'isAvailable', 'name', 'nameAr', 'priceMinor', 'pricingUnit', 'quantity', 'recentOrderCount', 'vendorBranchId', 'vendorName', 'vendorNameAr'].sort(),
      );
      expect(Object.keys(body).sort()).toEqual(['contractVersion', 'generatedAt', 'newStores', 'recommended', 'scope', 'sections', 'vendors']);
      expect(typeof product.priceMinor).toBe('number');
      expect(typeof product.deliveredQuantityCount).toBe('number');
      expect(body.vendors[0]).toEqual(expect.objectContaining({ id: v.b1.branchId, name: 'HP b1', hasOffer: true, ratingCount: 20 }));
      expect(Object.keys(body.vendors[0]).sort()).toEqual(['coverImageUrl', 'hasOffer', 'id', 'isOpen', 'logoUrl', 'name', 'nameAr', 'openingHours', 'ratingAverage', 'ratingCount', 'vendorId']);
    });

    it('the three sections hold the right things: Most ordered (delivered orders, last 30 days, all stores), New (last 30 days, available), Offers (a valid offer)', async () => {
      const { body } = await sections();
      const ones = [p['a1-2'].id, p['c1-1'].id].sort();
      expect(ids(body, 'MOST_ORDERED')).toEqual([p['d1-1'].id, p['a1-1'].id, p['b1-1'].id, ...ones]);
      expect(body.sections.find((x: any) => x.id === 'MOST_ORDERED').products.map((x: any) => x.recentOrderCount)).toEqual([5, 3, 2, 1, 1]);
      expect(ids(body, 'MOST_ORDERED')).not.toContain(p['a2-1'].id); // only orders older than 30 days
      expect(ids(body, 'MOST_ORDERED')).not.toContain(p['a2-3'].id); // the store's part was cancelled
      for (const product of body.sections.find((x: any) => x.id === 'OFFERS').products) expect(product.activeOffer).not.toBeNull();
      const fresh = body.sections.find((x: any) => x.id === 'NEW').products;
      expect(fresh.length).toBeGreaterThan(0);
      for (const product of fresh) expect(Date.now() - new Date(product.createdAt).getTime()).toBeLessThan(30 * 24 * HOUR);
      expect(ids(body, 'NEW')).not.toContain(p['a1-1'].id); // 45 days old
      expect(ids(body, 'NEW')).not.toContain(p['a1-4'].id); // unavailable
    });

    it('the Featured stores are still the composition the app used to do itself; every legacy offer is still in the Offers row', async () => {
      const legacy = await legacyComposition();
      const { body } = await sections();
      expect(body.vendors.map((x: any) => x.id)).toEqual(legacy.vendors);
      for (const id of legacy.OFFERS) expect(ids(body, 'OFFERS')).toContain(id);
      expect(legacy.OFFERS.length).toBeGreaterThan(0);
    });

    it('PD-058: a store outside the first three sectors is not Featured but its items DO appear; unavailable products never; no repeats; store names', async () => {
      const { body } = await sections();
      const all = body.sections.flatMap((x: any) => x.products);
      expect(all.some((x: any) => x.vendorBranchId === v.d1.branchId)).toBe(true);
      expect(body.vendors.map((x: any) => x.id)).not.toContain(v.d1.branchId);
      // "New on Hatly" stores come from every sector too, newest first (d1 was created last)
      expect(body.newStores[0].id).toBe(v.d1.branchId);
      expect(body.newStores.map((x: any) => x.id)).toEqual(expect.arrayContaining([v.a1.branchId, v.c1.branchId]));
      for (const x of all) expect(x.vendorName).toBe(Object.values(v).find((f) => f.branchId === x.vendorBranchId)!.name);
      expect(all.every((x: any) => x.isAvailable)).toBe(true);
      for (const x of body.sections) expect(new Set(x.products.map((q: any) => q.id)).size).toBe(x.products.length);
      expect(all.every((x: any) => Number(x.priceMinor) > 0)).toBe(true);
    });

    it('the offer shown on a product is the one the product endpoint reports (same resolution, same discount)', async () => {
      const { body } = await sections();
      const offered = body.sections.find((x: any) => x.id === 'OFFERS').products;
      expect(offered.length).toBeGreaterThan(0);
      for (const product of offered) {
        const viaListing = expectData<any[]>(await get(`/vendor-branches/${product.vendorBranchId}/products?availableOnly=true&limit=50`)).find((x) => x.id === product.id);
        expect(product.activeOffer).toEqual(viaListing.activeOffer);
      }
    });

    it('`sections=` returns only the requested sections (a retry asks for the one that failed); an unknown id or a bad zone id is a 400', async () => {
      const { body } = await sections('?sections=NEW');
      expect(body.sections.map((x: any) => x.id)).toEqual(['NEW']);
      expect((await sections('?sections=OFFERS,NEW')).body.sections.map((x: any) => x.id)).toEqual(['OFFERS', 'NEW']);
      expect((await get('/home/product-sections?sections=BOGUS')).status).toBe(400);
      expect((await get('/home/product-sections?deliveryZoneId=not-a-uuid')).status).toBe(400);
    });
  });

  describe('empty and partial', () => {
    it('an empty section does not stop the others: with nothing ordered, Most ordered is an OK empty section and Offers/New still arrive', async () => {
      await world.ds.query(`UPDATE orders SET status = 'CANCELLED' WHERE id = ANY($1::uuid[])`, [testOrderIds]);
      await clearHomeCache();
      const { body } = await sections();
      expect(body.sections.find((x: any) => x.id === 'MOST_ORDERED')).toEqual({ id: 'MOST_ORDERED', status: 'OK', products: [] });
      expect(ids(body, 'NEW').length).toBeGreaterThan(0);
      expect(ids(body, 'OFFERS').length).toBeGreaterThan(0);
      await world.ds.query(`UPDATE orders SET status = 'DELIVERED' WHERE id = ANY($1::uuid[])`, [testOrderIds]);
    });

    it('a marketplace with no vendors at all answers 200 with three empty OK sections', async () => {
      const { body } = await sections(`?deliveryZoneId=${zoneB.id}`);
      expect(body.vendors.map((x: any) => x.id)).toEqual([v.c1.branchId]); // sanity: zone B has exactly one vendor
      await world.ds.query('UPDATE vendor_branches SET is_active = false WHERE id = $1', [v.c1.branchId]);
      await clearHomeCache();
      const empty = (await sections(`?deliveryZoneId=${zoneB.id}`)).body;
      expect(empty.vendors).toEqual([]);
      expect(empty.sections.map((x: any) => [x.id, x.status, x.products.length])).toEqual([['OFFERS', 'OK', 0], ['MOST_ORDERED', 'OK', 0], ['NEW', 'OK', 0]]);
      await world.ds.query('UPDATE vendor_branches SET is_active = true WHERE id = $1', [v.c1.branchId]);
    });

    it('ONE failing section is reported as ERROR (not cached) while the other two are served; the next call recovers', async () => {
      const service = world.app.get(HomeProductSectionsService) as any;
      const original = service.topPerBranch.bind(service);
      const spy = jest.spyOn(service, 'topPerBranch').mockImplementation(async (id: string, branchIds: string[], perVendor: number) => {
        if (id === 'NEW') throw new Error('boom');
        return original(id, branchIds, perVendor);
      });
      try {
        const { body } = await sections();
        expect(body.sections.find((x: any) => x.id === 'NEW')).toEqual({ id: 'NEW', status: 'ERROR', code: 'SECTION_UNAVAILABLE', products: [] });
        expect(body.sections.find((x: any) => x.id === 'OFFERS').status).toBe('OK');
        expect(body.sections.find((x: any) => x.id === 'MOST_ORDERED').status).toBe('OK');
        expect(ids(body, 'MOST_ORDERED').length).toBeGreaterThan(0);
      } finally {
        spy.mockRestore();
      }
      const recovered = (await sections()).body;
      expect(recovered.sections.every((x: any) => x.status === 'OK')).toBe(true);
      expect(ids(recovered, 'NEW').length).toBeGreaterThan(0);
    });

    it('if the source vendors cannot be resolved every requested section is an ERROR section, with a 200 (the app shows per-section retries)', async () => {
      const service = world.app.get(HomeProductSectionsService) as any;
      const spy = jest.spyOn(service, 'computeSources').mockRejectedValue(new Error('db down'));
      try {
        const { res, body } = await sections();
        expect(res.status).toBe(200);
        expect(body.sections.map((x: any) => x.status)).toEqual(['ERROR', 'ERROR', 'ERROR']);
        expect(body.vendors).toEqual([]);
      } finally {
        spy.mockRestore();
      }
    });
  });

  describe('delivery-zone isolation', () => {
    it('a zone only sees the vendors of its own service area, and two zones never share cached data', async () => {
      const a1 = await sections(`?deliveryZoneId=${zoneA.id}`);
      const b1 = await sections(`?deliveryZoneId=${zoneB.id}`);
      const a2 = await sections(`?deliveryZoneId=${zoneA.id}`);
      const b2 = await sections(`?deliveryZoneId=${zoneB.id}`);
      expect(a1.body.vendors.map((x: any) => x.id).sort()).toEqual([v.a1.branchId, v.a2.branchId, v.b1.branchId, v.d1.branchId].filter((id) => id !== v.d1.branchId).sort());
      expect(b1.body.vendors.map((x: any) => x.id)).toEqual([v.c1.branchId]);
      for (const x of b1.body.sections.flatMap((s2: any) => s2.products)) expect(x.vendorBranchId).toBe(v.c1.branchId);
      for (const x of a1.body.sections.flatMap((s2: any) => s2.products)) expect(x.vendorBranchId).not.toBe(v.c1.branchId);
      expect([a1.cache, b1.cache, a2.cache, b2.cache]).toEqual(['MISS', 'MISS', 'HIT', 'HIT']);
      expect(a2.body.scope).toEqual({ deliveryZoneId: zoneA.id });
      expect(b2.body.vendors.map((x: any) => x.id)).toEqual([v.c1.branchId]);
      const unscoped = await sections();
      expect(unscoped.cache).toBe('MISS'); // its own key, not the zones'
      expect(unscoped.body.vendors.length).toBe(4);
    });

    it('an unknown zone id is correctly empty — never the unfiltered marketplace', async () => {
      const { body } = await sections('?deliveryZoneId=00000000-0000-4000-8000-000000000000');
      expect(body.vendors).toEqual([]);
      expect(body.sections.every((x: any) => x.products.length === 0)).toBe(true);
    });
  });

  describe('Redis cache', () => {
    it('cold → MISS, warm → HIT with the same products; a HIT touches the products tables zero times', async () => {
      const cold = await sections();
      expect(cold.cache).toBe('MISS');
      queryLog = [];
      const warm = await sections();
      expect(warm.cache).toBe('HIT');
      for (const id of SECTIONS) expect(ids(warm.body, id)).toEqual(ids(cold.body, id));
      expect(warm.body.vendors).toEqual(cold.body.vendors);
      expect(queryLog.filter((q) => /products|vendor_branches|offers|marketplace_sectors/i.test(q))).toEqual([]);
    });

    it('the cached section expires by TTL: after it lapses the next request recomputes', async () => {
      await sections();
      for (const key of await world.redis.keys('home:sections:v1:*')) {
        if (!key.endsWith(':lock')) expect(await world.redis.ttl(key)).toBeGreaterThan(0);
        if (!key.endsWith(':lock')) expect(await world.redis.ttl(key)).toBeLessThanOrEqual(60);
        await world.redis.pexpire(key, 30);
      }
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect((await sections()).cache).toBe('MISS');
    });

    it('a product price change made through the admin API is visible on the very next request (epoch invalidation, no stale price)', async () => {
      const before = (await sections()).body;
      const target = before.sections.find((x: any) => x.id === 'MOST_ORDERED').products.find((x: any) => x.id === p['b1-1'].id);
      expect(target.priceMinor).toBe(1000);
      expect((await sections()).cache).toBe('HIT');
      expectData(await admin('patch', `/admin/products/${p['b1-1'].id}`, { priceMinor: 4321 }));
      const after = await sections();
      expect(after.cache).toBe('MISS');
      expect(after.body.sections.find((x: any) => x.id === 'MOST_ORDERED').products.find((x: any) => x.id === p['b1-1'].id).priceMinor).toBe(4321);
      expectData(await admin('patch', `/admin/products/${p['b1-1'].id}`, { priceMinor: 1000 }));
    });

    it('deactivating a product, deactivating a vendor and creating an offer each show up immediately', async () => {
      const first = (await sections()).body;
      expect(ids(first, 'MOST_ORDERED')).toContain(p['a1-2'].id);
      expectData(await admin('patch', `/admin/products/${p['a1-2'].id}/deactivate`));
      const second = (await sections()).body;
      expect(ids(second, 'MOST_ORDERED')).not.toContain(p['a1-2'].id);
      expectData(await admin('patch', `/admin/products/${p['a1-2'].id}/activate`));

      expectData(await admin('patch', `/admin/vendor-branches/${v.b1.branchId}/deactivate`));
      const third = (await sections()).body;
      expect(third.vendors.map((x: any) => x.id)).not.toContain(v.b1.branchId);
      expect(ids(third, 'MOST_ORDERED')).not.toContain(p['b1-1'].id);
      expectData(await admin('patch', `/admin/vendor-branches/${v.b1.branchId}/activate`));
      expect((await sections()).body.vendors.map((x: any) => x.id)).toContain(v.b1.branchId);

      const offersBefore = ids((await sections()).body, 'OFFERS');
      await admin('post', '/admin/offers', { vendorBranchId: v.a1.branchId, name: 'New flash', mechanism: 'FLASH_SALE', specialPriceMinor: 100, productIds: [p['a1-3'].id], ...window() });
      expect(ids((await sections()).body, 'OFFERS')).toContain(p['a1-3'].id);
      expect(offersBefore).not.toContain(p['a1-3'].id);
    });

    it('a FAILED mutation does not invalidate anything (the epoch only moves after a success)', async () => {
      await sections();
      const epoch = await world.redis.get('home:sections:epoch');
      expect((await admin('patch', `/admin/products/${p['b1-1'].id}`, { priceMinor: -5 })).status).toBeGreaterThanOrEqual(400);
      expect(await world.redis.get('home:sections:epoch')).toBe(epoch);
      expect((await sections()).cache).toBe('HIT');
    });

    it('Redis unavailable: the endpoint still answers from the database (BYPASS) with the same products — Home never depends on Redis', async () => {
      const warm = (await sections()).body;
      const appRedis = world.app.get(REDIS_CLIENT) as any; // the APPLICATION's client (the test's own `world.redis` is a different connection)
      const spies = (['get', 'set', 'incr', 'eval'] as const).map((cmd) => jest.spyOn(appRedis, cmd as any).mockRejectedValue(new Error("Stream isn't writeable and enableOfflineQueue options is false")));
      try {
        const down = await sections();
        expect(down.res.status).toBe(200);
        expect(down.cache).toBe('BYPASS');
        for (const id of SECTIONS) expect(ids(down.body, id)).toEqual(ids(warm, id));
        expect(down.body.sections.every((x: any) => x.status === 'OK')).toBe(true);
      } finally {
        spies.forEach((spy) => spy.mockRestore());
        // The outage legitimately opened the 15 s circuit; the NEXT tests measure a healthy cache, so close it (test hygiene only).
        (world.app.get(HomeSectionsCache) as any).circuitOpenUntil = 0;
      }
      expect((await sections()).res.status).toBe(200);
    });
  });

  describe('concurrency and load', () => {
    it('a cold stampede of 40 simultaneous requests runs the section queries ONCE (3 statements), not 40 times', async () => {
      queryLog = [];
      const results = await Promise.all(Array.from({ length: 40 }, () => sections()));
      expect(results.every((r) => r.res.status === 200)).toBe(true);
      const first = results[0].body;
      for (const r of results) for (const id of SECTIONS) expect(ids(r.body, id)).toEqual(ids(first, id));
      expect(queryLog.filter((q) => q.includes('ROW_NUMBER()')).length).toBe(3);
      expect(queryLog.filter((q) => q.includes('FROM marketplace_sectors') || q.includes('"marketplace_sectors"')).length).toBeLessThanOrEqual(5); // 1 sector list + the 3 sector lookups of the existing vendor listing + the all-stores list (PD-058) — constant, not per request
    });

    it('database statements for one cold request are a small constant (no per-vendor / per-product queries) and ZERO when warm', async () => {
      queryLog = [];
      await sections();
      const cold = queryLog.length;
      queryLog = [];
      await sections();
      expect(queryLog.length).toBe(0);
      // the legacy composition costs, per vendor-or-section request, at least 1 statement: 1 + 3 + 18 requests
      expect(cold).toBeLessThan(40);
    });
  });

  describe('PD-058 — Offers section, Recommended stores, See all', () => {
    it('items of a store\'s "Offers" section are in the Offers row (no discount), first in the store menu, and the section is listed first', async () => {
      const category = expectData<any>(await admin('post', '/admin/product-categories', { vendorBranchId: v.d1.branchId, name: 'Offers', nameAr: 'العروض', isOffers: true }), 201);
      expect(category.isOffers).toBe(true);
      const bundle = expectData<any>(
        await admin('post', '/admin/products', { vendorBranchId: v.d1.branchId, categoryId: category.id, name: 'Half chicken + 2 kofta', priceMinor: 15000, pricingUnit: 'PIECE', inventoryMode: 'OPEN' }),
        201,
      );
      await world.ds.query(`UPDATE products SET approval_status = 'APPROVED' WHERE id = $1`, [bundle.id]);
      await clearHomeCache();
      const offered = (await sections()).body.sections.find((x: any) => x.id === 'OFFERS').products.find((x: any) => x.id === bundle.id);
      expect(offered).toEqual(expect.objectContaining({ inOffersCategory: true, activeOffer: null, priceMinor: 15000, vendorName: 'HP d1' }));
      const categories = expectData<any[]>(await get(`/vendor-branches/${v.d1.branchId}/categories`));
      expect(categories[0].id).toBe(category.id);
      expect(categories[0].isOffers).toBe(true); // the app tags the section
      const menu = expectData<any[]>(await get(`/vendor-branches/${v.d1.branchId}/products`));
      expect(menu[0].id).toBe(bundle.id);
      // owner 2026-12-24: every item of the section carries the offer tag in the store menu and on its own page
      expect(menu[0].inOffersCategory).toBe(true);
      expect(menu.filter((x) => x.id !== bundle.id).every((x) => x.inOffersCategory === false)).toBe(true);
      expect(expectData<any>(await get(`/products/${bundle.id}`)).inOffersCategory).toBe(true);
      // the customer "Offers" filters find it: the store's menu (hasOffers / sort=offers) and the sector's store list (hasOffers + badge)
      expect(expectData<any[]>(await get(`/vendor-branches/${v.d1.branchId}/products?hasOffers=true`)).map((x) => x.id)).toEqual([bundle.id]);
      expect(expectData<any[]>(await get(`/vendor-branches/${v.d1.branchId}/products?sort=offers`))[0].id).toBe(bundle.id);
      const secD = expectData<any[]>(await get('/sectors')).find((x) => x.name.startsWith('Sec D'));
      const withOffers = expectData<any[]>(await get(`/vendors?sectorId=${secD.id}&hasOffers=true`));
      expect(withOffers.map((x) => x.id)).toEqual([v.d1.branchId]);
      expect(withOffers[0].hasOffer).toBe(true);
      // switching the section off takes its items out of the Offers row
      expectData(await admin('patch', `/admin/product-categories/${category.id}`, { isOffers: false }));
      expect(ids((await sections()).body, 'OFFERS')).not.toContain(bundle.id);
      expect(expectData<any[]>(await get(`/vendors?sectorId=${secD.id}&hasOffers=true`))).toEqual([]);
    });

    it('the Recommended row follows the admin\'s list and order; only admins with MANAGE_VENDORS may set it; inactive stores are refused', async () => {
      const featured = (await sections()).body.vendors.map((x: any) => x.id);
      expectData(await admin('post', '/admin/vendors/recommended', { ids: [v.d1.vendorId, v.a2.vendorId] }), 201);
      const after = (await sections()).body;
      expect(after.recommended.map((x: any) => x.id)).toEqual([v.d1.branchId, v.a2.branchId]);
      // a recommended store with a second branch is listed ONCE (its first branch in the arranged order)
      const [twin] = await world.ds.query(
        `INSERT INTO vendor_branches SELECT (jsonb_populate_record(NULL::vendor_branches, to_jsonb(b) || jsonb_build_object('id', gen_random_uuid(), 'created_at', now() - interval '1 day'))).* FROM vendor_branches b WHERE b.id = $1 RETURNING id`,
        [v.d1.branchId],
      );
      await clearHomeCache();
      expect((await sections()).body.recommended.map((x: any) => x.id)).toEqual([v.d1.branchId, v.a2.branchId]);
      await world.ds.query('DELETE FROM vendor_branches WHERE id = $1', [twin.id]);
      await clearHomeCache();
      expect(after.vendors.map((x: any) => x.id)).toEqual(featured); // the rating-based Featured row is unchanged
      const inZoneB = (await sections(`?deliveryZoneId=${zoneB.id}`)).body;
      expect(inZoneB.recommended).toEqual([]); // neither store serves zone B

      const customer = await s.customer('Not an admin');
      expect((await world.api('post', '/admin/vendors/recommended', { token: customer.accessToken, body: { ids: [] } })).status).toBe(403);
      await world.ds.query('UPDATE vendors SET is_active = false WHERE id = $1', [v.c1.vendorId]);
      expect((await admin('post', '/admin/vendors/recommended', { ids: [v.c1.vendorId] })).status).toBe(400);
      await world.ds.query('UPDATE vendors SET is_active = true WHERE id = $1', [v.c1.vendorId]);

      expectData(await admin('post', '/admin/vendors/recommended', { ids: [] }), 201);
      expect((await sections()).body.recommended).toEqual([]);
    });

    it('`full=true` (See all) lists more than 3 items of a store, cached apart from the Home row', async () => {
      const row = (await sections('?sections=NEW')).body;
      const fullList = await sections('?sections=NEW&full=true');
      expect(fullList.cache).toBe('MISS');
      const ofC1 = (body: any) => body.sections[0].products.filter((x: any) => x.vendorBranchId === v.c1.branchId).length;
      expect(ofC1(row)).toBe(3);
      expect(ofC1(fullList.body)).toBe(4);
    });
  });

  describe('PD-060 — the Offers page', () => {
    it('lists every offer item with its store, each store with its sector and store-wide deals, no banners; cached', async () => {
      await world.ds.query(
        `INSERT INTO promotions (name, name_ar, kind, target, discount_type, discount_value, scope_type, starts_at, ends_at, is_active, created_by_user_id)
         VALUES ('Free delivery', 'توصيل مجاني', 'AUTOMATIC', 'DELIVERY_FEE', 'PERCENTAGE', 100, 'ALL', now() - interval '1 day', now() + interval '1 day', true, $1)`,
        [customerId],
      );
      await clearHomeCache();
      const first = await get('/home/offers-page');
      expect(first.headers['x-home-cache']).toBe('MISS');
      const page = expectData<any>(first);
      expect(Object.keys(page).sort()).toEqual(['generatedAt', 'hatlyDeals', 'products', 'scope', 'sectors', 'stores']);
      // the flash sale item and the store-wide deal's items are there, each item's store is in the stores list
      expect(page.products.map((x: any) => x.id)).toContain(p['a2-2'].id);
      const storeIds = new Set(page.stores.map((x: any) => x.id));
      for (const item of page.products) expect(storeIds.has(item.vendorBranchId)).toBe(true);
      const flash = page.products.find((x: any) => x.id === p['a2-2'].id);
      expect(flash.activeOffer).toEqual(expect.objectContaining({ mechanism: 'FLASH_SALE', endAt: expect.any(String) }));
      const b1 = page.stores.find((x: any) => x.id === v.b1.branchId);
      expect(b1.deals).toEqual([expect.objectContaining({ name: 'Ten', discountType: 'PERCENTAGE', discountValue: 1000, endAt: expect.any(String) })]);
      expect(b1.offerCount).toBeGreaterThanOrEqual(1);
      expect(b1.sectorId).toEqual(expect.any(String));
      expect(page.sectors.map((x: any) => x.id)).toContain(b1.sectorId);
      // a store with no offer is not on the page
      expect(page.stores.every((x: any) => x.offerCount > 0)).toBe(true);
      // Hatly's own deals are on the page too (free delivery), in the app's Deal shape
      expect(page.hatlyDeals).toEqual([expect.objectContaining({ name: 'Free delivery', kind: 'AUTOMATIC', target: 'DELIVERY_FEE', discountValue: 100, status: 'AVAILABLE' })]);
      expect((await get('/home/offers-page')).headers['x-home-cache']).toBe('HIT');
    });
  });
});
