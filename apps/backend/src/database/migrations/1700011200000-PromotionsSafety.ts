import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Promotions safety (owner decisions 2026-12-04, PD-020). Additive only.
 *  - users: who verified a customer for promotions and how (operations call, SMS code, …) — SMS is off for now, so operations verify
 *    new sign-ups by phone; `promo_device_check_waived` lets operations clear a false device match (a phone that changed hands).
 *  - customer_devices: the hashed app device id each customer used (one "new customer" benefit per phone, whatever SIM is in it).
 *  - promotion_redemptions.device_hash: the device that took each deal.
 *  - promotions.max_delivered_orders: "the customer's first N delivered orders" (null = no such rule).
 *  - Existing customers who already ordered are treated as verified (they are real), so nothing changes for them.
 */
export class PromotionsSafety1700011200000 implements MigrationInterface {
  name = 'PromotionsSafety1700011200000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "users"
      ADD COLUMN "promo_verified_at" timestamptz NULL,
      ADD COLUMN "promo_verified_by_user_id" uuid NULL REFERENCES "users"("id"),
      ADD COLUMN "promo_verification_method" varchar(16) NULL CHECK ("promo_verification_method" IS NULL OR "promo_verification_method" IN ('OPS_CALL','SMS','FIELD_SALES','HISTORY')),
      ADD COLUMN "promo_device_check_waived" boolean NOT NULL DEFAULT false`);
    await q.query(`
      UPDATE "users" u SET "promo_verified_at" = now(), "promo_verification_method" = 'HISTORY'
       WHERE u."role" = 'CUSTOMER' AND u."deleted_at" IS NULL
         AND (u."is_phone_verified" OR EXISTS (SELECT 1 FROM "orders" o WHERE o."customer_id" = u."id" AND o."status"::text IN ('DELIVERED', 'COLLECTED')))`);
    await q.query(`
      CREATE TABLE "customer_devices" (
        "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "device_hash" varchar(64) NOT NULL,
        "first_seen_at" timestamptz NOT NULL DEFAULT now(),
        "last_seen_at" timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY ("user_id", "device_hash")
      )`);
    await q.query(`CREATE INDEX "idx_customer_devices_hash" ON "customer_devices" ("device_hash")`);
    await q.query(`ALTER TABLE "promotion_redemptions" ADD COLUMN "device_hash" varchar(64) NULL`);
    await q.query(`CREATE INDEX "idx_promotion_redemptions_device" ON "promotion_redemptions" ("promotion_id", "device_hash") WHERE "reversed_at" IS NULL AND "device_hash" IS NOT NULL`);
    await q.query(`ALTER TABLE "promotions" ADD COLUMN "max_delivered_orders" int NULL CHECK ("max_delivered_orders" IS NULL OR "max_delivered_orders" > 0)`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "promotions" DROP COLUMN IF EXISTS "max_delivered_orders"`);
    await q.query(`DROP INDEX IF EXISTS "idx_promotion_redemptions_device"`);
    await q.query(`ALTER TABLE "promotion_redemptions" DROP COLUMN IF EXISTS "device_hash"`);
    await q.query(`DROP TABLE IF EXISTS "customer_devices"`);
    await q.query(`ALTER TABLE "users" DROP COLUMN IF EXISTS "promo_device_check_waived", DROP COLUMN IF EXISTS "promo_verification_method",
      DROP COLUMN IF EXISTS "promo_verified_by_user_id", DROP COLUMN IF EXISTS "promo_verified_at"`);
  }
}
