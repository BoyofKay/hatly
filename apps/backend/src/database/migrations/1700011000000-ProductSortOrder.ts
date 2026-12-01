import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Owner request 2026-12-01: admins drag menu items into order. Adds `products.sort_order` (default 0). Nothing is rewritten: every
 * product starts at 0 and menus keep ordering ties newest-first, so each menu looks exactly as before until someone reorders it.
 * Additive and reversible (down drops the column; the previous order — newest first — is what remains).
 */
export class ProductSortOrder1700011000000 implements MigrationInterface {
  name = 'ProductSortOrder1700011000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "sort_order" integer NOT NULL DEFAULT 0`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "products" DROP COLUMN IF EXISTS "sort_order"`);
  }
}
