/*
 * ACTION=fee-matrix (owner request 2026-12-11): READ-ONLY delivery-fee test across every store branch and every neighborhood / village.
 * Runs inside the backend container (`node -`, working directory /repo/apps/backend) and prices with the server's OWN compiled code
 * (DeliveryFeeCalculationService + HatlyServicePricingService), fed from a READ ONLY database transaction. Nothing is written: not to the
 * database, not to Redis (the map cache is replaced by an in-memory one), no order, quote or log row. No names, phones or address text of
 * any customer are printed (saved addresses appear only as the first 8 characters of their id).
 *
 * Environment: FM_ROAD_CAP = the most real road-distance (Google) calls allowed (default 0 = straight line × 1.3 for every distance,
 * which costs nothing). With maps switched on and a cap at least the number of distinct pairs needed, the real road distances are used.
 */
'use strict';
const { Client } = require('pg');
const { DeliveryFeeCalculationService, hubOf, STRAIGHT_LINE_ROAD_FACTOR } = require('./dist/src/modules/delivery-fee/delivery-fee-calculation.service');
const { HatlyServicePricingService } = require('./dist/src/modules/finance/hatly-service-pricing.service');
const { BusinessConfigService } = require('./dist/src/modules/business-config/business-config.service');
const { haversineDistanceMeters } = require('./dist/src/modules/service-areas/service-area-resolver.service');

const egp = (m) => (m == null ? '-' : (Number(m) / 100).toFixed(2));
const km = (m) => (m == null ? '-' : (Number(m) / 1000).toFixed(2));
const out = (s) => process.stdout.write(s + '\n');
const row = (cells) => out(cells.map((c) => (c == null ? '' : String(c).replace(/\|/g, '/'))).join('|'));

