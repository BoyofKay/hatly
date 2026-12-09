import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Owner feedback 2026-12-09 on staff schedules: define named shifts once ("Morning 09:00–17:00", "Night 22:00–06:00") and assign them
 * to people per day, instead of typing times per person.
 *  - `staff_shift_types`: the named shifts (English and Arabic name, start, end; an end before the start runs past midnight).
 *  - `staff_schedules.shift_type_id`: which named shift a day uses. `start_time` / `end_time` stay on the row as a copy kept in step
 *    with the shift (the reports read them), so changing a shift's times changes every day that uses it.
 *  Existing rows (QA only) get a shift per distinct time pair. Additive; `down` removes the link and the table.
 */
export class StaffShiftTypes1700012800000 implements MigrationInterface {
  name = 'StaffShiftTypes1700012800000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "staff_shift_types" (
        "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        "name" varchar(60) NOT NULL,
        "name_ar" varchar(60) NOT NULL,
        "start_time" time NOT NULL,
        "end_time" time NOT NULL,
        "sort_order" int NOT NULL DEFAULT 0,
        "updated_by_user_id" uuid NULL REFERENCES "users"("id") ON DELETE SET NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "CHK_staff_shift_types_not_empty" CHECK ("start_time" <> "end_time")
      )`);
    await q.query(`CREATE UNIQUE INDEX "uq_staff_shift_types_name" ON "staff_shift_types" (lower("name"))`);
    await q.query(`ALTER TABLE "staff_schedules" ADD COLUMN "shift_type_id" uuid NULL REFERENCES "staff_shift_types"("id") ON DELETE RESTRICT`);
    await q.query(`CREATE INDEX "idx_staff_schedules_shift_type" ON "staff_schedules" ("shift_type_id")`);
    // One shift per distinct time pair already in use, then link the rows to it.
    await q.query(`
      INSERT INTO "staff_shift_types" ("name", "name_ar", "start_time", "end_time")
      SELECT 'Shift ' || to_char(start_time, 'HH24:MI') || '–' || to_char(end_time, 'HH24:MI'),
             'وردية ' || to_char(start_time, 'HH24:MI') || '–' || to_char(end_time, 'HH24:MI'), start_time, end_time
        FROM (SELECT DISTINCT start_time, end_time FROM "staff_schedules") d`);
    await q.query(`
      UPDATE "staff_schedules" s SET "shift_type_id" = t.id FROM "staff_shift_types" t
       WHERE t.start_time = s.start_time AND t.end_time = s.end_time`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "staff_schedules" DROP COLUMN IF EXISTS "shift_type_id"`);
    await q.query(`DROP TABLE IF EXISTS "staff_shift_types"`);
  }
}
