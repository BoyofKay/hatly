import { MigrationInterface, QueryRunner } from 'typeorm';

/** Owner UAT 2026-11-28 (MT-01 point 7): after a refund is sent, Operations confirm the customer was told. Additive. */
export class RefundCustomerNotified1700010600000 implements MigrationInterface {
  name = 'RefundCustomerNotified1700010600000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "refund_payouts" ADD COLUMN IF NOT EXISTS "customer_notified_at" timestamptz NULL`);
    await q.query(`ALTER TABLE "refund_payouts" ADD COLUMN IF NOT EXISTS "customer_notified_by_user_id" uuid NULL`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "refund_payouts" DROP COLUMN IF EXISTS "customer_notified_by_user_id"`);
    await q.query(`ALTER TABLE "refund_payouts" DROP COLUMN IF EXISTS "customer_notified_at"`);
  }
}
