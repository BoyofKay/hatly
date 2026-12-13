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
    // There was no database check on the amount before: validate the existing rows only when they all comply, so an old row can
    // never stop a deploy. New and updated rows are checked either way (NOT VALID still applies to every write).
    const [{ n }] = await q.query(`SELECT count(*)::int AS n FROM "ad_hoc_purchase_records" WHERE NOT ("amount_minor" > 0)`);
    if (Number(n) === 0) {
      await q.query(`ALTER TABLE "ad_hoc_purchase_records" VALIDATE CONSTRAINT "chk_ad_hoc_purchase_record_zero_reason"`);
    } else {
      console.log(`ad_hoc_purchase_records: ${n} existing row(s) with an amount of 0 or less were kept; the zero-price rule applies to new rows.`);
    }
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "ad_hoc_purchase_records" DROP CONSTRAINT IF EXISTS "chk_ad_hoc_purchase_record_zero_reason"`);
    await q.query(`ALTER TABLE "ad_hoc_purchase_records" DROP COLUMN IF EXISTS "zero_price_reason"`);
  }
}
