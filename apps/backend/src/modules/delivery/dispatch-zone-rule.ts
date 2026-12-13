import { haversineDistanceMeters } from '../service-areas/service-area-resolver.service';
import { ACTIVE_DELIVERY_CONDITION } from './driver-capacity';

/**
 * PD-021 D (owner decisions 2026-12-04): one delivery zone per driver.
 *
 * While the setting is on, a driver who already carries orders is only given a new order when, for EVERY order they carry, either
 *   - both drop-offs are in the same delivery zone (the parent zone, e.g. "Belbeis city", not the single area row), or
 *   - the new drop-off is "on the way": dropping it off adds at most the configured distance (default 1.5 km) to the carried order's
 *     straight-line route, pickup → new drop-off → carried drop-off versus pickup → carried drop-off.
 * A driver with no orders always qualifies. An address with no zone on record (a map pin, owner decision: "OK") combines only through the
 * on-the-way test. Distances are straight lines (no Maps calls, no cost): a routing heuristic only, never a price.
 */

type Db = { query: (sql: string, params?: unknown[]) => Promise<any> };

export interface OrderRoute {
  orderId: string;
  orderNumber: string;
  /** The parent delivery zone the drop-off belongs to; null when the address has no zone (a map pin) or the zone is unknown. */
  zoneKey: string | null;
  zoneName: string | null;
  zoneNameAr: string | null;
  pickup: { latitude: number; longitude: number } | null;
  dropoff: { latitude: number; longitude: number } | null;
}

export interface ZoneConflict {
  orderId: string;
  orderNumber: string;
  zoneName: string | null;
  zoneNameAr: string | null;
}

/**
 * The route facts of orders in one query: the drop-off zone and point, and the first pickup point (the same rule driver ranking uses:
 * the first branch of the frozen vendor sequence, the ad-hoc pickup of a Hatly Service order, the customer's address for Wasaly).
 * For Wasaly (deliver to a place) the drop-off is the place the customer named.
 */
const ROUTE_SELECT = `
  o.id AS order_id, o.order_number,
  CASE WHEN dz.id IS NULL THEN NULL
       WHEN dz.zone_name IS NOT NULL THEN dz.service_area_id::text || ':' || lower(dz.zone_name)
       ELSE dz.id::text END AS zone_key,
  COALESCE(dz.zone_name, dz.name) AS zone_name,
  COALESCE(dz.zone_name_ar, dz.name_ar) AS zone_name_ar,
  pk.lat AS p_lat, pk.lng AS p_lng,
  CASE WHEN pk.deliver_to_place THEN pk.dest_lat ELSE (o.delivery_address_snapshot->>'latitude')::float8 END AS d_lat,
  CASE WHEN pk.deliver_to_place THEN pk.dest_lng ELSE (o.delivery_address_snapshot->>'longitude')::float8 END AS d_lng`;

const ROUTE_JOINS = `
  LEFT JOIN delivery_zones dz ON dz.id::text = o.delivery_address_snapshot->>'deliveryZoneId'
  LEFT JOIN LATERAL (
    SELECT
      (s.group_type = 'AD_HOC_SERVICE' AND s.ad_hoc_service_type_snapshot = 'DELIVER_TO_PLACE') AS deliver_to_place,
      s.ad_hoc_destination_latitude_snapshot AS dest_lat, s.ad_hoc_destination_longitude_snapshot AS dest_lng,
      CASE WHEN s.group_type = 'AD_HOC_SERVICE' AND (s.ad_hoc_service_type_snapshot = 'BUY_FROM_PLACE' OR o.external_kind IS NOT NULL) THEN s.ad_hoc_pickup_latitude_snapshot
           WHEN s.group_type = 'AD_HOC_SERVICE' THEN (o.delivery_address_snapshot->>'latitude')::float8
           ELSE b.latitude::float8 END AS lat,
      CASE WHEN s.group_type = 'AD_HOC_SERVICE' AND (s.ad_hoc_service_type_snapshot = 'BUY_FROM_PLACE' OR o.external_kind IS NOT NULL) THEN s.ad_hoc_pickup_longitude_snapshot
           WHEN s.group_type = 'AD_HOC_SERVICE' THEN (o.delivery_address_snapshot->>'longitude')::float8
           ELSE b.longitude::float8 END AS lng
      FROM order_vendor_segments s
      LEFT JOIN vendor_branches b
        ON b.id = COALESCE(
             CASE WHEN o.delivery_fee_breakdown_snapshot->'vendorSequence'->0->>'vendorBranchId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                  THEN (o.delivery_fee_breakdown_snapshot->'vendorSequence'->0->>'vendorBranchId')::uuid END,
             s.vendor_branch_id)
     WHERE s.order_id = o.id
     ORDER BY s.created_at, s.id
     LIMIT 1
  ) pk ON true`;

