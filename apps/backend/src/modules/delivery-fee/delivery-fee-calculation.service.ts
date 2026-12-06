import { haversineDistanceMeters } from '../service-areas/service-area-resolver.service';
import { BadRequestException, ConflictException, Inject, Injectable } from '@nestjs/common';
import { MAP_PROVIDER, MapProvider, GeoPoint, isMapsDisabled } from '../location/map-provider.interface';
import { BusinessConfigService } from '../business-config/business-config.service';
import { BusinessConfigKey } from '../business-config/business-config-key.enum';
import { roundPricingDistanceMeters } from './pricing-distance-rounding';

/** The base fee of one road-distance route, with every input that produced it (frozen on the order by the caller). */
export interface RouteBaseFee {
  rawDistanceMeters: number;
  roundedDistanceMeters: number;
  pricePer100mMinorUsed: number;
  minimumDeliveryFeeMinorUsed: number;
  baseFeeMinor: number;
  /** PD-026: the long-distance rate, when one is set (absent: the one rate applied to the whole distance). */
  longDistance?: LongDistanceRateUsed;
  /** PD-026: the maximum distance fee, when one is set (absent: no cap). */
  maximumDeliveryFeeMinorUsed?: number;
}

/** PD-026 (owner decision 2026-12-06): beyond `fromMeters` the distance is priced at a lower rate per 100 m. */
export interface LongDistanceRateUsed {
  fromMeters: number;
  pricePer100mMinor: number;
}

/** Blank "Full rate up to" = 3 km (owner decision 2026-12-06). */
export const LONG_DISTANCE_DEFAULT_FROM_METERS = 3000;

/**
 * PD-026 — the one definition of the distance fee (pure, so the admin map estimate and checkout can never differ):
 *   distance fee = first `fromMeters` × rate  +  the rest × long-distance rate (the same rate when none is set)
 *   base fee     = max(minimum, distance fee), then capped at the maximum fee when one is set.
 * `roundedDistanceMeters` and `fromMeters` are multiples of 100, so every term is exact integer arithmetic (piastres).
 */
export function distanceFeeFormula(params: {
  roundedDistanceMeters: number;
  pricePer100mMinor: number;
  minimumDeliveryFeeMinor: number;
  longDistance?: LongDistanceRateUsed | null;
  maximumDeliveryFeeMinor?: number | null;
}): number {
  const { roundedDistanceMeters: d, pricePer100mMinor, minimumDeliveryFeeMinor, longDistance, maximumDeliveryFeeMinor } = params;
  const fullMeters = longDistance ? Math.min(d, longDistance.fromMeters) : d;
  const longMeters = d - fullMeters;
  const distanceFee = (fullMeters / 100) * pricePer100mMinor + (longMeters / 100) * (longDistance?.pricePer100mMinor ?? pricePer100mMinor);
  const floored = Math.max(minimumDeliveryFeeMinor, distanceFee);
  return maximumDeliveryFeeMinor != null ? Math.min(floored, maximumDeliveryFeeMinor) : floored;
}

/**
 * PD-024 (owner decision 2026-12-05): a service area's hub — where drivers work from. Beyond `freeRadiusMeters` from it, the start of
 * the route (the farthest store, or a Hatly / Wasally "From") adds `perKmMinor` per km: the driver's ride to get there.
 */
export interface ServiceAreaHub {
  serviceAreaId: string;
  latitude: number;
  longitude: number;
  freeRadiusMeters: number;
  perKmMinor: number;
}

/** The far-store surcharge as it was frozen (every input kept, so a later hub change never changes a historical order). */
export interface FarStoreSurcharge {
  serviceAreaId: string;
  hubDistanceMeters: number;
  freeRadiusMetersUsed: number;
  /** Metres beyond the free radius, rounded like every pricing distance (to 100 m). */
  chargedMeters: number;
  perKmMinorUsed: number;
  surchargeMinor: number;
}

