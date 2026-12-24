import { approveOnHatlyActivation } from './product-approval';
import { branchIdsUnderClosure, isWithinOpeningHours, effectiveOpenSql } from '../../common/branch-availability';
import { setStockContext } from '../orders/stock-context';
import { returned } from '../admin-platform/common/platform-sql';
import { BadRequestException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { UploadsService } from '../uploads/uploads.service';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, EntityManager } from 'typeorm';
import { sectorAllowsCustomRequests } from '../sectors/entities/marketplace-sector.entity';
import { ProductCategory } from './entities/product-category.entity';
import { StoreCategoryView } from '../vendors/entities/vendor.entity';
import { Product } from './entities/product.entity';
import { OPTION_GROUP_ORDER } from './entities/product-option.entity';
import { VendorBranch } from '../vendors/entities/vendor-branch.entity';
import { PricingUnit } from './pricing-unit.enum';
import { InventoryMode } from './inventory-mode.enum';
import { resolveInventoryFieldsForUpdate as resolveInventoryFieldsForUpdateShared } from './resolve-inventory-fields';
import { HIGHEST_RATED_MINIMUM_RATING_COUNT } from '../ratings/highest-rated-threshold';
import { resolvePublicCatalogIds } from '../catalog/public-catalog-link';
import {
  ProductSortOption,
  normalizedSearchTerm,
  resolveLimit,
  resolvePage,
} from '../discovery/discovery.constants';
import { CreateProductCategoryDto } from './dto/create-product-category.dto';
import { UpdateProductCategoryDto } from './dto/update-product-category.dto';
import { CreateProductDto } from './dto/create-product.dto';
import { UpdateProductDto } from './dto/update-product.dto';

/**
 * L1-B addition. Deliberately does NOT reuse/extend `MarketplaceVendorView`
 * (list-shaped, branch-only fields) — this is a single-entity detail
 * shape with a nested `vendor` object, matching the existing Customer
 * frontend's `VendorDetails`/`VendorProfile`/`VendorBranchSummary`
 * split exactly (see that domain model's own comment for why vendor
 * and branch fields are deliberately kept separate).
 */
export interface VendorBranchDetailsView {
  id: string;
  /** Whether customers may send a custom (free-text / photo) request to this branch — its sector's admin-managed setting. */
  allowsCustomRequests: boolean;
  address: string;
  latitude: number;
  longitude: number;
  isOpen: boolean;
  openingHours: Record<string, { open: string; close: string }>;
  ratingAverage: number;
  ratingCount: number;
  vendor: {
    id: string;
    name: string;
    nameAr: string | null;
    logoUrl: string | null;
    coverImageUrl: string | null;
    /** PD-036: how this store's categories appear (AUTO / CHIPS / TILES); an older app ignores it and keeps the chips. */
    categoryView: StoreCategoryView;
  };
}

const MAX_CATEGORY_IMAGE_BYTES = 5 * 1024 * 1024;
const CATEGORY_IMAGE_EXTENSIONS: Record<string, string> = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };

/** PD-036: in AUTO, a store with at least this many categories opens on large category tiles. */
export const STORE_TILES_FROM = 8;

/** A store category as the customer app sees it: the tile picture is the category's own, else the first product photo. */
/** `hasItems`: the section has at least one item the customer can see — a section without any never becomes a tile (PD-036). */
export type CustomerCategoryView = ProductCategory & { tileImageUrl: string | null; hasItems: boolean };

/**
 * `sort=bestSelling`'s ORDER BY key (see `getProducts`): the delivered count of the product's own unit. Exported so the Home
 * aggregation (home-products module) ranks "most ordered" with exactly the same expression instead of a copy.
 */
export const PRODUCT_BEST_SELLING_ORDER_SQL = `CASE WHEN product.pricing_unit = '${PricingUnit.WEIGHT}' THEN product.delivered_weight_grams_count ELSE product.delivered_quantity_count END`;

export interface ProductListResult {
  data: Product[];
  page: number;
  limit: number;
  total: number;
}

/** Who is changing stock, for the stock ledger (see orders/stock-context.ts). */
export interface StockActor {
  userId: string;
  role: string;
  reason?: 'MANUAL_ADJUSTMENT' | 'IMPORT';
  note?: string;
}

@Injectable()
export class ProductsService {
  constructor(
    @InjectRepository(ProductCategory)
    private readonly categoriesRepository: Repository<ProductCategory>,
    @InjectRepository(Product)
    private readonly productsRepository: Repository<Product>,
    @InjectRepository(VendorBranch)
    private readonly branchesRepository: Repository<VendorBranch>,
    @Optional() private readonly uploads?: UploadsService,
  ) {}

