import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Voucher announcements (owner 2026-12-22): a voucher with "Announce to customers" ticked sends each customer who gets it (every
 * customer for an "every customer" voucher; the holder for any other) one message in the app's message list, shown as a popup with a
 * "My vouchers" button, and one push (held between 22:00 and 08:00 Cairo). The message rows reuse customer_inbox_messages, tied to
 * the promotion instead of a broadcast, so they never count toward the daily broadcast limit.
 */
export class VoucherAnnouncements1700014500000 implements MigrationInterface {
  name = 'VoucherAnnouncements1700014500000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE "promotions"
        ADD COLUMN IF NOT EXISTS "announce" boolean NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS "announce_title_en" varchar(60),
        ADD COLUMN IF NOT EXISTS "announce_title_ar" varchar(60),
        ADD COLUMN IF NOT EXISTS "announce_body_en" varchar(240),
        ADD COLUMN IF NOT EXISTS "announce_body_ar" varchar(240);
      ALTER TABLE "customer_inbox_messages"
        ADD COLUMN IF NOT EXISTS "promotion_id" uuid REFERENCES "promotions"("id") ON DELETE SET NULL,
        ADD COLUMN IF NOT EXISTS "pushed_at" timestamptz;
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_inbox_customer_promotion" ON "customer_inbox_messages" ("customer_user_id", "promotion_id") WHERE "promotion_id" IS NOT NULL;
      CREATE INDEX IF NOT EXISTS "IDX_inbox_promotion_push_due" ON "customer_inbox_messages" ("created_at") WHERE "promotion_id" IS NOT NULL AND "pushed_at" IS NULL;
    `);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`
      DROP INDEX IF EXISTS "IDX_inbox_promotion_push_due";
      DROP INDEX IF EXISTS "UQ_inbox_customer_promotion";
      ALTER TABLE "customer_inbox_messages" DROP COLUMN IF EXISTS "pushed_at", DROP COLUMN IF EXISTS "promotion_id";
      ALTER TABLE "promotions" DROP COLUMN IF EXISTS "announce", DROP COLUMN IF EXISTS "announce_title_en", DROP COLUMN IF EXISTS "announce_title_ar",
        DROP COLUMN IF EXISTS "announce_body_en", DROP COLUMN IF EXISTS "announce_body_ar";
    `);
  }
}
