import { randomUUID } from 'crypto';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DataSource } from 'typeorm';
import { createIntegrationApp } from './support/app';
import { TestData } from './support/test-data';
import { MarketplaceSector } from '../../src/modules/sectors/entities/marketplace-sector.entity';
import { Vendor } from '../../src/modules/vendors/entities/vendor.entity';
import { VendorBranch } from '../../src/modules/vendors/entities/vendor-branch.entity';
import { ProductCategory } from '../../src/modules/products/entities/product-category.entity';
import { Product } from '../../src/modules/products/entities/product.entity';
import { ProductsService } from '../../src/modules/products/products.service';

/**
 * Owner request 2026-12-01 — drag to sort the menu. Real PostgreSQL: the reorder SQL (unnest WITH ORDINALITY) writes the new order,
 * the customer menu follows it, an untouched menu keeps its old newest-first order, and a stale or partial list is refused unchanged.
 */
describe('Real PostgreSQL — menu drag to sort', () => {
  let app: NestExpressApplication;
  let ds: DataSource;
  let data: TestData;
  let products: ProductsService;

  beforeAll(async () => {
    app = await createIntegrationApp();
    ds = app.get(DataSource);
    data = new TestData(ds);
    products = app.get(ProductsService);
  });
  afterEach(async () => {
    await data.dispose();
  });
  afterAll(async () => {
    await app?.close();
  });

  async function branch(): Promise<VendorBranch> {
    const sector = await data.save<MarketplaceSector>(MarketplaceSector, { name: 'Reorder Sector', slug: `reorder-${randomUUID()}`, sortOrder: 0, isActive: true });
    const vendor = await data.save<Vendor>(Vendor, { name: `Reorder Vendor ${randomUUID()}`, category: 'RESTAURANT', isActive: true });
    return data.save<VendorBranch>(VendorBranch, {
      vendorId: vendor.id, name: 'Main', address: '1 St', latitude: 30.4, longitude: 31.5, marketplaceSectorId: sector.id,
      isActive: true, isOpen: true, ratingCount: 0, ratingSumStars: 0,
    });
  }
  const category = (vendorBranchId: string, name: string) => data.save<ProductCategory>(ProductCategory, { vendorBranchId, name, sortOrder: 0, isActive: true });
  const product = (vendorBranchId: string, categoryId: string, name: string, createdAt: Date) =>
    data.save<Product>(Product, { vendorBranchId, categoryId, name, priceMinor: 5000, isAvailable: true, createdAt } as Partial<Product>);

  it('an untouched menu keeps its order (newest first); after a drag the customer menu follows the new order', async () => {
    const b = await branch();
    const c = await category(b.id, 'Mains');
    const old = await product(b.id, c.id, 'Old', new Date('2026-01-01T00:00:00Z'));
    const mid = await product(b.id, c.id, 'Mid', new Date('2026-02-01T00:00:00Z'));
    const fresh = await product(b.id, c.id, 'New', new Date('2026-03-01T00:00:00Z'));
    const names = async () => (await products.getProducts(b.id, {})).data.map((p) => p.name);
    expect(await names()).toEqual(['New', 'Mid', 'Old']);

    const admin = await products.adminReorderProducts(c.id, [old.id, fresh.id, mid.id]);
    expect(admin.map((p) => p.name)).toEqual(['Old', 'New', 'Mid']);
    expect(await names()).toEqual(['Old', 'New', 'Mid']);
  });

  it('categories: the new order is what admins and customers see', async () => {
    const b = await branch();
    const a = await category(b.id, 'A');
    const z = await category(b.id, 'Z');
    const m = await category(b.id, 'M');
    expect((await products.adminReorderCategories(b.id, [z.id, m.id, a.id])).map((c) => c.name)).toEqual(['Z', 'M', 'A']);
    expect((await products.getCategories(b.id)).map((c) => c.name)).toEqual(['Z', 'M', 'A']);
  });

  it('a partial, foreign or duplicated list is refused and nothing changes', async () => {
    const b = await branch();
    const c = await category(b.id, 'Mains');
    const p1 = await product(b.id, c.id, 'P1', new Date('2026-01-01T00:00:00Z'));
    const p2 = await product(b.id, c.id, 'P2', new Date('2026-02-01T00:00:00Z'));
    await expect(products.adminReorderProducts(c.id, [p1.id])).rejects.toThrow(/menu changed/);
    await expect(products.adminReorderProducts(c.id, [p1.id, randomUUID()])).rejects.toThrow(/menu changed/);
    await expect(products.adminReorderProducts(c.id, [p1.id, p1.id])).rejects.toThrow(/menu changed/);
    const other = await category(b.id, 'Other');
    await expect(products.adminReorderCategories(b.id, [c.id])).rejects.toThrow(/menu changed/);
    expect((await ds.query(`SELECT count(*)::int AS n FROM products WHERE id = ANY($1) AND sort_order <> 0`, [[p1.id, p2.id]]))[0].n).toBe(0);
    expect((await ds.query(`SELECT count(*)::int AS n FROM product_categories WHERE id = ANY($1) AND sort_order <> 0`, [[c.id, other.id]]))[0].n).toBe(0);
  });
});
