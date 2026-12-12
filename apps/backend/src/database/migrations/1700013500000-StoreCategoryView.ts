import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Store category view (owner decision 2026-12-12, PD-036).
 *
 *  - vendors.category_view: how the store's menu categories appear in the customer app — AUTO (default: large tiles when the store has
 *    many categories, small chips otherwise), CHIPS (always the small chips at the top) or TILES (always large category tiles).
 *  - product_categories.image_url: an optional picture for a category tile (an uploaded `/uploads/files/...` reference). Without one the
 *    app shows the first product photo of that category.
 *
 * Additive. `down` drops both columns.
 */
export class StoreCategoryView1700013500000 implements MigrationInterface {
  name = 'StoreCategoryView1700013500000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "vendors" ADD COLUMN IF NOT EXISTS "category_view" varchar(10) NOT NULL DEFAULT 'AUTO'`);
    await q.query(`ALTER TABLE "vendors" DROP CONSTRAINT IF EXISTS "chk_vendors_category_view"`);
    await q.query(`ALTER TABLE "vendors" ADD CONSTRAINT "chk_vendors_category_view" CHECK ("category_view" IN ('AUTO', 'CHIPS', 'TILES'))`);
    await q.query(`ALTER TABLE "product_categories" ADD COLUMN IF NOT EXISTS "image_url" varchar NULL`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "product_categories" DROP COLUMN IF EXISTS "image_url"`);
    await q.query(`ALTER TABLE "vendors" DROP CONSTRAINT IF EXISTS "chk_vendors_category_view"`);
    await q.query(`ALTER TABLE "vendors" DROP COLUMN IF EXISTS "category_view"`);
  }
}