function point(lat: unknown, lng: unknown): { latitude: number; longitude: number } | null {
  if (lat == null || lng == null) return null;
  const a = Number(lat);
  const b = Number(lng);
  return Number.isFinite(a) && Number.isFinite(b) ? { latitude: a, longitude: b } : null;
}

function toRoute(r: any): OrderRoute {
  return {
    orderId: r.order_id,
    orderNumber: r.order_number,
    zoneKey: r.zone_key ?? null,
    zoneName: r.zone_name ?? null,
    zoneNameAr: r.zone_name_ar ?? null,
    pickup: point(r.p_lat, r.p_lng),
    dropoff: point(r.d_lat, r.d_lng),
  };
}

export async function loadOrderRoute(db: Db, orderId: string): Promise<OrderRoute | null> {
  const rows = await db.query(`SELECT ${ROUTE_SELECT} FROM orders o ${ROUTE_JOINS} WHERE o.id = $1::uuid`, [orderId]);
  return rows[0] ? toRoute(rows[0]) : null;
}

/** The orders each driver is carrying right now (active or pre-assigned), except `excludeOrderId`. One query for all drivers. */
export async function loadCarriedRoutes(db: Db, driverIds: string[], excludeOrderId: string): Promise<Map<string, OrderRoute[]>> {
  const out = new Map<string, OrderRoute[]>();
  if (driverIds.length === 0) return out;
  const rows: any[] = await db.query(
    `SELECT x.driver_id, ${ROUTE_SELECT}
       FROM deliveries x JOIN orders o ON o.id = x.order_id ${ROUTE_JOINS}
      WHERE x.driver_id = ANY($1::uuid[]) AND x.deleted_at IS NULL AND o.id <> $2::uuid AND ${ACTIVE_DELIVERY_CONDITION('x', 'o')}`,
    [driverIds, excludeOrderId],
  );
  for (const r of rows) {
    const list = out.get(r.driver_id) ?? [];
    list.push(toRoute(r));
    out.set(r.driver_id, list);
  }
  return out;
}

/** True when the new drop-off adds at most `limitMeters` to the carried order's straight-line route. */
export function isOnTheWay(carried: OrderRoute, newDropoff: { latitude: number; longitude: number } | null, limitMeters: number): boolean {
  if (!carried.pickup || !carried.dropoff || !newDropoff) return false;
  const d = (a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }) =>
    haversineDistanceMeters(a.latitude, a.longitude, b.latitude, b.longitude);
  const detour = d(carried.pickup, newDropoff) + d(newDropoff, carried.dropoff) - d(carried.pickup, carried.dropoff);
  return detour <= limitMeters;
}

/** The carried orders the new order may NOT be combined with (empty = allowed). */
export function zoneConflicts(newOrder: OrderRoute, carried: OrderRoute[], limitMeters: number): ZoneConflict[] {
  return carried
    .filter((c) => !(c.zoneKey != null && c.zoneKey === newOrder.zoneKey) && !isOnTheWay(c, newOrder.dropoff, limitMeters))
    .map((c) => ({ orderId: c.orderId, orderNumber: c.orderNumber, zoneName: c.zoneName, zoneNameAr: c.zoneNameAr }));
}