  /**
   * L1-B addition. Public Customer Vendor Details read — resolves a
   * VendorBranch by id, joined with its Vendor, exactly the
   * VendorBranch+Vendor relation pattern already used by
   * `MarketplaceVendorsService`'s own list query (reused conceptually,
   * not copy-pasted, since this is a single-row lookup rather than a
   * filtered/paginated list). `ratingAverage` uses the EXACT SAME
   * formula as that service's own list mapping —
   * `ratingCount > 0 ? ratingSumStars / ratingCount : 0` — never a new
   * formula. CONFIRMED (L1-B design review decision): a direct-by-id
   * lookup does NOT filter on `isActive` for either the branch or the
   * vendor — an inactive entity, if directly requested by a real id,
   * is still returned; no new 404-on-inactive rule is invented here,
   * matching the design review's explicit instruction.
   */
  async getBranchDetails(id: string): Promise<VendorBranchDetailsView> {
    const branch = await this.branchesRepository.findOne({ where: { id }, relations: { vendor: true, marketplaceSector: true } });
    if (!branch) {
      throw new NotFoundException('Vendor branch not found.');
    }

    return {
      id: branch.id,
      // The server's own rule for custom requests (also enforced on the cart endpoint): the app only mirrors it.
      allowsCustomRequests: sectorAllowsCustomRequests(branch.marketplaceSector),
      address: branch.address,
      latitude: branch.latitude,
      longitude: branch.longitude,
      isOpen:
        branch.isOpen &&
        !(await branchIdsUnderClosure(this.branchesRepository.manager, [branch.id])).has(branch.id) &&
        isWithinOpeningHours(branch.openingHours),
      openingHours: branch.openingHours,
      ratingAverage: branch.ratingCount > 0 ? branch.ratingSumStars / branch.ratingCount : 0,
      ratingCount: branch.ratingCount,
      vendor: {
        id: branch.vendor.id,
        name: branch.vendor.name,
        nameAr: branch.vendor.nameAr ?? null,
        logoUrl: branch.vendor.logoUrl ?? null,
        coverImageUrl: branch.vendor.coverImageUrl ?? null,
        categoryView: branch.vendor.categoryView ?? 'AUTO',
      },
    };
  }

  /** Owner 2026-12-24: the ids of the store's active "Offers" sections — every item in one carries the offer tag (one small query per page). */
  async offersCategoryIds(vendorBranchId: string): Promise<Set<string>> {
    const rows = await this.categoriesRepository.find({
      select: { id: true },
      where: { vendorBranchId, isActive: true, isOffers: true },
    });
    return new Set(rows.map((r) => r.id));
  }

  async getCategories(vendorBranchId: string): Promise<CustomerCategoryView[]> {
    const categories = await this.categoriesRepository.find({
      where: { vendorBranchId, isActive: true },
      // Same order as the admin menu screen and the store's "All" list.
      order: { isOffers: 'DESC', sortOrder: 'ASC', createdAt: 'DESC' },
    });
    // PD-036, one query for the whole store: which sections have items a customer can see (approved, not deleted), and for a tile without
    // its own picture the first photo in the section's menu order (the same order as the store's list: sort order, then newest first).
    const stats = new Map<string, string | null>();
    if (categories.length > 0) {
      const rows: Array<{ category_id: string; first_photo: string | null }> = await this.productsRepository.query(
        `SELECT category_id,
                (array_agg(image_url ORDER BY sort_order ASC, created_at DESC, id ASC)
                   FILTER (WHERE image_url IS NOT NULL AND image_url <> ''))[1] AS first_photo
           FROM products
          WHERE vendor_branch_id = $1 AND category_id = ANY($2) AND approval_status = 'APPROVED' AND deleted_at IS NULL
          GROUP BY category_id`,
        [vendorBranchId, categories.map((c) => c.id)],
      );
      for (const r of rows) stats.set(r.category_id, r.first_photo);
    }
    return categories.map((c) =>
      Object.assign(c, { tileImageUrl: c.imageUrl || stats.get(c.id) || null, hasItems: stats.has(c.id) }),
    );
  }

