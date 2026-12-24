import { readContactPhones } from './contact-phones';
import { haversineDistanceMeters } from '../service-areas/service-area-resolver.service';
import { BadRequestException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { BusinessConfigService } from '../business-config/business-config.service';
import { BusinessConfigKey } from '../business-config/business-config-key.enum';

export interface StoresOpenSummary {
  paused: boolean;
  active: number;
  open: number;
  branches: Array<{ id: string; branchName: string; vendorName: string; vendorNameAr: string | null; isOpen: boolean }>;
}
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Vendor } from './entities/vendor.entity';
import { VendorBranch } from './entities/vendor-branch.entity';
import { ServiceArea } from '../service-areas/entities/service-area.entity';
import { CreateVendorDto } from './dto/create-vendor.dto';
import { UpdateVendorDto } from './dto/update-vendor.dto';
import { CreateVendorBranchDto } from './dto/create-vendor-branch.dto';
import { UpdateVendorBranchDto } from './dto/update-vendor-branch.dto';
import { UploadsService } from '../uploads/uploads.service';

const MAX_LOGO_BYTES = 5 * 1024 * 1024;
const LOGO_EXTENSIONS: Record<string, string> = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };

/**
 * CONFIRMED business decisions (Phase I-A, Chunk 1 — do not reopen):
 * Vendor and VendorBranch creation are two explicit operations (a
 * Vendor may temporarily exist with zero branches); every newly
 * created Vendor/VendorBranch starts `isActive: false` — Admin must
 * explicitly activate via the dedicated endpoints below; no separate
 * Draft status was invented, `isActive` alone carries this.
 * `Vendor.category`/`commissionPercent` are never read or written
 * here — both remain untouched legacy columns. Sector assignment
 * stays on its own existing, untouched endpoint
 * (`PATCH admin/vendor-branches/:id/sector`), not duplicated here.
 */
@Injectable()
export class AdminVendorsService {
  constructor(
    @InjectRepository(Vendor) private readonly vendorsRepository: Repository<Vendor>,
    @InjectRepository(VendorBranch) private readonly branchesRepository: Repository<VendorBranch>,
    @InjectRepository(ServiceArea) private readonly serviceAreasRepository: Repository<ServiceArea>,
    private readonly uploads: UploadsService,
    @Optional() private readonly businessConfigService?: BusinessConfigService,
  ) {}

  async createVendor(dto: CreateVendorDto): Promise<Vendor> {
    return this.vendorsRepository.save(
      this.vendorsRepository.create({
        name: dto.name,
        nameAr: dto.nameAr ?? null,
        logoUrl: dto.logoUrl ?? null,
        isActive: false,
      }),
    );
  }

  /** PD-045: in the order customers see the stores (arranged first, then the rest newest first). */
  async listVendors(): Promise<Vendor[]> {
    return this.vendorsRepository
      .createQueryBuilder('v')
      .orderBy('v.display_order', 'ASC', 'NULLS LAST')
      .addOrderBy('v.created_at', 'DESC')
      .addOrderBy('v.id', 'ASC')
      .getMany();
  }

  /**
   * PD-045: saves the complete new order of the stores (every listed id gets its place 1..n). Ids that are not stores are refused;
   * stores left out become "not arranged" (they follow, newest first). One statement, so a half-saved order is impossible.
   */
  async reorderVendors(ids: string[]): Promise<Vendor[]> {
    await this.vendorsRepository.manager.transaction(async (m) => {
      const found: Array<{ id: string }> = await m.query(`SELECT id FROM vendors WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL`, [ids]);
      if (found.length !== ids.length) {
        throw new BadRequestException({ message: 'The list contains a store that does not exist. Reload the page and try again.', details: { code: 'VENDOR_ORDER_UNKNOWN_STORE' } });
      }
      await m.query(`UPDATE vendors SET display_order = NULL WHERE display_order IS NOT NULL AND NOT (id = ANY($1::uuid[]))`, [ids]);
      await m.query(
        `UPDATE vendors v SET display_order = o.ord, updated_at = now() FROM unnest($1::uuid[]) WITH ORDINALITY AS o(id, ord)
          WHERE v.id = o.id AND v.display_order IS DISTINCT FROM o.ord`,
        [ids],
      );
    });
    return this.listVendors();
  }

