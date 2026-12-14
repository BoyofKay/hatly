import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, IsNull, Repository } from 'typeorm';
import { Driver } from './entities/driver.entity';
import { Order } from '../orders/entities/order.entity';
import { VendorBranch } from '../vendors/entities/vendor-branch.entity';
import { CartGroupType } from '../cart/cart-group-type.enum';
import { AdHocServiceType } from '../cart/ad-hoc-service-type.enum';
import { MAP_PROVIDER, MapProvider, GeoPoint, isMapsDisabled } from '../location/map-provider.interface';
import { BusinessConfigService } from '../business-config/business-config.service';
import { ServiceAreaResolverService, haversineDistanceMeters } from '../service-areas/service-area-resolver.service';
import { loadCarriedRoutes, loadOrderRoute, zoneConflicts, ZoneConflict } from './dispatch-zone-rule';

/** The latitude / longitude box around a circle (a pre-filter only; the exact area test follows). */
function boxAround(lat: number, lng: number, radiusMeters: number) {
  const dLat = radiusMeters / 111_320;
  const dLng = radiusMeters / (111_320 * Math.max(0.01, Math.cos((lat * Math.PI) / 180)));
  return { south: lat - dLat, north: lat + dLat, west: lng - dLng, east: lng + dLng };
}

/**
 * CONFIRMED BUSINESS DECISIONS implemented here:
 *   - Rank by distance to the FIRST pickup point, nearest driver first.
 *   - For a multi-vendor order, "first pickup point" reuses the
 *     ALREADY-APPROVED existing vendor ordering — the same
 *     farthest-from-customer-first sequence already computed and
 *     frozen at order creation for pricing
 *     (`Order.deliveryFeeBreakdownSnapshot.vendorSequence`). Its first
 *     entry (farthest from the customer) is the natural first pickup
 *     stop of that route. This reuses existing, already-approved
 *     logic rather than inventing a new operational route ordering —
 *     an explicit interpretation choice, not a new business rule.
 *   - Bicycle drivers excluded entirely if
 *     MAX_BICYCLE_PICKUP_DISTANCE_METERS is unset (fail closed — see
 *     BusinessConfigService.getMaxBicyclePickupDistanceMeters()'s own
 *     doc comment), or if their distance to the first pickup point
 *     exceeds the configured limit once it IS set.
 *   - Driver location (`lastLatitude`/`lastLongitude`) is used ONLY
 *     here, for ranking — never passed anywhere near
 *     DeliveryFeeCalculationService or any pricing path.
 *   - Eligibility: isOnline, isAvailable, verificationStatus ===
 *     APPROVED — all already-established Driver fields, nothing new.
 */
/**
 * A driver whose app has not called the API for this long is not offered orders automatically, even if their switch says online: the
 * app polls about every 25 s while open, and with no push notifications a closed app never sees the order (bug 2026-11-22: a driver
 * who closed the app days earlier kept receiving orders). Operations can still assign them by hand.
 */
export const DISPATCH_APP_FRESH_MS = 3 * 60_000;

@Injectable()
export class DriverRankingService {
  private readonly logger = new Logger(DriverRankingService.name);

  constructor(
    @InjectRepository(Driver) private readonly driversRepository: Repository<Driver>,
    @InjectRepository(VendorBranch) private readonly vendorBranchesRepository: Repository<VendorBranch>,
    @Inject(MAP_PROVIDER) private readonly mapProvider: MapProvider,
    private readonly businessConfigService: BusinessConfigService,
    private readonly serviceAreaResolverService: ServiceAreaResolverService,
  ) {}

