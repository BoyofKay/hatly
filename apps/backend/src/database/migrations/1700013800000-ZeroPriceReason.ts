import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Owner 2026-12-13: Operations may enter a price of 0 for a Hatly request / store custom request, with a written reason.
 * `ad_hoc_purchase_records.zero_price_reason` keeps that reason; a CHECK makes 0 impossible without one (and only Operations record 0).
 */
export class ZeroPriceReason1700013800000 implements MigrationInterface {
  name = 'ZeroPriceReason1700013800000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "ad_hoc_purchase_records" ADD COLUMN IF NOT EXISTS "zero_price_reason" varchar(500) NULL`);
    await q.query(`ALTER TABLE "ad_hoc_purchase_records" ADD CONSTRAINT "chk_ad_hoc_purchase_record_zero_reason" CHECK (
      "amount_minor" > 0 OR ("amount_minor" = 0 AND "recorded_by_role" = 'ADMIN' AND length(btrim(coalesce("zero_price_reason", ''))) >= 5)
    ) NOT VALID`);
    await q.query(`ALTER TABLE "ad_hoc_purchase_records" VALIDATE CONSTRAINT "chk_ad_hoc_purchase_record_zero_reason"`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "ad_hoc_purchase_records" DROP CONSTRAINT IF EXISTS "chk_ad_hoc_purchase_record_zero_reason"`);
    await q.query(`ALTER TABLE "ad_hoc_purchase_records" DROP COLUMN IF EXISTS "zero_price_reason"`);
  }
}