  /**
   * CONFIRMED business decisions (Discovery & Ranking — do not
   * reopen):
   *
   * - `categoryId` (Level 2, Vendor ProductCategory) is ALWAYS
   *   re-validated as belonging to the requested `vendorBranchId` —
   *   never trusted from the client. "A ProductCategory from Branch A
   *   must never appear inside Branch B" (already an existing
   *   guarantee elsewhere in this codebase — Offers' own
   *   `AdminOffersService.create()` does the identical check) is
   *   preserved here, not reopened.
   * - `sort=price_asc`/`price_desc` uses `Product.priceMinor` — the
   *   CURRENT, live catalog price — never `OrderItem.unitPriceMinor`/
   *   `finalAmountMinor`/`estimatedAmountMinor` (historical snapshots)
   *   and never an Offer-discounted price (Offers remains untouched).
   *   For a WEIGHT product this is the nominal per-kilogram price —
   *   the same "unit price" concept Weighted Products itself already
   *   established, never an estimated/final line total.
   * - `sort=bestSelling` reads the derived cache — `deliveredQuantityCount`
   *   for a PIECE product, `deliveredWeightGramsCount` for a WEIGHT
   *   one (see Product entity's own comment) — via a single SQL CASE
   *   expression per row (each row is always exactly one pricing
   *   unit, so this never mixes a PIECE row's count with a WEIGHT
   *   row's grams within the SAME row — it only ranks the two
   *   different measures against each other ACROSS rows, which is an
   *   unavoidable consequence of a single "Best Selling" sort column
   *   spanning a menu that can contain both product types; documented
   *   explicitly, not silently assumed).
   * - `sort=highestRated` uses `Product.ratingSumStars/ratingCount`,
   *   gated by the same `HIGHEST_RATED_MINIMUM_RATING_COUNT` (5) —
   *   never mixed with `VendorBranch` ratings (a completely separate
   *   cache on a completely separate entity).
   * - Search: `name`/`nameAr`, case-insensitive substring, 2-character
   *   minimum — identical contract to `MarketplaceVendorsService`'s
   *   own search, applied to Product instead of Vendor.
   */
  async getProducts(
    vendorBranchId: string,
    params: {
      categoryId?: string;
      sort?: ProductSortOption;
      search?: string;
      page?: number;
      limit?: number;
      /** Filters V1. Real `Product.isAvailable` — missing/false never silently becomes available. */
      availableOnly?: boolean;
      /** Filters V1. Real, currently-in-window `Offer` targeting this product/its category/branch-wide — see `hasActiveOfferForProductSql`. */
      hasOffers?: boolean;
      /** Filters V1. `Product.priceMinor` bounds — inclusive, integer minor units. */
      minPriceMinor?: number;
      maxPriceMinor?: number;
    } = {},
  ): Promise<ProductListResult> {
    if (params.minPriceMinor != null && params.maxPriceMinor != null && params.minPriceMinor > params.maxPriceMinor) {
      throw new BadRequestException({
        message: 'minPriceMinor cannot be greater than maxPriceMinor.',
        details: { code: 'INVALID_PRICE_RANGE' },
      });
    }

    if (params.categoryId) {
      const category = await this.categoriesRepository.findOne({
        where: { id: params.categoryId, vendorBranchId },
      });
      if (!category) {
        throw new BadRequestException({
          message: 'This category does not belong to the requested vendor branch.',
          details: { code: 'CATEGORY_BRANCH_MISMATCH' },
        });
      }
    }

    const page = resolvePage(params.page);
    const limit = resolveLimit(params.limit);
    const searchTerm = normalizedSearchTerm(params.search);

    let qb = this.productsRepository
      .createQueryBuilder('product')
      .where('product.vendor_branch_id = :vendorBranchId', { vendorBranchId })
      // R7: a vendor's product Hatly has not approved (PENDING / REJECTED) is never shown to customers, not even as "unavailable".
      .andWhere(`product.approval_status = 'APPROVED'`);

    if (params.categoryId) {
      qb = qb.andWhere('product.category_id = :categoryId', { categoryId: params.categoryId });
    }

    if (searchTerm) {
      qb = qb.andWhere('(product.name ILIKE :term OR product.name_ar ILIKE :term)', { term: `%${searchTerm}%` });
    }

    // Filters V1 additions — all additive, all optional, all real data.
    if (params.availableOnly) {
      qb = qb.andWhere('product.is_available = true');
    }
    if (params.hasOffers) {
      qb = qb.andWhere(isOfferForCustomerSql());
    }
    if (params.minPriceMinor != null) {
      qb = qb.andWhere('product.price_minor >= :minPriceMinor', { minPriceMinor: params.minPriceMinor });
    }
    if (params.maxPriceMinor != null) {
      qb = qb.andWhere('product.price_minor <= :maxPriceMinor', { maxPriceMinor: params.maxPriceMinor });
    }

    switch (params.sort) {
      case 'price_asc':
        qb = qb.orderBy('product.price_minor', 'ASC').addOrderBy('product.id', 'ASC');
        break;
      case 'price_desc':
        qb = qb.orderBy('product.price_minor', 'DESC').addOrderBy('product.id', 'ASC');
        break;
      case 'offers':
        // Filters V1. Same "raw ORDER BY expression, no addSelect needed" reasoning as
        // MarketplaceVendorsService's own `sort=offers` — see that file's comment.
        qb = qb.orderBy(isOfferForCustomerSql(), 'DESC').addOrderBy('product.created_at', 'DESC').addOrderBy('product.id', 'ASC');
        break;
      case 'bestSelling':
        qb = qb
          .orderBy(
            PRODUCT_BEST_SELLING_ORDER_SQL,
            'DESC',
          )
          .addOrderBy('product.id', 'ASC');
        break;
      case 'highestRated':
        qb = qb
          .andWhere('product.rating_count >= :minRatings', { minRatings: HIGHEST_RATED_MINIMUM_RATING_COUNT })
          .orderBy('(product.rating_sum_stars::float / product.rating_count)', 'DESC')
          .addOrderBy('product.rating_count', 'DESC')
          .addOrderBy('product.created_at', 'DESC')
          .addOrderBy('product.id', 'ASC');
        break;
      case 'newest':
        // Owner 2026-12-05: "Newest" is a real choice now (it used to fall back to the menu order).
        qb = qb.orderBy('product.created_at', 'DESC').addOrderBy('product.id', 'ASC');
        break;
      default:
        // The store's own menu order (admin drag to sort, 2026-12-01); untouched menus (all 0) stay newest first.
        // Owner 2026-12-05: the "All" list follows the admin's menu exactly — category by category (in the categories' order), then
        // the items inside each category — instead of mixing the first item of every category, then the second… Items with no
        // category come last.
        qb = qb
          .orderBy(PRODUCT_CATEGORY_ORDER_SQL, 'ASC', 'NULLS LAST')
          .addOrderBy(PRODUCT_CATEGORY_CREATED_SQL, 'DESC', 'NULLS LAST')
          .addOrderBy('product.category_id', 'ASC', 'NULLS LAST')
          .addOrderBy('product.sort_order', 'ASC')
          .addOrderBy('product.created_at', 'DESC')
          .addOrderBy('product.id', 'ASC');
    }

    const [data, total] = await qb
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();

    return { data, page, limit, total };
  }

