import { BadRequestException, Injectable } from '@nestjs/common';
import { GeoPoint } from '../location/map-provider.interface';
import { BusinessConfigService } from '../business-config/business-config.service';
import { AdHocServiceType } from '../cart/ad-hoc-service-type.enum';
import { AddressMode } from '../addresses/address-mode';
import { DeliveryFeeCalculationService, FarStoreSurcharge, ServiceAreaHub } from '../delivery-fee/delivery-fee-calculation.service';

function isValidPoint(p: GeoPoint | null | undefined): p is GeoPoint {
  return (
    !!p &&
    typeof p.latitude === 'number' &&
    typeof p.longitude === 'number' &&
    Number.isFinite(p.latitude) &&
    Number.isFinite(p.longitude) &&
    Math.abs(p.latitude) <= 90 &&
    Math.abs(p.longitude) <= 180
  );
}

/** One end of a Hatly / Wasally route, as resolved server-side and frozen on the order. */
export interface RouteEndpoint {
  latitude: number;
  longitude: number;
  /** What the customer saw for this end (their chosen label, or the configured default's label). */
  label: string | null;
  /** CUSTOMER: chosen in the cart. DEFAULT: the service's configured default (Admin Dashboard). Never the customer's home address unless they chose it. */
  source: 'CUSTOMER' | 'DEFAULT' | 'ADDRESS';
  /**
   * PD-035 (owner 2026-12-12): where the fee is measured from, when that is not this point. Set only on the customer's address end when
   * its pin is not yet checked or kept: the fee uses the neighborhood centre, while `latitude` / `longitude` stay the pin the driver
   * goes to.
   */
  pricedFrom?: { latitude: number; longitude: number };
}

/** The point a route end is priced from (PD-035): `pricedFrom` when set, else the end itself. */
export function pricingPoint(end: RouteEndpoint): RouteEndpoint {
  if (!end.pricedFrom) return end;
  const { pricedFrom, ...rest } = end;
  return { ...rest, latitude: pricedFrom.latitude, longitude: pricedFrom.longitude };
}

/**
 * The frozen Hatly / Wasally delivery charge (stored as the order's delivery breakdown). Every input is recorded, so changing a zone
 * fee, the road-distance rate, the minimum fee, a default route location or the multiplier later never changes what a historical
 * order was charged or where its route went.
 *
 *   chargeMinor = round(baseFeeMinor × multiplierUsed)
 *
 * `pricingSource` says how the BASE fee was found: DELIVERY_ZONE (the MANUAL method — the selected zone's fixed fee, or a legacy
 * address) or DISTANCE (the GPS method — actual road distance of the ORIGIN → DESTINATION route priced with the Admin rate per 100 m
 * and minimum fee).
 */
export interface HatlyServiceCharge {
  chargeMinor: number;
  /** The ordinary delivery base fee, BEFORE the multiplier (PD-024: distance fee + far-store surcharge). */
  baseFeeMinor: number;
  /** PD-024: max(minimum, distance × rate) alone, before the far-store surcharge. */
  distanceFeeMinor?: number;
  /** PD-024: the hub → "From" surcharge beyond the free radius (null: none). Multiplied with the rest of the base fee. */
  farStoreSurcharge?: FarStoreSurcharge | null;
  /** HATLY_SERVICE_DELIVERY_FEE_MULTIPLIER as it was when the charge was frozen. */
  multiplierUsed: number;
  pricingSource: 'DELIVERY_ZONE' | 'DISTANCE';
  /** The customer's address method; null for a legacy address (saved before the two methods existed). */
  addressMode: AddressMode | null;
  /** HATLY (هاتلي من مكان) or WASALLY (وصّلي لمكان). */
  service: 'HATLY' | 'WASALLY';
  /** The resolved route, direction preserved: origin → destination. Present on every charge frozen from PD-012 on. */
  route: { origin: RouteEndpoint; destination: RouteEndpoint };
  // DELIVERY_ZONE only
  deliveryZoneId?: string;
  /** The zone's fee at that moment — the base fee the multiplier was applied to. */
  zoneDeliveryFeeMinorUsed?: number;
  // DISTANCE only
  rawDistanceMeters?: number;
  roundedDistanceMeters?: number;
  pricePer100mMinorUsed?: number;
  minimumDeliveryFeeMinorUsed?: number;
  /** PD-026: the long-distance rate and maximum fee used (absent: not set). */
  longDistance?: { fromMeters: number; pricePer100mMinor: number };
  maximumDeliveryFeeMinorUsed?: number;
  /** The two ends of the measured road route (GPS method). Same points as `route`, kept for readers of earlier frozen charges. */
  routeOrigin?: GeoPoint;
  routeDestination?: GeoPoint;
  /** ROAD (routing service) or STRAIGHT_LINE (× roadFactorUsed) — owner decision 2026-11-29. */
  distanceMethod?: 'ROAD' | 'STRAIGHT_LINE';
  roadFactorUsed?: number;
}