  /**
   * Returns driver IDs ranked nearest-first, ready to hand directly to
   * DeliveryAssignmentService.assignDriver() as `candidateDriverIds`.
   * Never throws for "no eligible driver" — returns an empty array,
   * letting the caller (AutomaticDispatchService) decide what to do
   * (per the confirmed no-driver-available behavior).
   *
   * PHASE I-B addition (Multi-City / Service Area, CLOSED — do not
   * reopen): ServiceArea eligibility is resolved from the SAME
   * `firstPickupPoint` already used for distance ranking — not a
   * stored `VendorBranch.serviceAreaId` and not a new driver field
   * (`driverServiceAreaId`/`driverCity` are deliberately never added,
   * per the locked decision). For a multi-vendor order, this reuses
   * the EXISTING, already-approved "only the first pickup point
   * matters for driver ranking" simplification — the same one
   * `resolveFirstPickupPoint` already applies to distance ranking.
   * This is not a new contradiction: a multi-vendor order whose
   * segments span different ServiceAreas is handled exactly as
   * consistently (or inconsistently) as the pre-existing distance
   * ranking already handled it — segment 2+'s location was already
   * irrelevant to driver selection before this chunk.
   *
   * If `firstPickupPoint` itself does not resolve to any active
   * ServiceArea, this returns an empty candidate list — the same
   * fail-closed choice already made for Discovery, not a silent
   * unfiltered fallback. See this method's own final report for the
   * operational implication.
   */
  /** Whether automatic assignment has a starting point for this order (store, pickup pin, customer pin or neighbourhood centre). */
  async hasStartPoint(order: Order): Promise<boolean> {
    return (await this.resolveFirstPickupPoint(order)) != null;
  }

