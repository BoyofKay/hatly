import { haversineDistanceMeters } from '../service-areas/service-area-resolver.service';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { QueryFailedError, Repository } from 'typeorm';
import { DeliveryZone } from './entities/delivery-zone.entity';
import { DeliveryZoneOutline } from './entities/delivery-zone-outline.entity';
import { MAX_OUTLINE_POINTS, SaveZoneOutlineDto } from './dto/save-zone-outline.dto';
import { ServiceArea } from '../service-areas/entities/service-area.entity';
import { CreateDeliveryZoneDto } from './dto/create-delivery-zone.dto';
import { UpdateDeliveryZoneDto } from './dto/update-delivery-zone.dto';
import { SaveDeliveryZoneGroupDto } from './dto/save-delivery-zone-group.dto';

/** Admin management + customer listing of Delivery Zones (PD-009). Deactivation, never deletion. */
@Injectable()
export class DeliveryZonesService {
  constructor(
    @InjectRepository(DeliveryZone) private readonly zonesRepository: Repository<DeliveryZone>,
    @InjectRepository(ServiceArea) private readonly serviceAreasRepository: Repository<ServiceArea>,
    @InjectRepository(DeliveryZoneOutline) private readonly outlinesRepository: Repository<DeliveryZoneOutline>,
  ) {}

  /** Customer-facing: active zones of active service areas, in display order. */
  async listActive(): Promise<DeliveryZone[]> {
    const zones = await this.zonesRepository.find({
      where: { isActive: true, isSelectable: true, parentIsActive: true },
      relations: { serviceArea: true },
      order: { governorateAr: 'ASC', cityAr: 'ASC', displayOrder: 'ASC', zoneNameAr: 'ASC', areaOrder: 'ASC', nameAr: 'ASC' },
    });
    return zones.filter((z) => z.serviceArea?.isActive);
  }

  async listAll(): Promise<DeliveryZone[]> {
    return this.zonesRepository.find({ order: { cityAr: 'ASC', displayOrder: 'ASC', zoneNameAr: 'ASC', areaOrder: 'ASC', nameAr: 'ASC' } });
  }

  async getOne(id: string): Promise<DeliveryZone> {
    const zone = await this.zonesRepository.findOne({ where: { id } });
    if (!zone) throw new NotFoundException({ message: 'Delivery zone not found.', details: { code: 'DELIVERY_ZONE_NOT_FOUND' } });
    return zone;
  }

  async create(dto: CreateDeliveryZoneDto): Promise<DeliveryZone> {
    await this.assertServiceArea(dto.serviceAreaId);
    const point = this.point(dto.representativeLatitude, dto.representativeLongitude);
    // A village added on its own goes last in its zone, after the ones the admin already arranged.
    const [{ next }] = await this.zonesRepository.query(
      `SELECT COALESCE(MAX(area_order) + 1, 0)::int AS next FROM delivery_zones WHERE service_area_id = $1 AND zone_name = $2 AND zone_name_ar = $3`,
      [dto.serviceAreaId, dto.zoneName.trim(), dto.zoneNameAr.trim()],
    );
    return this.save(
      this.zonesRepository.create({
        serviceAreaId: dto.serviceAreaId,
        governorate: dto.governorate.trim(),
        governorateAr: dto.governorateAr.trim(),
        city: dto.city.trim(),
        cityAr: dto.cityAr.trim(),
        name: dto.name.trim(),
        nameAr: dto.nameAr.trim(),
        zoneName: dto.zoneName.trim(),
        zoneNameAr: dto.zoneNameAr.trim(),
        deliveryFeeMinor: dto.deliveryFeeMinor,
        displayOrder: dto.displayOrder ?? 0,
        areaOrder: next,
        isActive: true,
        representativeLatitude: point.latitude,
        representativeLongitude: point.longitude,
      }),
    );
  }

  async update(id: string, dto: UpdateDeliveryZoneDto): Promise<DeliveryZone> {
    const zone = await this.getOne(id);
    if (dto.serviceAreaId !== undefined) {
      await this.assertServiceArea(dto.serviceAreaId);
      zone.serviceAreaId = dto.serviceAreaId;
    }
    // Legacy rows have no parent. A partial parent update would violate
    // the DB's bilingual-pair invariant, so return a clear validation error.
    if ((dto.zoneName !== undefined) !== (dto.zoneNameAr !== undefined)) {
      throw new BadRequestException({
        message: 'Provide both English and Arabic parent delivery-zone names together.',
        details: { code: 'DELIVERY_ZONE_BILINGUAL_PARENT_REQUIRED' },
      });
    }
    for (const key of ['governorate', 'governorateAr', 'city', 'cityAr', 'name', 'nameAr', 'zoneName', 'zoneNameAr'] as const) {
      if (dto[key] !== undefined) zone[key] = dto[key].trim();
    }
    if (dto.displayOrder !== undefined) zone.displayOrder = dto.displayOrder;
    if (dto.representativeLatitude !== undefined || dto.representativeLongitude !== undefined) {
      const point = this.point(dto.representativeLatitude, dto.representativeLongitude);
      zone.representativeLatitude = point.latitude;
      zone.representativeLongitude = point.longitude;
    }
    return this.save(zone);
  }

