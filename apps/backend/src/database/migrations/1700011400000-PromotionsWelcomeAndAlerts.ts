import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Promotions phase 3 (owner decisions 2026-12-04, PD-020). Additive only.
 *
 * Welcome vouchers ("a voucher for the first N new users"): a VOUCHER promotion marked `auto_issue = 'ON_VERIFICATION'` hands one of its
 * pre-generated, unassigned codes to each new customer when Operations verify the sign-up. The batch size is the quota (200 codes = the
 * first 200 verified sign-ups). Each code then lives `voucher_valid_days` from the day it is given (`promotion_codes.expires_at`), and
 * `max_order_share_percent` caps the discount at a share of the order's items. One welcome voucher per phone (`issued_device_hash`).
 * It is a promotion discount (paid as set on the promotion, like every other deal) — not money in the wallet: it cannot be withdrawn,
 * refunded as cash or carried past its expiry.
 *
 * Fraud alerts: one OPEN row per (kind, subject); a repeat raises `occurrences` and `last_seen_at` instead of adding rows. Staff review
 * them (dismiss / actioned) on the admin "Promo alerts" page.
 */
export class PromotionsWelcomeAndAlerts1700011400000 implements MigrationInterface {
  name = 'PromotionsWelcomeAndAlerts1700011400000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "promotions" ADD COLUMN IF NOT EXISTS "auto_issue" varchar(20) NULL`);
    await q.query(`ALTER TABLE "promotions" ADD CONSTRAINT "promotions_auto_issue_check" CHECK ("auto_issue" IS NULL OR ("auto_issue" = 'ON_VERIFICATION' AND "kind" = 'VOUCHER'))`);
    await q.query(`ALTER TABLE "promotions" ADD COLUMN IF NOT EXISTS "voucher_valid_days" int NULL CHECK ("voucher_valid_days" IS NULL OR "voucher_valid_days" BETWEEN 1 AND 365)`);
    await q.query(`ALTER TABLE "promotions" ADD COLUMN IF NOT EXISTS "max_order_share_percent" int NULL CHECK ("max_order_share_percent" IS NULL OR "max_order_share_percent" BETWEEN 1 AND 100)`);
    await q.query(`ALTER TABLE "promotion_codes" ADD COLUMN IF NOT EXISTS "expires_at" timestamptz NULL`);
    await q.query(`ALTER TABLE "promotion_codes" ADD COLUMN IF NOT EXISTS "issued_device_hash" varchar(64) NULL`);
    await q.query(`CREATE INDEX IF NOT EXISTS "idx_promotion_codes_free" ON "promotion_codes" ("promotion_id") WHERE "assigned_customer_id" IS NULL AND "disabled_at" IS NULL`);
    await q.query(`CREATE INDEX IF NOT EXISTS "idx_promotion_codes_assigned" ON "promotion_codes" ("assigned_customer_id") WHERE "assigned_customer_id" IS NOT NULL`);

    await q.query(`
      CREATE TABLE "promotion_alerts" (
        "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        "kind" varchar(30) NOT NULL CHECK ("kind" IN ('SHARED_DEVICE','CODE_GUESSING','BUDGET_BURN','USE_THEN_CANCEL')),
        "subject_key" varchar(200) NOT NULL,
        "customer_id" uuid NULL REFERENCES "users"("id"),
        "promotion_id" uuid NULL REFERENCES "promotions"("id"),
        "details" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "occurrences" int NOT NULL DEFAULT 1,
        "first_seen_at" timestamptz NOT NULL DEFAULT now(),
        "last_seen_at" timestamptz NOT NULL DEFAULT now(),
        "status" varchar(12) NOT NULL DEFAULT 'OPEN' CHECK ("status" IN ('OPEN','DISMISSED','ACTIONED')),
        "resolved_by_user_id" uuid NULL REFERENCES "users"("id"),
        "resolved_at" timestamptz NULL,
        "note" varchar(500) NULL
      )`);
    await q.query(`CREATE UNIQUE INDEX "uq_promotion_alerts_open" ON "promotion_alerts" ("kind", "subject_key") WHERE "status" = 'OPEN'`);
    await q.query(`CREATE INDEX "idx_promotion_alerts_status" ON "promotion_alerts" ("status", "last_seen_at" DESC)`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "promotion_alerts"`);
    await q.query(`DROP INDEX IF EXISTS "idx_promotion_codes_assigned"`);
    await q.query(`DROP INDEX IF EXISTS "idx_promotion_codes_free"`);
    await q.query(`ALTER TABLE "promotion_codes" DROP COLUMN IF EXISTS "issued_device_hash"`);
    await q.query(`ALTER TABLE "promotion_codes" DROP COLUMN IF EXISTS "expires_at"`);
    await q.query(`ALTER TABLE "promotions" DROP COLUMN IF EXISTS "max_order_share_percent"`);
    await q.query(`ALTER TABLE "promotions" DROP COLUMN IF EXISTS "voucher_valid_days"`);
    await q.query(`ALTER TABLE "promotions" DROP CONSTRAINT IF EXISTS "promotions_auto_issue_check"`);
    await q.query(`ALTER TABLE "promotions" DROP COLUMN IF EXISTS "auto_issue"`);
  }
}