/** A service area row (or any object with its hub columns) → its hub, or null when it has none / charges nothing. */
export function hubOf(area: {
  id: string;
  hubLatitude?: number | null;
  hubLongitude?: number | null;
  hubFreeRadiusMeters?: number | null;
  farStoreSurchargePerKmMinor?: number | null;
} | null | undefined): ServiceAreaHub | null {
  if (!area || area.hubLatitude == null || area.hubLongitude == null) return null;
  const perKmMinor = Number(area.farStoreSurchargePerKmMinor ?? 0);
  if (!(perKmMinor > 0)) return null;
  return {
    serviceAreaId: area.id,
    latitude: Number(area.hubLatitude),
    longitude: Number(area.hubLongitude),
    freeRadiusMeters: Math.max(0, Number(area.hubFreeRadiusMeters ?? 0)),
    perKmMinor,
  };
}

export interface PricingRouteStop {
  vendorBranchId: string;
  /** Null for a DELIVERY_ZONE breakdown — no distance was measured (the address has no map pin). */
  distanceToCustomerMeters: number | null;
}

/**
 * Frozen at calculation time and stored verbatim on the Order (see
 * order.entity.ts's `deliveryFeeBreakdownSnapshot`) — so a later
 * BusinessConfig change never retroactively changes what a historical
 * order's fee was based on, the same "freeze the inputs, not just the
 * output" principle already used for driver/vendor commission rates
 * elsewhere in this project.
 */
export interface DeliveryFeeBreakdown {
  /**
   * PD-009. Where the BASE fee came from: `DISTANCE` (absent on breakdowns frozen before zones existed — they are all
   * distance-based) = max(minimum, distance fee); `DELIVERY_ZONE` = the selected zone's fee, frozen below.
   */
  pricingSource?: 'DISTANCE' | 'DELIVERY_ZONE';
  /** DELIVERY_ZONE only: the zone and the exact fee it had when this breakdown was frozen. */
  deliveryZoneId?: string;
  zoneDeliveryFeeMinorUsed?: number;
  vendorSequence: PricingRouteStop[]; // DISTANCE: farthest-from-customer first; DELIVERY_ZONE: by vendorBranchId
  legDistancesMeters: number[]; // vendor[0]->vendor[1], ..., last vendor->customer, in that order (empty for DELIVERY_ZONE)
  rawTotalDistanceMeters: number | null; // null for DELIVERY_ZONE
  roundedTotalDistanceMeters: number | null; // null for DELIVERY_ZONE
  pricePer100mMinorUsed: number | null; // null for DELIVERY_ZONE (not an input of its price)
  minimumDeliveryFeeMinorUsed: number | null; // null for DELIVERY_ZONE (not an input of its price)
  additionalVendorFeeMinorUsed: number;
  additionalVendorChargeMinor: number;
  deliveryFeeMinor: number;
  /**
   * Travel-time estimate from the map provider for the SAME route the fee is measured on (vendor legs + last mile), in
   * seconds. Absent on breakdowns frozen before ETA support; never a guess when the provider gave none.
   */
  legEtaSeconds?: number[];
  totalEtaSeconds?: number;
  /** PD-024: ROAD (routing service) or STRAIGHT_LINE (× roadFactorUsed). Absent on earlier breakdowns (all ROAD). */
  distanceMethod?: 'ROAD' | 'STRAIGHT_LINE';
  roadFactorUsed?: number;
  /** PD-024: the base fee by distance alone = max(minimum, distance × rate), before the far-store surcharge. */
  distanceFeeMinor?: number;
  /** PD-024: the far-store surcharge (null / absent: none). Part of the base fee, so a vendor cancellation never removes it (PD-003). */
  farStoreSurcharge?: FarStoreSurcharge | null;
  /** PD-024: the customer point was the address's pin (PIN) or its neighborhood's centre point (ZONE_CENTER). */
  customerPointSource?: 'PIN' | 'ZONE_CENTER';
  /** PD-026: the long-distance rate used (absent: none set — one rate for the whole distance). */
  longDistance?: LongDistanceRateUsed;
  /** PD-026: the maximum distance fee used (absent: no cap). */
  maximumDeliveryFeeMinorUsed?: number;
}

