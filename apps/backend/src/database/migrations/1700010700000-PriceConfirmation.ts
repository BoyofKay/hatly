import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Owner UAT 2026-11-28 (VN-09): an unpriced request (Hatly, or a store's custom request) is priced by Operations and the customer must
 * accept the price within the configured time, or the order is cancelled. Nothing moves (store accept, preparation, dispatch) until then.
 * Additive: orders placed before this change have `requires_price_confirmation = false` and keep their old flow.
 */
export class PriceConfirmation1700010700000 implements MigrationInterface {
  name = 'PriceConfirmation1700010700000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "requires_price_confirmation" boolean NOT NULL DEFAULT false`);
    await q.query(`ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "price_confirmation_due_at" timestamptz NULL`);
    await q.query(`ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "price_confirmed_at" timestamptz NULL`);
    await q.query(
      `CREATE INDEX IF NOT EXISTS "idx_orders_price_confirmation_due" ON "orders" ("price_confirmation_due_at")
        WHERE "requires_price_confirmation" = true AND "price_confirmed_at" IS NULL AND "price_confirmation_due_at" IS NOT NULL`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS "idx_orders_price_confirmation_due"`);
    await q.query(`ALTER TABLE "orders" DROP COLUMN IF EXISTS "price_confirmed_at"`);
    await q.query(`ALTER TABLE "orders" DROP COLUMN IF EXISTS "price_confirmation_due_at"`);
    await q.query(`ALTER TABLE "orders" DROP COLUMN IF EXISTS "requires_price_confirmation"`);
  }
}
