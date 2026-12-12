/**
 * PD-036 (owner 2026-12-12) — how a store's menu categories appear in the customer app, over real HTTP and real PostgreSQL:
 * - the store setting `categoryView` (AUTO default / CHIPS / TILES) is set by MANAGE_VENDORS and returned with the branch details;
 * - a category's tile picture is uploaded by MANAGE_CATALOG through the same image boundary as a store logo, and can be removed;
 * - the customer category list gives each category a `tileImageUrl`: its own picture, else the first approved product photo, else null.
 */
import * as request from 'supertest';
import { bootWorld, World } from './support/world';
import { Scenario, Actor, VendorFixture, expectData } from './support/actors';
import { Permission } from '../../src/modules/permissions/permission.enum';
import { PNG_1X1_BASE64 } from '../../src/modules/uploads/image-test-fixtures';

describe('E2E — store category view (PD-036)', () => {
  let world: World;
  let s: Scenario;
  let superAdmin: Actor;
  let catalogAdmin: Actor;
  let otherAdmin: Actor;
  let vendor: VendorFixture;

  const png = Buffer.from(PNG_1X1_BASE64, 'base64');
  const uploadImage = (categoryId: string, token = catalogAdmin.accessToken) =>
    request(world.baseUrl).post(`/api/v1/admin/product-categories/${categoryId}/image`).set('Authorization', `Bearer ${token}`);
  const customerCategories = async () => expectData<any[]>(await world.api('get', `/vendor-branches/${vendor.branchId}/categories`));
  const categoryInList = async (id: string) => (await customerCategories()).find((c) => c.id === id);

  beforeAll(async () => {
    world = await bootWorld();
    s = new Scenario(world);
    superAdmin = await s.superAdmin();
    catalogAdmin = await s.admin([Permission.MANAGE_CATALOG], 'Catalog Admin');
    otherAdmin = await s.admin([Permission.VIEW_ORDERS], 'Other Admin');
    const area = await s.serviceArea({ radiusMeters: 50000 });
    vendor = await s.vendor({ name: 'Tiles Market', serviceAreaId: area.id, lat: 30.421, lng: 31.561 });
  });
  afterAll(async () => {
    try {
      expect(world.unhandledServerErrors()).toEqual([]);
    } finally {
      await world.close();
    }
  });

  it('a store starts on AUTO; MANAGE_VENDORS sets CHIPS / TILES, an unknown value is refused, and the branch details carry it', async () => {
    const details = async () => expectData<any>(await world.api('get', `/vendor-branches/${vendor.branchId}`));
    expect((await details()).vendor.categoryView).toBe('AUTO');

    const set = (categoryView: unknown, token = superAdmin.accessToken) =>
      world.api('patch', `/admin/vendors/${vendor.vendorId}`, { token, body: { categoryView } });
    expect((await set('TILES', otherAdmin.accessToken)).status).toBe(403);
    expect((await set('GRID')).status).toBe(400);
    expect(expectData<any>(await set('TILES')).categoryView).toBe('TILES');
    expect((await details()).vendor.categoryView).toBe('TILES');
    expectData(await set('CHIPS'));
    expect((await details()).vendor.categoryView).toBe('CHIPS');
    // Another field alone leaves the setting as it is.
    expectData(await world.api('patch', `/admin/vendors/${vendor.vendorId}`, { token: superAdmin.accessToken, body: { name: 'Tiles Market' } }));
    expect((await details()).vendor.categoryView).toBe('CHIPS');
  });

  it('a category without a picture or photographed products has no tile picture; then it takes the first product photo in menu order', async () => {
    expect(await categoryInList(vendor.categoryId)).toMatchObject({ tileImageUrl: null, hasItems: false });

    const first = await s.product(vendor, { name: 'First' });
    const second = await s.product(vendor, { name: 'Second' });
    await world.ds.query("UPDATE products SET sort_order = 2, image_url = '/uploads/files/second.webp' WHERE id = $1", [second.id]);
    await world.ds.query("UPDATE products SET sort_order = 1, image_url = '/uploads/files/first.webp' WHERE id = $1", [first.id]);
    expect(await categoryInList(vendor.categoryId)).toMatchObject({ tileImageUrl: '/uploads/files/first.webp', hasItems: true });

    // Same sort order: the newest comes first, exactly like the store's list.
    await world.ds.query("UPDATE products SET sort_order = 0 WHERE id = ANY($1)", [[first.id, second.id]]);
    await world.ds.query("UPDATE products SET created_at = now() - interval '1 day' WHERE id = $1", [first.id]);
    expect((await categoryInList(vendor.categoryId)).tileImageUrl).toBe('/uploads/files/second.webp');
    await world.ds.query("UPDATE products SET sort_order = 1 WHERE id = $1", [first.id]);
    await world.ds.query("UPDATE products SET sort_order = 2 WHERE id = $1", [second.id]);
    expect((await categoryInList(vendor.categoryId)).tileImageUrl).toBe('/uploads/files/first.webp');

    // A product Hatly has not approved never lends its photo (R7: customers never see it).
    await world.ds.query("UPDATE products SET approval_status = 'PENDING' WHERE id = $1", [first.id]);
    expect((await categoryInList(vendor.categoryId)).tileImageUrl).toBe('/uploads/files/second.webp');
    await world.ds.query("UPDATE products SET approval_status = 'APPROVED' WHERE id = $1", [first.id]);

    // A deleted product never lends its photo either (soft delete keeps its row, approval and photo).
    await world.ds.query('UPDATE products SET deleted_at = now() WHERE id = $1', [first.id]);
    expect((await categoryInList(vendor.categoryId)).tileImageUrl).toBe('/uploads/files/second.webp');
    await world.ds.query('UPDATE products SET deleted_at = NULL WHERE id = $1', [first.id]);
  });

  it('MANAGE_CATALOG uploads a tile picture (same image rules as a logo); it wins over the product photo; removing it falls back again', async () => {
    expect((await uploadImage(vendor.categoryId, otherAdmin.accessToken).attach('image', png, { filename: 'c.png', contentType: 'image/png' })).status).toBe(403);
    expect((await request(world.baseUrl).post(`/api/v1/admin/product-categories/${vendor.categoryId}/image`).attach('image', png, { filename: 'c.png', contentType: 'image/png' })).status).toBe(401);
    expect((await uploadImage(vendor.categoryId).attach('image', Buffer.from('<html>pretending</html>'), { filename: 'c.png', contentType: 'image/png' })).status).toBe(400);
    expect((await uploadImage(vendor.categoryId).attach('image', Buffer.from('text'), { filename: 'c.txt', contentType: 'text/plain' })).status).toBe(400);
    expect((await uploadImage(vendor.categoryId)).status).toBe(400);
    expect((await uploadImage('00000000-0000-4000-8000-000000000000').attach('image', png, { filename: 'c.png', contentType: 'image/png' })).status).toBe(404);
    expect((await world.ds.query('SELECT image_url FROM product_categories WHERE id = $1', [vendor.categoryId]))[0].image_url).toBeNull();

    const saved = expectData<any>(await uploadImage(vendor.categoryId).attach('image', png, { filename: 'anything.exe', contentType: 'image/png' }), 201);
    expect(saved.imageUrl).toMatch(/^\/uploads\/files\/[0-9a-f-]+\.webp$/);
    const listed = await categoryInList(vendor.categoryId);
    expect(listed.imageUrl).toBe(saved.imageUrl);
    expect(listed.tileImageUrl).toBe(saved.imageUrl);
    expect((await request(world.baseUrl).get(saved.imageUrl)).status).toBe(200);

    expect((await world.api('delete', `/admin/product-categories/${vendor.categoryId}/image`, { token: otherAdmin.accessToken })).status).toBe(403);
    expect(expectData<any>(await world.api('delete', `/admin/product-categories/${vendor.categoryId}/image`, { token: catalogAdmin.accessToken })).imageUrl).toBeNull();
    expect((await categoryInList(vendor.categoryId)).tileImageUrl).toBe('/uploads/files/first.webp');
  });
});
