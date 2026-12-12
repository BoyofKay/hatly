import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * PD-037 (owner 2026-12-12): the customer's acceptance of an Operations price can be switched off (setting PRICE_CONFIRMATION_REQUIRED).
 * An order placed while it is off is `price_acknowledgement_only`: it is never held, the customer is told the price once it is set
 * (`price_ready_at`) and may acknowledge it (`price_acknowledged_at`, optional, shown in the timeline). Additive; existing orders keep
 * `false` and their own flow. An order is never both held for acceptance and acknowledgement-only.
 */
export class PriceAcknowledgementOption1700013600000 implements MigrationInterface {
  name = 'PriceAcknowledgementOption1700013600000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "price_acknowledgement_only" boolean NOT NULL DEFAULT false`);
    await q.query(`ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "price_ready_at" timestamptz NULL`);
    await q.query(`ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "price_acknowledged_at" timestamptz NULL`);
    // A short lock on orders while the check is validated (a few thousand rows today) — fine during the deploy window.
    await q.query(`ALTER TABLE "orders" DROP CONSTRAINT IF EXISTS "chk_orders_price_ack_or_confirm"`);
    await q.query(
      `ALTER TABLE "orders" ADD CONSTRAINT "chk_orders_price_ack_or_confirm" CHECK (NOT ("requires_price_confirmation" AND "price_acknowledgement_only")) NOT VALID`,
    );
    await q.query(`ALTER TABLE "orders" VALIDATE CONSTRAINT "chk_orders_price_ack_or_confirm"`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "orders" DROP CONSTRAINT IF EXISTS "chk_orders_price_ack_or_confirm"`);
    await q.query(`ALTER TABLE "orders" DROP COLUMN IF EXISTS "price_acknowledged_at"`);
    await q.query(`ALTER TABLE "orders" DROP COLUMN IF EXISTS "price_ready_at"`);
    await q.query(`ALTER TABLE "orders" DROP COLUMN IF EXISTS "price_acknowledgement_only"`);
  }
}