  /** Only future quotes/orders see the new fee: every order froze its own fee + zone snapshot. */
  async updateFee(id: string, deliveryFeeMinor: number): Promise<DeliveryZone> {
    const zone = await this.getOne(id);
    zone.deliveryFeeMinor = deliveryFeeMinor;
    return this.save(zone);
  }

  async setActive(id: string, isActive: boolean): Promise<DeliveryZone> {
    const zone = await this.getOne(id);
    zone.isActive = isActive;
    return this.save(zone);
  }

  /**
   * One transaction for parent metadata, child fees, statuses and removal.
   * Rows referenced by saved addresses are preserved; a removed child becomes unselectable.
   * Location labels are copied from existing records in the selected Service Area,
   * never accepted as editable input from the client.
   */
  async saveGroup(dto: SaveDeliveryZoneGroupDto): Promise<DeliveryZone[]> {
    const originalProvided = !!dto.originalServiceAreaId;
    if (originalProvided !== !!dto.originalZoneName || originalProvided !== !!dto.originalZoneNameAr) {
      throw new BadRequestException('Original delivery zone identity is incomplete.');
    }
    const childNames = new Set<string>();
    const childNamesAr = new Set<string>();
    for (const row of dto.neighborhoods) {
      const en = row.name.trim().toLocaleLowerCase();
      const ar = row.nameAr.trim().toLocaleLowerCase();
      if (childNames.has(en) || childNamesAr.has(ar)) throw new BadRequestException('Duplicate neighborhood/village in the same delivery zone.');
      childNames.add(en); childNamesAr.add(ar);
    }
    try {
      return await this.zonesRepository.manager.transaction(async (manager) => {
        const zones = manager.getRepository(DeliveryZone);
        const area = await manager.getRepository(ServiceArea).findOne({where:{id:dto.serviceAreaId}});
        if (!area) throw new BadRequestException('Selected Service Area does not exist.');
        const originals = originalProvided
          ? await zones.find({where:{serviceAreaId:dto.originalServiceAreaId!,zoneName:dto.originalZoneName!,zoneNameAr:dto.originalZoneNameAr!}})
          : [];
        if (originalProvided && originals.filter(z => z.isSelectable).length === 0) {
          throw new NotFoundException('Delivery Zone not found or already removed.');
        }
        // Existing children in this service area are the established authoritative labels.
        // ServiceArea itself stores a name/radius, not governorate/city fields.
        const exemplar = originals.find(z=>z.serviceAreaId === dto.serviceAreaId)
          ?? (await zones.findOne({where:{serviceAreaId:dto.serviceAreaId}}));
        if (!exemplar) throw new BadRequestException('Selected Service Area has no configured governorate/city information. Configure its location first.');
        const ids = new Set(originals.map(z=>z.id));
        const suppliedIds = dto.neighborhoods.filter(z=>!!z.id).map(z=>z.id!);
        if (new Set(suppliedIds).size !== suppliedIds.length || suppliedIds.some(id=>!ids.has(id))) {
          throw new BadRequestException('Neighborhood record does not belong to this Delivery Zone.');
        }
        const results: DeliveryZone[] = [];
        // PD-035: one Town / Village type for the whole delivery zone (kept as it was when an older panel does not send it).
        const areaType = dto.areaType ?? originals.find((z) => z.isSelectable)?.areaType ?? 'VILLAGE';
        for (const [index, entry] of dto.neighborhoods.entries()) {
          let zone = entry.id ? originals.find(z=>z.id===entry.id)! : zones.create({
            serviceAreaId:dto.serviceAreaId, governorate:exemplar.governorate,
            governorateAr:exemplar.governorateAr,city:exemplar.city,cityAr:exemplar.cityAr,
            representativeLatitude:null,representativeLongitude:null,areas:[],
          });
          zone.serviceAreaId = dto.serviceAreaId;
          zone.governorate = exemplar.governorate; zone.governorateAr = exemplar.governorateAr;
          zone.city = exemplar.city; zone.cityAr = exemplar.cityAr;
          zone.zoneName = dto.zoneName.trim(); zone.zoneNameAr = dto.zoneNameAr.trim();
          zone.name = entry.name.trim(); zone.nameAr = entry.nameAr.trim();
          zone.deliveryFeeMinor = entry.deliveryFeeMinor;
          zone.displayOrder = dto.displayOrder;
          // The admin's order of the villages in this zone is the order they were sent in.
          zone.areaOrder = index;
          zone.isActive = entry.isActive;
          zone.parentIsActive = dto.isActive;
          zone.areaType = areaType;
          zone.isSelectable = true;
          if (entry.centerLatitude !== undefined || entry.centerLongitude !== undefined) {
            const c = this.point(entry.centerLatitude, entry.centerLongitude);
            if (c.latitude !== null && c.longitude !== null &&
                haversineDistanceMeters(c.latitude, c.longitude, Number(area.centerLatitude), Number(area.centerLongitude)) > Number(area.radiusMeters)) {
              throw new BadRequestException({
                message: `The centre point of ${entry.nameAr} is outside the service area ${area.name}. Choose a point inside it.`,
                details: { code: 'ZONE_CENTER_OUTSIDE_SERVICE_AREA', name: entry.name },
              });
            }
            zone.representativeLatitude = c.latitude;
            zone.representativeLongitude = c.longitude;
          }
          results.push(await zones.save(zone));
        }
        // A renamed or moved zone keeps its drawn outline (owner 2026-12-06), unless the new name already has one or the shape
        // lies outside the new service area: then the old shape is dropped and the zone is redrawn.
        if (originalProvided && (dto.originalServiceAreaId !== dto.serviceAreaId || dto.originalZoneName !== dto.zoneName.trim() || dto.originalZoneNameAr !== dto.zoneNameAr.trim())) {
          const outlines = manager.getRepository(DeliveryZoneOutline);
          const target = { serviceAreaId: dto.serviceAreaId, zoneName: dto.zoneName.trim(), zoneNameAr: dto.zoneNameAr.trim() };
          const source = { serviceAreaId: dto.originalServiceAreaId!, zoneName: dto.originalZoneName!, zoneNameAr: dto.originalZoneNameAr! };
          const moved = await outlines.findOne({ where: source });
          const limit = Number(area.radiusMeters) + OUTLINE_EDGE_MARGIN_METERS;
          const fits = moved?.points.every(([la, lo]) => haversineDistanceMeters(la, lo, Number(area.centerLatitude), Number(area.centerLongitude)) <= limit);
          if (moved && fits && !(await outlines.findOne({ where: target }))) await outlines.update(source, target);
          else if (moved) await outlines.delete(source); // moved far away, or the new name already has a shape: redraw it
        }
        const retainedIds = new Set(suppliedIds);
        for (const old of originals) {
          if (!retainedIds.has(old.id) && old.isSelectable) {
            old.isActive = false;
            old.parentIsActive = false;
            old.isSelectable = false;
            await zones.save(old);
          }
        }
        return results;
      });
    } catch (error) {
      if (error instanceof QueryFailedError && (error as any).code === '23505') {
        throw new ConflictException('A neighborhood/village name is already used in this delivery zone.');
      }
      throw error;
    }
  }