  /**
   * Extra, ADDITIVE public fields for `GET /products/:id`: the marketplace product identity (only when the
   * catalog product is active — otherwise null, exactly like an unlinked listing) and a small vendor
   * summary. Two small queries; the product entity itself is returned untouched, so no relation (and none
   * of the branch's internal columns) leaks into the existing response.
   */
  async getPublicExtras(product: Product): Promise<{
    catalogProductId: string | null;
    /** All of the product's photos in order, the main one first (owner UAT 2026-11-28, BP-02: the app shows them as a carousel). */
    images: string[];
    vendor: {
      id: string;
      vendorBranchId: string;
      name: string;
      nameAr: string | null;
      logoUrl: string | null;
      branchName: string;
      isOpen: boolean;
      ratingAverage: number;
      ratingCount: number;
    } | null;
  }> {
    const manager = this.productsRepository.manager;
    const [catalogIds, media, rows] = await Promise.all([
      resolvePublicCatalogIds(manager, [product.id]),
      manager.query(
        `SELECT (SELECT v.url FROM media_variants v WHERE v.asset_id = pm.media_asset_id AND v.name IN ('DISPLAY','ORIGINAL')
                  ORDER BY CASE v.name WHEN 'DISPLAY' THEN 0 ELSE 1 END LIMIT 1) AS url
           FROM product_media pm JOIN media_assets a ON a.id = pm.media_asset_id AND a.status = 'ACTIVE'
          WHERE pm.product_id = $1 ORDER BY pm.is_primary DESC, pm.sort_order`,
        [product.id],
      ) as Promise<Array<{ url: string | null }>>,
      manager.query(
        `SELECT b.id AS branch_id, b.name AS branch_name, ${effectiveOpenSql('b')} AS is_open, b.rating_count, b.rating_sum_stars,
                v.id AS vendor_id, v.name AS vendor_name, v.name_ar AS vendor_name_ar, v.logo_url AS vendor_logo_url
           FROM vendor_branches b JOIN vendors v ON v.id = b.vendor_id
          WHERE b.id = $1`,
        [product.vendorBranchId],
      ),
    ]);
    const r = rows[0];
    const images = media.map((m) => m.url).filter((u): u is string => Boolean(u));
    if (images.length === 0 && product.imageUrl) images.push(product.imageUrl);
    return {
      catalogProductId: catalogIds.get(product.id) ?? null,
      images,
      vendor: r
        ? {
            id: r.vendor_id,
            vendorBranchId: r.branch_id,
            name: r.vendor_name,
            nameAr: r.vendor_name_ar ?? null,
            logoUrl: r.vendor_logo_url ?? null,
            branchName: r.branch_name,
            isOpen: r.is_open,
            ratingAverage: Number(r.rating_count) > 0 ? Number(r.rating_sum_stars) / Number(r.rating_count) : 0,
            ratingCount: Number(r.rating_count),
          }
        : null,
    };
  }

  async getProductById(productId: string): Promise<Product> {
    const product = await this.productsRepository.findOne({
      where: { id: productId },
      relations: { options: { values: true } },
      // Owner 2026-12-05: option groups in the order arranged in the admin panel.
      order: { options: OPTION_GROUP_ORDER },
    });
    if (!product || product.approvalStatus !== 'APPROVED') {
      // R7: an unapproved vendor product does not exist for customers.
      throw new NotFoundException('Product not found.');
    }
    return product;
  }

  // ==========================================================
  // PHASE I-A, CHUNK 2 — Admin catalog management.
  // ==========================================================
  // CONFIRMED: `isActive`/`isAvailable` on creation deliberately use
  // each entity's own PRE-EXISTING default (both `true`) rather than
  // inventing a new "starts inactive" rule — Chunk 1's "Vendor/Branch
  // start inactive" decision was explicitly scoped to Vendor/
  // VendorBranch only and says nothing about catalog resources. Not
  // overriding the existing default is the neutral, non-deciding
  // choice; flagged as an open question in the final report, not
  // silently resolved either way.

  private async assertBranchExists(vendorBranchId: string): Promise<void> {
    const branch = await this.branchesRepository.findOne({ where: { id: vendorBranchId } });
    if (!branch) {
      throw new BadRequestException({
        message: 'The specified VendorBranch does not exist.',
        details: { code: 'VENDOR_BRANCH_NOT_FOUND' },
      });
    }
  }

  async adminCreateCategory(dto: CreateProductCategoryDto, manager?: EntityManager): Promise<ProductCategory> {
    await this.assertBranchExists(dto.vendorBranchId);
    const repo = manager ? manager.getRepository(ProductCategory) : this.categoriesRepository;
    return repo.save(
      repo.create({
        vendorBranchId: dto.vendorBranchId,
        name: dto.name,
        nameAr: dto.nameAr ?? null,
        sortOrder: dto.sortOrder ?? 0,
        isOffers: dto.isOffers ?? false,
      }),
    );
  }

  async adminListCategories(vendorBranchId?: string): Promise<ProductCategory[]> {
    return this.categoriesRepository.find({
      where: vendorBranchId ? { vendorBranchId } : {},
      order: { isOffers: 'DESC', sortOrder: 'ASC', createdAt: 'DESC' },
    });
  }

  async adminGetCategory(id: string): Promise<ProductCategory> {
    const category = await this.categoriesRepository.findOne({ where: { id } });
    if (!category) {
      throw new NotFoundException('Product category not found.');
    }
    return category;
  }