  /**
   * PD-058: saves the complete "Recommended" list (each id gets its place 1..n; stores left out are no longer recommended). Unknown or
   * inactive stores are refused, so the row never promises a store customers cannot open. One transaction.
   */
  async setRecommendedVendors(ids: string[]): Promise<Vendor[]> {
    await this.vendorsRepository.manager.transaction(async (m) => {
      if (ids.length > 0) {
        const found: Array<{ id: string }> = await m.query(`SELECT id FROM vendors WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL AND is_active = true`, [ids]);
        if (found.length !== ids.length) {
          throw new BadRequestException({ message: 'Only active stores can be recommended. Reload the page and try again.', details: { code: 'RECOMMENDED_UNKNOWN_STORE' } });
        }
      }
      await m.query(`UPDATE vendors SET recommended_order = NULL, updated_at = now() WHERE recommended_order IS NOT NULL AND NOT (id = ANY($1::uuid[]))`, [ids]);
      await m.query(
        `UPDATE vendors v SET recommended_order = o.ord, updated_at = now() FROM unnest($1::uuid[]) WITH ORDINALITY AS o(id, ord)
          WHERE v.id = o.id AND v.recommended_order IS DISTINCT FROM o.ord`,
        [ids],
      );
    });
    return this.listVendors();
  }

  async getVendor(id: string): Promise<Vendor> {
    const vendor = await this.vendorsRepository.findOne({ where: { id } });
    if (!vendor) {
      throw new NotFoundException('Vendor not found.');
    }
    return vendor;
  }

  async updateVendor(id: string, dto: UpdateVendorDto): Promise<Vendor> {
    const vendor = await this.getVendor(id);
    if (dto.name !== undefined) vendor.name = dto.name;
    if (dto.nameAr !== undefined) vendor.nameAr = dto.nameAr;
    if (dto.logoUrl !== undefined) {
      vendor.logoUrl = dto.logoUrl || null;
    }
    // An empty string removes the banner.
    if (dto.coverImageUrl !== undefined) vendor.coverImageUrl = dto.coverImageUrl || null;
    if (dto.categoryView !== undefined) vendor.categoryView = dto.categoryView;
    return this.vendorsRepository.save(vendor);
  }

  /**
   * Same boundary as a product / banner image: JPEG/PNG/WebP only, 5 MB, the stored name comes from the VALIDATED type (never the client's
   * filename), and the file goes through the project's upload provider (which also checks the real bytes). Only after storage succeeded
   * is the vendor row updated, with the provider's stable `/uploads/files/...` reference — so a refused file leaves the old logo alone.
   * The free-text `logoUrl` on create/update stays an absolute-URL field; this is the way to set an uploaded one.
   */
  async uploadLogo(id: string, file: { buffer: Buffer; mimetype: string; size: number }, uploadedByUserId: string, kind: 'logo' | 'cover' = 'logo'): Promise<Vendor> {
    const vendor = await this.getVendor(id);
    const extension = LOGO_EXTENSIONS[file.mimetype];
    if (!extension) {
      throw new BadRequestException({ message: 'Only JPEG, PNG, or WebP images are allowed.', details: { code: 'UNSUPPORTED_IMAGE_TYPE' } });
    }
    if (file.size > MAX_LOGO_BYTES) {
      throw new BadRequestException({ message: 'Image exceeds the maximum allowed size of 5MB.', details: { code: 'IMAGE_TOO_LARGE' } });
    }
    const upload = await this.uploads.upload(file.buffer.toString('base64'), `vendor-${kind}${extension}`, uploadedByUserId);
    if (kind === 'cover') vendor.coverImageUrl = upload.url;
    else vendor.logoUrl = upload.url;
    return this.vendorsRepository.save(vendor);
  }

  async activateVendor(id: string): Promise<Vendor> {
    const vendor = await this.getVendor(id);
    vendor.isActive = true;
    return this.vendorsRepository.save(vendor);
  }

  async deactivateVendor(id: string): Promise<Vendor> {
    const vendor = await this.getVendor(id);
    vendor.isActive = false;
    return this.vendorsRepository.save(vendor);
  }