  /** Owner 2026-12-06: every drawn zone outline (guidance on the admin zones map; never used for pricing or containment). */
  async listOutlines(): Promise<Array<Pick<DeliveryZoneOutline, 'serviceAreaId' | 'zoneName' | 'zoneNameAr' | 'points' | 'updatedAt'>>> {
    const rows = await this.outlinesRepository.find({ order: { zoneNameAr: 'ASC' } });
    return rows.map(({ serviceAreaId, zoneName, zoneNameAr, points, updatedAt }) => ({ serviceAreaId, zoneName, zoneNameAr, points, updatedAt }));
  }

  /**
   * Save, or with `points: null` clear, the outline of one existing delivery zone. Points are [latitude, longitude] corners (3–500),
   * each within the service area's circle plus a 2 km margin (streets on the edge), rounded to 6 decimals (about 10 cm).
   */
  async saveOutline(dto: SaveZoneOutlineDto): Promise<{ serviceAreaId: string; zoneName: string; zoneNameAr: string; points: Array<[number, number]> | null }> {
    const key = { serviceAreaId: dto.serviceAreaId, zoneName: dto.zoneName.trim(), zoneNameAr: dto.zoneNameAr.trim() };
    const zone = await this.zonesRepository.findOne({ where: { ...key, isSelectable: true } });
    if (!zone) throw new NotFoundException({ message: 'Delivery zone not found.', details: { code: 'ZONE_NOT_FOUND' } });
    if (dto.points == null) {
      await this.outlinesRepository.delete(key);
      return { ...key, points: null };
    }
    const area = await this.serviceAreasRepository.findOne({ where: { id: dto.serviceAreaId } });
    if (!area) throw new BadRequestException({ message: 'Service area not found.', details: { code: 'SERVICE_AREA_NOT_FOUND' } });
    const points = normalizeOutline(dto.points);
    const limit = Number(area.radiusMeters) + OUTLINE_EDGE_MARGIN_METERS;
    if (points.some(([la, lo]) => haversineDistanceMeters(la, lo, Number(area.centerLatitude), Number(area.centerLongitude)) > limit)) {
      throw new BadRequestException({
        message: `Part of the outline is far outside the service area ${area.name}. Keep the outline inside it.`,
        details: { code: 'ZONE_OUTLINE_OUTSIDE_SERVICE_AREA' },
      });
    }
    // One statement, so two admins saving the same zone at once cannot collide on the unique key.
    await this.outlinesRepository.upsert({ ...key, points }, { conflictPaths: ['serviceAreaId', 'zoneName', 'zoneNameAr'], skipUpdateIfNoValuesChanged: false });
    return { ...key, points };
  }