  async adminUpdateCategory(id: string, dto: UpdateProductCategoryDto): Promise<ProductCategory> {
    const category = await this.adminGetCategory(id);
    if (dto.name !== undefined) category.name = dto.name;
    if (dto.nameAr !== undefined) category.nameAr = dto.nameAr;
    if (dto.sortOrder !== undefined) category.sortOrder = dto.sortOrder;
    if (dto.isOffers !== undefined) category.isOffers = dto.isOffers;
    return this.categoriesRepository.save(category);
  }

  /**
   * PD-036 (owner 2026-12-12): the category tile's picture. Same boundary as a store logo / product image: JPEG/PNG/WebP only, 5 MB, the
   * stored name comes from the validated type, the provider checks the real bytes, and the row changes only after storage succeeded.
   */
  async adminUploadCategoryImage(
    id: string,
    file: { buffer: Buffer; mimetype: string; size: number },
    uploadedByUserId: string,
  ): Promise<ProductCategory> {
    const category = await this.adminGetCategory(id);
    const extension = CATEGORY_IMAGE_EXTENSIONS[file.mimetype];
    if (!extension) {
      throw new BadRequestException({ message: 'Only JPEG, PNG, or WebP images are allowed.', details: { code: 'UNSUPPORTED_IMAGE_TYPE' } });
    }
    if (file.size > MAX_CATEGORY_IMAGE_BYTES) {
      throw new BadRequestException({ message: 'Image exceeds the maximum allowed size of 5MB.', details: { code: 'IMAGE_TOO_LARGE' } });
    }
    if (!this.uploads) throw new Error('UploadsService is not available');
    const upload = await this.uploads.upload(file.buffer.toString('base64'), `category${extension}`, uploadedByUserId);
    category.imageUrl = upload.url;
    return this.categoriesRepository.save(category);
  }

  /** PD-036: remove the tile picture — the tile goes back to the category's first product photo. */
  async adminRemoveCategoryImage(id: string): Promise<ProductCategory> {
    const category = await this.adminGetCategory(id);
    category.imageUrl = null;
    return this.categoriesRepository.save(category);
  }

  async adminActivateCategory(id: string): Promise<ProductCategory> {
    const category = await this.adminGetCategory(id);
    category.isActive = true;
    return this.categoriesRepository.save(category);
  }

  /**
   * Deactivation only — never a physical delete (would break any
   * existing Product row referencing this category via `categoryId`).
   * Deliberately does NOT cascade to Products in this category — see
   * this method's own scope: Product lifecycle is managed
   * independently, never as an automatic side effect.
   */
  async adminDeactivateCategory(id: string): Promise<ProductCategory> {
    const category = await this.adminGetCategory(id);
    category.isActive = false;
    return this.categoriesRepository.save(category);
  }

  private async assertCategoryBelongsToBranch(categoryId: string, vendorBranchId: string, manager?: EntityManager): Promise<void> {
    // `manager`: read inside the caller's transaction, so a category created earlier in that same transaction (menu import) is visible.
    const category = await (manager ? manager.getRepository(ProductCategory) : this.categoriesRepository).findOne({ where: { id: categoryId } });
    if (!category || category.vendorBranchId !== vendorBranchId) {
      throw new BadRequestException({
        message: 'This category does not belong to the requested vendor branch.',
        details: { code: 'CATEGORY_BRANCH_MISMATCH' },
      });
    }
  }

  async adminCreateProduct(dto: CreateProductDto, opts: { approvalStatus?: Product['approvalStatus']; manager?: EntityManager } = {}): Promise<Product> {
    await this.assertBranchExists(dto.vendorBranchId);
    await this.assertCategoryBelongsToBranch(dto.categoryId, dto.vendorBranchId, opts.manager);

    const { inventoryMode, quantity } = this.resolveInventoryFieldsForCreate(dto.inventoryMode, dto.quantity);

    const repo = opts.manager ? opts.manager.getRepository(Product) : this.productsRepository;
    return repo.save(
      repo.create({
        ...(opts.approvalStatus ? { approvalStatus: opts.approvalStatus } : {}),
        vendorBranchId: dto.vendorBranchId,
        categoryId: dto.categoryId,
        name: dto.name,
        nameAr: dto.nameAr ?? null,
        description: dto.description ?? null,
        descriptionAr: dto.descriptionAr ?? null,
        imageUrl: dto.imageUrl ?? null,
        priceMinor: dto.priceMinor,
        pricingUnit: dto.pricingUnit,
        inventoryMode,
        quantity,
        ...(dto.isAvailable !== undefined ? { isAvailable: dto.isAvailable } : {}),
      }),
    );
  }

  async adminListProducts(vendorBranchId?: string, categoryId?: string): Promise<Array<Product & { photoCount: number }>> {
    const where: Record<string, string> = {};
    if (vendorBranchId) where.vendorBranchId = vendorBranchId;
    if (categoryId) where.categoryId = categoryId;
    const products = await this.productsRepository.find({ where, order: { sortOrder: 'ASC', createdAt: 'DESC' } });
    // Owner request 2026-12-06: how many photos each item has, so items missing photos stand out. One grouped query for the list.
    const counts = new Map<string, number>();
    if (products.length) {
      const rows: Array<{ product_id: string; n: number }> = await this.productsRepository.manager.query(
        `SELECT pm.product_id, count(*)::int AS n
           FROM product_media pm JOIN media_assets a ON a.id = pm.media_asset_id AND a.status = 'ACTIVE'
          WHERE pm.product_id = ANY($1::uuid[])
          GROUP BY pm.product_id`,
        [products.map((p) => p.id)],
      );
      for (const r of rows) counts.set(r.product_id, Number(r.n));
    }
    // An item with only the older single picture (image_url) still has one photo.
    return products.map((p) => Object.assign(p, { photoCount: counts.get(p.id) ?? (p.imageUrl ? 1 : 0) }));
  }