/**
 * Registered-vendor (CATALOG-only) delivery-fee pricing — the ONE
 * place this calculation happens. NEVER reads a driver, a Delivery
 * row, or anything dispatch-related — the confirmed business rule is
 * absolute, and this class's dependencies alone prove it structurally
 * (it only depends on MapProvider and BusinessConfigService; there is
 * no way for it to reach driver location even by mistake).
 *
 * AD_HOC_SERVICE orders never call this — see HatlyServicePricingConfig
 * (Phase 2, still a placeholder) for that entirely separate path.
 */
/**
 * The single definition of how a Registered-Vendor delivery fee is composed from its parts:
 * `baseFee + additionalVendorFee * (vendorCount - 1)`, where `baseFee = max(minimumFee, distanceBasedFee)`.
 * Used both when the fee is first calculated (`calculate`) and when it is re-derived after a vendor segment is
 * cancelled (`recalculateForRemainingVendors`), so the formula exists in exactly one place.
 */
export function composeDeliveryFee(params: {
  baseFeeMinor: number;
  additionalVendorFeeMinor: number;
  vendorCount: number;
}): { additionalVendorChargeMinor: number; deliveryFeeMinor: number } {
  const additionalVendorChargeMinor = params.additionalVendorFeeMinor * Math.max(0, params.vendorCount - 1);
  return { additionalVendorChargeMinor, deliveryFeeMinor: params.baseFeeMinor + additionalVendorChargeMinor };
}

/** Owner decision 2026-11-29: straight-line distance × 1.3 approximates the road distance until Google Routes is connected. */
export const STRAIGHT_LINE_ROAD_FACTOR = 1.3;

@Injectable()
export class DeliveryFeeCalculationService {
  constructor(
    @Inject(MAP_PROVIDER) private readonly mapProvider: MapProvider,
    private readonly businessConfigService: BusinessConfigService,
  ) {}

  /**
   * PD-009 G: `false` when Maps are deliberately disabled (`MAPS_PROVIDER=none`). PD-024: distances are then the straight line × 1.3
   * (owner decision 2026-11-29 / 2026-12-05) — `calculate()` still never calls the routing service in that case.
   */
  get roadDistancePricingAvailable(): boolean {
    return !isMapsDisabled(this.mapProvider);
  }

