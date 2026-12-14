import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * PD-045 (owner 2026-12-14): one admin-arranged order for all stores. `vendors.display_order` is the store's place (1 = first);
 * NULL = not arranged yet (after the arranged stores, newest first — today's order, so nothing changes until the admin arranges).
 */
export class VendorDisplayOrder1700013900000 implements MigrationInterface {
  name = 'VendorDisplayOrder1700013900000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "vendors" ADD COLUMN IF NOT EXISTS "display_order" integer NULL`);
    await q.query(`ALTER TABLE "vendors" ADD CONSTRAINT "chk_vendors_display_order_positive" CHECK ("display_order" IS NULL OR "display_order" > 0)`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "vendors" DROP CONSTRAINT IF EXISTS "chk_vendors_display_order_positive"`);
    await q.query(`ALTER TABLE "vendors" DROP COLUMN IF EXISTS "display_order"`);
  }
}
