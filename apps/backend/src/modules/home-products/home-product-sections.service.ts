import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { MarketplaceVendorsService, MarketplaceVendorView } from '../sectors/marketplace-vendors.service';
import { SectorsService } from '../sectors/sectors.service';
import { ActiveOfferSummary, OfferConsumptionService } from '../offers/offer-consumption.service';
import { hasActiveOfferForProductSql } from '../products/products.service';
import { CacheSource, HomeSectionsCache } from './home-sections.cache';
import {
  HOME_PRODUCT_SECTIONS_CONTRACT_VERSION,
  HOME_SECTION_IDS,
  HomeProductSectionsResponse,
  HomeProductView,
  HomeSectionId,
  HomeSectionResult,
} from './home-product-sections.types';

/** Same numbers the Customer app used when it composed Home itself (`home_content_config.dart`) — the section meanings do not change. */
export const HOME_SECTOR_FANOUT = 3;
export const HOME_SOURCE_VENDORS = 6;
export const HOME_PRODUCTS_PER_VENDOR = 3;
export const HOME_MAX_ENTRIES = 10;
export const HOME_NEW_PRODUCT_WINDOW_DAYS = 30;
/** PD-058: "Most ordered" counts the delivered orders of the last 30 days, across every store. */
export const HOME_MOST_ORDERED_WINDOW_DAYS = 30;
/** PD-058: the Offers row (it is long on purpose — every store's offers); "See all" uses the FULL limits below. */
export const HOME_MAX_OFFER_ENTRIES = 30;
export const HOME_FULL_PRODUCTS_PER_VENDOR = 50;
export const HOME_FULL_MAX_ENTRIES = 300;
export const HOME_MAX_RECOMMENDED = 20;
export const HOME_MAX_NEW_STORES = 10;
const OFFER_RESOLUTION_CONCURRENCY = 3;

interface StoreRef {
  id: string;
  name: string;
  nameAr: string | null;
}

interface Sources {
  /** The "Featured stores" row — unchanged: the best-rated stores of the first three sectors. */
  vendors: MarketplaceVendorView[];
  /** PD-058: every store customers can open (in the admin-arranged order) — what the product rows draw from. */
  stores: StoreRef[];
  /** PD-058: the admin's "Recommended" stores, in the order set. */
  recommended: MarketplaceVendorView[];
  /** PD-058: the newest stores across EVERY sector (Explore's "New on Hatly"), newest first. */
  newStores: MarketplaceVendorView[];
}
type OkSection = Extract<HomeSectionResult, { status: 'OK' }>;

export type CacheOutcome = 'HIT' | 'MISS' | 'BYPASS';

interface ProductRow {
  id: string;
  vendor_branch_id: string;
  category_id: string;
  name: string;
  name_ar: string | null;
  description: string | null;
  description_ar: string | null;
  image_url: string | null;
  price_minor: string;
  is_available: boolean;
  pricing_unit: string;
  inventory_mode: string;
  quantity: number | null;
  delivered_quantity_count: string;
  delivered_weight_grams_count: string;
  created_at: Date;
  in_offers_category: boolean;
  recent_orders: string | null;
}

const BASE_COLUMNS = `product.id, product.vendor_branch_id, product.category_id, product.name, product.name_ar, product.description,
  product.description_ar, product.image_url, product.price_minor, product.is_available, product.pricing_unit, product.inventory_mode,
  product.quantity, product.delivered_quantity_count, product.delivered_weight_grams_count, product.created_at,
  COALESCE((SELECT c.is_offers AND c.is_active AND c.deleted_at IS NULL FROM product_categories c WHERE c.id = product.category_id), false) AS in_offers_category`;

/**
 * ONE answer to "what do the Home rows contain" (`GET /home/product-sections`). PD-058 (owner 2026-12-24):
 *   Featured stores = unchanged: the first 3 active sectors' stores, ranked by rating count, rating, name, at most 6;
 *   Recommended     = the stores the admin chose, in the order set (a separate row);
 *   product rows    = drawn from EVERY store customers can open (not only the featured six): Offers (a valid offer, or the store's
 *                     "Offers" section), Most ordered (delivered orders of the last 30 days), New (created in the last 30 days);
 *                     each item carries its store's name. `full=true` gives the longer list behind "See all".
 * The per-store top N is ONE window-function query per section; active offers are resolved once per store for the union of the
 * sections' products, with bounded concurrency. Sections are cached separately (HomeSectionsCache), so a section that fails is reported
 * as an ERROR section while the others are still served.
 */