async function main() {
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  await db.query('BEGIN TRANSACTION READ ONLY');
  try {
    const q = async (sql, params) => (await db.query(sql, params)).rows;
    if (process.env.FM_ORDERS) return await orders(q, process.env.FM_ORDERS);
    const config = new Map((await q(`SELECT key, value FROM business_config WHERE deleted_at IS NULL`)).map((r) => [r.key, r.value]));
    const areas = await q(`SELECT id, name, is_active, center_latitude, center_longitude, radius_meters, hub_latitude AS "hubLatitude",
                                  hub_longitude AS "hubLongitude", hub_free_radius_meters AS "hubFreeRadiusMeters",
                                  far_store_surcharge_per_km_minor AS "farStoreSurchargePerKmMinor"
                             FROM service_areas WHERE deleted_at IS NULL ORDER BY name`);
    const zones = await q(`SELECT z.id, z.service_area_id, z.zone_name, z.zone_name_ar, z.name, z.name_ar, z.delivery_fee_minor, z.is_active,
                                  z.parent_is_active, z.representative_latitude AS lat, z.representative_longitude AS lng
                             FROM delivery_zones z JOIN service_areas a ON a.id = z.service_area_id
                            WHERE z.is_selectable AND z.deleted_at IS NULL AND a.deleted_at IS NULL
                            ORDER BY a.name, z.display_order, z.zone_name_ar, z.area_order, z.name_ar`);
    const branches = await q(`SELECT b.id, v.name AS store, b.name AS branch, b.latitude, b.longitude, b.service_area_id, b.is_active, b.is_open,
                                     b.delivery_enabled
                                FROM vendor_branches b JOIN vendors v ON v.id = b.vendor_id
                               WHERE b.deleted_at IS NULL AND v.deleted_at IS NULL AND v.is_active
                               ORDER BY v.name, b.name`);
    const addresses = await q(`SELECT id, mode, delivery_zone_id, latitude, longitude FROM addresses
                                WHERE is_active AND deleted_at IS NULL AND latitude IS NOT NULL AND delivery_zone_id IS NOT NULL`);

    // The server's BusinessConfigService, reading the values loaded above (its own get / getRequired / multiplier checks run unchanged).
    const bcs = Object.create(BusinessConfigService.prototype);
    bcs.repoFor = () => ({ findOne: async ({ where: { key } }) => (config.has(key) ? { key, value: config.get(key) } : null) });

    const mapsProvider = process.env.MAPS_PROVIDER ?? 'google';
    const cap = Math.max(0, Number(process.env.FM_ROAD_CAP ?? 0) || 0);
    const point = (lat, lng) => ({ latitude: Number(lat), longitude: Number(lng) });
    const areaById = new Map(areas.map((a) => [a.id, a]));
    const zoneById = new Map(zones.map((z) => [z.id, z]));
    const deliveringBranches = branches.filter((b) => b.is_active && b.delivery_enabled && b.latitude != null);
    const pricedZones = zones.filter((z) => z.lat != null && z.lng != null);

    // How many distinct road distances the full test needs (store→neighborhood, hub→store, neighborhood→Wasally default, hub→neighborhood).
    const pairs = new Set();
    const key = (a, b) => [a.latitude.toFixed(5), a.longitude.toFixed(5), b.latitude.toFixed(5), b.longitude.toFixed(5)].join(',');
    const wasDest = config.get('WASALLY_SERVICE_DEFAULT_DESTINATION_LOCATION');
    for (const z of pricedZones) {
      const area = areaById.get(z.service_area_id);
      const hub = area ? hubOf(area) : null;
      for (const b of deliveringBranches) if (!b.service_area_id || b.service_area_id === z.service_area_id) {
        pairs.add(key(point(b.latitude, b.longitude), point(z.lat, z.lng)));
        if (hub) pairs.add(key(point(hub.latitude, hub.longitude), point(b.latitude, b.longitude)));
      }
      if (wasDest && wasDest.latitude != null) pairs.add(key(point(z.lat, z.lng), point(wasDest.latitude, wasDest.longitude)));
      if (hub) pairs.add(key(point(hub.latitude, hub.longitude), point(z.lat, z.lng)));
    }
    let provider;
    let roadNote;
    if (mapsProvider === 'none') {
      provider = { available: false };
      roadNote = 'maps are switched OFF here: every distance is the straight line x 1.3 (exactly what checkout uses now)';
    } else if (pairs.size > cap) {
      provider = { available: false };
      roadNote = `maps are ON here (checkout uses real road distances), but this run used the straight line x 1.3: ${pairs.size} road calls were needed and the allowed cap is ${cap} (ARG second word). Real fees can be higher where roads wind.`;
    } else {
      const { GoogleMapsProvider } = require('./dist/src/modules/location/providers/google-maps.provider');
      const { RequestContextService } = require('./dist/src/common/request-context/request-context.service');
      const memo = new Map();
      const noWriteRedis = { get: async (k) => memo.get(k) ?? null, set: async (k, v) => { memo.set(k, v); return 'OK'; } };
      provider = new GoogleMapsProvider({ get: (k) => (k === 'maps.googleApiKey' ? process.env.GOOGLE_MAPS_API_KEY : undefined) }, noWriteRedis, new RequestContextService());
      roadNote = `maps are ON: real road distances (${pairs.size} road calls, about USD ${(pairs.size * 0.005).toFixed(2)})`;
    }
    const fees = new DeliveryFeeCalculationService(provider, bcs);
    const hatly = new HatlyServicePricingService(bcs, fees);

    out('== how distances are measured');
    out(roadNote);
    out('== pricing settings in force (EGP, km)');
    const cfg = (k) => config.get(k);
    const ld = await fees.longDistanceSettings();
    row(['rate per 100 m', egp(cfg('REGISTERED_VENDOR_PRICE_PER_100M_MINOR'))]);
    row(['minimum fee', egp(cfg('REGISTERED_VENDOR_MINIMUM_DELIVERY_FEE_MINOR'))]);
    row(['long-distance rate per 100 m', ld.longDistance ? egp(ld.longDistance.pricePer100mMinor) : 'none (same rate all the way)']);
    row(['full rate up to', ld.longDistance ? km(ld.longDistance.fromMeters) : '-']);
    row(['maximum distance fee', ld.maximumDeliveryFeeMinor != null ? egp(ld.maximumDeliveryFeeMinor) : 'none']);
    row(['each extra store', egp(cfg('REGISTERED_VENDOR_ADDITIONAL_VENDOR_FEE_MINOR'))]);
    row(['Hatly / Wasally multiplier', cfg('HATLY_SERVICE_DELIVERY_FEE_MULTIPLIER') ?? 'NOT SET']);
    row(['straight-line road allowance', `x ${STRAIGHT_LINE_ROAD_FACTOR}`]);
    row(['Hatly default From', JSON.stringify(cfg('HATLY_SERVICE_DEFAULT_PICKUP_LOCATION') ?? null)]);
    row(['Wasally default To', JSON.stringify(wasDest ?? null)]);
    out('== hubs (far-store surcharge)');
    row(['service area', 'active', 'hub set', 'free radius km', 'EGP per km beyond']);
    for (const a of areas) row([a.name, a.is_active, a.hubLatitude != null, km(a.hubFreeRadiusMeters), egp(a.farStoreSurchargePerKmMinor)]);

    out('== neighborhoods / villages without a centre point (priced by the neighborhood fee instead of distance)');
    for (const z of zones.filter((x) => x.lat == null || x.lng == null)) row([areaById.get(z.service_area_id)?.name, z.zone_name_ar, z.name_ar, egp(z.delivery_fee_minor)]);
    out('== centre points outside their service area circle');
    for (const z of pricedZones) {
      const a = areaById.get(z.service_area_id);
      const d = haversineDistanceMeters(Number(z.lat), Number(z.lng), Number(a.center_latitude), Number(a.center_longitude));
      if (d > Number(a.radius_meters)) row([a.name, z.zone_name_ar, z.name_ar, `${km(d)} km from centre`, `radius ${km(a.radius_meters)} km`]);
    }

    out('== stores');
    row(['store', 'branch', 'active', 'open', 'delivers', 'has location', 'service area', 'hub -> store km (straight)']);
    for (const b of branches) {
      const a = areaById.get(b.service_area_id);
      const hub = a ? hubOf(a) : null;
      row([b.store, b.branch, b.is_active, b.is_open, b.delivery_enabled, b.latitude != null, a?.name ?? '(any)',
        hub && b.latitude != null ? km(haversineDistanceMeters(hub.latitude, hub.longitude, Number(b.latitude), Number(b.longitude))) : '-']);
    }

    out('== STORE ORDERS: one store -> each neighborhood / village (EGP). "charged" = what checkout charges for a neighborhood address or a pin on its centre.');
    row(['area', 'zone', 'neighborhood', 'store', 'branch', 'neighborhood fee (admin)', 'km measured', 'km priced', 'distance fee', 'far-store surcharge', 'charged', 'difference vs neighborhood fee']);
    let n = 0;
    for (const z of zones) {
      const area = areaById.get(z.service_area_id);
      const hub = area ? hubOf(area) : null;
      for (const b of deliveringBranches) {
        if (b.service_area_id && b.service_area_id !== z.service_area_id) continue;
        const zoneFee = Number(z.delivery_fee_minor);
        if (z.lat == null || z.lng == null) {
          const r = await fees.calculateForZone([{ id: b.id }], { id: z.id, deliveryFeeMinor: zoneFee });
          row([area?.name, z.zone_name_ar, z.name_ar, b.store, b.branch, egp(zoneFee), '-', '-', '-', '-', egp(r.deliveryFeeMinor), '0.00 (no centre point)']);
        } else {
          const r = await fees.calculate([{ id: b.id, latitude: Number(b.latitude), longitude: Number(b.longitude) }], point(z.lat, z.lng), { hub, customerPointSource: 'ZONE_CENTER' });
          row([area?.name, z.zone_name_ar, z.name_ar, b.store, b.branch, egp(zoneFee), km(r.rawTotalDistanceMeters), km(r.roundedTotalDistanceMeters),
            egp(r.distanceFeeMinor), egp(r.farStoreSurcharge?.surchargeMinor ?? 0), egp(r.deliveryFeeMinor), egp(r.deliveryFeeMinor - zoneFee)]);
        }
        n++;
      }
    }
    out(`(${n} store x neighborhood prices)`);

    out('== HATLY (buy from a place): From = each store location, To = each neighborhood centre (EGP)');
    row(['area', 'zone', 'neighborhood', 'From store', 'km measured', 'km priced', 'distance fee', 'surcharge (hub -> From)', 'before multiplier', 'multiplier', 'charged']);
    for (const z of pricedZones) {
      const area = areaById.get(z.service_area_id);
      const hub = area ? hubOf(area) : null;
      for (const b of deliveringBranches) {
        if (b.service_area_id && b.service_area_id !== z.service_area_id) continue;
        try {
          const c = await hatly.calculateCharge({ serviceType: 'BUY_FROM_PLACE', origin: point(b.latitude, b.longitude), destination: point(z.lat, z.lng), deliveryZone: { id: z.id, deliveryFeeMinor: Number(z.delivery_fee_minor) }, hub });
          row([area?.name, z.zone_name_ar, z.name_ar, `${b.store} / ${b.branch}`, km(c.rawDistanceMeters), km(c.roundedDistanceMeters), egp(c.distanceFeeMinor),
            egp(c.farStoreSurcharge?.surchargeMinor ?? 0), egp(c.baseFeeMinor), c.multiplierUsed, egp(c.chargeMinor)]);
        } catch (e) {
          row([area?.name, z.zone_name_ar, z.name_ar, `${b.store} / ${b.branch}`, 'ERROR', e?.response?.details?.code ?? e.message]);
        }
      }
    }

    out('== WASALLY (deliver to a place): From = each neighborhood centre, To = the Wasally default To (EGP)');
    if (!wasDest || wasDest.latitude == null) out('(no Wasally default To is set: the customer always picks one)');
    else {
      row(['area', 'zone', 'neighborhood', 'km measured', 'km priced', 'distance fee', 'surcharge (hub -> From)', 'before multiplier', 'multiplier', 'charged']);
      for (const z of pricedZones) {
        const area = areaById.get(z.service_area_id);
        const hub = area ? hubOf(area) : null;
        try {
          const c = await hatly.calculateCharge({ serviceType: 'DELIVER_TO_PLACE', origin: point(z.lat, z.lng), destination: point(wasDest.latitude, wasDest.longitude), deliveryZone: null, hub });
          row([area?.name, z.zone_name_ar, z.name_ar, km(c.rawDistanceMeters), km(c.roundedDistanceMeters), egp(c.distanceFeeMinor), egp(c.farStoreSurcharge?.surchargeMinor ?? 0), egp(c.baseFeeMinor), c.multiplierUsed, egp(c.chargeMinor)]);
        } catch (e) {
          row([area?.name, z.zone_name_ar, z.name_ar, 'ERROR', e?.response?.details?.code ?? e.message]);
        }
      }
    }

    out('== MAP PIN vs CHOSEN NEIGHBORHOOD: saved addresses that have BOTH a pin and a neighborhood (no customer details)');
    out('   store orders: a MANUAL address is priced from the neighborhood centre (its pin is ignored); an older address without a method is priced from its pin.');
    out('   Hatly / Wasally: the pin is used whenever there is one (any method).');
    row(['address', 'method', 'chosen neighborhood', 'pin -> its centre km', 'nearest centre to the pin', 'pin -> nearest km', 'flag']);
    let mismatches = 0;
    let checked = 0;
    for (const ad of addresses) {
      const z = zoneById.get(ad.delivery_zone_id);
      checked++;
      if (!z || z.lat == null) { row([ad.id.slice(0, 8), ad.mode ?? 'legacy', z?.name_ar ?? '(not selectable now)', '-', '-', '-', 'no centre point']); continue; }
      const pin = point(ad.latitude, ad.longitude);
      const own = haversineDistanceMeters(pin.latitude, pin.longitude, Number(z.lat), Number(z.lng));
      let best = null;
      for (const c of pricedZones) {
        const d = haversineDistanceMeters(pin.latitude, pin.longitude, Number(c.lat), Number(c.lng));
        if (!best || d < best.d) best = { z: c, d };
      }
      const wrong = best && best.z.id !== z.id && own - best.d > 500;
      const far = own > 2000;
      if (wrong || far) mismatches++;
      row([ad.id.slice(0, 8), ad.mode ?? 'legacy', `${z.zone_name_ar ?? ''} / ${z.name_ar}`, km(own), best ? `${best.z.zone_name_ar ?? ''} / ${best.z.name_ar}` : '-', best ? km(best.d) : '-',
        wrong ? 'PIN IS IN ANOTHER NEIGHBORHOOD' : far ? 'PIN FAR FROM ITS NEIGHBORHOOD' : 'ok']);
    }
    out(`(${checked} addresses checked, ${mismatches} flagged)`);
    out('== done: read-only, nothing was saved');
  } finally {
    await db.query('ROLLBACK').catch(() => undefined);
    await db.end();
  }
}

