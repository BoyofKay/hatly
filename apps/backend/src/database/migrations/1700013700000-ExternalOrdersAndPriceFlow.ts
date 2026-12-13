import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * PD-038 / PD-039 (owner 2026-12-13). Additive only:
 *
 *  - `orders.price_confirmed_by_user_id`: the staff member who accepted the price on the customer's behalf (null = the customer did).
 *  - External orders (a store needs a Hatly driver) and Direct orders (a customer ordered by phone / WhatsApp) are ordinary orders created
 *    by Operations. They belong to one of two SYSTEM customer accounts (owner's choice over orders without a customer): these accounts
 *    cannot sign in (no password, inactive), are flagged `is_system_account` and left out of customer lists, counts and marketing. The real
 *    contact (name, phone) and the free-text pickup / drop-off are kept on the order itself.
 *
 * Existing rows keep NULL / false and their own flow.
 */
const EXTERNAL_ORDERS_CUSTOMER_ID = '00000000-0000-4000-8000-00000000e001';
const DIRECT_ORDERS_CUSTOMER_ID = '00000000-0000-4000-8000-00000000e002';

export class ExternalOrdersAndPriceFlow1700013700000 implements MigrationInterface {
  name = 'ExternalOrdersAndPriceFlow1700013700000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "price_confirmed_by_user_id" uuid NULL`);
    await q.query(`ALTER TABLE "orders" ADD CONSTRAINT "fk_orders_price_confirmed_by_user" FOREIGN KEY ("price_confirmed_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL NOT VALID`);
    await q.query(`ALTER TABLE "orders" VALIDATE CONSTRAINT "fk_orders_price_confirmed_by_user"`);

    await q.query(`ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "is_system_account" boolean NOT NULL DEFAULT false`);
    await q.query(
      `INSERT INTO "users" ("id", "phone", "full_name", "role", "is_active", "is_phone_verified", "is_system_account", "password_hash")
       VALUES ($1, '00000000001', 'External orders (system) — الطلبات الخارجية (نظام)', 'CUSTOMER', false, false, true, NULL),
              ($2, '00000000002', 'Direct orders (system) — الطلبات المباشرة (نظام)', 'CUSTOMER', false, false, true, NULL)
       ON CONFLICT ("id") DO NOTHING`,
      [EXTERNAL_ORDERS_CUSTOMER_ID, DIRECT_ORDERS_CUSTOMER_ID],
    );

    await q.query(`ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "external_kind" varchar(10) NULL`);
    await q.query(`ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "external_contact_name" varchar(120) NULL`);
    await q.query(`ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "external_contact_phone" varchar(20) NULL`);
    await q.query(`ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "external_details" jsonb NULL`);
    await q.query(`ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "created_by_user_id" uuid NULL`);
    await q.query(`ALTER TABLE "orders" ADD CONSTRAINT "fk_orders_created_by_user" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL NOT VALID`);
    await q.query(`ALTER TABLE "orders" VALIDATE CONSTRAINT "fk_orders_created_by_user"`);
    // New nullable columns: every existing row passes, so the checks are added NOT VALID and validated right away (short lock, re-runnable).
    await q.query(`ALTER TABLE "orders" DROP CONSTRAINT IF EXISTS "chk_orders_external_kind"`);
    await q.query(
      `ALTER TABLE "orders" ADD CONSTRAINT "chk_orders_external_kind" CHECK (
         "external_kind" IS NULL OR (
           "external_kind" IN ('EXTERNAL', 'DIRECT')
           AND ("external_kind" <> 'DIRECT' OR "external_contact_phone" IS NOT NULL)
           AND "customer_id" = CASE "external_kind" WHEN 'EXTERNAL' THEN '${EXTERNAL_ORDERS_CUSTOMER_ID}'::uuid ELSE '${DIRECT_ORDERS_CUSTOMER_ID}'::uuid END
         )) NOT VALID`,
    );
    await q.query(`ALTER TABLE "orders" VALIDATE CONSTRAINT "chk_orders_external_kind"`);
    await q.query(`CREATE INDEX IF NOT EXISTS "idx_orders_external_kind_created" ON "orders" ("external_kind", "created_at") WHERE "external_kind" IS NOT NULL`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS "idx_orders_external_kind_created"`);
    await q.query(`ALTER TABLE "orders" DROP CONSTRAINT IF EXISTS "chk_orders_external_kind"`);
    await q.query(`ALTER TABLE "orders" DROP COLUMN IF EXISTS "created_by_user_id"`);
    await q.query(`ALTER TABLE "orders" DROP COLUMN IF EXISTS "external_details"`);
    await q.query(`ALTER TABLE "orders" DROP COLUMN IF EXISTS "external_contact_phone"`);
    await q.query(`ALTER TABLE "orders" DROP COLUMN IF EXISTS "external_contact_name"`);
    await q.query(`ALTER TABLE "orders" DROP COLUMN IF EXISTS "external_kind"`);
    // The two system accounts stay if any order still points at them; they are removed only when unused.
    await q.query(`DELETE FROM "users" WHERE "id" IN ($1, $2) AND NOT EXISTS (SELECT 1 FROM "orders" o WHERE o."customer_id" IN ($1, $2))`, [EXTERNAL_ORDERS_CUSTOMER_ID, DIRECT_ORDERS_CUSTOMER_ID]);
    await q.query(`ALTER TABLE "users" DROP COLUMN IF EXISTS "is_system_account"`);
    await q.query(`ALTER TABLE "orders" DROP COLUMN IF EXISTS "price_confirmed_by_user_id"`);
  }
}
