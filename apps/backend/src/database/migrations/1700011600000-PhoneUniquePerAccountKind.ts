import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * One phone number per ACCOUNT TYPE, not per system (owner decision 2026-12-04): the same person can be a customer, a driver and
 * Hatly staff or store staff at the same time, each with its own account and password. The account type follows the role:
 *   CUSTOMER -> CUSTOMER, DRIVER -> DRIVER, VENDOR / VENDOR_MANAGER / ADMIN / SUPER_ADMIN -> DASHBOARD (they share one sign-in page,
 *   so one phone has at most one dashboard account — either Hatly staff or store staff).
 * Additive for existing data (today's phones are unique across everything, so they are unique per type too).
 * Rollback: `down()` restores the system-wide unique index and FAILS if two accounts already share a phone — then restore the backup.
 */
export class PhoneUniquePerAccountKind1700011600000 implements MigrationInterface {
  name = 'PhoneUniquePerAccountKind1700011600000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE "users" ADD COLUMN "account_kind" varchar(10) GENERATED ALWAYS AS (
        CASE "role" WHEN 'CUSTOMER'::"users_role_enum" THEN 'CUSTOMER' WHEN 'DRIVER'::"users_role_enum" THEN 'DRIVER' ELSE 'DASHBOARD' END
      ) STORED`);
    await q.query(`CREATE UNIQUE INDEX "uq_users_phone_account_kind" ON "users" ("phone", "account_kind")`);
    await q.query(`DROP INDEX IF EXISTS "idx_users_phone"`);
    await q.query(`CREATE INDEX "idx_users_phone" ON "users" ("phone")`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS "idx_users_phone"`);
    await q.query(`CREATE UNIQUE INDEX "idx_users_phone" ON "users" ("phone")`);
    await q.query(`DROP INDEX IF EXISTS "uq_users_phone_account_kind"`);
    await q.query(`ALTER TABLE "users" DROP COLUMN IF EXISTS "account_kind"`);
  }
}