  /**
   * `vendorBranches` must be non-empty CATALOG branches only (the
   * caller's responsibility — this service has no way to know what a
   * "CATALOG group" is, by design, to keep it decoupled from Cart/Order
   * concepts). Fails closed (throws) rather than fabricating a number
   * if MapProvider can't produce a real distance, or if any of the
   * three required BusinessConfig values hasn't been set yet — no
   * driver-location fallback exists anywhere in this method.
   */
  // INVARIANT (docs/PRODUCT_DECISIONS.md PD-003): this runs at checkout and for the cart fee quote ONLY. A vendor-segment
  // cancellation must never call it (no distance/Maps recomputation) — the order's Delivery Fee stays fixed; only the
  // Additional Vendor Fee can drop.
  async calculate(
    vendorBranches: Array<{ id: string; latitude: number; longitude: number }>,
    customerLocation: GeoPoint,
    options: { hub?: ServiceAreaHub | null; customerPointSource?: 'PIN' | 'ZONE_CENTER' } = {},
  ): Promise<DeliveryFeeBreakdown> {
    if (vendorBranches.length === 0) {
      throw new BadRequestException({
        message: 'At least one vendor branch is required to calculate a delivery fee.',
        details: { code: 'NO_VENDOR_BRANCHES_FOR_PRICING' },
      });
    }

    // PD-024: the real road distance when a routing service is connected, otherwise the straight line × 1.3 (no travel time then).
    const road = this.roadDistancePricingAvailable;
    const distancesToCustomer = await Promise.all(
      vendorBranches.map(async (branch) => {
        const leg = await this.measure({ latitude: branch.latitude, longitude: branch.longitude }, customerLocation);
        return { branch, distanceToCustomerMeters: leg.distanceMeters, etaToCustomerSeconds: leg.etaSeconds };
      }),
    );

    // Farthest-from-customer first; ties broken by vendorBranchId
    // ascending — a deterministic technical default (an exact tie is
    // an extreme edge case), not a business decision.
    const sorted = [...distancesToCustomer].sort((a, b) => {
      if (b.distanceToCustomerMeters !== a.distanceToCustomerMeters) {
        return b.distanceToCustomerMeters - a.distanceToCustomerMeters;
      }
      return a.branch.id.localeCompare(b.branch.id);
    });

    const vendorSequence: PricingRouteStop[] = sorted.map((s) => ({
      vendorBranchId: s.branch.id,
      distanceToCustomerMeters: s.distanceToCustomerMeters,
    }));

    const legDistancesMeters: number[] = [];
    const legEtaSeconds: number[] = [];
    for (let i = 0; i < sorted.length - 1; i++) {
      const leg = await this.measure(
        { latitude: sorted[i].branch.latitude, longitude: sorted[i].branch.longitude },
        { latitude: sorted[i + 1].branch.latitude, longitude: sorted[i + 1].branch.longitude },
      );
      legDistancesMeters.push(leg.distanceMeters);
      legEtaSeconds.push(leg.etaSeconds);
    }
    // Final leg: nearest vendor -> customer (already computed above).
    legDistancesMeters.push(sorted[sorted.length - 1].distanceToCustomerMeters);
    legEtaSeconds.push(sorted[sorted.length - 1].etaToCustomerSeconds);
    // Only a real, positive provider estimate counts — a missing/zero ETA is "unknown", never "0 minutes".
    const etaKnown = road && legEtaSeconds.every((e) => Number.isFinite(e) && e > 0);

    const rawTotalDistanceMeters = legDistancesMeters.reduce((sum, d) => sum + d, 0);
    const roundedTotalDistanceMeters = roundPricingDistanceMeters(rawTotalDistanceMeters);

    const { pricePer100mMinor, minimumDeliveryFeeMinor, baseFeeMinor: distanceFeeMinor, frozen } = await this.distanceBaseFee(roundedTotalDistanceMeters);
    // PD-024: the driver's ride from the hub to the start of the route (the farthest store) beyond the free radius.
    const farStoreSurcharge = await this.farStoreSurcharge(options.hub ?? null, { latitude: sorted[0].branch.latitude, longitude: sorted[0].branch.longitude });
    const additionalVendorFeeMinor = await this.businessConfigService.getRequired<number>(
      BusinessConfigKey.REGISTERED_VENDOR_ADDITIONAL_VENDOR_FEE_MINOR,
    );
    const { additionalVendorChargeMinor, deliveryFeeMinor } = composeDeliveryFee({
      baseFeeMinor: distanceFeeMinor + (farStoreSurcharge?.surchargeMinor ?? 0),
      additionalVendorFeeMinor,
      vendorCount: vendorBranches.length,
    });

    return {
      pricingSource: 'DISTANCE',
      distanceMethod: road ? 'ROAD' : 'STRAIGHT_LINE',
      ...(road ? {} : { roadFactorUsed: STRAIGHT_LINE_ROAD_FACTOR }),
      distanceFeeMinor,
      farStoreSurcharge,
      ...(options.customerPointSource ? { customerPointSource: options.customerPointSource } : {}),
      vendorSequence,
      legDistancesMeters,
      rawTotalDistanceMeters,
      roundedTotalDistanceMeters,
      pricePer100mMinorUsed: pricePer100mMinor,
      minimumDeliveryFeeMinorUsed: minimumDeliveryFeeMinor,
      ...frozen,
      additionalVendorFeeMinorUsed: additionalVendorFeeMinor,
      additionalVendorChargeMinor,
      deliveryFeeMinor,
      ...(etaKnown ? { legEtaSeconds, totalEtaSeconds: legEtaSeconds.reduce((sum, e) => sum + e, 0) } : {}),
    };
  }

