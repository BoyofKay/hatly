import { MigrationInterface, QueryRunner } from 'typeorm';

/** Great-circle distance in metres between two lat/lng column pairs (SQL text). */
const meters = (lat1: string, lng1: string, lat2: string, lng2: string) =>
  `(2 * 6371000 * asin(sqrt(power(sin(radians(${lat2} - ${lat1}) / 2), 2) + cos(radians(${lat1})) * cos(radians(${lat2})) * power(sin(radians(${lng2} - ${lng1}) / 2), 2))))`;

/** The town delivery zones (owner decision 2026-12-12); every other zone starts as a village. The owner can switch any zone. */
const TOWN_ZONES = [
  'مدينة بلبيس - الشمال الشرقي',
  'مدينة بلبيس - الشمال الغربي',
  'مدينة بلبيس - الجنوب الشرقي',
  'مدينة بلبيس - الجنوب الغربي',
  'سعدون',
  'طريق عبد المنعم رياض',
  'خلف المحطة',
];

/**
 * Address pin check (owner decision 2026-12-12, PD-035).
 *
 *  - delivery_zones.area_type: TOWN or VILLAGE, set per delivery zone (the first level; stored on each of its neighborhood rows like
 *    parent_is_active). It picks which "Switch or keep?" distances apply. Pre-filled: the 7 town zones above; the rest VILLAGE.
 *  - addresses.pin_confirmed: the customer's map pin may price their orders (it passed the check, or the customer chose "keep").
 *    Existing manual addresses whose pin passes the check with the default distances are marked confirmed; the others stay false
 *    (their orders keep using the neighborhood centre until the customer answers the one-time question at checkout).
 *
 * Additive. `down` drops both columns.
 */
export class AddressPinCheck1700013412000 implements MigrationInterface {
  name = 'AddressPinCheck1700013412000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "delivery_zones" ADD COLUMN IF NOT EXISTS "area_type" varchar(10) NOT NULL DEFAULT 'VILLAGE'`);
    await q.query(`ALTER TABLE "delivery_zones" DROP CONSTRAINT IF EXISTS "chk_delivery_zones_area_type"`);
    await q.query(`ALTER TABLE "delivery_zones" ADD CONSTRAINT "chk_delivery_zones_area_type" CHECK ("area_type" IN ('TOWN', 'VILLAGE'))`);
    await q.query(`UPDATE "delivery_zones" SET "area_type" = 'TOWN' WHERE "zone_name_ar" = ANY($1)`, [TOWN_ZONES]);

    await q.query(`ALTER TABLE "addresses" ADD COLUMN IF NOT EXISTS "pin_confirmed" boolean NOT NULL DEFAULT false`);
    // Default distances: town 300 m / 100 m nearer; village 700 m / 300 m nearer, always beyond 1500 m.
    await q.query(`
      WITH z AS (
        SELECT dz.id, dz.representative_latitude AS lat, dz.representative_longitude AS lng, dz.area_type
        FROM delivery_zones dz
        JOIN service_areas sa ON sa.id = dz.service_area_id AND sa.is_active
        WHERE dz.deleted_at IS NULL AND dz.is_active AND dz.parent_is_active AND dz.is_selectable
          AND dz.representative_latitude IS NOT NULL AND dz.representative_longitude IS NOT NULL
      ), a AS (
        SELECT ad.id, own.area_type,
          ${meters('ad.latitude', 'ad.longitude', 'own.lat', 'own.lng')} AS d_own,
          (SELECT min(${meters('ad.latitude', 'ad.longitude', 'o.lat', 'o.lng')}) FROM z o WHERE o.id <> own.id) AS d_near
        FROM addresses ad
        JOIN z own ON own.id = ad.delivery_zone_id
        WHERE ad.mode = 'MANUAL' AND ad.latitude IS NOT NULL AND ad.longitude IS NOT NULL
      )
      UPDATE addresses SET pin_confirmed = true
      WHERE id IN (
        SELECT id FROM a WHERE NOT (
          CASE WHEN area_type = 'TOWN'
            THEN d_own > 300 AND d_near IS NOT NULL AND d_own - d_near >= 100
            ELSE d_own > 1500 OR (d_own > 700 AND d_near IS NOT NULL AND d_own - d_near >= 300)
          END
        )
      )`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "addresses" DROP COLUMN IF EXISTS "pin_confirmed"`);
    await q.query(`ALTER TABLE "delivery_zones" DROP CONSTRAINT IF EXISTS "chk_delivery_zones_area_type"`);
    await q.query(`ALTER TABLE "delivery_zones" DROP COLUMN IF EXISTS "area_type"`);
  }
}
