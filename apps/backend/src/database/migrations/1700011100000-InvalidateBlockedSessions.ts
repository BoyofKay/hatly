import { MigrationInterface, QueryRunner } from 'typeorm';

/** Account blocks permanently invalidate sessions, even if unblocked before a device reconnects.
 * A database trigger covers every existing account-deactivation path (ORM and raw SQL).
 * Existing accounts/tokens are generation zero; no current active session is disrupted by migration.
 */
export class InvalidateBlockedSessions1700011100000 implements MigrationInterface {
  name = 'InvalidateBlockedSessions1700011100000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "users" ADD COLUMN "session_version" integer NOT NULL DEFAULT 0`);
    await q.query(`
      CREATE FUNCTION hatly_invalidate_blocked_session() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        NEW.session_version := OLD.session_version + 1;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER hatly_users_block_session
      BEFORE UPDATE OF is_active ON "users"
      FOR EACH ROW WHEN (OLD.is_active AND NOT NEW.is_active)
      EXECUTE FUNCTION hatly_invalidate_blocked_session();
    `);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TRIGGER IF EXISTS hatly_users_block_session ON "users"`);
    await q.query(`DROP FUNCTION IF EXISTS hatly_invalidate_blocked_session()`);
    await q.query(`ALTER TABLE "users" DROP COLUMN IF EXISTS "session_version"`);
  }
}
