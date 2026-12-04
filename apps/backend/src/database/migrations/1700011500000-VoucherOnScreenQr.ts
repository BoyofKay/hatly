import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Vouchers shown on screen (owner decision 2026-12-04, round 2): printed QR sheets are not practical. A marketer presses "Show next QR"
 * in Admin, one new code is made and shown as a QR on the screen, the customer scans it with the app and it becomes theirs; the screen
 * then shows it as claimed and offers the next one. Additive only.
 *  - promotions.max_codes: how many vouchers this promotion may give out in total (on-screen QR and welcome vouchers); NULL = no limit.
 *  - promotion_codes.shown_at / shown_by_user_id: the code was made on request and shown on a staff member's screen.
 */
export class VoucherOnScreenQr1700011500000 implements MigrationInterface {
  name = 'VoucherOnScreenQr1700011500000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "promotions" ADD COLUMN IF NOT EXISTS "max_codes" int NULL CHECK ("max_codes" IS NULL OR "max_codes" > 0)`);
    await q.query(`ALTER TABLE "promotion_codes" ADD COLUMN IF NOT EXISTS "shown_at" timestamptz NULL`);
    await q.query(`ALTER TABLE "promotion_codes" ADD COLUMN IF NOT EXISTS "shown_by_user_id" uuid NULL REFERENCES "users"("id")`);
    await q.query(`CREATE INDEX IF NOT EXISTS "idx_promotion_codes_promotion" ON "promotion_codes" ("promotion_id", "created_at" DESC)`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS "idx_promotion_codes_promotion"`);
    await q.query(`ALTER TABLE "promotion_codes" DROP COLUMN IF EXISTS "shown_by_user_id"`);
    await q.query(`ALTER TABLE "promotion_codes" DROP COLUMN IF EXISTS "shown_at"`);
    await q.query(`ALTER TABLE "promotions" DROP COLUMN IF EXISTS "max_codes"`);
  }
}