  /**
   * Owner request 2026-12-01: drag to sort a branch's categories. `ids` must be exactly the branch's categories (each once) — if the menu
   * changed meanwhile (another admin added or removed one) the request is refused and the screen reloads, never a half-applied order.
   */
  async adminReorderCategories(vendorBranchId: string, ids: string[]): Promise<ProductCategory[]> {
    await this.categoriesRepository.manager.transaction(async (m) => {
      const rows: Array<{ id: string }> = await m.query(
        `SELECT id FROM product_categories WHERE vendor_branch_id = $1 AND deleted_at IS NULL FOR UPDATE`,
        [vendorBranchId],
      );
      assertSameSet(rows.map((r) => r.id), ids, 'categories');
      await m.query(
        `UPDATE product_categories c SET sort_order = o.ord, updated_at = now()
           FROM unnest($1::uuid[]) WITH ORDINALITY AS o(id, ord) WHERE c.id = o.id`,
        [ids],
      );
    });
    return this.adminListCategories(vendorBranchId);
  }

  /** Same for the products of one category (the order customers see inside that category). */
  async adminReorderProducts(categoryId: string, ids: string[]): Promise<Product[]> {
    await this.productsRepository.manager.transaction(async (m) => {
      const rows: Array<{ id: string }> = await m.query(
        `SELECT id FROM products WHERE category_id = $1 AND deleted_at IS NULL FOR UPDATE`,
        [categoryId],
      );
      assertSameSet(rows.map((r) => r.id), ids, 'products');
      await m.query(
        `UPDATE products p SET sort_order = o.ord, updated_at = now()
           FROM unnest($1::uuid[]) WITH ORDINALITY AS o(id, ord) WHERE p.id = o.id`,
        [ids],
      );
    });
    return this.adminListProducts(undefined, categoryId);
  }

  /**
   * Excel Inventory & Price Management addition: optional `manager`
   * parameter — CONFIRMED smallest safe refactor, per the approved
   * design's own instruction. Every existing caller omits it and gets
   * byte-identical behavior (falls back to `this.productsRepository`,
   * the exact same repository these methods always used). Only the
   * new `ProductExcelImportService` passes a real transactional
   * manager, so all rows in one Excel Apply commit/rollback together.
   */
  async adminGetProduct(id: string, manager?: EntityManager): Promise<Product> {
    const repo = manager ? manager.getRepository(Product) : this.productsRepository;
    const product = await repo.findOne({ where: { id } });
    if (!product) {
      throw new NotFoundException('Product not found.');
    }
    return product;
  }

  /**
   * `categoryId` may be reassigned — but only ever validated to still
   * belong to the product's OWN, unchangeable `vendorBranchId` (read
   * from the existing row, never from the request body) — never a
   * cross-branch move. `pricingUnit` can change since the owner decision of 2026-12-02 (see below: price re-entered, no open orders, not catalog-linked, carts cleared)
   * (see UpdateProductDto's own comment — an open decision, not
   * decided by this implementation).
   */
  async adminUpdateProduct(id: string, dto: UpdateProductDto, manager?: EntityManager, actor?: StockActor): Promise<Product> {
    const repo = manager ? manager.getRepository(Product) : this.productsRepository;
    const product = await this.adminGetProduct(id, manager);

    if (dto.categoryId !== undefined) {
      await this.assertCategoryBelongsToBranch(dto.categoryId, product.vendorBranchId, manager);
      product.categoryId = dto.categoryId;
    }
    if (dto.name !== undefined) product.name = dto.name;
    if (dto.nameAr !== undefined) product.nameAr = dto.nameAr;
    if (dto.description !== undefined) product.description = dto.description;
    if (dto.descriptionAr !== undefined) product.descriptionAr = dto.descriptionAr;
    if (dto.imageUrl !== undefined) product.imageUrl = dto.imageUrl;
    if (dto.priceMinor !== undefined) product.priceMinor = dto.priceMinor;

    // Owner decision 2026-12-02: the unit (piece / per kg) can change. The old price and stock mean something else in the new unit,
    // so both must be given again; customers' carts drop the product (a cart line saved in pieces cannot be priced per kg).
    const unitChanges = dto.pricingUnit !== undefined && dto.pricingUnit !== product.pricingUnit;
    if (unitChanges) {
      if (dto.priceMinor === undefined) {
        throw new BadRequestException({ message: 'Changing piece / per kg needs the new price in the same save.', details: { code: 'PRICE_REQUIRED_FOR_UNIT_CHANGE' } });
      }
      if ((dto.inventoryMode ?? product.inventoryMode) === InventoryMode.TRACKED && dto.quantity === undefined) {
        throw new BadRequestException({ message: 'Changing piece / per kg needs the new stock quantity (pieces, or kg for per kg) in the same save.', details: { code: 'QUANTITY_REQUIRED_FOR_UNIT_CHANGE' } });
      }
      const db = manager ?? this.productsRepository.manager;
      // A shared catalog card shows one unit for every store's listing: unlink the listing first.
      const [linked] = await db.query(`SELECT 1 FROM products WHERE id = $1 AND catalog_product_id IS NOT NULL`, [id]);
      if (linked) {
        throw new BadRequestException({ message: 'This product is linked to a shared catalog item, which has one unit for every store. Unlink it from the catalog first, then change piece / per kg.', details: { code: 'PRICING_UNIT_LOCKED' } });
      }
      // An unfinished order holds the product in the old unit; cancelling it would put stock back in the wrong unit.
      const [open] = await db.query(
        `SELECT 1 FROM order_items oi JOIN order_vendor_segments s ON s.id = oi.order_vendor_segment_id
          WHERE oi.product_id = $1 AND s.status NOT IN ('DELIVERED', 'CANCELLED', 'FAILED_DELIVERY', 'COLLECTED', 'REJECTED') LIMIT 1`,
        [id],
      );
      if (open) {
        throw new BadRequestException({ message: 'An unfinished order includes this product. Change piece / per kg after its orders are delivered or cancelled.', details: { code: 'UNIT_CHANGE_OPEN_ORDERS' } });
      }
      product.pricingUnit = dto.pricingUnit!;
    }

    if (dto.inventoryMode !== undefined || dto.quantity !== undefined) {
      const { inventoryMode, quantity } = this.resolveInventoryFieldsForUpdate(product, dto.inventoryMode, dto.quantity);
      product.inventoryMode = inventoryMode;
      product.quantity = quantity;
    }
    // CONFIRMED (Chunk 12A): isAvailable is never touched here, by
    // inventory changes or otherwise in this method — its own
    // dedicated activate/deactivate endpoints remain the only way to
    // change it, and a manually-disabled state is never silently
    // overwritten by an inventory update.

    const stockChanges = dto.inventoryMode !== undefined || dto.quantity !== undefined;
    if ((actor && stockChanges) || unitChanges) {
      return repo.manager.transaction(async (m) => {
        // The stock ledger (a trigger on `products`) records who changed the quantity and why — the context is set in the same transaction.
        if (actor && stockChanges) await setStockContext(m, { reason: actor.reason ?? 'MANUAL_ADJUSTMENT', actorUserId: actor.userId, actorRole: actor.role, note: actor.note });
        const saved = await m.getRepository(Product).save(product);
        if (unitChanges) await removeProductFromCarts(m, product.id);
        return saved;
      });
    }
    return repo.save(product);
  }