  /**
   * PD-009 — the base fee of an address WITHOUT a map pin is its Delivery Zone's fee (the caller has already established the zone
   * is active and is the address's pricing source). It goes through the SAME `composeDeliveryFee`, so the additional-vendor fee
   * applies exactly as for distance pricing, and partial cancellation (`recalculateForRemainingVendors`) works unchanged off the
   * frozen breakdown. No map call, no distance, no ETA is invented: those fields are null/empty. Fails closed if the
   * additional-vendor fee has never been configured, like `calculate()`.
   */
  async calculateForZone(
    vendorBranches: Array<{ id: string }>,
    zone: { id: string; deliveryFeeMinor: number },
  ): Promise<DeliveryFeeBreakdown> {
    if (vendorBranches.length === 0) {
      throw new BadRequestException({
        message: 'At least one vendor branch is required to calculate a delivery fee.',
        details: { code: 'NO_VENDOR_BRANCHES_FOR_PRICING' },
      });
    }
    if (!Number.isInteger(zone.deliveryFeeMinor) || zone.deliveryFeeMinor < 0) {
      throw new BadRequestException({
        message: 'Delivery fee could not be calculated right now. Please try again shortly.',
        details: { code: 'DELIVERY_FEE_UNAVAILABLE' },
      });
    }
    const additionalVendorFeeMinor = await this.businessConfigService.getRequired<number>(
      BusinessConfigKey.REGISTERED_VENDOR_ADDITIONAL_VENDOR_FEE_MINOR,
    );
    const { additionalVendorChargeMinor, deliveryFeeMinor } = composeDeliveryFee({
      baseFeeMinor: zone.deliveryFeeMinor,
      additionalVendorFeeMinor,
      vendorCount: vendorBranches.length,
    });
    return {
      pricingSource: 'DELIVERY_ZONE',
      deliveryZoneId: zone.id,
      zoneDeliveryFeeMinorUsed: zone.deliveryFeeMinor,
      // No customer point → no "farthest first" route; a deterministic order (dispatch falls back to the first segment anyway).
      vendorSequence: [...vendorBranches]
        .sort((a, b) => a.id.localeCompare(b.id))
        .map((b) => ({ vendorBranchId: b.id, distanceToCustomerMeters: null })),
      legDistancesMeters: [],
      rawTotalDistanceMeters: null,
      roundedTotalDistanceMeters: null,
      pricePer100mMinorUsed: null,
      minimumDeliveryFeeMinorUsed: null,
      additionalVendorFeeMinorUsed: additionalVendorFeeMinor,
      additionalVendorChargeMinor,
      deliveryFeeMinor,
    };
  }

  /**
   * The base delivery fee of ONE route (origin → destination) by actual road distance: the same rounding, rate per 100 m and
   * minimum fee as registered-vendor pricing — the shared definition, not a copy. Used by Hatly and Wasally for the GPS method (their
   * multiplier is applied afterwards, once, to the base fee returned here). Never falls back to a zone fee: when the road-distance
   * provider is disabled the caller gets `DISTANCE_PRICING_UNAVAILABLE`, and an unset rate or minimum fails closed like `calculate()`.
   */
  async calculateRouteBaseFee(from: GeoPoint, to: GeoPoint): Promise<RouteBaseFee> {
    if (!this.roadDistancePricingAvailable) {
      throw new BadRequestException({
        message: 'Delivery by GPS location is not available right now. Please use a manually entered address.',
        details: { code: 'DISTANCE_PRICING_UNAVAILABLE' },
      });
    }
    const leg = await this.wrapMapProviderErrors(() => this.mapProvider.distanceAndEta(from, to));
    const roundedDistanceMeters = roundPricingDistanceMeters(leg.distanceMeters);
    const { pricePer100mMinor, minimumDeliveryFeeMinor, baseFeeMinor, frozen } = await this.distanceBaseFee(roundedDistanceMeters);
    return {
      rawDistanceMeters: leg.distanceMeters,
      roundedDistanceMeters,
      pricePer100mMinorUsed: pricePer100mMinor,
      minimumDeliveryFeeMinorUsed: minimumDeliveryFeeMinor,
      baseFeeMinor,
      ...frozen,
    };
  }

