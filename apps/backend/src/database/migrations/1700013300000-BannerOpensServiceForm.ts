import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Owner request 2026-12-12: a Home banner can open the general Hatly / Wasaly request form (`action_type = 'SERVICE'`). Like NONE it
 * has no target. Additive: older customer apps do not know SERVICE and show such a banner as not tappable.
 * `down` fails while a SERVICE banner exists (change or delete it first).
 */
export class BannerOpensServiceForm1700013300000 implements MigrationInterface {
  name = 'BannerOpensServiceForm1700013300000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "home_banners" DROP CONSTRAINT IF EXISTS "chk_home_banners_action_type"`);
    await q.query(`ALTER TABLE "home_banners" DROP CONSTRAINT IF EXISTS "chk_home_banners_action_target"`);
    await q.query(`ALTER TABLE "home_banners" ADD CONSTRAINT "chk_home_banners_action_type" CHECK ("action_type" IN ('NONE', 'PRODUCT', 'VENDOR', 'SECTOR', 'SERVICE'))`);
    await q.query(`ALTER TABLE "home_banners" ADD CONSTRAINT "chk_home_banners_action_target" CHECK (
      ("action_type" IN ('NONE', 'SERVICE') AND "action_target_id" IS NULL) OR ("action_type" NOT IN ('NONE', 'SERVICE') AND "action_target_id" IS NOT NULL))`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "home_banners" DROP CONSTRAINT IF EXISTS "chk_home_banners_action_type"`);
    await q.query(`ALTER TABLE "home_banners" DROP CONSTRAINT IF EXISTS "chk_home_banners_action_target"`);
    await q.query(`ALTER TABLE "home_banners" ADD CONSTRAINT "chk_home_banners_action_type" CHECK ("action_type" IN ('NONE', 'PRODUCT', 'VENDOR', 'SECTOR'))`);
    await q.query(`ALTER TABLE "home_banners" ADD CONSTRAINT "chk_home_banners_action_target" CHECK (
      ("action_type" = 'NONE' AND "action_target_id" IS NULL) OR ("action_type" <> 'NONE' AND "action_target_id" IS NOT NULL))`);
  }
}
