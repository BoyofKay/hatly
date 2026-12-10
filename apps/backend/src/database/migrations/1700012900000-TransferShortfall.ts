import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * F-06 (owner 2026-12-10): rejecting a Manual Transfer now says WHY (no transfer arrived / a smaller amount arrived) and, for a smaller
 * amount, how much was really received. The payment then waits for the customer (status AWAITING_CUSTOMER) to send the rest, pay the rest
 * in cash, or cancel (the received money is refunded through Refund Requests).
 *  - `rejection_code`:    NO_TRANSFER or WRONG_AMOUNT (null for older rejections and every other payment).
 *  - `received_minor`:    money Operations confirmed as received so far for this payment (0 = nothing).
 *  - `window_started_at`: when the current wait started (the rejection, or the customer's "send the rest"); the automatic cancellation
 *                         (`MANUAL_TRANSFER_VERIFICATION_WINDOW_MINUTES`) counts from here, else from the order's creation as before.
 * Additive; existing rows keep their meaning. `down` removes the columns (an AWAITING_CUSTOMER payment must be resolved first).
 */
export class TransferShortfall1700012900000 implements MigrationInterface {
  name = 'TransferShortfall1700012900000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE "payments"
        ADD COLUMN "rejection_code" varchar(20) NULL,
        ADD COLUMN "received_minor" bigint NOT NULL DEFAULT 0,
        ADD COLUMN "window_started_at" timestamptz NULL,
        ADD CONSTRAINT "chk_payments_rejection_code" CHECK ("rejection_code" IS NULL OR "rejection_code" IN ('NO_TRANSFER', 'WRONG_AMOUNT')) NOT VALID,
        ADD CONSTRAINT "chk_payments_received_minor" CHECK ("received_minor" >= 0) NOT VALID`);
    // Validated separately so the busy payments table is not held under an exclusive lock while existing rows are checked.
    await q.query(`ALTER TABLE "payments" VALIDATE CONSTRAINT "chk_payments_rejection_code"`);
    await q.query(`ALTER TABLE "payments" VALIDATE CONSTRAINT "chk_payments_received_minor"`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE "payments"
        DROP CONSTRAINT IF EXISTS "chk_payments_received_minor",
        DROP CONSTRAINT IF EXISTS "chk_payments_rejection_code",
        DROP COLUMN IF EXISTS "window_started_at",
        DROP COLUMN IF EXISTS "received_minor",
        DROP COLUMN IF EXISTS "rejection_code"`);
  }
}
