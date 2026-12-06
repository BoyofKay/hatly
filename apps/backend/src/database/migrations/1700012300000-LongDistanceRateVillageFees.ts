import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Owner decision 2026-12-06 (PD-026, option A), data only:
 *  1. A lower rate for long distances: 0.40 EGP per 100 m (4 EGP/km) beyond the first 3 km (the "full rate up to" setting is left
 *     blank = 3 km; no maximum fee). Set only where Hatly's real Belbeis service area exists (Production and its QA copy) and only if
 *     an admin has not set it already — a developer or test database keeps one rate, so its fees are unchanged.
 *  2. The "fee for this area" of the 54 villages / neighborhoods beyond 3 km of the hub, from the owner's table (option A column):
 *     the fee customers see when they choose their village, and the fallback when a village has no centre point. Matched by service area
 *     "Belbies City" + zone + village Arabic names; a row that is missing, deleted or already changed by an admin is left alone.
 * Rollback: `down()` restores the previous fees (only where the fee is still this migration's) and removes the rate if still 0.40.
 */
const AREA = 'Belbies City';
const LONG_RATE_KEY = 'REGISTERED_VENDOR_LONG_DISTANCE_PRICE_PER_100M_MINOR';
const LONG_RATE_MINOR = 40;

// [zone (Arabic), village / neighborhood (Arabic), previous fee, new fee] — piastres.
const FEES: Array<[zone: string, village: string, previousMinor: number, newMinor: number]> = [
  ['سعدون', 'خلف فيلا بازان (دوران الكلية الجوية)', 2500, 3000],
  ['كفر أيوب سليمان', 'بساتين سراج الدين', 1500, 3300],
  ['كفر أيوب سليمان', 'كفر أيوب سليمان', 1500, 3800],
  ['كفر أيوب سليمان', 'الكتيبة', 1500, 4700],
  ['كفر أيوب سليمان', 'الطحاوية', 1500, 6200],
  ['كفر أيوب سليمان', 'السعادات', 1500, 6300],
  ['كفر إبراهيم العايدي', 'كفر إبراهيم العايدي', 1500, 3700],
  ['كفر إبراهيم العايدي', 'الكفر القديم', 1500, 4000],
  ['كفر إبراهيم العايدي', 'كفر بني عليم', 1500, 4800],
  ['كفر إبراهيم العايدي', 'منية سنتا', 1500, 5600],
  ['العدلية', 'ميت حمل', 1500, 3100],
  ['العدلية', 'الشغانبة', 1500, 4300],
  ['العدلية', 'ميت حبيب', 1500, 4700],
  ['العدلية', 'كفر أكياد', 1500, 5400],
  ['العدلية', 'سندنهور', 1500, 6200],
  ['العدلية', 'قهلة الجبلة', 1500, 7300],
  ['العدلية', 'كفر العرب', 1500, 7400],
  ['غيتة', 'السلام', 1500, 4000],
  ['غيتة', 'غيتة', 1500, 4400],
  ['غيتة', 'تل روزن', 1500, 4400],
  ['غيتة', 'الشولية', 1500, 6000],
  ['البلاشون', 'ميت جابر', 1500, 7600],
  ['البلاشون', 'قرملة', 1500, 7800],
  ['البلاشون', 'كفر حفنا', 1500, 7800],
  ['البلاشون', 'البلاشون', 1500, 8000],
  ['البلاشون', 'بني صالح', 1500, 8800],
  ['البلاشون', 'ميت معلا', 1500, 8900],
  ['البلاشون', 'كفر مسعود حجازي', 1500, 9400],
  ['شبرا النخلة', 'الجوسق', 1500, 4600],
  ['شبرا النخلة', 'العبسي', 1500, 4700],
  ['شبرا النخلة', 'شبرا النخلة', 1500, 6300],
  ['شبرا النخلة', 'حفنا', 1500, 6700],
  ['أولاد سيف', 'ميت ربيعة البيضا', 1500, 3900],
  ['أولاد سيف', 'الروضة', 1500, 4200],
  ['أولاد سيف', 'العرايشية', 1500, 4400],
  ['أولاد سيف', 'أولاد سيف', 1500, 4700],
  ['أولاد سيف', 'حوض الندى', 1500, 5200],
  ['أولاد سيف', 'أولاد مهنا', 1500, 5300],
  ['أولاد سيف', 'الدهاشنة', 1500, 5400],
  ['أولاد سيف', 'كفر الشيخ عيسى', 1500, 5400],
  ['أولاد سيف', 'نوبة', 1500, 5400],
  ['أولاد سيف', 'المنشية (أولاد سيف)', 1500, 5600],
  ['الزوامل', 'بساتين الإسماعيلية', 1500, 8200],
  ['الزوامل', 'الزوامل', 1500, 9200],
  ['الزوامل', 'منية سلمنت', 1500, 9200],
  ['أنشاص الرمل', 'السعيدية', 1500, 5600],
  ['أنشاص الرمل', 'بير عمارة', 1500, 5700],
  ['أنشاص الرمل', 'أنشاص الرمل', 1500, 8000],
  ['أنشاص الرمل', 'سلمنت', 1500, 9300],
  ['طريق العاشر من رمضان', 'داخل الكلية الجوية', 3000, 3200],
  ['طريق العاشر من رمضان', 'بعد مدرسة هواريزون', 3000, 3400],
  ['طريق العاشر من رمضان', 'أبو سمران', 3500, 3900],
  ['طريق العاشر من رمضان', 'المعهد العالي', 4000, 4200],
  ['طريق العاشر من رمضان', 'الطيارة', 4500, 4600],
];

export class LongDistanceRateVillageFees1700012300000 implements MigrationInterface {
  name = 'LongDistanceRateVillageFees1700012300000';

  public async up(q: QueryRunner): Promise<void> {
    const area: Array<{ id: string }> = await q.query(`SELECT id FROM service_areas WHERE name = $1 LIMIT 1`, [AREA]);
    if (area.length === 0) return;
    await q.query(
      `INSERT INTO business_config ("key", "value", "description")
       VALUES ($1, to_jsonb($2::int), 'Owner decision 2026-12-06 (PD-026): price per 100 m beyond the full-rate distance (blank = 3 km).')
       ON CONFLICT ("key") DO NOTHING`,
      [LONG_RATE_KEY, LONG_RATE_MINOR],
    );
    for (const [zone, village, previous, fee] of FEES) {
      await q.query(
        `UPDATE delivery_zones SET delivery_fee_minor = $5::bigint, updated_at = now()
          WHERE service_area_id = $1::uuid AND zone_name_ar = $2::varchar AND name_ar = $3::varchar AND deleted_at IS NULL
            AND delivery_fee_minor = $4::bigint`,
        [area[0].id, zone, village, previous, fee],
      );
    }
  }

  public async down(q: QueryRunner): Promise<void> {
    const area: Array<{ id: string }> = await q.query(`SELECT id FROM service_areas WHERE name = $1 LIMIT 1`, [AREA]);
    if (area.length === 0) return;
    for (const [zone, village, previous, fee] of FEES) {
      await q.query(
        `UPDATE delivery_zones SET delivery_fee_minor = $4::bigint, updated_at = now()
          WHERE service_area_id = $1::uuid AND zone_name_ar = $2::varchar AND name_ar = $3::varchar AND deleted_at IS NULL
            AND delivery_fee_minor = $5::bigint`,
        [area[0].id, zone, village, previous, fee],
      );
    }
    await q.query(`DELETE FROM business_config WHERE "key" = $1 AND "value" = to_jsonb($2::int)`, [LONG_RATE_KEY, LONG_RATE_MINOR]);
  }
}
