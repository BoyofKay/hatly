import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { DeliveryZone } from './entities/delivery-zone.entity';
import { ServiceArea } from '../service-areas/entities/service-area.entity';
import { DeliveryFeeCalculationService, STRAIGHT_LINE_ROAD_FACTOR } from '../delivery-fee/delivery-fee-calculation.service';
import { haversineDistanceMeters } from '../service-areas/service-area-resolver.service';
import { roundPricingDistanceMeters } from '../delivery-fee/pricing-distance-rounding';

export interface ZoneFeeEstimate {
  zoneId: string;
  /** Straight line hub → centre point × 1.3, rounded like every pricing distance (100 m). */
  roadMeters: number;
  /** The distance base fee for a store AT the hub (so no far-store surcharge), with today's settings. Null: pricing not set up. */
  feeMinor: number | null;
}

/** Where the cheaper long-distance rate starts around a hub (PD-026), for the zones map. */
export interface LongDistanceCircle {
  /** "Full rate up to", in road metres (unset = 3 km). */
  fromRoadMeters: number;
  /** The same point as a straight-line radius on the map: road metres ÷ 1.3 (the road allowance used while no routing service runs). */
  straightRadiusMeters: number;
  /** The cheaper price per 100 m after that point. */
  pricePer100mMinor: number;
}

/**
 * Owner request 2026-12-06 (zones map): for each village / neighborhood with a centre point, the estimated distance and delivery fee
 * from its service area's hub, as if the store were at the hub. Read only. It uses the SAME formula as checkout
 * (`straightLineRouteBaseFee` → `distanceFeeFormula`), so the map and checkout can never disagree; the real order also adds the
 * far-store surcharge of the actual store and the extra-store fee.
 */
@Injectable()
export class ZoneFeeEstimatesService {
  constructor(
    @InjectRepository(DeliveryZone) private readonly zonesRepository: Repository<DeliveryZone>,
    @InjectRepository(ServiceArea) private readonly serviceAreasRepository: Repository<ServiceArea>,
    private readonly fees: DeliveryFeeCalculationService,
  ) {}

  async fromHubs(): Promise<ZoneFeeEstimate[]> {
    const areas = await this.serviceAreasRepository.find();
    const hubs = new Map(areas.filter((a) => a.hubLatitude != null && a.hubLongitude != null).map((a) => [a.id, { latitude: Number(a.hubLatitude), longitude: Number(a.hubLongitude) }]));
    const zones = await this.zonesRepository.find();
    const out: ZoneFeeEstimate[] = [];
    let pricingReady = true;
    for (const z of zones) {
      const hub = z.serviceAreaId ? hubs.get(z.serviceAreaId) : undefined;
      if (!hub || z.representativeLatitude == null || z.representativeLongitude == null) continue;
      const to = { latitude: Number(z.representativeLatitude), longitude: Number(z.representativeLongitude) };
      let estimate: ZoneFeeEstimate = { zoneId: z.id, roadMeters: distanceOnly(hub, to), feeMinor: null };
      if (pricingReady) {
        try {
          const r = await this.fees.straightLineRouteBaseFee(hub, to);
          estimate = { zoneId: z.id, roadMeters: r.roundedDistanceMeters, feeMinor: r.baseFeeMinor };
        } catch (err) {
          // Only "the rate or the minimum is not set" means no fee: show the distance only, never an invented fee. Anything else fails.
          if (!(err instanceof NotFoundException)) throw err;
          pricingReady = false;
        }
      }
      out.push(estimate);
    }
    return out;
  }

  /** Owner 2026-12-06: the long-distance circle for the map; null while the long-distance rate is not set (one rate everywhere). */
  async longDistanceCircle(): Promise<LongDistanceCircle | null> {
    const { longDistance } = await this.fees.longDistanceSettings();
    if (!longDistance) return null;
    return {
      fromRoadMeters: longDistance.fromMeters,
      straightRadiusMeters: Math.round(longDistance.fromMeters / STRAIGHT_LINE_ROAD_FACTOR),
      pricePer100mMinor: longDistance.pricePer100mMinor,
    };
  }
}

function distanceOnly(from: { latitude: number; longitude: number }, to: { latitude: number; longitude: number }): number {
  return roundPricingDistanceMeters(Math.round(haversineDistanceMeters(from.latitude, from.longitude, to.latitude, to.longitude) * STRAIGHT_LINE_ROAD_FACTOR));
}