  /**
   * Owner decision 2026-11-29: until a road-routing service (Google Routes) is connected, Hatly / Wasally are priced on the STRAIGHT-LINE
   * distance × 1.3 (an allowance for real roads), with the same rate per 100 m, minimum fee and rounding as road distance.
   */
  async straightLineRouteBaseFee(from: GeoPoint, to: GeoPoint): Promise<RouteBaseFee & { distanceMethod: 'STRAIGHT_LINE' ; roadFactorUsed: number }> {
    const rawDistanceMeters = Math.round(haversineDistanceMeters(from.latitude, from.longitude, to.latitude, to.longitude) * STRAIGHT_LINE_ROAD_FACTOR);
    const roundedDistanceMeters = roundPricingDistanceMeters(rawDistanceMeters);
    const { pricePer100mMinor, minimumDeliveryFeeMinor, baseFeeMinor, frozen } = await this.distanceBaseFee(roundedDistanceMeters);
    return {
      rawDistanceMeters,
      roundedDistanceMeters,
      pricePer100mMinorUsed: pricePer100mMinor,
      minimumDeliveryFeeMinorUsed: minimumDeliveryFeeMinor,
      baseFeeMinor,
      ...frozen,
      distanceMethod: 'STRAIGHT_LINE',
      roadFactorUsed: STRAIGHT_LINE_ROAD_FACTOR,
    };
  }

  /**
   * PD-024 far-store surcharge: `max(0, distance(hub → start) − free radius)`, rounded like every pricing distance, × the rate per km.
   * Null when the area has no hub (or a 0 rate) or the start is inside the free radius — never an invented charge.
   */
  async farStoreSurcharge(hub: ServiceAreaHub | null, start: GeoPoint): Promise<FarStoreSurcharge | null> {
    if (!hub || !(hub.perKmMinor > 0)) return null;
    const { distanceMeters } = await this.measure({ latitude: hub.latitude, longitude: hub.longitude }, start);
    const beyond = Math.max(0, distanceMeters - hub.freeRadiusMeters);
    const chargedMeters = beyond > 0 ? roundPricingDistanceMeters(beyond) : 0;
    // chargedMeters is a multiple of 100, so this is (chargedMeters / 100) × perKm / 10: rounded half up to a whole piastre.
    const surchargeMinor = Math.round((chargedMeters * hub.perKmMinor) / 1000);
    if (surchargeMinor <= 0) return null;
    return {
      serviceAreaId: hub.serviceAreaId,
      hubDistanceMeters: distanceMeters,
      freeRadiusMetersUsed: hub.freeRadiusMeters,
      chargedMeters,
      perKmMinorUsed: hub.perKmMinor,
      surchargeMinor,
    };
  }

  /** One leg: the routing service when connected (fails closed if it errors), else the straight line × 1.3 with no travel time. */
  private async measure(from: GeoPoint, to: GeoPoint): Promise<{ distanceMeters: number; etaSeconds: number }> {
    if (this.roadDistancePricingAvailable) {
      return this.wrapMapProviderErrors(() => this.mapProvider.distanceAndEta(from, to));
    }
    return {
      distanceMeters: Math.round(haversineDistanceMeters(from.latitude, from.longitude, to.latitude, to.longitude) * STRAIGHT_LINE_ROAD_FACTOR),
      etaSeconds: 0,
    };
  }

  /** The distance base fee with every input that produced it — see `distanceFeeFormula` (PD-026). */
  private async distanceBaseFee(roundedDistanceMeters: number) {
    const pricePer100mMinor = await this.businessConfigService.getRequired<number>(
      BusinessConfigKey.REGISTERED_VENDOR_PRICE_PER_100M_MINOR,
    );
    const minimumDeliveryFeeMinor = await this.businessConfigService.getRequired<number>(
      BusinessConfigKey.REGISTERED_VENDOR_MINIMUM_DELIVERY_FEE_MINOR,
    );
    const { longDistance, maximumDeliveryFeeMinor } = await this.longDistanceSettings();
    const baseFeeMinor = distanceFeeFormula({ roundedDistanceMeters, pricePer100mMinor, minimumDeliveryFeeMinor, longDistance, maximumDeliveryFeeMinor });
    return {
      pricePer100mMinor,
      minimumDeliveryFeeMinor,
      baseFeeMinor,
      // Frozen with the fee only when set, so earlier breakdowns and unset settings read exactly as before.
      frozen: {
        ...(longDistance ? { longDistance } : {}),
        ...(maximumDeliveryFeeMinor != null ? { maximumDeliveryFeeMinorUsed: maximumDeliveryFeeMinor } : {}),
      },
    };
  }

