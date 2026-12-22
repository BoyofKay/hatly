import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Owner rule 2026-12-21 (PD-052): "anyone who has one successful order is a verified account". It was applied only to orders delivered
 * after it was released, so customers whose successful orders came earlier stayed unverified and their vouchers / credit did not pay
 * (owner report 2026-12-22: 375 of 416 holders of the every-customer voucher). This applies the same rule once to the past: a customer
 * with at least one DELIVERED or COLLECTED order is verified by HISTORY, unless Operations turned the rule off in Settings.
 * Down: nothing to undo safely (verification is not removed; the same customers would be verified by their next order anyway).
 */
export class VerifyCustomersWithPastOrders1700014600000 implements MigrationInterface {
  name = 'VerifyCustomersWithPastOrders1700014600000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      UPDATE users u SET promo_verified_at = now(), promo_verification_method = 'HISTORY', updated_at = now()
       WHERE u.role = 'CUSTOMER' AND u.promo_verified_at IS NULL AND NOT u.is_phone_verified AND u.deleted_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM business_config c WHERE c.key = 'PROMO_VERIFY_BY_DELIVERED_ORDER' AND c.value = 'false'::jsonb)
         AND EXISTS (SELECT 1 FROM orders o WHERE o.customer_id = u.id AND o.status IN ('DELIVERED', 'COLLECTED'))
    `);
  }

  public async down(): Promise<void> {
    // intentionally empty (see above)
  }
}