/**
 * Hatly ("هاتلي من مكان") and Wasally ("وصّلي لمكان") use the SAME two ordinary delivery base-pricing methods, then ONE multiplier:
 *
 *   1. base fee — by the customer's delivery-address method:
 *        MANUAL (or a legacy address): the selected active Delivery Zone's fixed fee;
 *        GPS: the actual road distance of the route ORIGIN → DESTINATION, priced with the Admin rate per 100 m and minimum fee (the
 *             shared `calculateRouteBaseFee`, same rounding as registered vendors). There is NO fallback to a zone fee when it is
 *             unavailable.
 *   2. final fee = base fee × HATLY_SERVICE_DELIVERY_FEE_MULTIPLIER (Business Config, approved default 1.5) — applied once, to the base
 *      fee, never to the per-100 m rate.
 *
 * The route endpoints (PD-012) are resolved by the checkout planner — the customer's choice, else the service's configured default —
 * and passed in; this service never reads a default itself and never substitutes one.
 */
@Injectable()
export class HatlyServicePricingService {
  constructor(
    private readonly businessConfigService: BusinessConfigService,
    private readonly deliveryFeeCalculationService: DeliveryFeeCalculationService,
  ) {}

  async calculateCharge(params: {
    serviceType: AdHocServiceType;
    origin?: RouteEndpoint | null;
    destination?: RouteEndpoint | null;
    /** The address's ACTIVE Delivery Zone, as resolved server-side (never a client-sent fee). Used by the MANUAL method. */
    deliveryZone: { id: string; deliveryFeeMinor: number } | null | undefined;
    /** How the customer's address was identified; absent for a legacy address. */
    addressMode?: AddressMode | null;
    /** PD-024: the service area's hub (null: no far-store surcharge). */
    hub?: ServiceAreaHub | null;
  }): Promise<HatlyServiceCharge> {
    const isBuy = params.serviceType === AdHocServiceType.BUY_FROM_PLACE;
    const { origin, destination } = params;
    if (!isValidPoint(origin)) {
      throw new BadRequestException({
        message: 'Choose where the request starts.',
        details: { code: isBuy ? 'BUY_FROM_PLACE_PICKUP_REQUIRED' : 'DELIVER_TO_PLACE_ORIGIN_REQUIRED' },
      });
    }
    if (!isValidPoint(destination)) {
      throw new BadRequestException({
        message: 'Choose a destination for this request.',
        details: { code: 'SERVICE_DESTINATION_REQUIRED' },
      });
    }
    const addressMode = params.addressMode ?? null;
    const service = isBuy ? 'HATLY' : 'WASALLY';
    const route = { origin, destination };

    // Owner decision 2026-11-29: Hatly / Wasally are ALWAYS priced on the route From → To (no longer by the address's zone fee): the real
    // road distance when a routing service is connected, otherwise the straight-line distance × 1.3.
    {
      const roadAvailable = this.deliveryFeeCalculationService.roadDistancePricingAvailable;
      // PD-035: measured between the pricing points (the neighborhood centre for an unchecked address pin); the route keeps the pins.
      const from = pricingPoint(origin), to = pricingPoint(destination);
      const route0 = roadAvailable
        ? await this.deliveryFeeCalculationService.calculateRouteBaseFee(from, to)
        : await this.deliveryFeeCalculationService.straightLineRouteBaseFee(from, to);
      const multiplierUsed = await this.businessConfigService.getHatlyServiceDeliveryFeeMultiplier();
      // PD-024 (owner 2026-12-05): the same formula as a store order — the hub → "From" surcharge is added before the multiplier.
      const farStoreSurcharge = params.hub ? await this.deliveryFeeCalculationService.farStoreSurcharge(params.hub, from) : null;
      const baseFeeMinor = route0.baseFeeMinor + (farStoreSurcharge?.surchargeMinor ?? 0);
      return {
        // Integer minor units: round half up to the nearest piastre (an integer times a ≤4-decimal factor).
        chargeMinor: Math.round(baseFeeMinor * multiplierUsed),
        baseFeeMinor,
        distanceFeeMinor: route0.baseFeeMinor,
        farStoreSurcharge,
        multiplierUsed,
        pricingSource: 'DISTANCE',
        addressMode,
        service,
        route,
        rawDistanceMeters: route0.rawDistanceMeters,
        roundedDistanceMeters: route0.roundedDistanceMeters,
        pricePer100mMinorUsed: route0.pricePer100mMinorUsed,
        minimumDeliveryFeeMinorUsed: route0.minimumDeliveryFeeMinorUsed,
        ...(route0.longDistance ? { longDistance: route0.longDistance } : {}),
        ...(route0.maximumDeliveryFeeMinorUsed != null ? { maximumDeliveryFeeMinorUsed: route0.maximumDeliveryFeeMinorUsed } : {}),
        routeOrigin: { latitude: origin.latitude, longitude: origin.longitude },
        routeDestination: { latitude: destination.latitude, longitude: destination.longitude },
        distanceMethod: roadAvailable ? 'ROAD' : 'STRAIGHT_LINE',
        ...(roadAvailable ? {} : { roadFactorUsed: (route0 as { roadFactorUsed?: number }).roadFactorUsed }),
      };
    }

  }
}
