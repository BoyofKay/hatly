import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * PD-028 B and D (owner decisions 2026-12-09): staff activity and admin-defined shift schedules.
 *  - `staff_activity_sessions`: one row per stretch of real use of the admin panel. The panel sends a heartbeat about once a minute
 *    only while the person is actually using it (keyboard or mouse in the last few minutes, tab visible). A stretch ends on sign-out,
 *    or is treated as ended 10 minutes after the last heartbeat (closed on the next heartbeat). One open stretch per person.
 *  - `staff_schedules`: the weekly shift plan for each staff member, set by an admin (Cairo time; an end before the start means the
 *    shift runs past midnight).
 *  - Permissions: everyone on staff gets "see my own performance"; Admin- and supervisor-level staff also get "see the team's
 *    performance" (lower levels only) and Admin-level staff "manage staff schedules". The owner removes them where not wanted.
 * Additive only; `down` drops the two tables and the grants made here.
 */
export class StaffMonitoring1700012700000 implements MigrationInterface {
  name = 'StaffMonitoring1700012700000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "staff_activity_sessions" (
        "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "started_at" timestamptz NOT NULL DEFAULT now(),
        "last_active_at" timestamptz NOT NULL DEFAULT now(),
        "ended_at" timestamptz NULL,
        "end_reason" varchar(10) NULL CONSTRAINT "CHK_staff_sessions_end_reason" CHECK ("end_reason" IS NULL OR "end_reason" IN ('LOGOUT','IDLE')),
        CONSTRAINT "CHK_staff_sessions_order" CHECK ("last_active_at" >= "started_at" AND ("ended_at" IS NULL OR "ended_at" >= "started_at"))
      )`);
    await q.query(`CREATE UNIQUE INDEX "uq_staff_sessions_one_open" ON "staff_activity_sessions" ("user_id") WHERE "ended_at" IS NULL`);
    await q.query(`CREATE INDEX "idx_staff_sessions_user_started" ON "staff_activity_sessions" ("user_id", "started_at" DESC)`);
    await q.query(`CREATE INDEX "idx_staff_sessions_last_active" ON "staff_activity_sessions" ("last_active_at")`);
    await q.query(`
      CREATE TABLE "staff_schedules" (
        "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "weekday" smallint NOT NULL CONSTRAINT "CHK_staff_schedules_weekday" CHECK ("weekday" BETWEEN 0 AND 6),
        "start_time" time NOT NULL,
        "end_time" time NOT NULL,
        "updated_by_user_id" uuid NULL REFERENCES "users"("id") ON DELETE SET NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "CHK_staff_schedules_not_empty" CHECK ("start_time" <> "end_time")
      )`);
    await q.query(`CREATE UNIQUE INDEX "uq_staff_schedules_slot" ON "staff_schedules" ("user_id", "weekday", "start_time")`);
    // Event lookups for the activity list and KPIs (per person over a period).
    await q.query(`CREATE INDEX IF NOT EXISTS "idx_order_status_events_actor_created" ON "order_status_events" ("actor_user_id", "created_at") WHERE "actor_user_id" IS NOT NULL`);
    await q.query(`CREATE INDEX IF NOT EXISTS "idx_admin_audit_logs_actor_created" ON "admin_audit_logs" ("actor_user_id", "created_at") WHERE "actor_user_id" IS NOT NULL`);
    await q.query(`CREATE INDEX IF NOT EXISTS "idx_ops_alerts_ack_by" ON "ops_alerts" ("acknowledged_by_user_id", "acknowledged_at") WHERE "acknowledged_by_user_id" IS NOT NULL`);
    // Default grants (granted_by NULL marks them as made by this migration).
    await q.query(`
      INSERT INTO "admin_permissions" ("user_id", "permission", "granted_by_user_id")
      SELECT u.id, p.permission, NULL
        FROM "users" u
        CROSS JOIN (VALUES ('VIEW_OWN_PERFORMANCE', 1), ('VIEW_TEAM_PERFORMANCE', 2), ('MANAGE_STAFF_SCHEDULES', 3)) AS p(permission, min_rank)
       WHERE u.role = 'ADMIN' AND u.deleted_at IS NULL
         AND (CASE COALESCE(u.staff_level, 'ADMIN') WHEN 'ADMIN' THEN 3 WHEN 'OPS_SUPERVISOR' THEN 2 ELSE 1 END) >= p.min_rank
      ON CONFLICT DO NOTHING`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DELETE FROM "admin_permissions" WHERE "granted_by_user_id" IS NULL AND "permission" IN ('VIEW_OWN_PERFORMANCE','VIEW_TEAM_PERFORMANCE','MANAGE_STAFF_SCHEDULES')`);
    await q.query(`DROP INDEX IF EXISTS "idx_ops_alerts_ack_by"`);
    await q.query(`DROP INDEX IF EXISTS "idx_admin_audit_logs_actor_created"`);
    await q.query(`DROP INDEX IF EXISTS "idx_order_status_events_actor_created"`);
    await q.query(`DROP TABLE IF EXISTS "staff_schedules"`);
    await q.query(`DROP TABLE IF EXISTS "staff_activity_sessions"`);
  }
}