@Injectable()
export class HomeProductSectionsService {
  private readonly logger = new Logger(HomeProductSectionsService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly sectorsService: SectorsService,
    private readonly marketplaceVendorsService: MarketplaceVendorsService,
    private readonly offerConsumptionService: OfferConsumptionService,
    private readonly cache: HomeSectionsCache,
  ) {}

  async getSections(params: { sections?: HomeSectionId[]; deliveryZoneId?: string; full?: boolean } = {}): Promise<{ response: HomeProductSectionsResponse; cache: CacheOutcome }> {
    const requested = HOME_SECTION_IDS.filter((id) => !params.sections || params.sections.includes(id));
    const scopeKey = params.deliveryZoneId ?? 'all';
    const full = params.full === true;
    // `s2`: the PD-058 shape (all stores, recommended, store names) — never read a value cached by the previous release.
    const prefix = `home:sections:v${HOME_PRODUCT_SECTIONS_CONTRACT_VERSION}:s2:e${await this.cache.epoch()}:${scopeKey}`;
    const sectionPrefix = full ? `${prefix}:full` : prefix;
    const sources: CacheSource[] = [];

    let sourcesValue: Sources;
    try {
      const resolved = await this.cache.getOrCompute<Sources>(`${prefix}:sources`, () => this.computeSources(params.deliveryZoneId));
      sources.push(resolved.source);
      sourcesValue = resolved.value;
    } catch (error) {
      this.logger.error(`Home sources unavailable: ${(error as Error).message}`);
      return { response: this.assemble(params.deliveryZoneId, { vendors: [], stores: [], recommended: [], newStores: [] }, requested.map((id) => this.errorSection(id))), cache: 'MISS' };
    }

    // Learn which sections are not cached; those are computed TOGETHER (one pass shares the offer resolution), each cached on its own.
    const keyOf = (id: HomeSectionId) => `${sectionPrefix}:${id}`;
    const peeked = await Promise.all(requested.map((id) => this.cache.peek<HomeSectionResult>(keyOf(id))));
    const missing = requested.filter((_, index) => peeked[index] === null);
    let batch: Promise<Map<HomeSectionId, HomeSectionResult>> | undefined;
    const results = await Promise.all(
      requested.map(async (id): Promise<HomeSectionResult> => {
        try {
          const resolved = await this.cache.getOrCompute<HomeSectionResult>(
            keyOf(id),
            async () => {
              batch ??= this.computeSections(missing.length > 0 ? missing : [id], sourcesValue.stores, full);
              return (await batch).get(id) ?? this.errorSection(id);
            },
            { cacheable: (value) => value.status === 'OK' },
          );
          sources.push(resolved.source);
          return resolved.value;
        } catch (error) {
          this.logger.error(`Home section ${id} unavailable: ${(error as Error).message}`);
          return this.errorSection(id);
        }
      }),
    );

    const outcome: CacheOutcome = sources.includes('BYPASS') ? 'BYPASS' : sources.every((s) => s === 'CACHE') ? 'HIT' : 'MISS';
    return { response: this.assemble(params.deliveryZoneId, sourcesValue, results), cache: outcome };
  }

  private assemble(zoneId: string | undefined, sources: Sources, sections: HomeSectionResult[]): HomeProductSectionsResponse {
    return {
      contractVersion: HOME_PRODUCT_SECTIONS_CONTRACT_VERSION,
      generatedAt: new Date().toISOString(),
      scope: { deliveryZoneId: zoneId ?? null },
      vendors: sources.vendors,
      recommended: sources.recommended,
      newStores: sources.newStores,
      sections,
    };
  }

  private errorSection(id: HomeSectionId): HomeSectionResult {
    return { id, status: 'ERROR', code: 'SECTION_UNAVAILABLE', products: [] };
  }

  // ---- source vendors --------------------------------------------------------------------------------------------------------------

