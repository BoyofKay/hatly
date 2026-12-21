import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Owner 2026-12-21:
 *  - a voucher can be given automatically to EVERY customer, current and new (`promotions.auto_issue = 'ALL_CUSTOMERS'`), one per
 *    customer and phone, while its pool lasts; a Hatly credit voucher may pay the delivery fee only (`target = 'DELIVERY_FEE'`, no
 *    column change);
 *  - one delivered (or collected) order verifies a customer for deals and vouchers (setting PROMO_VERIFY_BY_DELIVERED_ORDER, unset = on).
 *    Customers who already have one are marked now, "from order history" (the same mark as the PD-020 backfill).
 * Rollback: the constraint goes back to welcome vouchers only (fails while an ALL_CUSTOMERS voucher exists — pause and change it first);
 * the verification marks are kept (removing them would take deals away from customers who earned them).
 */
export class AllCustomerVouchersVerifyByOrder1700014400000 implements MigrationInterface {
  name = 'AllCustomerVouchersVerifyByOrder1700014400000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "promotions" DROP CONSTRAINT IF EXISTS "promotions_auto_issue_check"`);
    await q.query(
      `ALTER TABLE "promotions" ADD CONSTRAINT "promotions_auto_issue_check" CHECK ("auto_issue" IS NULL OR ("auto_issue" IN ('ON_VERIFICATION', 'ALL_CUSTOMERS') AND "kind" = 'VOUCHER'))`,
    );
    await q.query(`
      UPDATE "users" u SET "promo_verified_at" = now(), "promo_verification_method" = 'HISTORY', "updated_at" = now()
       WHERE u."role" = 'CUSTOMER' AND u."deleted_at" IS NULL AND u."promo_verified_at" IS NULL AND NOT u."is_phone_verified"
         AND EXISTS (SELECT 1 FROM "orders" o WHERE o."customer_id" = u."id" AND o."status"::text IN ('DELIVERED', 'COLLECTED') AND o."deleted_at" IS NULL)`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "promotions" DROP CONSTRAINT IF EXISTS "promotions_auto_issue_check"`);
    await q.query(`ALTER TABLE "promotions" ADD CONSTRAINT "promotions_auto_issue_check" CHECK ("auto_issue" IS NULL OR ("auto_issue" = 'ON_VERIFICATION' AND "kind" = 'VOUCHER'))`);
  }
}