  async rankCandidates(order: Order, opts: { zoneRule?: boolean } = {}): Promise<string[]> {
    const firstPickupPoint = await this.resolveFirstPickupPoint(order);
    if (!firstPickupPoint) {
      return [];
    }

    const pickupServiceArea = await this.serviceAreaResolverService.resolveForPoint(
      firstPickupPoint.latitude,
      firstPickupPoint.longitude,
    );
    if (!pickupServiceArea) {
      return [];
    }

    const freshSince = Date.now() - DISPATCH_APP_FRESH_MS;
    // Owner decision 2026-11-28 (scale): only drivers that can qualify are read — the database keeps drivers inside the box around the
    // pickup's service area (a driver must be inside that area anyway) plus drivers with no known location (R14: still eligible, in turn);
    // the vehicle type comes with them. Same ranking rules as before; far fewer rows and queries with thousands of drivers online.
    const base = { isOnline: true, isAvailable: true, verificationStatus: 'APPROVED' } as const;
    const box = boxAround(Number(pickupServiceArea.centerLatitude), Number(pickupServiceArea.centerLongitude), Number(pickupServiceArea.radiusMeters));
    const eligibleDrivers = (
      await this.driversRepository.find({
        where: [
          { ...base, lastLatitude: IsNull() },
          { ...base, lastLatitude: Between(box.south, box.north), lastLongitude: Between(box.west, box.east) },
        ],
        relations: { vehicleType: true },
      })
    )
      .filter((d) => d.lastSeenAt != null && new Date(d.lastSeenAt).getTime() >= freshSince)
      // "Stop new orders" (2026-11-22): a driver finishing up before ending the shift receives nothing new.
      .filter((d) => d.acceptingNewOrders !== false);

    const maxBicycleDistanceMeters = await this.businessConfigService.getMaxBicyclePickupDistanceMeters();

    const withDistance: Array<{ driverId: string; distanceMeters: number }> = [];
    // R14 (decision register 2026-11-06): GPS proximity when available; otherwise round-robin among the available drivers. GPS is never
    // mandatory for eligibility — a driver with no known location (or whose distance cannot be computed) is still a candidate, AFTER every
    // driver ranked by proximity, in turn (least recently assigned first). Bicycles stay excluded without a location: their road-distance
    // limit cannot be checked.
    const activeAreas = typeof this.serviceAreaResolverService.listActive === 'function' ? await this.serviceAreaResolverService.listActive() : null;
    const withoutGps: string[] = [];
    const straightLine = isMapsDisabled(this.mapProvider);
    let bicyclesExcluded = 0;
    for (const driver of eligibleDrivers) {
      if (driver.lastLatitude == null || driver.lastLongitude == null) {
        if (!(await this.isBicycleDriver(driver))) withoutGps.push(driver.id);
        continue;
      }

      // ServiceArea boundary — additive, does not replace or alter the
      // distance check that follows.
      const driverServiceArea = activeAreas
        ? ServiceAreaResolverService.pick(activeAreas, driver.lastLatitude, driver.lastLongitude)
        : await this.serviceAreaResolverService.resolveForPoint(driver.lastLatitude, driver.lastLongitude);
      if (!driverServiceArea || driverServiceArea.id !== pickupServiceArea.id) {
        continue;
      }

      const isBicycle = await this.isBicycleDriver(driver);
      if (isBicycle && maxBicycleDistanceMeters === null) {
        continue; // fail closed — no configured limit yet, bicycles excluded entirely
      }

      let distanceMeters: number;
      if (straightLine) {
        // PD-009 G (Maps disabled): rank by straight-line distance — an ordering heuristic only, never a price or an estimate shown
        // to anyone. The bicycle limit is a ROAD-distance rule that cannot be verified without Maps, so bicycles are not auto-ranked
        // (fail closed, like an unset limit); an admin with OVERRIDE_DISPATCH can still assign one deliberately.
        if (isBicycle) {
          bicyclesExcluded++;
          continue;
        }
        distanceMeters = haversineDistanceMeters(driver.lastLatitude, driver.lastLongitude, firstPickupPoint.latitude, firstPickupPoint.longitude);
      } else {
        try {
          const result = await this.mapProvider.distanceAndEta(
            { latitude: driver.lastLatitude, longitude: driver.lastLongitude },
            firstPickupPoint,
          );
          distanceMeters = result.distanceMeters;
        } catch {
          // can't compute a distance — never fabricate one; R14: such a driver is still eligible, in turn, after the ranked ones
          if (!isBicycle) withoutGps.push(driver.id);
          continue;
        }
      }

      if (isBicycle && maxBicycleDistanceMeters !== null && distanceMeters > maxBicycleDistanceMeters) {
        continue;
      }

      withDistance.push({ driverId: driver.id, distanceMeters });
    }

    // Owner decision 2026-11-22: among the drivers close enough (preferred radius), the one with the FEWEST active orders goes first
    // (then the nearest) — spreads the work and the earnings instead of piling orders onto one busy driver. Drivers farther away follow,
    // nearest first, so an order is never left waiting just because nobody is inside the radius.
    const radius = await this.businessConfigService.getDispatchPreferredRadiusMeters();
    const load = await this.activeLoad(withDistance.map((d) => d.driverId));
    withDistance.sort((a, b) => {
      const aNear = a.distanceMeters <= radius ? 0 : 1;
      const bNear = b.distanceMeters <= radius ? 0 : 1;
      if (aNear !== bNear) return aNear - bNear;
      if (aNear === 0) {
        const byLoad = (load.get(a.driverId) ?? 0) - (load.get(b.driverId) ?? 0);
        if (byLoad !== 0) return byLoad;
      }
      return a.distanceMeters - b.distanceMeters;
    });
    const inTurn = await this.roundRobinOrder(withoutGps);
    if (straightLine) {
      this.logger.log(
        `dispatch ranking basis=STRAIGHT_LINE (Maps disabled): order ${order.id} — ${withDistance.length} candidate(s), ${bicyclesExcluded} bicycle driver(s) not auto-ranked, ${inTurn.length} without GPS in turn`,
      );
    }
    const ranked = [...withDistance.map((d) => d.driverId), ...inTurn];
    // PD-021 D: one delivery zone per driver (when switched on) — drivers whose carried orders the new one cannot join are left out.
    if (opts.zoneRule === false || ranked.length === 0) return ranked;
    const blocked = await this.zoneRuleConflicts(order.id, ranked);
    if (blocked.size > 0) this.logger.log(`dispatch zone rule: order ${order.id} — ${blocked.size} driver(s) left out (orders in another zone)`);
    return ranked.filter((id) => !blocked.has(id));
  }