  private async computeSources(deliveryZoneId?: string): Promise<Sources> {
    const sectors = [...(await this.sectorsService.listActiveForCustomers())]
      .sort((a, b) => a.sortOrder - b.sortOrder || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      .slice(0, HOME_SECTOR_FANOUT);
    const lists = await Promise.all(
      sectors.map((sector) =>
        this.marketplaceVendorsService
          .listBySector(sector.id, deliveryZoneId ? { deliveryZoneId } : {})
          .then((result) => result.data)
          // one sector failing degrades to nothing for that sector, exactly as the app did
          .catch((error) => {
            this.logger.warn(`Home vendor list for sector ${sector.id} failed: ${(error as Error).message}`);
            return [] as MarketplaceVendorView[];
          }),
      ),
    );
    const seen = new Set<string>();
    const unique = lists.flat().filter((v) => firstTime(seen, v.id));
    unique.sort(
      (a, b) =>
        b.ratingCount - a.ratingCount ||
        b.ratingAverage - a.ratingAverage ||
        (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
    );

    // PD-058: every store customers can open, and the admin's Recommended row (one branch per store: the first in the arranged order).
    const all = await this.marketplaceVendorsService.listAllVisible(deliveryZoneId);
    const recommendedSeen = new Set<string>();
    const recommended = all
      .filter((v) => v.recommendedOrder != null)
      .sort((a, b) => (a.recommendedOrder as number) - (b.recommendedOrder as number))
      .filter((v) => firstTime(recommendedSeen, v.vendorId))
      .slice(0, HOME_MAX_RECOMMENDED)
      .map(({ recommendedOrder: _order, createdAt: _created, ...view }) => view);
    const newSeen = new Set<string>();
    const newStores = [...all]
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? -1 : 1))
      .filter((v) => firstTime(newSeen, v.vendorId))
      .slice(0, HOME_MAX_NEW_STORES)
      .map(({ recommendedOrder: _order, createdAt: _created, ...view }) => view);
    return {
      vendors: unique.slice(0, HOME_SOURCE_VENDORS),
      stores: all.map((v) => ({ id: v.id, name: v.name, nameAr: v.nameAr })),
      recommended,
      newStores,
    };
  }

  // ---- sections --------------------------------------------------------------------------------------------------------------------

  private async computeSections(ids: HomeSectionId[], stores: StoreRef[], full: boolean): Promise<Map<HomeSectionId, HomeSectionResult>> {
    const out = new Map<HomeSectionId, HomeSectionResult>();
    const branchIds = stores.map((v) => v.id);
    const storeById = new Map(stores.map((v) => [v.id, v]));
    if (branchIds.length === 0) {
      for (const id of ids) out.set(id, { id, status: 'OK', products: [] });
      return out;
    }

    // 1. one query per section: every source vendor's top 3
    const perSection = new Map<HomeSectionId, Map<string, ProductRow[]>>();
    await Promise.all(
      ids.map(async (id) => {
        try {
          perSection.set(id, await this.topPerBranch(id, branchIds, full ? HOME_FULL_PRODUCTS_PER_VENDOR : HOME_PRODUCTS_PER_VENDOR));
        } catch (error) {
          this.logger.error(`Home section ${id} query failed: ${(error as Error).message}`);
          out.set(id, this.errorSection(id));
        }
      }),
    );

    // 2. active offers, resolved once per vendor for the union of the products of the sections still in play
    const unionByBranch = new Map<string, Map<string, ProductRow>>();
    for (const byBranch of perSection.values()) {
      for (const [branchId, rows] of byBranch) {
        const bucket = unionByBranch.get(branchId) ?? new Map<string, ProductRow>();
        for (const row of rows) bucket.set(row.id, row);
        unionByBranch.set(branchId, bucket);
      }
    }
    const offers = new Map<string, ActiveOfferSummary>();
    try {
      await mapWithConcurrency([...unionByBranch.entries()], OFFER_RESOLUTION_CONCURRENCY, async ([branchId, rows]) => {
        const resolved = await this.offerConsumptionService.resolveActiveOffersForProducts({
          vendorBranchId: branchId,
          products: [...rows.values()].map((r) => ({ productId: r.id, categoryId: r.category_id, priceMinor: Number(r.price_minor), pricingUnit: r.pricing_unit })),
        });
        for (const [productId, offer] of resolved) offers.set(productId, offer);
      });
    } catch (error) {
      this.logger.error(`Home offer resolution failed: ${(error as Error).message}`);
      for (const id of perSection.keys()) out.set(id, this.errorSection(id));
      return out;
    }

    // 3. each section's definition, interleaved over the vendors in ranked order
    const now = Date.now();
    for (const [id, byBranch] of perSection) {
      const lists = branchIds.map((branchId) => (byBranch.get(branchId) ?? []).map((row) => this.toView(row, offers.get(row.id) ?? null, storeById.get(branchId))));
      out.set(id, { id, status: 'OK', products: this.compose(lists, id, now, full) });
    }
    return out;
  }