  /**
   * CHUNK 12A (Inventory Foundation — CONFIRMED business decisions, do
   * not reopen). `undefined` inventoryMode defaults to OPEN; OPEN
   * always normalizes quantity to null regardless of what was passed
   * (create-time symmetry with the update-time OPEN normalization
   * rule); TRACKED requires an explicit, non-null quantity — DTO-level
   * `@IsInt()`/`@Min(0)` already covers type/range, this only adds the
   * "required when TRACKED" cross-field rule DTOs can't express
   * declaratively.
   */
  private resolveInventoryFieldsForCreate(
    inventoryModeInput: InventoryMode | undefined,
    quantityInput: number | undefined,
  ): { inventoryMode: InventoryMode; quantity: number | null } {
    const inventoryMode = inventoryModeInput ?? InventoryMode.OPEN;

    if (inventoryMode === InventoryMode.TRACKED) {
      if (quantityInput === undefined || quantityInput === null) {
        throw new BadRequestException({
          message: 'A TRACKED product requires a quantity.',
          details: { code: 'TRACKED_QUANTITY_REQUIRED' },
        });
      }
      return { inventoryMode, quantity: quantityInput };
    }

    return { inventoryMode: InventoryMode.OPEN, quantity: null };
  }

  /**
   * Same OPEN/TRACKED rules as create, applied as a transition against
   * the product's CURRENT state. Excel Inventory & Price Management:
   * this now delegates to the extracted, exported, pure
   * `resolveInventoryFieldsForUpdate` (resolve-inventory-fields.ts) —
   * CONFIRMED zero behavior change, same logic, just callable from
   * `ProductExcelImportService` too without a second implementation.
   */
  private resolveInventoryFieldsForUpdate(
    product: Product,
    inventoryModeInput: InventoryMode | undefined,
    quantityInput: number | undefined,
  ): { inventoryMode: InventoryMode; quantity: number | null } {
    return resolveInventoryFieldsForUpdateShared(product, inventoryModeInput, quantityInput);
  }

  async adminActivateProduct(id: string, manager?: EntityManager): Promise<Product> {
    const repo = manager ? manager.getRepository(Product) : this.productsRepository;
    const product = await this.adminGetProduct(id, manager);
    product.isAvailable = true;
    if (product.approvalStatus && product.approvalStatus !== 'APPROVED') {
      // R7: only Hatly reaches this for an unapproved product — making it available is the approval.
      await approveOnHatlyActivation(repo.manager, id);
      product.approvalStatus = 'APPROVED';
    }
    return repo.save(product);
  }

  /**
   * Deactivation (`isAvailable = false`) only — never a physical
   * delete, and never touches `VendorBranch.isActive` or the parent
   * `ProductCategory` as a side effect.
   */
  async adminDeactivateProduct(id: string, manager?: EntityManager): Promise<Product> {
    const repo = manager ? manager.getRepository(Product) : this.productsRepository;
    const product = await this.adminGetProduct(id, manager);
    product.isAvailable = false;
    return repo.save(product);
  }