  /**
   * PD-021 D: for each driver, the orders they carry that `orderId` may not be combined with (one delivery zone per driver, unless the new
   * drop-off is on the way). Empty when the setting is off. Two queries for any number of drivers.
   */
  async zoneRuleConflicts(orderId: string, driverIds: string[]): Promise<Map<string, ZoneConflict[]>> {
    const out = new Map<string, ZoneConflict[]>();
    if (driverIds.length === 0 || !(await this.businessConfigService.isOneZonePerDriverEnabled())) return out;
    const db = this.driversRepository.manager;
    const newRoute = await loadOrderRoute(db, orderId);
    if (!newRoute) return out;
    const limit = await this.businessConfigService.getDispatchOnTheWayMeters();
    const carried = await loadCarriedRoutes(db, driverIds, orderId);
    for (const [driverId, routes] of carried) {
      const conflicts = zoneConflicts(newRoute, routes, limit);
      if (conflicts.length > 0) out.set(driverId, conflicts);
    }
    return out;
  }

  /** Active orders (assigned / picked up / on the way) per driver. */
  private async activeLoad(driverIds: string[]): Promise<Map<string, number>> {
    if (driverIds.length === 0) return new Map();
    const query = (this.driversRepository as unknown as { query?: (sql: string, p: unknown[]) => Promise<any[]> }).query;
    const rows: Array<{ driver_id: string; n: string }> =
      (await query?.call(
        this.driversRepository,
        `SELECT x.driver_id, count(*) AS n FROM deliveries x JOIN orders o ON o.id = x.order_id
          WHERE x.driver_id = ANY($1) AND x.deleted_at IS NULL AND (o.status::text IN ('ASSIGNED_TO_DRIVER','PICKED_UP','ON_THE_WAY') OR (x.early_assigned_at IS NOT NULL AND o.status::text IN ('PENDING','CONFIRMED','PREPARING','READY_FOR_PICKUP')))
          GROUP BY x.driver_id`,
        [driverIds],
      )) ?? [];
    return new Map(rows.map((r) => [r.driver_id, Number(r.n)]));
  }

  /** R14 round-robin: the driver assigned longest ago (or never) first; ties by id so the order is stable. */
  private async roundRobinOrder(driverIds: string[]): Promise<string[]> {
    if (driverIds.length <= 1) return driverIds;
    const rows: Array<{ driver_id: string; last: Date | null }> =
      (await (this.driversRepository as unknown as { query?: (sql: string, p: unknown[]) => Promise<any[]> }).query?.(
        `SELECT driver_id, max(assigned_at) AS last FROM deliveries WHERE driver_id = ANY($1) GROUP BY driver_id`,
        [driverIds],
      )) ?? [];
    const last = new Map(rows.map((r) => [r.driver_id, r.last ? new Date(r.last).getTime() : 0]));
    return [...driverIds].sort((a, b) => (last.get(a) ?? 0) - (last.get(b) ?? 0) || a.localeCompare(b));
  }

  /** PD-044: the neighbourhood's centre point, else its service area's centre; null when neither is known. */
  async zoneCentre(zoneId: string | null): Promise<GeoPoint | null> {
    if (!zoneId) return null;
    const query = (this.driversRepository as unknown as { query?: (sql: string, p: unknown[]) => Promise<any[]> }).query;
    const rows: Array<{ lat: number | null; lng: number | null }> =
      (await query?.call(
        this.driversRepository,
        `SELECT CASE WHEN z.representative_latitude IS NOT NULL AND z.representative_longitude IS NOT NULL THEN z.representative_latitude ELSE a.center_latitude END AS lat,
                CASE WHEN z.representative_latitude IS NOT NULL AND z.representative_longitude IS NOT NULL THEN z.representative_longitude ELSE a.center_longitude END AS lng
           FROM delivery_zones z LEFT JOIN service_areas a ON a.id = z.service_area_id WHERE z.id = $1`,
        [zoneId],
      )) ?? [];
    const r = rows[0];
    if (!r || r.lat == null || r.lng == null) return null;
    return { latitude: Number(r.lat), longitude: Number(r.lng) };
  }

  private async isBicycleDriver(driver: Driver): Promise<boolean> {
    if (!driver.vehicleTypeId) return false;
    if (driver.vehicleType) return driver.vehicleType.isBicycle;
    // vehicleType relation wasn't eagerly loaded — fall back to a direct check.
    const loaded = await this.driversRepository.findOne({
      where: { id: driver.id },
      relations: { vehicleType: true },
    });
    return loaded?.vehicleType?.isBicycle ?? false;
  }

