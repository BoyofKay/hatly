import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import { BaseEntity } from '../../../database/base.entity';
import { ServiceArea } from '../../service-areas/entities/service-area.entity';

/**
 * PD-009 — a Delivery Zone is a named local delivery area inside an existing ServiceArea (e.g. "بلبيس — أبو نصيب").
 *
 * In V1 the zone the customer SELECTS on their address is the authoritative serviceability boundary, and its
 * `deliveryFeeMinor` is the authoritative base delivery fee (see DeliveryFeeCalculationService.calculateForZone — the
 * additional-vendor fee still composes on top through the one `composeDeliveryFee` formula). Nothing here is derived from,
 * or checked against, a map position: `representativeLatitude/Longitude` are optional METADATA for future map work and are
 * never used for pricing or containment.
 *
 * Belonging to a ServiceArea keeps the existing branch restriction (`VendorBranch.serviceAreaId`) meaningful without a
 * coordinate. Deactivated, never deleted: addresses and historical order snapshots keep pointing at it.
 */
@Entity({ name: 'delivery_zones' })
export class DeliveryZone extends BaseEntity {
  @ManyToOne(() => ServiceArea)
  @JoinColumn({ name: 'service_area_id' })
  serviceArea?: ServiceArea;

  @Index()
  @Column({ name: 'service_area_id', type: 'uuid' })
  serviceAreaId: string;

  @Column({ type: 'varchar', length: 80 })
  governorate: string;

  @Column({ name: 'governorate_ar', type: 'varchar', length: 80 })
  governorateAr: string;

  @Column({ type: 'varchar', length: 80 })
  city: string;

  @Column({ name: 'city_ar', type: 'varchar', length: 80 })
  cityAr: string;

  @Column({ type: 'varchar', length: 150 })
  name: string;

  @Column({ name: 'name_ar', type: 'varchar', length: 150 })
  nameAr: string;

  /** Parent Delivery Zone; NULL means legacy row pending explicit classification. */
  @Column({ name: 'zone_name', type: 'varchar', length: 150, nullable: true })
  zoneName: string | null;

  @Column({ name: 'zone_name_ar', type: 'varchar', length: 150, nullable: true })
  zoneNameAr: string | null;

  /** Integer minor units (piastres). The V1 base delivery fee for an address in this zone. */
  @Column({ name: 'delivery_fee_minor', type: 'bigint' })
  deliveryFeeMinor: number;

  /** Legacy unmodified Arabic area array. Parent records stay in DB for old addresses. */
  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  areas: string[];

  /** Hides superseded combined legacy names from new selections without invalidating old saved addresses. */
  @Column({ name: 'is_selectable', type: 'boolean', default: true })
  isSelectable: boolean;

  @Column({ name: 'display_order', type: 'int', default: 0 })
  displayOrder: number;

  /** Order of this neighborhood / village inside its delivery zone (admin-arranged; 0 = first). The zone's own order is `displayOrder`. */
  @Column({ name: 'area_order', type: 'int', default: 0 })
  areaOrder: number;

  @Column({ name: 'is_active', type: 'boolean', default: true })
  isActive: boolean;

  /** Parent status is independent of each child's active status. */
  @Column({ name: 'parent_is_active', type: 'boolean', default: true })
  parentIsActive: boolean;

  /**
   * Owner decision 2026-12-12 (PD-035): whether the delivery zone (the first level) is a TOWN or a VILLAGE zone — set per zone and
   * stored on each of its rows, like `parentIsActive`. It only picks which address check ("Switch or keep?") distances apply.
   */
  @Column({ name: 'area_type', type: 'varchar', length: 10, default: 'VILLAGE' })
  areaType: DeliveryAreaType;

  /** Metadata only — never a pricing/serviceability input. Both null or both set. */
  @Column({ name: 'representative_latitude', type: 'double precision', nullable: true })
  representativeLatitude?: number | null;

  @Column({ name: 'representative_longitude', type: 'double precision', nullable: true })
  representativeLongitude?: number | null;
}

export type DeliveryAreaType = 'TOWN' | 'VILLAGE';

/** What a customer (and an order snapshot) may know about a zone: names and its base fee. Never internal admin metadata. */
export interface DeliveryZoneSummary {
  id: string;
  /** Parent zone title. Missing on legacy records that have not yet been classified. */
  zoneName?: string | null;
  zoneNameAr?: string | null;
  name: string;
  nameAr: string;
  city: string;
  cityAr: string;
  governorate: string;
  governorateAr: string;
}

export function toDeliveryZoneSummary(zone: DeliveryZone): DeliveryZoneSummary {
  return {
    id: zone.id,
    ...(zone.zoneName ? { zoneName: zone.zoneName } : {}),
    ...(zone.zoneNameAr ? { zoneNameAr: zone.zoneNameAr } : {}),
    name: zone.name,
    nameAr: zone.nameAr,
    city: zone.city,
    cityAr: zone.cityAr,
    governorate: zone.governorate,
    governorateAr: zone.governorateAr,
  };
}

/** A zone a customer may deliver to now: active, its delivery zone active, selectable, not removed, its service area active. */
export function isZoneServiceable(zone: DeliveryZone | null | undefined): boolean {
  return !!zone && zone.isActive && zone.parentIsActive !== false && zone.isSelectable !== false && !zone.deletedAt && zone.serviceArea?.isActive !== false;
}
