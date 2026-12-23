import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Owner 2026-12-23 (PD-056): one flash-sale offer can cover several products, each with ITS OWN price after discount or its own % off
 * (products have different prices, so one shared special price does not fit). Both columns are optional: a product with neither
 * keeps the offer's shared special price, exactly as before. Additive; the old release ignores the columns.
 */
export class OfferProductPrices1700014800000 implements MigrationInterface {
  name = 'OfferProductPrices1700014800000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "offer_products" ADD COLUMN "special_price_minor" bigint NULL`);
    await q.query(`ALTER TABLE "offer_products" ADD COLUMN "discount_percent" integer NULL`);
    await q.query(`
      ALTER TABLE "offer_products" ADD CONSTRAINT "chk_offer_products_own_price" CHECK (
        ("special_price_minor" IS NULL OR "special_price_minor" > 0)
        AND ("discount_percent" IS NULL OR "discount_percent" BETWEEN 1 AND 99)
        AND NOT ("special_price_minor" IS NOT NULL AND "discount_percent" IS NOT NULL)
      )`);
    // A flash sale may now have no shared special price when every one of its products has its own (the service checks that).
    await q.query(`ALTER TABLE "offers" DROP CONSTRAINT IF EXISTS "chk_offers_mechanism_fields"`);
    await q.query(`ALTER TABLE "offers" ADD CONSTRAINT "chk_offers_mechanism_fields" CHECK (
      ("mechanism" = 'SUBTOTAL_DISCOUNT' AND "discount_type" IS NOT NULL AND "discount_value" IS NOT NULL AND "special_price_minor" IS NULL AND "buy_quantity" IS NULL)
      OR ("mechanism" = 'FLASH_SALE' AND "discount_type" IS NULL AND "discount_value" IS NULL AND "buy_quantity" IS NULL)
      OR ("mechanism" = 'BUY_X_GET_Y' AND "buy_quantity" BETWEEN 1 AND 20 AND "get_quantity" BETWEEN 1 AND 20 AND "get_discount_percent" BETWEEN 1 AND 100
          AND "special_price_minor" IS NULL AND "discount_type" IS NULL AND "discount_value" IS NULL))`);
  }

  public async down(q: QueryRunner): Promise<void> {
    // Rollback: the per-product prices are about to be dropped, so no flash sale that used them may keep selling — every such offer
    // is switched off (otherwise its products would fall back to the shared price, a discount the owner never set). Those with no
    // shared price cannot exist under the old rule: they are also deleted (soft, so they cannot be switched back on), keeping a
    // placeholder price only to satisfy the old check. Re-create them by hand after a rollback.
    await q.query(`
      UPDATE "offers" o SET "is_active" = false, "updated_at" = now()
       WHERE o."mechanism" = 'FLASH_SALE'
         AND EXISTS (SELECT 1 FROM "offer_products" p WHERE p."offer_id" = o."id" AND (p."special_price_minor" IS NOT NULL OR p."discount_percent" IS NOT NULL))`);
    await q.query(`
      UPDATE "offers" SET "is_active" = false, "deleted_at" = coalesce("deleted_at", now()), "special_price_minor" = 1
       WHERE "mechanism" = 'FLASH_SALE' AND "special_price_minor" IS NULL`);
    await q.query(`ALTER TABLE "offers" DROP CONSTRAINT IF EXISTS "chk_offers_mechanism_fields"`);
    await q.query(`ALTER TABLE "offers" ADD CONSTRAINT "chk_offers_mechanism_fields" CHECK (
      ("mechanism" = 'SUBTOTAL_DISCOUNT' AND "discount_type" IS NOT NULL AND "discount_value" IS NOT NULL AND "special_price_minor" IS NULL AND "buy_quantity" IS NULL)
      OR ("mechanism" = 'FLASH_SALE' AND "special_price_minor" IS NOT NULL AND "discount_type" IS NULL AND "discount_value" IS NULL AND "buy_quantity" IS NULL)
      OR ("mechanism" = 'BUY_X_GET_Y' AND "buy_quantity" BETWEEN 1 AND 20 AND "get_quantity" BETWEEN 1 AND 20 AND "get_discount_percent" BETWEEN 1 AND 100
          AND "special_price_minor" IS NULL AND "discount_type" IS NULL AND "discount_value" IS NULL))`);
    await q.query(`ALTER TABLE "offer_products" DROP CONSTRAINT IF EXISTS "chk_offer_products_own_price"`);
    await q.query(`ALTER TABLE "offer_products" DROP COLUMN IF EXISTS "discount_percent"`);
    await q.query(`ALTER TABLE "offer_products" DROP COLUMN IF EXISTS "special_price_minor"`);
  }
}