  /**
   * Owner UAT 2026-11-27 (ML-01): a branch's location must lie inside its service area (or, with none assigned, inside an active service
   * area when any exist). Stops a pasted link or a wrong pin from putting a store where Hatly does not deliver.
   */
  private async assertBranchLocation(latitude: number, longitude: number, serviceAreaId: string | null | undefined): Promise<void> {
    if (typeof this.serviceAreasRepository.find !== 'function') return;
    const areas = serviceAreaId
      ? await this.serviceAreasRepository.find({ where: { id: serviceAreaId } })
      : await this.serviceAreasRepository.find({ where: { isActive: true } });
    if (areas.length === 0) return;
    const inside = areas.some((a) => haversineDistanceMeters(latitude, longitude, Number(a.centerLatitude), Number(a.centerLongitude)) <= Number(a.radiusMeters));
    if (!inside) {
      throw new BadRequestException({
        message: serviceAreaId ? `This location is outside the branch's service area (${areas[0].name}).` : 'This location is outside every area Hatly serves.',
        details: { code: 'BRANCH_OUTSIDE_SERVICE_AREA' },
      });
    }
  }

  /** The same phone rules for adding and editing a branch. */
  private checkedPhones(input: unknown[]) {
    const phones = readContactPhones(input);
    if (phones.length !== input.length) {
      throw new BadRequestException({ message: 'Each phone number needs 7 to 15 digits.', details: { code: 'INVALID_CONTACT_PHONE' } });
    }
    return phones;
  }

  async createVendorBranch(dto: CreateVendorBranchDto): Promise<VendorBranch> {
    const vendor = await this.vendorsRepository.findOne({ where: { id: dto.vendorId } });
    if (!vendor) {
      throw new BadRequestException({
        message: 'The specified Vendor does not exist.',
        details: { code: 'VENDOR_NOT_FOUND' },
      });
    }
    await this.assertBranchLocation(dto.latitude, dto.longitude, dto.serviceAreaId);
    const contactPhones = dto.contactPhones ? this.checkedPhones(dto.contactPhones) : [];

    return this.branchesRepository.save(
      this.branchesRepository.create({
        vendorId: dto.vendorId,
        name: dto.name,
        nameAr: dto.nameAr?.trim() || null,
        address: dto.address,
        latitude: dto.latitude,
        longitude: dto.longitude,
        serviceAreaId: dto.serviceAreaId ?? null,
        openingHours: dto.openingHours ?? {},
        deliveryEnabled: dto.deliveryEnabled ?? true,
        pickupEnabled: dto.pickupEnabled ?? true,
        commissionRateBasisPoints: dto.commissionRateBasisPoints ?? null,
        hasOwnDrivers: dto.hasOwnDrivers ?? false,
        contactPhones,
        preparationTimeMinutes: dto.preparationTimeMinutes ?? null,
        isActive: false,
        isOpen: false,
      }),
    );
  }

  async listVendorBranches(vendorId?: string): Promise<VendorBranch[]> {
    return this.branchesRepository.find({
      where: vendorId ? { vendorId } : {},
      order: { createdAt: 'DESC' },
    });
  }

  async getVendorBranch(id: string): Promise<VendorBranch> {
    const branch = await this.branchesRepository.findOne({ where: { id } });
    if (!branch) {
      throw new NotFoundException('Vendor branch not found.');
    }
    return branch;
  }

  async updateVendorBranch(id: string, dto: UpdateVendorBranchDto): Promise<VendorBranch> {
    const branch = await this.getVendorBranch(id);
    if (dto.name !== undefined) branch.name = dto.name;
    if (dto.nameAr !== undefined) branch.nameAr = dto.nameAr?.trim() || null;
    if (dto.address !== undefined) branch.address = dto.address;
    if (dto.latitude !== undefined) branch.latitude = dto.latitude;
    if (dto.longitude !== undefined) branch.longitude = dto.longitude;
    if (dto.openingHours !== undefined) branch.openingHours = dto.openingHours;
    if (dto.deliveryEnabled !== undefined) branch.deliveryEnabled = dto.deliveryEnabled;
    if (dto.pickupEnabled !== undefined) branch.pickupEnabled = dto.pickupEnabled;
    if (dto.hasOwnDrivers !== undefined) branch.hasOwnDrivers = dto.hasOwnDrivers;
    if (dto.contactPhones !== undefined) branch.contactPhones = this.checkedPhones(dto.contactPhones);
    if (dto.preparationTimeMinutes !== undefined) {
      branch.preparationTimeMinutes = dto.preparationTimeMinutes;
    }
    if (dto.commissionRateBasisPoints !== undefined) {
      branch.commissionRateBasisPoints = dto.commissionRateBasisPoints;
    }
    if (dto.serviceAreaId !== undefined) {
      const serviceArea = await this.serviceAreasRepository.findOne({ where: { id: dto.serviceAreaId } });
      if (!serviceArea || !serviceArea.isActive) {
        throw new BadRequestException({
          message: 'The specified ServiceArea does not exist or is not active.',
          details: { code: 'SERVICE_AREA_NOT_ACTIVE' },
        });
      }
      branch.serviceAreaId = dto.serviceAreaId;
    }
    if (dto.latitude !== undefined || dto.longitude !== undefined || dto.serviceAreaId !== undefined) {
      await this.assertBranchLocation(Number(branch.latitude), Number(branch.longitude), dto.serviceAreaId ?? branch.serviceAreaId);
    }
    return this.branchesRepository.save(branch);
  }