  /**
   * PD-026 settings. Long-distance rate unset = none (one rate for the whole distance, as before); "full rate up to" unset = 3 km;
   * maximum unset = no cap. A stored value of the wrong shape is ignored rather than guessed (writes are validated, so this is defensive).
   */
  async longDistanceSettings(): Promise<{ longDistance: LongDistanceRateUsed | null; maximumDeliveryFeeMinor: number | null }> {
    const rate = await this.businessConfigService.get<unknown>(BusinessConfigKey.REGISTERED_VENDOR_LONG_DISTANCE_PRICE_PER_100M_MINOR, null);
    const from = await this.businessConfigService.get<unknown>(BusinessConfigKey.REGISTERED_VENDOR_LONG_DISTANCE_FROM_METERS, null);
    const max = await this.businessConfigService.get<unknown>(BusinessConfigKey.REGISTERED_VENDOR_MAXIMUM_DELIVERY_FEE_MINOR, null);
    const fromMeters = isLongDistanceFromMeters(from) ? from : LONG_DISTANCE_DEFAULT_FROM_METERS;
    return {
      longDistance: isWholeMinor(rate) ? { fromMeters, pricePer100mMinor: rate } : null,
      maximumDeliveryFeeMinor: isWholeMinor(max) && max > 0 ? max : null,
    };
  }

  /**
   * Partial vendor cancellation (PD-002 / PD-003). Re-derives the delivery fee for the vendors that are STILL active,
   * from the `DeliveryFeeBreakdown` frozen on the order at creation — never from the map provider or live
   * BusinessConfig, so the base fee (`max(minimumFee, distanceBasedFee)`) stays exactly what the customer was
   * quoted, and only the additional-vendor part moves:
   *
   *   baseFee            = snapshot.deliveryFeeMinor - snapshot.additionalVendorChargeMinor
   *   deliveryFee(after) = baseFee + additionalVendorFeeMinorUsed * (remainingVendorCount - 1)
   *
   * i.e. removing one vendor removes exactly one additional-vendor fee. With no vendor left the fee is 0.
   * Fails closed (`DELIVERY_FEE_SNAPSHOT_UNAVAILABLE`) if the frozen breakdown is missing or malformed — an invented
   * number would silently over- or under-charge the customer.
   */
  recalculateForRemainingVendors(snapshot: unknown, remainingVendorCount: number): number {
    if (remainingVendorCount <= 0) return 0;

    const b = snapshot as Partial<DeliveryFeeBreakdown> | null | undefined;
    const usable =
      b != null &&
      Number.isFinite(b.deliveryFeeMinor) &&
      Number.isFinite(b.additionalVendorChargeMinor) &&
      Number.isFinite(b.additionalVendorFeeMinorUsed);
    if (!usable) {
      throw new ConflictException({
        message: 'The delivery fee of this order cannot be re-derived because its fee breakdown was not recorded.',
        details: { code: 'DELIVERY_FEE_SNAPSHOT_UNAVAILABLE' },
      });
    }

    return composeDeliveryFee({
      baseFeeMinor: Number(b.deliveryFeeMinor) - Number(b.additionalVendorChargeMinor),
      additionalVendorFeeMinor: Number(b.additionalVendorFeeMinorUsed),
      vendorCount: remainingVendorCount,
    }).deliveryFeeMinor;
  }

  private async wrapMapProviderErrors<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch {
      // Fail closed — never fabricate a distance/fee, and never fall
      // back to any driver-location-derived value (none exists here
      // to fall back to in the first place).
      throw new BadRequestException({
        message: 'Delivery fee could not be calculated right now. Please try again shortly.',
        details: { code: 'DELIVERY_FEE_UNAVAILABLE' },
      });
    }
  }
}

function isWholeMinor(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= 100_000_000;
}

/** A whole number of metres, a multiple of 100 (pricing distances are rounded to 100 m), from 100 m to 100 km. */
export function isLongDistanceFromMeters(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 100 && v <= 100_000 && v % 100 === 0;
}
