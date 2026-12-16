import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Owner 2026-12-16: an audience of Android customers still on an old app, to remind them to update.
 *  - `client_app`: the app that last registered this push token (the x-hatly-app header, e.g. "customer-android/68");
 *    null = the app did not say, which means a customer app older than build 52.
 *  - `last_seen_at`: when the app last registered the token (every app start while signed in); null = not since this change.
 * Both nullable, no backfill, no lock beyond a metadata change.
 */
export class DeviceTokenAppBuild1700014200000 implements MigrationInterface {
  name = 'DeviceTokenAppBuild1700014200000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "device_tokens" ADD COLUMN IF NOT EXISTS "client_app" varchar(40) NULL`);
    await queryRunner.query(`ALTER TABLE "device_tokens" ADD COLUMN IF NOT EXISTS "last_seen_at" timestamptz NULL`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "device_tokens" DROP COLUMN IF EXISTS "last_seen_at"`);
    await queryRunner.query(`ALTER TABLE "device_tokens" DROP COLUMN IF EXISTS "client_app"`);
  }
}