  async activateVendorBranch(id: string): Promise<VendorBranch> {
    const branch = await this.getVendorBranch(id);
    branch.isActive = true;
    return this.branchesRepository.save(branch);
  }

  async deactivateVendorBranch(id: string): Promise<VendorBranch> {
    const branch = await this.getVendorBranch(id);
    branch.isActive = false;
    return this.branchesRepository.save(branch);
  }

  /**
   * M1 (Launch-Readiness Gap Audit, G-01) — the first write path for
   * `isOpen` anywhere in the backend. Mirrors `activateVendorBranch`
   * exactly on purpose: same read-then-save shape, no transaction/row
   * lock, matching this service's own established convention for a
   * single independent boolean flag (contrast with the locked,
   * transactional writers elsewhere in this codebase that touch
   * money/stock, where a lost update would actually corrupt state — a
   * boolean has no such failure mode; the last write is always a
   * valid, intentional value, never a partial or merged one). Existing
   * `getVendorBranch` supplies the 404 for an unknown id; every other
   * field on the branch is left untouched, same as `activate`/
   * `deactivate`. Setting the same state again is a no-op save — safe
   * to retry.
   */
  async openVendorBranch(id: string): Promise<VendorBranch> {
    const branch = await this.getVendorBranch(id);
    branch.isOpen = true;
    return this.branchesRepository.save(branch);
  }

  async closeVendorBranch(id: string): Promise<VendorBranch> {
    const branch = await this.getVendorBranch(id);
    branch.isOpen = false;
    return this.branchesRepository.save(branch);
  }

  /**
   * PD-049: whether all stores are paused, and every active branch of an active store with its OWN open switch (what each store returns to
   * when the pause ends). Ordered like the customer app (store display order, then name).
   */
  async branchesOpenSummary(): Promise<StoresOpenSummary> {
    const rows = await this.branchesRepository
      .createQueryBuilder('b')
      .innerJoin('b.vendor', 'v')
      .where('b.isActive = true AND v.isActive = true')
      .select(['b.id AS id', 'b.name AS branch_name', 'b.isOpen AS is_open', 'v.name AS vendor_name', 'v.nameAr AS vendor_name_ar'])
      .orderBy('v.name', 'ASC')
      .addOrderBy('b.name', 'ASC')
      .getRawMany<{ id: string; branch_name: string; is_open: boolean; vendor_name: string; vendor_name_ar: string | null }>();
    const branches = rows.map((r) => ({ id: r.id, branchName: r.branch_name, vendorName: r.vendor_name, vendorNameAr: r.vendor_name_ar ?? null, isOpen: r.is_open === true }));
    return {
      paused: (await this.businessConfigService?.get<boolean | null>(BusinessConfigKey.STORES_PAUSED, null)) === true,
      active: branches.length,
      open: branches.filter((b) => b.isOpen).length,
      branches,
    };
  }

  /** PD-049: pause / resume all stores (business config STORES_PAUSED; who and when is kept on the setting). */
  async setStoresPaused(paused: boolean, actorUserId: string): Promise<StoresOpenSummary> {
    if (!this.businessConfigService) throw new BadRequestException('Settings are not available.');
    await this.businessConfigService.set(BusinessConfigKey.STORES_PAUSED, paused, actorUserId, 'Pause all stores (Stores → Open / close).');
    this.logger.log(`All stores ${paused ? 'paused' : 'resumed'} by ${actorUserId}`);
    return this.branchesOpenSummary();
  }

  private readonly logger = new Logger(AdminVendorsService.name);
}
