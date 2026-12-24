import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Owner 2026-12-24 (PD-058):
 *  - `product_categories.is_offers`: a store's "Offers" section. Its items are offers by PLACEMENT only (shown first in the store's menu,
 *    on the Offers page, Home and Explore); they sell at their own price — no discount, nothing shared with the store.
 *  - `vendors.recommended_order`: the admin's "Recommended" stores, a separate Home row, in the order set (1 = first); null = not
 *    recommended. Same shape as `display_order` (PD-045).
 *  "Most ordered" (delivered orders of the last 30 days) uses the existing (status, created_at) index on orders — no new index.
 * Additive; the running release ignores the columns.
 */
export class OffersCategoryAndRecommendedStores1700014900000 implements MigrationInterface {
  name = 'OffersCategoryAndRecommendedStores1700014900000';

  public async up(q: QueryRunner): Promise<void> {
    // Fail fast rather than queue every menu / store read behind a long transaction (same guard as StaffMonitoring).
    await q.query(`SET LOCAL lock_timeout = '5s'`);
    await q.query(`ALTER TABLE "product_categories" ADD COLUMN "is_offers" boolean NOT NULL DEFAULT false`);
    await q.query(`ALTER TABLE "vendors" ADD COLUMN "recommended_order" integer NULL`);
    await q.query(`ALTER TABLE "vendors" ADD CONSTRAINT "chk_vendors_recommended_order" CHECK ("recommended_order" IS NULL OR "recommended_order" >= 1)`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "vendors" DROP CONSTRAINT IF EXISTS "chk_vendors_recommended_order"`);
    await q.query(`ALTER TABLE "vendors" DROP COLUMN IF EXISTS "recommended_order"`);
    await q.query(`ALTER TABLE "product_categories" DROP COLUMN IF EXISTS "is_offers"`);
  }
}
