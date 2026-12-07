import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Owner decisions of 2026-12-07 (PD-027). Schema only; nothing that exists is re-priced or back-dated.
 *
 *  1. Who pays a discount. Every store offer says who pays it: the STORE, HATLY or both (SHARED, the store's percentage). Existing
 *     offers become HATLY — what actually happened until now — so live orders and reports do not change; an admin changes them going
 *     forward. A Hatly deal (promotion) may list stores that pay a share of the discount given on their items
 *     (`promotion_store_shares`).
 *     Per order part (segment), frozen at checkout:
 *       - `store_paid_discount_minor`: the discount the store pays itself — the driver pays the store that much less at pickup;
 *       - `store_share_owed_minor`: the store's share of a shared offer or a Hatly deal — the store is paid in full at pickup and owes
 *         this at its settlement.
 *     The discount rows keep the store's part too (`offer_consumptions.store_share_minor`, `promotion_redemptions.store_share_minor`)
 *     so a cancellation gives back exactly Hatly's part in the "Hatly-funded discount" ledger.
 *     Store settlements store both amounts per line and in total.
 *  2. Buy X get Y / Nth piece: a third store offer mechanism, BUY_X_GET_Y (buy_quantity, get_quantity, get_discount_percent 1–100).
 *     Its discount is on items, recorded per order item like a flash sale.
 *  3. Per-store pickup: `order_vendor_segments.picked_up_at` — the driver marks each store of a multi-store order.
 *  4. Store phone numbers with a WhatsApp mark: `vendor_branches.contact_phones`.
 */
export class OfferFundingDriverOps1700012500000 implements MigrationInterface {
  name = 'OfferFundingDriverOps1700012500000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "vendor_branches" ADD COLUMN IF NOT EXISTS "contact_phones" jsonb NOT NULL DEFAULT '[]'::jsonb`);

    // ---- offers: who pays + Buy X get Y
    await q.query(`ALTER TABLE "offers"
      ADD COLUMN "funded_by" varchar(8) NOT NULL DEFAULT 'HATLY',
      ADD COLUMN "store_share_percent" int NULL,
      ADD COLUMN "buy_quantity" int NULL,
      ADD COLUMN "get_quantity" int NULL,
      ADD COLUMN "get_discount_percent" int NULL`);
    await q.query(`ALTER TABLE "offers" ADD CONSTRAINT "chk_offers_funded_by" CHECK (
      ("funded_by" IN ('STORE','HATLY') AND "store_share_percent" IS NULL)
      OR ("funded_by" = 'SHARED' AND "store_share_percent" BETWEEN 1 AND 99))`);
    await q.query(`ALTER TABLE "offers" DROP CONSTRAINT IF EXISTS "chk_offers_mechanism"`);
    await q.query(`ALTER TABLE "offers" ADD CONSTRAINT "chk_offers_mechanism" CHECK ("mechanism" IN ('SUBTOTAL_DISCOUNT', 'FLASH_SALE', 'BUY_X_GET_Y'))`);
    await q.query(`ALTER TABLE "offers" DROP CONSTRAINT IF EXISTS "chk_offers_mechanism_fields"`);
    await q.query(`ALTER TABLE "offers" ADD CONSTRAINT "chk_offers_mechanism_fields" CHECK (
      ("mechanism" = 'SUBTOTAL_DISCOUNT' AND "discount_type" IS NOT NULL AND "discount_value" IS NOT NULL AND "special_price_minor" IS NULL AND "buy_quantity" IS NULL)
      OR ("mechanism" = 'FLASH_SALE' AND "special_price_minor" IS NOT NULL AND "discount_type" IS NULL AND "discount_value" IS NULL AND "buy_quantity" IS NULL)
      OR ("mechanism" = 'BUY_X_GET_Y' AND "buy_quantity" BETWEEN 1 AND 20 AND "get_quantity" BETWEEN 1 AND 20 AND "get_discount_percent" BETWEEN 1 AND 100
          AND "special_price_minor" IS NULL AND "discount_type" IS NULL AND "discount_value" IS NULL))`);

    // ---- discount rows: the store's part
    await q.query(`ALTER TABLE "offer_consumptions" ADD COLUMN "store_share_minor" bigint NOT NULL DEFAULT 0`);
    await q.query(`ALTER TABLE "offer_consumptions" DROP CONSTRAINT IF EXISTS "chk_offer_consumptions_mechanism"`);
    await q.query(`ALTER TABLE "offer_consumptions" ADD CONSTRAINT "chk_offer_consumptions_mechanism" CHECK ("mechanism_snapshot" IN ('SUBTOTAL_DISCOUNT', 'FLASH_SALE', 'BUY_X_GET_Y'))`);
    await q.query(`ALTER TABLE "offer_consumptions" DROP CONSTRAINT IF EXISTS "chk_offer_consumptions_unit"`);
    await q.query(`ALTER TABLE "offer_consumptions" ADD CONSTRAINT "chk_offer_consumptions_unit" CHECK (
      ("mechanism_snapshot" IN ('FLASH_SALE','BUY_X_GET_Y') AND "order_item_id" IS NOT NULL AND "order_vendor_segment_id" IS NULL)
      OR ("mechanism_snapshot" = 'SUBTOTAL_DISCOUNT' AND "order_vendor_segment_id" IS NOT NULL AND "order_item_id" IS NULL))`);
    await q.query(`ALTER TABLE "promotion_redemptions" ADD COLUMN "store_share_minor" bigint NOT NULL DEFAULT 0`);

    await q.query(`CREATE TABLE "promotion_store_shares" (
      "promotion_id" uuid NOT NULL REFERENCES "promotions"("id") ON DELETE CASCADE,
      "vendor_branch_id" uuid NOT NULL REFERENCES "vendor_branches"("id"),
      "share_percent" int NOT NULL CHECK ("share_percent" BETWEEN 1 AND 100),
      "created_at" timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY ("promotion_id", "vendor_branch_id"))`);

    // ---- order parts: frozen store parts + per-store pickup
    await q.query(`ALTER TABLE "order_vendor_segments"
      ADD COLUMN "store_paid_discount_minor" bigint NOT NULL DEFAULT 0,
      ADD COLUMN "store_share_owed_minor" bigint NOT NULL DEFAULT 0,
      ADD COLUMN "picked_up_at" timestamptz NULL`);
    await q.query(`ALTER TABLE "order_vendor_segments" ADD CONSTRAINT "chk_segments_store_parts" CHECK ("store_paid_discount_minor" >= 0 AND "store_share_owed_minor" >= 0) NOT VALID`);
    // Validated separately (a lighter lock than checking every existing row while adding it).
    await q.query(`ALTER TABLE "order_vendor_segments" VALIDATE CONSTRAINT "chk_segments_store_parts"`);

    // ---- store settlements: both store parts
    await q.query(`ALTER TABLE "vendor_settlement_period_lines"
      ADD COLUMN "store_paid_discount_minor" bigint NOT NULL DEFAULT 0,
      ADD COLUMN "store_share_owed_minor" bigint NOT NULL DEFAULT 0`);
    await q.query(`ALTER TABLE "vendor_settlement_periods"
      ADD COLUMN "total_store_paid_discount_minor" bigint NOT NULL DEFAULT 0,
      ADD COLUMN "total_store_share_owed_minor" bigint NOT NULL DEFAULT 0`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "vendor_settlement_periods" DROP COLUMN IF EXISTS "total_store_share_owed_minor", DROP COLUMN IF EXISTS "total_store_paid_discount_minor"`);
    await q.query(`ALTER TABLE "vendor_settlement_period_lines" DROP COLUMN IF EXISTS "store_share_owed_minor", DROP COLUMN IF EXISTS "store_paid_discount_minor"`);
    await q.query(`ALTER TABLE "order_vendor_segments" DROP CONSTRAINT IF EXISTS "chk_segments_store_parts"`);
    await q.query(`ALTER TABLE "order_vendor_segments" DROP COLUMN IF EXISTS "picked_up_at", DROP COLUMN IF EXISTS "store_share_owed_minor", DROP COLUMN IF EXISTS "store_paid_discount_minor"`);
    await q.query(`DROP TABLE IF EXISTS "promotion_store_shares"`);
    await q.query(`ALTER TABLE "promotion_redemptions" DROP COLUMN IF EXISTS "store_share_minor"`);
    // Buy X get Y rows cannot exist under the old constraints: they are removed (their orders keep their frozen amounts).
    await q.query(`DELETE FROM "offer_consumptions" WHERE "mechanism_snapshot" = 'BUY_X_GET_Y'`);
    await q.query(`ALTER TABLE "offer_consumptions" DROP CONSTRAINT IF EXISTS "chk_offer_consumptions_unit"`);
    await q.query(`ALTER TABLE "offer_consumptions" ADD CONSTRAINT "chk_offer_consumptions_unit" CHECK (
      ("mechanism_snapshot" = 'FLASH_SALE' AND "order_item_id" IS NOT NULL AND "order_vendor_segment_id" IS NULL)
      OR ("mechanism_snapshot" = 'SUBTOTAL_DISCOUNT' AND "order_vendor_segment_id" IS NOT NULL AND "order_item_id" IS NULL))`);
    await q.query(`ALTER TABLE "offer_consumptions" DROP CONSTRAINT IF EXISTS "chk_offer_consumptions_mechanism"`);
    await q.query(`ALTER TABLE "offer_consumptions" ADD CONSTRAINT "chk_offer_consumptions_mechanism" CHECK ("mechanism_snapshot" IN ('SUBTOTAL_DISCOUNT', 'FLASH_SALE'))`);
    await q.query(`ALTER TABLE "offer_consumptions" DROP COLUMN IF EXISTS "store_share_minor"`);
    // A Buy X get Y offer cannot exist under the old rules: it is switched off and deleted (soft), then kept as a harmless 1% row.
    await q.query(`UPDATE "offers" SET "is_active" = false, "deleted_at" = coalesce("deleted_at", now()) WHERE "mechanism" = 'BUY_X_GET_Y'`);
    await q.query(`ALTER TABLE "offers" DROP CONSTRAINT IF EXISTS "chk_offers_mechanism_fields"`);
    await q.query(`ALTER TABLE "offers" DROP CONSTRAINT IF EXISTS "chk_offers_mechanism"`);
    await q.query(`UPDATE "offers" SET "mechanism" = 'SUBTOTAL_DISCOUNT', "discount_type" = 'PERCENTAGE', "discount_value" = 1 WHERE "mechanism" = 'BUY_X_GET_Y'`);
    await q.query(`ALTER TABLE "offers" ADD CONSTRAINT "chk_offers_mechanism" CHECK ("mechanism" IN ('SUBTOTAL_DISCOUNT', 'FLASH_SALE'))`);
    await q.query(`ALTER TABLE "offers" ADD CONSTRAINT "chk_offers_mechanism_fields" CHECK (
      ("mechanism" = 'SUBTOTAL_DISCOUNT' AND "discount_type" IS NOT NULL AND "discount_value" IS NOT NULL AND "special_price_minor" IS NULL)
      OR ("mechanism" = 'FLASH_SALE' AND "special_price_minor" IS NOT NULL AND "discount_type" IS NULL AND "discount_value" IS NULL))`);
    await q.query(`ALTER TABLE "offers" DROP CONSTRAINT IF EXISTS "chk_offers_funded_by"`);
    await q.query(`ALTER TABLE "offers" DROP COLUMN IF EXISTS "get_discount_percent", DROP COLUMN IF EXISTS "get_quantity", DROP COLUMN IF EXISTS "buy_quantity", DROP COLUMN IF EXISTS "store_share_percent", DROP COLUMN IF EXISTS "funded_by"`);
    await q.query(`ALTER TABLE "vendor_branches" DROP COLUMN IF EXISTS "contact_phones"`);
  }
}
