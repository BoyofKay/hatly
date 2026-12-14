import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * PD-047 (owner 2026-12-14): codes & deals and vouchers say where they apply — stores (all, chosen sectors, chosen stores, or none) and,
 * separately, the Hatly service (هاتلي من مكان) and the Wasaly service (وصّلي لمكان). Until now a deal for "all stores" also applied to
 * Hatly / Wasaly requests and a deal for chosen sectors / stores did not: existing deals keep exactly that.
 */
export class PromotionServiceScope1700014000000 implements MigrationInterface {
  name = 'PromotionServiceScope1700014000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "promotions" ADD COLUMN IF NOT EXISTS "applies_hatly_service" boolean NOT NULL DEFAULT true`);
    await q.query(`ALTER TABLE "promotions" ADD COLUMN IF NOT EXISTS "applies_wasally_service" boolean NOT NULL DEFAULT true`);
    await q.query(`UPDATE "promotions" SET "applies_hatly_service" = false, "applies_wasally_service" = false WHERE "scope_type" <> 'ALL'`);
    await q.query(`ALTER TABLE "promotions" DROP CONSTRAINT IF EXISTS "promotions_scope_type_check"`);
    await q.query(`ALTER TABLE "promotions" ADD CONSTRAINT "chk_promotions_scope_type" CHECK ("scope_type" IN ('ALL','SECTORS','BRANCHES','NONE'))`);
    await q.query(
      `ALTER TABLE "promotions" ADD CONSTRAINT "chk_promotions_scope_not_empty" CHECK ("scope_type" <> 'NONE' OR "applies_hatly_service" OR "applies_wasally_service")`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "promotions" DROP CONSTRAINT IF EXISTS "chk_promotions_scope_not_empty"`);
    await q.query(`ALTER TABLE "promotions" DROP CONSTRAINT IF EXISTS "chk_promotions_scope_type"`);
    // A deal for the services only has no store scope to go back to: it is paused and kept for the record.
    await q.query(`UPDATE "promotions" SET "is_active" = false, "scope_type" = 'SECTORS' WHERE "scope_type" = 'NONE'`);
    await q.query(`ALTER TABLE "promotions" ADD CONSTRAINT "promotions_scope_type_check" CHECK ("scope_type" IN ('ALL','SECTORS','BRANCHES'))`);
    await q.query(`ALTER TABLE "promotions" DROP COLUMN IF EXISTS "applies_wasally_service"`);
    await q.query(`ALTER TABLE "promotions" DROP COLUMN IF EXISTS "applies_hatly_service"`);
  }
}
