import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Owner request 2026-12-06 (zones map, parts 1 + 2): one drawn outline per delivery zone, shown on the admin zones map as guidance.
 * Additive: a new table only; pricing, zones, addresses and orders are untouched. Rollback: `down()` drops the table.
 */
export class DeliveryZoneOutlines1700012200000 implements MigrationInterface {
  name = 'DeliveryZoneOutlines1700012200000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE IF NOT EXISTS "delivery_zone_outlines" (
        "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        "service_area_id" uuid NOT NULL REFERENCES "service_areas"("id"),
        "zone_name" varchar(150) NOT NULL,
        "zone_name_ar" varchar(150) NOT NULL,
        "points" jsonb NOT NULL CHECK (jsonb_typeof("points") = 'array' AND jsonb_array_length("points") BETWEEN 3 AND 500),
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        "deleted_at" timestamptz
      )`);
    await q.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_delivery_zone_outlines_zone"
        ON "delivery_zone_outlines" ("service_area_id", "zone_name", "zone_name_ar")`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "delivery_zone_outlines"`);
  }
}
