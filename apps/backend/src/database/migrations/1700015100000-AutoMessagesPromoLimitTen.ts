import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Owner 2026-12-24 (end-of-year offers season): up to 10 promotional automatic messages per customer per day, and the setting is set
 * to 10. Admin broadcasts were never blocked by this limit (they only count towards it).
 */
export class AutoMessagesPromoLimitTen1700015100000 implements MigrationInterface {
  name = 'AutoMessagesPromoLimitTen1700015100000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`SET LOCAL lock_timeout = '5s'`);
    await q.query(`ALTER TABLE "auto_message_settings" DROP CONSTRAINT "chk_auto_message_settings_limit"`);
    await q.query(`ALTER TABLE "auto_message_settings" ADD CONSTRAINT "chk_auto_message_settings_limit" CHECK ("daily_promo_limit" BETWEEN 0 AND 10)`);
    await q.query(`UPDATE "auto_message_settings" SET "daily_promo_limit" = 10, "updated_at" = now() WHERE "id" = 1`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`SET LOCAL lock_timeout = '5s'`);
    await q.query(`UPDATE "auto_message_settings" SET "daily_promo_limit" = LEAST("daily_promo_limit", 5) WHERE "id" = 1`);
    await q.query(`ALTER TABLE "auto_message_settings" DROP CONSTRAINT "chk_auto_message_settings_limit"`);
    await q.query(`ALTER TABLE "auto_message_settings" ADD CONSTRAINT "chk_auto_message_settings_limit" CHECK ("daily_promo_limit" BETWEEN 0 AND 5)`);
  }
}
