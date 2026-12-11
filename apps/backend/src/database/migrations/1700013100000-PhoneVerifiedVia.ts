import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * PD-034 (owner decisions 2026-12-11), V4 / V6: how a customer's phone was verified.
 *  - `phone_verified_via`: 'SMS' (a code: Firebase, or the earlier Unifonic code) or 'OPS_CALL' (Operations reached this exact number,
 *    "Verified (called)"). NULL while the phone is not verified.
 *  - `phone_verified_at`: when.
 * Existing verified phones could only have been verified by a code, so they are recorded as 'SMS'.
 * Additive; `down` drops the two columns (the verification itself, `is_phone_verified`, is untouched).
 */
export class PhoneVerifiedVia1700013100000 implements MigrationInterface {
  name = 'PhoneVerifiedVia1700013100000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE "users"
        ADD COLUMN IF NOT EXISTS "phone_verified_via" varchar(8) NULL,
        ADD COLUMN IF NOT EXISTS "phone_verified_at" timestamptz NULL
    `);
    await q.query(`ALTER TABLE "users" DROP CONSTRAINT IF EXISTS "CHK_users_phone_verified_via"`);
    await q.query(`ALTER TABLE "users" ADD CONSTRAINT "CHK_users_phone_verified_via" CHECK ("phone_verified_via" IS NULL OR "phone_verified_via" IN ('SMS','OPS_CALL'))`);
    await q.query(`UPDATE "users" SET "phone_verified_via" = 'SMS' WHERE "is_phone_verified" = true AND "phone_verified_via" IS NULL`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "users" DROP CONSTRAINT IF EXISTS "CHK_users_phone_verified_via"`);
    await q.query(`ALTER TABLE "users" DROP COLUMN IF EXISTS "phone_verified_at", DROP COLUMN IF EXISTS "phone_verified_via"`);
  }
}
