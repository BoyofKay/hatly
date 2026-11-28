import { MigrationInterface, QueryRunner } from 'typeorm';

/** Who marked "customer notified" on a refund is a real user reference (same as `sent_by_user_id`). Additive; column is nullable. */
export class RefundNotifiedByFk1700010800000 implements MigrationInterface {
  name = 'RefundNotifiedByFk1700010800000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "refund_payouts" DROP CONSTRAINT IF EXISTS "fk_refund_payouts_customer_notified_by"`);
    await q.query(
      `ALTER TABLE "refund_payouts" ADD CONSTRAINT "fk_refund_payouts_customer_notified_by" FOREIGN KEY ("customer_notified_by_user_id") REFERENCES "users"("id")`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "refund_payouts" DROP CONSTRAINT IF EXISTS "fk_refund_payouts_customer_notified_by"`);
  }
}