  /** Remove a parent from new selections without deleting linked addresses or historical orders. */
  async removeGroup(serviceAreaId: string, zoneName: string, zoneNameAr: string): Promise<void> {
    await this.zonesRepository.manager.transaction(async manager => {
      const repo = manager.getRepository(DeliveryZone);
      const rows = await repo.find({where:{serviceAreaId,zoneName,zoneNameAr}});
      if (!rows.some(z=>z.isSelectable)) throw new NotFoundException('Delivery Zone not found.');
      for (const row of rows) {
        row.parentIsActive = false;
        row.isSelectable = false;
        await repo.save(row);
      }
      // Its drawn outline goes too, so a future zone with the same name does not inherit an old shape.
      await manager.getRepository(DeliveryZoneOutline).delete({ serviceAreaId, zoneName, zoneNameAr });
    });
  }

  private async assertServiceArea(id: string): Promise<void> {
    if (!(await this.serviceAreasRepository.findOne({ where: { id } }))) {
      throw new BadRequestException({ message: 'Service area not found.', details: { code: 'SERVICE_AREA_NOT_FOUND' } });
    }
  }

  /** Both or neither — a half point is never stored, and nothing is ever invented. */
  private point(latitude: number | null | undefined, longitude: number | null | undefined) {
    const hasLat = latitude !== undefined && latitude !== null;
    const hasLng = longitude !== undefined && longitude !== null;
    if (hasLat !== hasLng) {
      throw new BadRequestException({
        message: 'Representative latitude and longitude must be set (or removed) together.',
        details: { code: 'INVALID_REPRESENTATIVE_POINT' },
      });
    }
    return { latitude: hasLat ? latitude : null, longitude: hasLng ? longitude : null };
  }

  private async save(zone: DeliveryZone): Promise<DeliveryZone> {
    try {
      return await this.zonesRepository.save(zone);
    } catch (error) {
      if (error instanceof QueryFailedError && (error as any).code === '23505') {
        throw new ConflictException({
          message: 'A neighborhood/village with this name already exists under this delivery zone.',
          details: { code: 'DELIVERY_ZONE_NAME_TAKEN' },
        });
      }
      throw error;
    }
  }
}

const OUTLINE_EDGE_MARGIN_METERS = 2000;

/** Checks and tidies drawn corners: [lat, lng] numbers in range, 6 decimals, no repeated neighbours or closing duplicate, ≥ 3 left. */
export function normalizeOutline(raw: unknown[]): Array<[number, number]> {
  const bad = () => new BadRequestException({ message: 'The outline is not valid. Draw at least 3 corners.', details: { code: 'ZONE_OUTLINE_INVALID' } });
  if (!Array.isArray(raw) || raw.length > MAX_OUTLINE_POINTS) throw bad();
  const out: Array<[number, number]> = [];
  for (const p of raw) {
    if (!Array.isArray(p) || p.length !== 2) throw bad();
    const [la, lo] = p.map((n) => (typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 1e6) / 1e6 : NaN));
    if (!(la >= -90 && la <= 90 && lo >= -180 && lo <= 180)) throw bad();
    const prev = out[out.length - 1];
    if (!prev || prev[0] !== la || prev[1] !== lo) out.push([la, lo]);
  }
  if (out.length > 1 && out[0][0] === out[out.length - 1][0] && out[0][1] === out[out.length - 1][1]) out.pop();
  if (out.length < 3) throw bad();
  return out;
}
