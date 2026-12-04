import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Admin-set display orders (owner request 2026-12-05) so customers see lists in the order Hatly arranged them:
 *  - `delivery_zones.area_order`: the order of the neighborhoods / villages INSIDE one delivery zone (the zone itself keeps
 *    `display_order`). Backfilled from today's customer order (Arabic name, A→Z) so nothing moves until an admin reorders.
 *  - `product_options.sort_order`: the order of an item's option groups ("Size", "Extras"…). Backfilled from today's order
 *    (oldest group first, the order they were added) so nothing moves until an admin reorders.
 * Additive only. Rollback: `down()` drops both columns (the arranged orders are lost; lists fall back to the old order).
 */
export class ZoneAreaOrderAndOptionGroupOrder1700011800000 implements MigrationInterface {
  name = 'ZoneAreaOrderAndOptionGroupOrder1700011800000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "delivery_zones" ADD COLUMN IF NOT EXISTS "area_order" int NOT NULL DEFAULT 0`);
    await q.query(`
      UPDATE "delivery_zones" z SET "area_order" = r.n
      FROM (
        SELECT id, (row_number() OVER (
          PARTITION BY "service_area_id", COALESCE("zone_name_ar", ''), COALESCE("zone_name", '')
          ORDER BY "name_ar", "id") - 1)::int AS n
        FROM "delivery_zones"
      ) r
      WHERE r.id = z.id`);
    await q.query(`ALTER TABLE "product_options" ADD COLUMN IF NOT EXISTS "sort_order" int NOT NULL DEFAULT 0`);
    await q.query(`
      UPDATE "product_options" o SET "sort_order" = r.n
      FROM (
        SELECT id, (row_number() OVER (PARTITION BY "product_id" ORDER BY "created_at", "id") - 1)::int AS n
        FROM "product_options"
      ) r
      WHERE r.id = o.id`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "product_options" DROP COLUMN IF EXISTS "sort_order"`);
    await q.query(`ALTER TABLE "delivery_zones" DROP COLUMN IF EXISTS "area_order"`);
  }
}