  /**
   * `ROW_NUMBER() OVER (PARTITION BY branch ...) <= perVendor` over every store, in one statement per section (PD-058):
   *  - MOST_ORDERED: ranked by the delivered orders of the last 30 days that included the item (a cancelled store part or an item taken
   *    off the order does not count) — so the row follows what customers buy now, not all-time totals;
   *  - NEW: created in the last 30 days, newest first;
   *  - OFFERS: a currently valid offer, or the store's "Offers" section (offers by placement), newest first (so a store's real discounts
   *    are not pushed out of the Home row by its Offers-section items).
   * Only items customers can see: approved (R7), not deleted, available.
   */
  private async topPerBranch(id: HomeSectionId, branchIds: string[], perVendor: number): Promise<Map<string, ProductRow[]>> {
    const visible = `product.vendor_branch_id = ANY($1::uuid[]) AND product.deleted_at IS NULL AND product.is_available = true AND product.approval_status = 'APPROVED'`;
    let sql: string;
    if (id === 'MOST_ORDERED') {
      sql = `WITH recent AS (
               SELECT oi.product_id, COUNT(DISTINCT o.id) AS n
                 FROM orders o
                 JOIN order_vendor_segments s ON s.order_id = o.id
                 JOIN order_items oi ON oi.order_vendor_segment_id = s.id
                WHERE o.status = 'DELIVERED' AND o.created_at >= now() - interval '${HOME_MOST_ORDERED_WINDOW_DAYS} days'
                  AND s.status <> 'CANCELLED' AND s.vendor_branch_id = ANY($1::uuid[])
                  AND oi.product_id IS NOT NULL AND oi.removed_at IS NULL
                GROUP BY oi.product_id)
             SELECT ranked.* FROM (
               SELECT ${BASE_COLUMNS}, recent.n AS recent_orders,
                      ROW_NUMBER() OVER (PARTITION BY product.vendor_branch_id ORDER BY recent.n DESC, product.id ASC) AS rn
                 FROM products product JOIN recent ON recent.product_id = product.id
                WHERE ${visible}
             ) ranked WHERE ranked.rn <= $2 ORDER BY ranked.vendor_branch_id, ranked.rn`;
    } else if (id === 'NEW') {
      sql = `SELECT ranked.* FROM (
               SELECT ${BASE_COLUMNS}, NULL::bigint AS recent_orders,
                      ROW_NUMBER() OVER (PARTITION BY product.vendor_branch_id ORDER BY product.created_at DESC, product.id ASC) AS rn
                 FROM products product
                WHERE ${visible} AND product.created_at >= now() - interval '${HOME_NEW_PRODUCT_WINDOW_DAYS} days'
             ) ranked WHERE ranked.rn <= $2 ORDER BY ranked.vendor_branch_id, ranked.rn`;
    } else {
      const inOffersSection = `EXISTS (SELECT 1 FROM product_categories c WHERE c.id = product.category_id AND c.is_offers = true AND c.is_active = true AND c.deleted_at IS NULL)`;
      sql = `SELECT ranked.* FROM (
               SELECT ${BASE_COLUMNS}, NULL::bigint AS recent_orders,
                      ROW_NUMBER() OVER (PARTITION BY product.vendor_branch_id ORDER BY product.created_at DESC, product.id ASC) AS rn
                 FROM products product
                WHERE ${visible} AND (${hasActiveOfferForProductSql()} OR ${inOffersSection})
             ) ranked WHERE ranked.rn <= $2 ORDER BY ranked.vendor_branch_id, ranked.rn`;
    }
    const rows: Array<ProductRow & { rn: string }> = await this.dataSource.query(sql, [branchIds, perVendor]);
    const byBranch = new Map<string, ProductRow[]>();
    for (const row of rows) byBranch.set(row.vendor_branch_id, [...(byBranch.get(row.vendor_branch_id) ?? []), row]);
    return byBranch;
  }

