import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Owner decision 2026-11-29: a MANUAL address (zone + written text) may also carry an OPTIONAL map pin. Its fee is still the zone's;
 * the pin (or, without one, the zone's centre point) is the end of a Hatly / Wasally route. Relaxes the shape check only: a MANUAL
 * address still needs its zone, and a pin is both coordinates or neither. Nothing is rewritten. Reversible while no MANUAL address
 * holds a pin (down refuses otherwise, rather than deleting a customer's pin).
 */
export class ManualAddressOptionalPin1700010900000 implements MigrationInterface {
  name = 'ManualAddressOptionalPin1700010900000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE "addresses"
        DROP CONSTRAINT IF EXISTS "chk_addresses_manual_shape",
        ADD CONSTRAINT "chk_addresses_manual_shape" CHECK (
          "mode" IS DISTINCT FROM 'MANUAL' OR ("delivery_zone_id" IS NOT NULL AND (("latitude" IS NULL) = ("longitude" IS NULL)))
        );
    `);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE "addresses"
        DROP CONSTRAINT IF EXISTS "chk_addresses_manual_shape",
        ADD CONSTRAINT "chk_addresses_manual_shape" CHECK (
          "mode" IS DISTINCT FROM 'MANUAL' OR ("latitude" IS NULL AND "longitude" IS NULL AND "delivery_zone_id" IS NOT NULL)
        );
    `);
  }
}
