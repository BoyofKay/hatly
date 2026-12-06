import { Column, Entity, Index } from 'typeorm';
import { BaseEntity } from '../../../database/base.entity';

/**
 * Owner request 2026-12-06: the shape of a delivery zone (a group of villages sharing one zone name), drawn by an admin on the
 * zones map by clicking along the streets. GUIDANCE ONLY: never used for pricing, containment or which zone an address belongs to.
 * Keyed by the zone's identity (service area + names); renaming a zone moves its outline with it.
 */
@Entity({ name: 'delivery_zone_outlines' })
@Index('uq_delivery_zone_outlines_zone', ['serviceAreaId', 'zoneName', 'zoneNameAr'], { unique: true })
export class DeliveryZoneOutline extends BaseEntity {
  @Column({ name: 'service_area_id', type: 'uuid' })
  serviceAreaId: string;

  @Column({ name: 'zone_name', type: 'varchar', length: 150 })
  zoneName: string;

  @Column({ name: 'zone_name_ar', type: 'varchar', length: 150 })
  zoneNameAr: string;

  /** The outline's corners, in order, as [latitude, longitude]; the shape closes back to the first corner. */
  @Column({ type: 'jsonb' })
  points: Array<[number, number]>;
}
