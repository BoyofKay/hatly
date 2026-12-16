import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * PD-050 (owner 2026-12-16, order HT-100217): each new order keeps
 *  - `client_app`: which customer app placed it (the x-hatly-app header, e.g. "customer-android/68"; null = the app did not say), and
 *  - `address_check`: the address flags worked out when it was placed (typed address names another place, pin far from the chosen
 *    neighborhood, pin never checked, old app) so Operations check the address before the order goes out.
 * Both are nullable and only written for new orders: older orders are unchanged. Additive; no index (read per order and for the few live
 * orders on the Operations board).
 */
export class OrderAddressCheck1700014100000 implements MigrationInterface {
  name = 'OrderAddressCheck1700014100000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "client_app" varchar(40)`);
    await q.query(`ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "address_check" jsonb`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "orders" DROP COLUMN IF EXISTS "address_check"`);
    await q.query(`ALTER TABLE "orders" DROP COLUMN IF EXISTS "client_app"`);
  }
}
