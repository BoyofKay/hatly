import { ConflictException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { DeliveryAreaType, DeliveryZone, DeliveryZoneSummary, isZoneServiceable, toDeliveryZoneSummary } from '../delivery-zones/entities/delivery-zone.entity';
import { AddressCheckThresholds, BusinessConfigService } from '../business-config/business-config.service';
import { AddressMode } from './address-mode';
import { checkOrderAddress, OrderAddressCheck } from './order-address-check';

export type PinCheckStatus = 'OK' | 'MISMATCH' | 'NOT_CHECKED';

export interface PinCheckZone {
  id: string;
  areaType: DeliveryAreaType;
  latitude: number;
  longitude: number;
}

export interface PinEvaluation {
  status: PinCheckStatus;
  /** Metres from the pin to its own neighborhood's centre; null when that neighborhood has no centre. */
  ownDistanceMeters: number | null;
  /** The nearest OTHER neighborhood whose centre is nearer than the pin's own one — the suggestion; null when none is nearer. */
  suggestedZoneId: string | null;
  suggestedDistanceMeters: number | null;
}

export function distanceMeters(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const r = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(r(bLat - aLat) / 2) ** 2 + Math.cos(r(aLat)) * Math.cos(r(bLat)) * Math.sin(r(bLng - aLng) / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

/**
 * Owner decision 2026-12-12 (PD-035): is the pin far from its own neighborhood / village AND clearly nearer another one?
 *  - TOWN zones:    own centre > townFar  AND another centre at least townMargin nearer.
 *  - VILLAGE zones: own centre > villageFar AND another centre at least villageMargin nearer; OR own centre > villageAlways.
 * A neighborhood without a centre cannot be checked (NOT_CHECKED). Pure: no I/O.
 */
export function evaluatePin(
  pin: { latitude: number; longitude: number },
  ownZoneId: string,
  zones: PinCheckZone[],
  t: AddressCheckThresholds,
): PinEvaluation {
  const own = zones.find((z) => z.id === ownZoneId);
  let nearest: { id: string; d: number } | null = null;
  for (const z of zones) {
    if (z.id === ownZoneId) continue;
    const d = distanceMeters(pin.latitude, pin.longitude, z.latitude, z.longitude);
    if (!nearest || d < nearest.d) nearest = { id: z.id, d };
  }
  if (!own) return { status: 'NOT_CHECKED', ownDistanceMeters: null, suggestedZoneId: null, suggestedDistanceMeters: null };
  const ownD = distanceMeters(pin.latitude, pin.longitude, own.latitude, own.longitude);
  const nearer = nearest && nearest.d < ownD ? nearest : null;
  const margin = nearer ? ownD - nearer.d : 0;
  const mismatch = own.areaType === 'TOWN'
    ? ownD > t.townFarMeters && !!nearer && margin >= t.townMarginMeters
    : ownD > t.villageAlwaysMeters || (ownD > t.villageFarMeters && !!nearer && margin >= t.villageMarginMeters);
  return {
    status: mismatch ? 'MISMATCH' : 'OK',
    ownDistanceMeters: Math.round(ownD),
    suggestedZoneId: nearer?.id ?? null,
    suggestedDistanceMeters: nearer ? Math.round(nearer.d) : null,
  };
}

/** True when this address's map pin prices its orders (PD-035): GPS / legacy pins always; a MANUAL pin once confirmed. */
export function pinPricesOrders(address: {
  mode?: AddressMode | null;
  latitude?: number | null;
  longitude?: number | null;
  pinConfirmed?: boolean | null;
}): boolean {
  if (address.latitude == null || address.longitude == null) return false;
  return address.mode !== AddressMode.MANUAL || address.pinConfirmed === true;
}

export type PinDecision = 'CHECK' | 'KEEP';

export interface PinCheckView {
  status: PinCheckStatus;
  ownDistanceMeters: number | null;
  suggestedZone: (DeliveryZoneSummary & { distanceMeters: number }) | null;
}

@Injectable()
export class AddressPinCheckService {
  constructor(
    @InjectRepository(DeliveryZone) private readonly zonesRepository: Repository<DeliveryZone>,
    private readonly businessConfig: BusinessConfigService,
  ) {}

  /** The neighborhoods / villages a customer may choose today that have a centre point. */
  async candidateZones(): Promise<DeliveryZone[]> {
    const zones = await this.zonesRepository.find({
      where: { isActive: true, isSelectable: true, parentIsActive: true },
      relations: { serviceArea: true },
    });
    return zones.filter((z) => isZoneServiceable(z) && z.representativeLatitude != null && z.representativeLongitude != null);
  }

  private static points(zones: DeliveryZone[]): PinCheckZone[] {
    return zones.map((z) => ({
      id: z.id,
      areaType: z.areaType === 'TOWN' ? 'TOWN' : 'VILLAGE',
      latitude: Number(z.representativeLatitude),
      longitude: Number(z.representativeLongitude),
    }));
  }

  /**
   * POST /addresses/pin-check: the nearest neighborhood to the pin (the app suggests it in the field), and — when the customer already
   * chose one — whether the pin agrees with it.
   */
  async check(latitude: number, longitude: number, deliveryZoneId?: string | null): Promise<{ nearestZone: (DeliveryZoneSummary & { distanceMeters: number }) | null; check: PinCheckView | null }> {
    const zones = await this.candidateZones();
    const points = AddressPinCheckService.points(zones);
    let nearest: { zone: DeliveryZone; d: number } | null = null;
    for (const z of zones) {
      const d = distanceMeters(latitude, longitude, Number(z.representativeLatitude), Number(z.representativeLongitude));
      if (!nearest || d < nearest.d) nearest = { zone: z, d };
    }
    const nearestZone = nearest ? { ...toDeliveryZoneSummary(nearest.zone), distanceMeters: Math.round(nearest.d) } : null;
    if (!deliveryZoneId) return { nearestZone, check: null };
    const evaluation = evaluatePin({ latitude, longitude }, deliveryZoneId, points, await this.businessConfig.getAddressCheckThresholds());
    return { nearestZone, check: this.view(evaluation, zones) };
  }

  /** The checks of several addresses at once (the address list): one zone read, one settings read. */
  async checkMany(items: { id: string; latitude: number; longitude: number; deliveryZoneId: string }[]): Promise<Map<string, PinCheckView>> {
    const out = new Map<string, PinCheckView>();
    if (items.length === 0) return out;
    const zones = await this.candidateZones();
    const points = AddressPinCheckService.points(zones);
    const t = await this.businessConfig.getAddressCheckThresholds();
    for (const i of items) out.set(i.id, this.view(evaluatePin(i, i.deliveryZoneId, points, t), zones));
    return out;
  }

  /**
   * PD-050 (owner 2026-12-16): the address flags frozen on a new order (see order-address-check.ts). Every active neighborhood / village
   * is compared, selectable or not. Never throws: a failed check returns null and the order is placed as before.
   */
  async reviewOrderAddress(address: Parameters<typeof checkOrderAddress>[0]['address'], clientApp: string | null): Promise<OrderAddressCheck | null> {
    try {
      if (!address) return null;
      const zones = await this.zonesRepository.find({ where: { isActive: true, parentIsActive: true } });
      return checkOrderAddress({
        address,
        clientApp,
        thresholds: await this.businessConfig.getAddressCheckThresholds(),
        zones: zones.map((z) => ({
          id: z.id,
          name: z.name,
          nameAr: z.nameAr,
          zoneName: z.zoneName ?? null,
          zoneNameAr: z.zoneNameAr ?? null,
          areaType: z.areaType === 'TOWN' ? 'TOWN' : 'VILLAGE',
          deliveryFeeMinor: Number(z.deliveryFeeMinor),
          latitude: z.representativeLatitude != null ? Number(z.representativeLatitude) : null,
          longitude: z.representativeLongitude != null ? Number(z.representativeLongitude) : null,
        })),
      });
    } catch {
      return null;
    }
  }

  /**
   * Whether a MANUAL address's pin may price its orders after a save (PD-035):
   *  - no pin, or no decision (an older app): false — the neighborhood centre prices;
   *  - KEEP: the customer saw the question and kept both: true;
   *  - CHECK: the server checks; a mismatch is refused (409 PIN_NEIGHBORHOOD_MISMATCH, with the suggestion) so the app can ask.
   */
  async confirmOnSave(pin: { latitude: number | null; longitude: number | null }, deliveryZoneId: string, decision: PinDecision | undefined): Promise<boolean> {
    if (pin.latitude == null || pin.longitude == null || !decision) return false;
    if (decision === 'KEEP') return true;
    const zones = await this.candidateZones();
    const evaluation = evaluatePin({ latitude: pin.latitude, longitude: pin.longitude }, deliveryZoneId, AddressPinCheckService.points(zones), await this.businessConfig.getAddressCheckThresholds());
    if (evaluation.status === 'MISMATCH') {
      const view = this.view(evaluation, zones);
      throw new ConflictException({
        message: 'The map pin is closer to another neighborhood. Switch to it, or keep your choice.',
        details: { code: 'PIN_NEIGHBORHOOD_MISMATCH', suggestedZone: view.suggestedZone, ownDistanceMeters: view.ownDistanceMeters },
      });
    }
    return true;
  }

  private view(e: PinEvaluation, zones: DeliveryZone[]): PinCheckView {
    const z = e.suggestedZoneId ? zones.find((x) => x.id === e.suggestedZoneId) : undefined;
    return {
      status: e.status,
      ownDistanceMeters: e.ownDistanceMeters,
      suggestedZone: z && e.suggestedDistanceMeters != null ? { ...toDeliveryZoneSummary(z), distanceMeters: e.suggestedDistanceMeters } : null,
    };
  }
}
