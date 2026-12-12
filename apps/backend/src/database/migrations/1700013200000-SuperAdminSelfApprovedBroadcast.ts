import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Owner decision 2026-12-12: the super admin (top staff level) may approve a broadcast they created or edited themselves. Everyone
 * else still needs a second person (four-eyes). `self_approved` records that the creator approved it, so the database check keeps
 * refusing a self-approval that is not marked as one (the service sets it only for the super admin).
 * Additive; `down` restores the strict check (fails if a self-approved broadcast exists, which then needs a decision first).
 */
export class SuperAdminSelfApprovedBroadcast1700013200000 implements MigrationInterface {
  name = 'SuperAdminSelfApprovedBroadcast1700013200000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "notification_broadcasts" ADD COLUMN IF NOT EXISTS "self_approved" boolean NOT NULL DEFAULT false`);
    await q.query(`ALTER TABLE "notification_broadcasts" DROP CONSTRAINT IF EXISTS "CHK_broadcast_four_eyes"`);
    await q.query(`ALTER TABLE "notification_broadcasts" ADD CONSTRAINT "CHK_broadcast_four_eyes"
      CHECK ("approved_by_user_id" IS NULL OR "approved_by_user_id" <> "created_by_user_id" OR "self_approved")`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "notification_broadcasts" DROP CONSTRAINT IF EXISTS "CHK_broadcast_four_eyes"`);
    await q.query(`ALTER TABLE "notification_broadcasts" ADD CONSTRAINT "CHK_broadcast_four_eyes"
      CHECK ("approved_by_user_id" IS NULL OR "approved_by_user_id" <> "created_by_user_id")`);
    await q.query(`ALTER TABLE "notification_broadcasts" DROP COLUMN IF EXISTS "self_approved"`);
  }
}