  /**
   * PD-058: Most ordered and New are ranked across ALL stores (most orders / newest first), at most 3 items of one store in the Home row so
   * one store does not fill it; Offers are taken in turn from each store (in the admin-arranged store order) so every store's offers show.
   */
  private compose(perVendor: HomeProductView[][], id: HomeSectionId, now: number, full: boolean): HomeProductView[] {
    const qualifies = (p: HomeProductView): boolean => {
      if (id === 'OFFERS') return p.activeOffer !== null || p.inOffersCategory;
      if (id === 'MOST_ORDERED') return (p.recentOrderCount ?? 0) > 0;
      const age = now - new Date(p.createdAt).getTime();
      return age >= 0 && age < HOME_NEW_PRODUCT_WINDOW_DAYS * 24 * 3600_000;
    };
    const max = full ? HOME_FULL_MAX_ENTRIES : id === 'OFFERS' ? HOME_MAX_OFFER_ENTRIES : HOME_MAX_ENTRIES;
    const seen = new Set<string>();
    const out: HomeProductView[] = [];
    if (id === 'OFFERS') {
      const longest = perVendor.reduce((m, l) => Math.max(m, l.length), 0);
      for (let i = 0; i < longest && out.length < max; i++) {
        for (const list of perVendor) {
          const product = list[i];
          if (!product || !qualifies(product) || !firstTime(seen, product.id)) continue;
          out.push(product);
          if (out.length >= max) break;
        }
      }
      return out;
    }
    const ranked = perVendor.flat().filter(qualifies);
    ranked.sort((a, b) =>
      id === 'MOST_ORDERED'
        ? (b.recentOrderCount ?? 0) - (a.recentOrderCount ?? 0) || (a.id < b.id ? -1 : 1)
        : new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime() || (a.id < b.id ? -1 : 1),
    );
    for (const product of ranked) {
      if (out.length >= max) break;
      if (!firstTime(seen, product.id)) continue;
      out.push(product);
    }
    return out;
  }

  private toView(row: ProductRow, activeOffer: ActiveOfferSummary | null, store?: StoreRef): HomeProductView {
    return {
      id: row.id,
      vendorBranchId: row.vendor_branch_id,
      categoryId: row.category_id,
      name: row.name,
      nameAr: row.name_ar ?? null,
      description: row.description ?? null,
      descriptionAr: row.description_ar ?? null,
      imageUrl: row.image_url ?? null,
      priceMinor: Number(row.price_minor),
      isAvailable: row.is_available,
      pricingUnit: row.pricing_unit,
      inventoryMode: row.inventory_mode,
      quantity: row.quantity ?? null,
      deliveredQuantityCount: Number(row.delivered_quantity_count),
      deliveredWeightGramsCount: Number(row.delivered_weight_grams_count),
      createdAt: new Date(row.created_at).toISOString(),
      activeOffer,
      vendorName: store?.name ?? '',
      vendorNameAr: store?.nameAr ?? null,
      inOffersCategory: row.in_offers_category === true,
      recentOrderCount: row.recent_orders == null ? null : Number(row.recent_orders),
    };
  }
}

/** True the first time `key` is seen (`Set.add` returns the set itself, so it cannot be used as the test). */
function firstTime(seen: Set<string>, key: string): boolean {
  if (seen.has(key)) return false;
  seen.add(key);
  return true;
}

/** Runs `fn` over `items` with at most `limit` in flight; rejects with the first failure. */
async function mapWithConcurrency<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++];
      await fn(item);
    }
  });
  await Promise.all(workers);
}

export type { OkSection };
