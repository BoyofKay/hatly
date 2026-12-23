import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Owner 2026-12-23 (analytics plan phase 2, "Hatly's own server"): the customer app's journey events — app opened, screens, store and
 * product views, add to cart, checkout, delivery fee shown, order placed — so Insights can show where customers leave before ordering.
 * Append-only and pruned after APP_EVENTS_RETENTION_DAYS (120) by AppEventsService. No free text is stored: `props` holds only allowlisted
 * ids and whole numbers (AppEventsService validates every key). `customer_id` is set only when the customer was signed in.
 */
export class AppEvents1700014700000 implements MigrationInterface {
  name = 'AppEvents1700014700000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "app_events" (
        "id" bigserial PRIMARY KEY,
        "occurred_at" timestamptz NOT NULL,
        "received_at" timestamptz NOT NULL DEFAULT now(),
        "session_id" uuid NOT NULL,
        "customer_id" uuid NULL REFERENCES "users"("id") ON DELETE SET NULL,
        "app" varchar(40) NULL,
        "name" varchar(40) NOT NULL,
        "screen" varchar(60) NULL,
        "props" jsonb NULL
      )`);
    await q.query(`CREATE INDEX "idx_app_events_occurred" ON "app_events" ("occurred_at")`);
    await q.query(`CREATE INDEX "idx_app_events_name_occurred" ON "app_events" ("name", "occurred_at")`);
    await q.query(`CREATE INDEX "idx_app_events_customer" ON "app_events" ("customer_id") WHERE "customer_id" IS NOT NULL`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "app_events"`);
  }
}
