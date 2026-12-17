import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * PD-051 (owner 2026-12-17): Operations with the CORRECT_ORDER_ADDRESS permission correct an order's delivery address before pickup;
 * the delivery fee and its delivery deal are recalculated. Every correction is kept (who, when, why, before / after).
 *  - `order_address_corrections`: one row per correction (append-only).
 *  - `orders.address_correction_awaiting`: the customer must accept the new total of a correction (price acceptance ON); a decline or
 *    the time running out then cancels the whole order (not only custom items, as for a custom price).
 */
export class OrderAddressCorrections1700014300000 implements MigrationInterface {
  name = 'OrderAddressCorrections1700014300000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "order_address_corrections" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
        "order_id" uuid NOT NULL REFERENCES "orders"("id") ON DELETE CASCADE,
        "actor_user_id" uuid NOT NULL REFERENCES "users"("id"),
        "reason" varchar(300) NOT NULL,
        "old_address" jsonb NOT NULL,
        "new_address" jsonb NOT NULL,
        "old_fee_minor" bigint NULL,
        "new_fee_minor" bigint NULL,
        "old_fee_discount_minor" bigint NOT NULL DEFAULT 0,
        "new_fee_discount_minor" bigint NOT NULL DEFAULT 0,
        "old_total_minor" bigint NULL,
        "new_total_minor" bigint NULL,
        "customer_step" varchar(12) NOT NULL,
        "refunded_minor" bigint NOT NULL DEFAULT 0,
        "created_at" timestamptz NOT NULL DEFAULT now()
      )`);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_order_address_corrections_order" ON "order_address_corrections" ("order_id", "created_at")`);
    await queryRunner.query(`ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "address_correction_awaiting" boolean NOT NULL DEFAULT false`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "orders" DROP COLUMN IF EXISTS "address_correction_awaiting"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "order_address_corrections"`);
  }
}
