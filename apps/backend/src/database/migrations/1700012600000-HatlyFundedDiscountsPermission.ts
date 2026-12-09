import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * PD-028 E (owner decision 2026-12-09): Hatly-paid discounts get their own permission. So nobody loses what they can do on release
 * day, every staff member who holds MANAGE_OFFERS today also gets MANAGE_HATLY_FUNDED_DISCOUNTS; the owner then removes it where
 * it should not be. Additive only; down removes just the grants this added (those created by the migration, no granter).
 */
export class HatlyFundedDiscountsPermission1700012600000 implements MigrationInterface {
  name = 'HatlyFundedDiscountsPermission1700012600000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      INSERT INTO "admin_permissions" ("user_id", "permission", "granted_by_user_id")
      SELECT p."user_id", 'MANAGE_HATLY_FUNDED_DISCOUNTS', NULL FROM "admin_permissions" p
       WHERE p."permission" = 'MANAGE_OFFERS' AND p."deleted_at" IS NULL
      ON CONFLICT ("user_id", "permission") DO NOTHING`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DELETE FROM "admin_permissions" WHERE "permission" = 'MANAGE_HATLY_FUNDED_DISCOUNTS' AND "granted_by_user_id" IS NULL`);
  }
}