  /**
   * Resolves "the first pickup point" per order shape:
   *   - Multi/single-vendor CATALOG + DELIVERY: first entry of the
   *     already-frozen pricing vendor sequence (farthest-first).
   *   - CATALOG + PICKUP: the single branch's own coordinates (no
   *     sequence exists for a pickup order — nothing to reuse).
   *   - AD_HOC_SERVICE BUY_FROM_PLACE: the resolved pickup coordinate
   *     already snapshotted on the segment at order creation.
   *   - AD_HOC_SERVICE DELIVER_TO_PLACE: the customer's own delivery
   *     address — confirmed as this type's starting point since Phase
   *     3's Hatly Service location design.
   */
  private async resolveFirstPickupPoint(order: Order): Promise<GeoPoint | null> {
    const firstSegment = order.segments?.[0];
    if (!firstSegment) return null;

    if (firstSegment.groupType === CartGroupType.AD_HOC_SERVICE) {
      if (firstSegment.adHocServiceTypeSnapshot === AdHocServiceType.BUY_FROM_PLACE) {
        if (
          firstSegment.adHocPickupLatitudeSnapshot == null ||
          firstSegment.adHocPickupLongitudeSnapshot == null
        ) {
          return null;
        }
        return {
          latitude: firstSegment.adHocPickupLatitudeSnapshot,
          longitude: firstSegment.adHocPickupLongitudeSnapshot,
        };
      }
      // PD-039: an External / Direct order created by Operations starts where Operations said (the pin, the store or the default point),
      // stored on the segment — never the drop-off address (which may have no point at all).
      if (order.externalKind) {
        if (firstSegment.adHocPickupLatitudeSnapshot == null || firstSegment.adHocPickupLongitudeSnapshot == null) return null;
        return { latitude: firstSegment.adHocPickupLatitudeSnapshot, longitude: firstSegment.adHocPickupLongitudeSnapshot };
      }
      // DELIVER_TO_PLACE — starting point is the customer's own address.
      const snapshot = order.deliveryAddressSnapshot;
      if (!snapshot) return null;
      if (snapshot.latitude != null && snapshot.longitude != null) return { latitude: snapshot.latitude, longitude: snapshot.longitude };
      // PD-044 (owner 2026-12-14, amends PD-009 for driver choice only): an address located only by its neighbourhood starts from that
      // neighbourhood's centre point (else its service area's centre). Used ONLY to pick the driver — never for a price or shown to anyone.
      return this.zoneCentre(snapshot.deliveryZone?.id ?? null);
    }

    // CATALOG
    const breakdown = order.deliveryFeeBreakdownSnapshot as
      | { vendorSequence?: Array<{ vendorBranchId: string }> }
      | null
      | undefined;
    const firstVendorBranchId = breakdown?.vendorSequence?.[0]?.vendorBranchId ?? firstSegment.vendorBranchId;
    if (!firstVendorBranchId) return null;

    const branch = await this.vendorBranchesRepository.findOne({ where: { id: firstVendorBranchId } });
    if (!branch) return null;
    return { latitude: branch.latitude, longitude: branch.longitude };
  }

  /**
   * CONFIRMED (Phase D, decision 9): "manual override may bypass
   * normal automatic ranking/eligibility only for an Admin with the
   * appropriate OVERRIDE_DISPATCH permission." An admin without that
   * permission who names a specific driver still needs that driver to
   * pass the same ranking/eligibility filters rankCandidates() already
   * applies (bicycle-distance limit, online/available/verified, etc.)
   * — reuses that exact method rather than duplicating any filter
   * logic, just checks membership in its result.
   */
  async isDriverEligibleForOrder(order: Order, driverId: string): Promise<boolean> {
    // The zone rule is checked separately for a named driver: Operations may override it with a warning (PD-021 D).
    const ranked = await this.rankCandidates(order, { zoneRule: false });
    return ranked.includes(driverId);
  }
}