/**
 * FM_ORDERS = "last" (the 30 newest orders) or order numbers separated by spaces: how each order's delivery fee was worked out, from the
 * breakdown frozen on the order when it was placed. No customer names, phones or address text: the neighborhood, the address method and
 * whether a pin was used only.
 */
async function orders(q, spec) {
  const numbers = spec === 'last' ? null : spec.split(/\s+/).filter(Boolean);
  const rows = await q(
    `SELECT o.order_number, to_char(o.created_at AT TIME ZONE 'Africa/Cairo', 'MM-DD HH24:MI') AS placed, o.status,
            o.delivery_fee_minor, o.delivery_fee_discount_minor, o.delivery_fee_breakdown_snapshot AS b, o.delivery_address_snapshot AS a,
            (SELECT string_agg(coalesce(v.name, s.ad_hoc_service_type_snapshot, s.group_type), ' + ')
               FROM order_vendor_segments s LEFT JOIN vendor_branches vb ON vb.id = s.vendor_branch_id LEFT JOIN vendors v ON v.id = vb.vendor_id
              WHERE s.order_id = o.id) AS stores,
            z.zone_name_ar, z.name_ar AS zone_ar, z.representative_latitude AS zlat, z.representative_longitude AS zlng, z.delivery_fee_minor AS zone_fee
       FROM orders o
       LEFT JOIN delivery_zones z ON z.id = (o.delivery_address_snapshot->>'deliveryZoneId')::uuid
      WHERE ($1::text[] IS NULL OR o.order_number = ANY($1::text[]))
      ORDER BY o.created_at DESC LIMIT 30`,
    [numbers],
  );
  out('== orders: how each delivery fee was worked out (EGP, km) — from what was frozen on the order');
  row(['order', 'placed (Cairo)', 'status', 'stores / service', 'address method', 'neighborhood', 'neighborhood fee', 'pin', 'pin -> neighborhood centre km',
    'priced from', 'distance method', 'legs km', 'km priced', 'distance fee', 'far-store surcharge', 'extra stores', 'multiplier', 'delivery fee', 'fee discount']);
  for (const r of rows) {
    const b = r.b || {};
    const a = r.a || {};
    const hasPin = a.latitude != null && a.longitude != null;
    const pinKm = hasPin && r.zlat != null ? km(haversineDistanceMeters(Number(a.latitude), Number(a.longitude), Number(r.zlat), Number(r.zlng))) : '-';
    const from = b.pricingSource === 'DELIVERY_ZONE' ? 'neighborhood fee' : b.customerPointSource === 'ZONE_CENTER' ? 'neighborhood centre' : b.customerPointSource === 'PIN' ? 'map pin' : b.routeOrigin ? 'From -> To route' : (b.pricingSource ?? '-');
    const legs = Array.isArray(b.legDistancesMeters) && b.legDistancesMeters.length ? b.legDistancesMeters.map(km).join(' + ') : km(b.rawDistanceMeters);
    row([r.order_number, r.placed, r.status, r.stores, a.mode ?? 'legacy', r.zone_ar ? `${r.zone_name_ar ?? ''} / ${r.zone_ar}` : '-', egp(r.zone_fee), hasPin ? 'yes' : 'no', pinKm,
      from, b.distanceMethod ?? '-', legs, km(b.roundedTotalDistanceMeters ?? b.roundedDistanceMeters), egp(b.distanceFeeMinor ?? b.zoneDeliveryFeeMinorUsed),
      egp(b.farStoreSurcharge?.surchargeMinor ?? 0), egp(b.additionalVendorChargeMinor ?? 0), b.multiplierUsed ?? '-', egp(r.delivery_fee_minor), egp(r.delivery_fee_discount_minor)]);
  }
  out(`(${rows.length} orders)`);
  out('== done: read-only, nothing was saved');
}

main().catch((e) => {
  out(`fee-matrix failed: ${e && e.message ? e.message : e}`);
  process.exit(1);
});
