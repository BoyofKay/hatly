import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * PD-024 (owner decisions 2026-12-05). Additive only.
 *
 *  - `service_areas` hub: the point drivers work from, a free radius around it, and the far-store surcharge per km beyond it. All
 *    nullable: an area without a hub (or with a 0 rate) charges no surcharge — exactly today's fee.
 *  - `promotions.benefit`: DISCOUNT (every existing promotion) or CREDIT ("Hatly credit" voucher: an amount the customer spends over
 *    several orders until it runs out or expires). `zone_ids` (single neighborhoods / villages) and `zone_keys` (whole delivery
 *    zones, `<service area id>|<zone Arabic name>`, so a village added to the zone later is included): empty = every zone.
 *  - `orders.credit_amount_minor`: the part of the bill paid with Hatly credit (Hatly-funded, like the wallet part: the total, the
 *    stores' and the driver's amounts do not change; only the amount still to collect does).
 *  - `hatly_credit_entries`: append-only ledger of credit spent on an order (negative) and returned to it (positive). A code's
 *    balance = its promotion's credit amount + the sum of its entries.
 *
 * Rollback: `down()` drops the table and the columns (credit balances and zone scopes are lost; fees go back to no surcharge).
 */
export class DistanceFeeHubCreditVouchersZoneScope1700011900000 implements MigrationInterface {
  name = 'DistanceFeeHubCreditVouchersZoneScope1700011900000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE "service_areas"
        ADD COLUMN IF NOT EXISTS "hub_latitude" double precision,
        ADD COLUMN IF NOT EXISTS "hub_longitude" double precision,
        ADD COLUMN IF NOT EXISTS "hub_free_radius_meters" int,
        ADD COLUMN IF NOT EXISTS "far_store_surcharge_per_km_minor" bigint`);
    await q.query(`ALTER TABLE "service_areas" DROP CONSTRAINT IF EXISTS "chk_service_areas_hub"`);
    await q.query(`
      ALTER TABLE "service_areas" ADD CONSTRAINT "chk_service_areas_hub" CHECK (
        ("hub_latitude" IS NULL) = ("hub_longitude" IS NULL)
        AND ("hub_free_radius_meters" IS NULL OR "hub_free_radius_meters" >= 0)
        AND ("far_store_surcharge_per_km_minor" IS NULL OR "far_store_surcharge_per_km_minor" >= 0))`);

    await q.query(`
      ALTER TABLE "promotions"
        ADD COLUMN IF NOT EXISTS "benefit" varchar(10) NOT NULL DEFAULT 'DISCOUNT',
        ADD COLUMN IF NOT EXISTS "zone_ids" uuid[] NOT NULL DEFAULT '{}',
        ADD COLUMN IF NOT EXISTS "zone_keys" text[] NOT NULL DEFAULT '{}'`);
    await q.query(`ALTER TABLE "promotions" DROP CONSTRAINT IF EXISTS "chk_promotions_benefit"`);
    await q.query(`ALTER TABLE "promotions" ADD CONSTRAINT "chk_promotions_benefit" CHECK ("benefit" IN ('DISCOUNT', 'CREDIT'))`);

    await q.query(`ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "credit_amount_minor" bigint NOT NULL DEFAULT 0`);
    await q.query(`ALTER TABLE "orders" DROP CONSTRAINT IF EXISTS "chk_orders_credit_amount"`);
    await q.query(`ALTER TABLE "orders" ADD CONSTRAINT "chk_orders_credit_amount" CHECK ("credit_amount_minor" >= 0)`);

    await q.query(`
      CREATE TABLE IF NOT EXISTS "hatly_credit_entries" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "customer_id" uuid NOT NULL REFERENCES "users"("id"),
        "promotion_code_id" uuid NOT NULL REFERENCES "promotion_codes"("id"),
        "order_id" uuid REFERENCES "orders"("id"),
        "kind" varchar(10) NOT NULL CHECK ("kind" IN ('SPEND', 'RETURN')),
        "amount_delta_minor" bigint NOT NULL CHECK ("amount_delta_minor" <> 0),
        "idempotency_key" varchar(200) UNIQUE,
        "created_at" timestamptz NOT NULL DEFAULT now()
      )`);
    await q.query(`CREATE INDEX IF NOT EXISTS "idx_hatly_credit_entries_code" ON "hatly_credit_entries" ("promotion_code_id")`);
    await q.query(`CREATE INDEX IF NOT EXISTS "idx_hatly_credit_entries_order" ON "hatly_credit_entries" ("order_id")`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "hatly_credit_entries"`);
    await q.query(`ALTER TABLE "orders" DROP CONSTRAINT IF EXISTS "chk_orders_credit_amount", DROP COLUMN IF EXISTS "credit_amount_minor"`);
    await q.query(`
      ALTER TABLE "promotions" DROP CONSTRAINT IF EXISTS "chk_promotions_benefit",
        DROP COLUMN IF EXISTS "zone_keys", DROP COLUMN IF EXISTS "zone_ids", DROP COLUMN IF EXISTS "benefit"`);
    await q.query(`
      ALTER TABLE "service_areas" DROP CONSTRAINT IF EXISTS "chk_service_areas_hub",
        DROP COLUMN IF EXISTS "far_store_surcharge_per_km_minor", DROP COLUMN IF EXISTS "hub_free_radius_meters",
        DROP COLUMN IF EXISTS "hub_longitude", DROP COLUMN IF EXISTS "hub_latitude"`);
  }
}