  /**
   * Tracked Inventory Order-Time Enforcement — "Set Inventory to
   * Zero". Deliberately a dedicated, explicitly-named operation (not
   * routed through `adminUpdateProduct`'s generic
   * `resolveInventoryFieldsForUpdate`) — CONFIRMED per this chunk's
   * own instruction. Only ever touches `quantity`; `inventoryMode`,
   * `isAvailable`, `categoryId`, `pricingUnit`, and everything else on
   * the row are left completely untouched — CONFIRMED, no automatic
   * `isAvailable` change, matching the Inventory Foundation's own
   * closed decision not to auto-derive availability from stock.
   * Rejected outright for an OPEN product — there is no "inventory"
   * to zero out for one, and silently no-op'ing would be misleading.
   */
  async adminSetInventoryToZero(id: string, actor?: StockActor): Promise<Product> {
    const product = await this.adminGetProduct(id);
    if (product.inventoryMode !== InventoryMode.TRACKED) {
      throw new BadRequestException({
        message: 'Only a TRACKED product has inventory to set to zero.',
        details: { code: 'PRODUCT_NOT_TRACKED' },
      });
    }
    product.quantity = 0;
    if (actor) {
      return this.productsRepository.manager.transaction(async (m) => {
        await setStockContext(m, { reason: 'SET_TO_ZERO', actorUserId: actor.userId, actorRole: actor.role });
        return m.getRepository(Product).save(product);
      });
    }
    return this.productsRepository.save(product);
  }
}

/**
 * Filters V1. Mirrors `OfferConsumptionService.resolveActiveOffersForProducts`'s own targeting rule
 * exactly (branch-wide when an offer has no product/category targeting rows at all; otherwise a
 * specific-product or specific-category match), expressed as SQL instead of an in-memory Set — this
 * is a boolean presence filter/sort key, never a "which offer / best offer" resolution, so it doesn't
 * need that method's FLASH_SALE-vs-SUBTOTAL_DISCOUNT "best offer wins" logic at all. Hand-written raw
 * SQL (not TypeORM's own query builder for these tables), so soft-delete (`deleted_at IS NULL`) is
 * spelled out explicitly here rather than relying on TypeORM's automatic scoping.
 */
export function hasActiveOfferForProductSql(): string {
  return `EXISTS (
    SELECT 1 FROM offers o
    WHERE o.vendor_branch_id = product.vendor_branch_id
      AND o.is_active = true
      AND o.deleted_at IS NULL
      AND o.start_at <= now()
      AND o.end_at > now()
      AND (
        (
          NOT EXISTS (SELECT 1 FROM offer_products op WHERE op.offer_id = o.id)
          AND NOT EXISTS (SELECT 1 FROM offer_categories oc WHERE oc.offer_id = o.id)
        )
        OR EXISTS (SELECT 1 FROM offer_products op2 WHERE op2.offer_id = o.id AND op2.product_id = product.id)
        OR EXISTS (SELECT 1 FROM offer_categories oc2 WHERE oc2.offer_id = o.id AND oc2.product_category_id = product.category_id)
      )
  )`;
}

/** PD-058: the product sits in its store's active "Offers" section (an offer by placement, at its own price — no discount). */
export function inOffersSectionSql(): string {
  return `EXISTS (SELECT 1 FROM product_categories osc WHERE osc.id = product.category_id AND osc.is_offers = true AND osc.is_active = true AND osc.deleted_at IS NULL)`;
}

/** The customer "Offers" filter / sort (`hasOffers=true`, `sort=offers`): a real offer, or the store's Offers section (PD-058). */
export function isOfferForCustomerSql(): string {
  return `(${hasActiveOfferForProductSql()} OR ${inOffersSectionSql()})`;
}

/** A reorder must name exactly the current items, each once — otherwise the menu changed meanwhile: refuse, the screen reloads. */
/** The product's menu category position, as the admin arranged the categories (sort order, then newest category first). */
/** Menu order of the product's section; PD-058: an "Offers" section comes before every other section. */
export const PRODUCT_CATEGORY_ORDER_SQL = '(SELECT (CASE WHEN c.is_offers THEN 0 ELSE 1 END)::bigint * 4294967296 + c.sort_order FROM product_categories c WHERE c.id = product.category_id)';
export const PRODUCT_CATEGORY_CREATED_SQL = '(SELECT c.created_at FROM product_categories c WHERE c.id = product.category_id)';

export function assertSameSet(current: string[], requested: string[], what: string): void {
  const a = new Set(current);
  const b = new Set(requested);
  if (current.length === 0) throw new NotFoundException(`No ${what} to reorder.`);
  if (b.size !== requested.length || a.size !== b.size || [...b].some((id) => !a.has(id))) {
    throw new BadRequestException(`The menu changed meanwhile — reload and try again (the order must list every one of its ${what}, once).`);
  }
}

/** Removes one product from every open cart (and a store group left empty by it). Placed orders are never touched. */
export async function removeProductFromCarts(m: EntityManager, productId: string): Promise<number> {
  const rows: Array<{ id: string; cart_vendor_group_id: string }> = returned(await m.query(`DELETE FROM cart_items WHERE product_id = $1 RETURNING id, cart_vendor_group_id`, [productId]));
  const groups = [...new Set(rows.map((r) => r.cart_vendor_group_id).filter(Boolean))];
  if (groups.length > 0) {
    await m.query(`DELETE FROM cart_vendor_groups g WHERE g.id = ANY($1::uuid[]) AND NOT EXISTS (SELECT 1 FROM cart_items i WHERE i.cart_vendor_group_id = g.id)`, [groups]);
  }
  return rows.length;
}
