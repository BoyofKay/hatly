import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, EntityManager, In } from 'typeorm';
import { Offer } from './entities/offer.entity';
import { OfferProduct } from './entities/offer-product.entity';
import type { OfferProductPriceDto } from './dto/create-offer.dto';
import { OfferCategory } from './entities/offer-category.entity';
import { Product } from '../products/entities/product.entity';
import { ProductCategory } from '../products/entities/product-category.entity';
import { DiscountType } from './discount-type.enum';
import { OfferFundedBy, OfferMechanism } from './offer-mechanism.enum';
import { CreateOfferDto } from './dto/create-offer.dto';

/**
 * FINAL DECISION: Admin-only (no Vendor-facing Offer endpoint or
 * permission exists anywhere - see AdminOffersController's own
 * comment). CONFIRMED: changing an Offer must never rewrite an
 * already-created Order - nothing here ever touches OrderItem's
 * offer snapshot columns or OfferConsumption rows; those are written
 * exclusively by OfferConsumptionService at order-creation time.
 *
 * Offers - Final System (mechanism split). create() now validates the
 * mechanism/field combination explicitly (SUBTOTAL_DISCOUNT requires
 * discountType/discountValue and forbids specialPriceMinor; FLASH_SALE
 * requires specialPriceMinor and forbids discountType/discountValue/
 * minimumEligibleSubtotalMinor/maximumDiscountMinor), and enforces
 * mutual exclusion (decision 6: a product must never be targeted by
 * both an active FLASH_SALE and an active SUBTOTAL_DISCOUNT at the
 * same time) by resolving the new offer's target product set and
 * checking for any overlapping active offer of the OPPOSITE mechanism.
 */
/** An offer with its targets and (PD-056) each product's own flash-sale price or % off. */
export type OfferView = Offer & { productIds: string[]; categoryIds: string[]; productPrices: OfferProductPriceDto[] };

@Injectable()
export class AdminOffersService {
  constructor(private readonly dataSource: DataSource) {}

  async create(dto: CreateOfferDto): Promise<Offer> {
    return this.save(dto);
  }

  /**
   * Owner decision 2026-12-02 ("everything must be editable"): an offer's rules can be edited. The edit goes through exactly the
   * checks a new offer gets (mechanism fields, store-only targets, no clash with the other mechanism, unique coupon), the offer itself
   * excluded. Before its first use everything can change; once used, the kind of offer (mechanism), percent-vs-fixed and the store stay
   * (that would be a different offer — clone it), and everything else applies to future orders only (each order keeps its own discount).
   */
  async updateRules(id: string, input: Partial<CreateOfferDto>): Promise<OfferView> {
    const current = await this.getOne(id);
    // Checked inside the save transaction with the offer row locked, so a checkout cannot record the first use in between.
    const guard = async (m: EntityManager) => {
      await m.query(`SELECT id FROM offers WHERE id = $1 FOR UPDATE`, [id]);
      const [{ n }] = await m.query(`SELECT count(*)::int AS n FROM offer_consumptions WHERE offer_id = $1`, [id]);
      if (n === 0) return;
      const changes = (k: keyof CreateOfferDto, cur: unknown) => input[k] !== undefined && (input[k] ?? null) !== (cur ?? null);
      // once used: the kind of offer, percent-vs-fixed, the store, the start and the coupon customers already hold stay fixed
      const locked: string[] = (['mechanism', 'discountType', 'vendorBranchId', 'couponCode'] as const).filter((k) => changes(k, (current as any)[k]));
      if (input.startAt !== undefined && new Date(input.startAt).getTime() !== new Date(current.startAt).getTime()) locked.push('startAt');
      if (locked.length > 0) {
        throw new BadRequestException({
          message: `This offer has already been used ${n} time(s): ${locked.join(', ')} can no longer change. Clone the offer and edit the copy.`,
          details: { code: 'OFFER_FIELD_LOCKED', fields: locked },
        });
      }
      for (const k of ['totalAllocationLimit', 'budgetCapMinor', 'perCustomerLifetimeLimit'] as const) {
        const cur = (current as any)[k];
        if (input[k] !== undefined && cur !== null && cur !== undefined && (input[k] === null || Number(input[k]) < Number(cur))) {
          throw new BadRequestException({ message: `${k} can only be raised once the offer has been used.`, details: { code: 'LIMIT_CAN_ONLY_RISE', field: k } });
        }
      }
    };
    const merged: CreateOfferDto = {
      vendorBranchId: current.vendorBranchId,
      name: current.name,
      nameAr: current.nameAr ?? undefined,
      mechanism: current.mechanism,
      discountType: current.discountType ?? undefined,
      discountValue: current.discountValue ?? undefined,
      minimumEligibleSubtotalMinor: current.minimumEligibleSubtotalMinor ?? undefined,
      maximumDiscountMinor: current.maximumDiscountMinor ?? undefined,
      specialPriceMinor: current.specialPriceMinor ?? undefined,
      couponCode: current.couponCode ?? undefined,
      startAt: new Date(current.startAt).toISOString(),
      endAt: new Date(current.endAt).toISOString(),
      perOrderLimit: current.perOrderLimit ?? undefined,
      perCustomerLifetimeLimit: current.perCustomerLifetimeLimit ?? undefined,
      totalAllocationLimit: current.totalAllocationLimit ?? undefined,
      budgetCapMinor: current.budgetCapMinor ?? undefined,
      fundedBy: current.fundedBy,
      storeSharePercent: current.storeSharePercent ?? undefined,
      buyQuantity: current.buyQuantity ?? undefined,
      getQuantity: current.getQuantity ?? undefined,
      getDiscountPercent: current.getDiscountPercent ?? undefined,
      productIds: current.productIds,
      categoryIds: current.categoryIds,
      productPrices: current.productPrices,
      ...Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)),
    } as CreateOfferDto;
    // PD-056: a product taken out of the offer loses its own price (unless the edit sends the prices itself)
    if (input.productIds !== undefined && input.productPrices === undefined) {
      merged.productPrices = (current.productPrices ?? []).filter((pp) => input.productIds!.includes(pp.productId));
    }
    // own prices belong to flash sales only: switching an unused offer to another kind drops them
    if (merged.mechanism !== OfferMechanism.FLASH_SALE && input.productPrices === undefined) merged.productPrices = undefined;
    // the shared price may be cleared (null) when every product has its own; stored as "none"
    if ((input as any).specialPriceMinor === null) merged.specialPriceMinor = undefined;
    // "no coupon" is sent as an empty string / null
    if ((input as any).couponCode === null || (input as any).couponCode === '') merged.couponCode = undefined;
    // switching away from SHARED drops the store's percentage
    if (merged.fundedBy !== OfferFundedBy.SHARED) merged.storeSharePercent = undefined;
    await this.save(merged, current, guard);
    return this.getOne(id);
  }

  private async save(dto: CreateOfferDto, existing?: Offer, guard?: (m: EntityManager) => Promise<void>): Promise<Offer> {
    if (new Date(dto.endAt) <= new Date(dto.startAt)) {
      throw new BadRequestException({
        message: 'endAt must be after startAt.',
        details: { code: 'INVALID_VALIDITY_WINDOW' },
      });
    }

    this.assertMechanismFieldsValid(dto);
    const couponCode = dto.couponCode ? dto.couponCode.trim().toUpperCase() : null;
    if (couponCode && dto.mechanism !== OfferMechanism.SUBTOTAL_DISCOUNT) {
      throw new BadRequestException({
        message: 'Only a Subtotal Discount offer can carry a coupon code.',
        details: { code: 'COUPON_REQUIRES_SUBTOTAL_DISCOUNT' },
      });
    }

    const productIds = dto.productIds ?? [];
    const categoryIds = dto.categoryIds ?? [];

    return this.dataSource.transaction(async (manager) => {
      if (guard) await guard(manager);
      if (productIds.length > 0) {
        const products = await manager.find(Product, { where: { id: In(productIds) } });
        if (products.length !== productIds.length || products.some((p) => p.vendorBranchId !== dto.vendorBranchId)) {
          throw new BadRequestException({
            message: 'One or more targeted Products do not belong to this Vendor Branch.',
            details: { code: 'PRODUCT_BRANCH_MISMATCH' },
          });
        }
        // PD-056: a product's own sale price must be below its price, or the customer would see no discount.
        for (const own of dto.productPrices ?? []) {
          const product = products.find((p) => p.id === own.productId);
          if (own.specialPriceMinor != null && product && product.priceMinor != null && own.specialPriceMinor >= Number(product.priceMinor)) {
            throw new BadRequestException({
              message: `The price after discount for "${product.name}" must be below its price (${Number(product.priceMinor) / 100}).`,
              details: { code: 'OFFER_PRICE_NOT_BELOW_PRODUCT_PRICE', productId: product.id },
            });
          }
        }
      }
      if (categoryIds.length > 0) {
        const categories = await manager.find(ProductCategory, { where: { id: In(categoryIds) } });
        if (
          categories.length !== categoryIds.length ||
          categories.some((c) => c.vendorBranchId !== dto.vendorBranchId)
        ) {
          throw new BadRequestException({
            message: 'One or more targeted Categories do not belong to this Vendor Branch.',
            details: { code: 'CATEGORY_BRANCH_MISMATCH' },
          });
        }
      }

      // Mutual exclusion (decision 6): resolve which products THIS new
      // offer would apply to, and check for any already-active offer
      // of the OPPOSITE mechanism (overlapping validity window) that
      // targets any of the same products.
      // PD-027: a Buy X get Y offer cannot share a product with either other kind (and they cannot share one with it).
      const opposite =
        dto.mechanism === OfferMechanism.FLASH_SALE
          ? [OfferMechanism.SUBTOTAL_DISCOUNT, OfferMechanism.BUY_X_GET_Y]
          : dto.mechanism === OfferMechanism.SUBTOTAL_DISCOUNT
            ? [OfferMechanism.FLASH_SALE, OfferMechanism.BUY_X_GET_Y]
            : [OfferMechanism.FLASH_SALE, OfferMechanism.SUBTOTAL_DISCOUNT, OfferMechanism.BUY_X_GET_Y];

      const oppositeOffers = (await manager.find(Offer, {
        where: { vendorBranchId: dto.vendorBranchId, mechanism: In(opposite), isActive: true },
      })).filter((o) => o.id !== existing?.id);
      const newStart = new Date(dto.startAt);
      const newEnd = new Date(dto.endAt);
      // CONFIRMED bug fix: "branch-wide" must be determined from
      // whether targeting rows were EXPLICITLY omitted, never inferred
      // from a resolved product list happening to be empty (an empty
      // category with zero real products would otherwise be
      // misread as "branch-wide" and wrongly conflict with
      // everything).
      const newOfferIsBranchWide = productIds.length === 0 && categoryIds.length === 0;
      for (const existing of oppositeOffers) {
        const overlaps = existing.startAt < newEnd && newStart < existing.endAt;
        if (!overlaps) continue;
        const existingTargeting = await this.getOfferTargetingRowCounts(manager, existing.id);
        const existingIsBranchWide = existingTargeting.productCount === 0 && existingTargeting.categoryCount === 0;
        let conflict = newOfferIsBranchWide || existingIsBranchWide;
        if (!conflict) {
          const newOfferProductIds = await this.resolveTargetedProductIds(manager, {
            vendorBranchId: dto.vendorBranchId,
            productIds,
            categoryIds,
          });
          const existingProductIds = await this.resolveOfferTargetedProductIds(manager, existing);
          conflict = newOfferProductIds.some((id) => existingProductIds.includes(id));
        }
        if (conflict) {
          throw new BadRequestException({
            message: existing.mechanism === dto.mechanism
              ? 'This product is already in another active Buy X get Y offer during an overlapping period. One Buy X get Y offer per product at a time.'
              : 'This product is already covered by an active offer of another kind during an overlapping period. Flash Sale, Subtotal Discount and Buy X get Y cannot apply to the same product at the same time.',
            details: { code: 'OFFER_MECHANISM_CONFLICT', conflictingOfferId: existing.id },
          });
        }
      }

      if (couponCode) {
        const taken = await manager
          .createQueryBuilder(Offer, 'o')
          .where('lower(o.coupon_code) = lower(:couponCode)', { couponCode })
          .andWhere(existing ? 'o.id <> :selfId' : '1=1', existing ? { selfId: existing.id } : {})
          .getCount();
        if (taken > 0) {
          throw new BadRequestException({
            message: 'This coupon code is already in use.',
            details: { code: 'COUPON_CODE_ALREADY_EXISTS' },
          });
        }
      }

      const fields = {
          couponCode,
          vendorBranchId: dto.vendorBranchId,
          name: dto.name,
          nameAr: dto.nameAr?.trim() || null,
          mechanism: dto.mechanism,
          discountType: dto.mechanism === OfferMechanism.SUBTOTAL_DISCOUNT ? dto.discountType : null,
          discountValue: dto.mechanism === OfferMechanism.SUBTOTAL_DISCOUNT ? dto.discountValue : null,
          minimumEligibleSubtotalMinor: dto.mechanism === OfferMechanism.SUBTOTAL_DISCOUNT ? dto.minimumEligibleSubtotalMinor ?? null : null,
          maximumDiscountMinor: dto.mechanism === OfferMechanism.SUBTOTAL_DISCOUNT ? dto.maximumDiscountMinor ?? null : null,
          specialPriceMinor: dto.mechanism === OfferMechanism.FLASH_SALE ? dto.specialPriceMinor ?? null : null, // PD-056: may be none
          buyQuantity: dto.mechanism === OfferMechanism.BUY_X_GET_Y ? dto.buyQuantity : null,
          getQuantity: dto.mechanism === OfferMechanism.BUY_X_GET_Y ? dto.getQuantity : null,
          getDiscountPercent: dto.mechanism === OfferMechanism.BUY_X_GET_Y ? dto.getDiscountPercent : null,
          fundedBy: dto.fundedBy ?? OfferFundedBy.STORE,
          storeSharePercent: (dto.fundedBy ?? OfferFundedBy.STORE) === OfferFundedBy.SHARED ? dto.storeSharePercent : null,
          startAt: newStart,
          endAt: newEnd,
          isActive: true,
          perOrderLimit: dto.perOrderLimit ?? null,
          perCustomerLifetimeLimit: dto.perCustomerLifetimeLimit ?? null,
          totalAllocationLimit: dto.totalAllocationLimit ?? null,
          budgetCapMinor: dto.budgetCapMinor ?? null,
      };
      let offer: Offer;
      if (existing) {
        // an edit keeps the offer's on/off state and its usage counters; targets are replaced
        const { isActive: _keep, ...rest } = fields;
        await manager.update(Offer, { id: existing.id }, rest);
        await manager.delete(OfferProduct, { offerId: existing.id });
        await manager.delete(OfferCategory, { offerId: existing.id });
        offer = (await manager.findOne(Offer, { where: { id: existing.id } }))!;
      } else {
        offer = await manager.save(Offer, manager.create(Offer, fields));
      }

      const ownPrices = new Map((dto.mechanism === OfferMechanism.FLASH_SALE ? dto.productPrices ?? [] : []).map((p) => [p.productId, p]));
      for (const productId of productIds) {
        const own = ownPrices.get(productId);
        await manager.save(
          OfferProduct,
          manager.create(OfferProduct, {
            offerId: offer.id,
            productId,
            specialPriceMinor: own?.specialPriceMinor ?? null,
            discountPercent: own?.specialPriceMinor != null ? null : own?.discountPercent ?? null,
          }),
        );
      }
      for (const categoryId of categoryIds) {
        await manager.save(OfferCategory, manager.create(OfferCategory, { offerId: offer.id, productCategoryId: categoryId }));
      }

      return offer;
    });
  }

  /**
   * Validates that the DTO's field combination matches its declared
   * mechanism - CONFIRMED "validate that fields incompatible with a
   * mechanism are not accepted... do not leave ambiguous combinations
   * without validation."
   */
  private assertMechanismFieldsValid(dto: CreateOfferDto): void {
    if (dto.mechanism !== OfferMechanism.FLASH_SALE && (dto.productPrices ?? []).length > 0) {
      throw new BadRequestException({ message: 'Only a Flash Sale offer has a price for each product.', details: { code: 'UNEXPECTED_FLASH_SALE_FIELD' } });
    }
    if ((dto.fundedBy ?? OfferFundedBy.STORE) === OfferFundedBy.SHARED && dto.storeSharePercent === undefined) {
      throw new BadRequestException({ message: 'A shared offer needs the store\'s percentage (1–99).', details: { code: 'MISSING_STORE_SHARE' } });
    }
    if (dto.mechanism === OfferMechanism.BUY_X_GET_Y) {
      if (dto.buyQuantity === undefined || dto.getQuantity === undefined || dto.getDiscountPercent === undefined) {
        throw new BadRequestException({
          message: 'A Buy X get Y offer needs how many to buy, how many get the discount, and the discount (100% = free).',
          details: { code: 'MISSING_BUY_X_GET_Y_FIELDS' },
        });
      }
      if (dto.specialPriceMinor !== undefined || dto.discountType !== undefined || dto.discountValue !== undefined || dto.couponCode) {
        throw new BadRequestException({
          message: 'A Buy X get Y offer has no special price, discount type, discount value or coupon code.',
          details: { code: 'UNEXPECTED_OFFER_FIELD' },
        });
      }
      return;
    }
    if (dto.buyQuantity !== undefined || dto.getQuantity !== undefined || dto.getDiscountPercent !== undefined) {
      throw new BadRequestException({ message: 'Only a Buy X get Y offer has buy / get quantities.', details: { code: 'UNEXPECTED_BUY_X_GET_Y_FIELD' } });
    }
    if (dto.mechanism === OfferMechanism.SUBTOTAL_DISCOUNT) {
      if (dto.discountType === undefined || dto.discountValue === undefined) {
        throw new BadRequestException({
          message: 'A Subtotal Discount offer requires discountType and discountValue.',
          details: { code: 'MISSING_SUBTOTAL_DISCOUNT_FIELDS' },
        });
      }
      if (dto.discountType === DiscountType.PERCENTAGE && dto.discountValue > 10000) {
        throw new BadRequestException({
          message: 'A percentage discount cannot exceed 100% (10000 basis points).',
          details: { code: 'INVALID_DISCOUNT_VALUE' },
        });
      }
      if (dto.specialPriceMinor !== undefined) {
        throw new BadRequestException({
          message: 'A Subtotal Discount offer must not set specialPriceMinor.',
          details: { code: 'UNEXPECTED_FLASH_SALE_FIELD' },
        });
      }
    } else if (dto.mechanism === OfferMechanism.FLASH_SALE) {
      // PD-056: the shared special price may be left out only when EVERY product of the offer has its own price or % off (and the
      // offer reaches no products through categories or the whole store, which would have no price).
      const own = this.assertProductPricesValid(dto);
      const everyProductPriced = (dto.productIds ?? []).length > 0 && (dto.categoryIds ?? []).length === 0 && (dto.productIds ?? []).every((id) => own.has(id));
      if (dto.specialPriceMinor == null && !everyProductPriced) {
        throw new BadRequestException({
          message: 'A Flash Sale offer needs a price after discount: one for all products, or one (or a % off) for each chosen product.',
          details: { code: 'MISSING_FLASH_SALE_FIELDS' },
        });
      }
      if (
        dto.discountType !== undefined ||
        dto.discountValue !== undefined ||
        dto.minimumEligibleSubtotalMinor !== undefined ||
        dto.maximumDiscountMinor !== undefined
      ) {
        throw new BadRequestException({
          message: 'A Flash Sale offer must not set discountType, discountValue, minimumEligibleSubtotalMinor, or maximumDiscountMinor.',
          details: { code: 'UNEXPECTED_SUBTOTAL_DISCOUNT_FIELD' },
        });
      }
    }
  }

  /** PD-056: each own price is for one of the offer's chosen products, once, with exactly one of a price or a % off. */
  private assertProductPricesValid(dto: CreateOfferDto): Map<string, OfferProductPriceDto> {
    const own = new Map<string, OfferProductPriceDto>();
    const chosen = new Set(dto.productIds ?? []);
    for (const p of dto.productPrices ?? []) {
      if (!chosen.has(p.productId)) {
        throw new BadRequestException({ message: 'A product price was given for a product that is not in the offer.', details: { code: 'OFFER_PRICE_PRODUCT_NOT_IN_OFFER', productId: p.productId } });
      }
      if (own.has(p.productId)) {
        throw new BadRequestException({ message: 'A product has two prices in this offer.', details: { code: 'OFFER_PRICE_DUPLICATE', productId: p.productId } });
      }
      if ((p.specialPriceMinor == null) === (p.discountPercent == null)) {
        throw new BadRequestException({ message: 'Give each product either a price after discount or a % off (not both).', details: { code: 'OFFER_PRICE_ONE_OF', productId: p.productId } });
      }
      own.set(p.productId, p);
    }
    return own;
  }

  /** Raw targeting-row presence for an existing offer — used to determine "branch-wide" unambiguously, never inferred from a resolved product list's length. */
  private async getOfferTargetingRowCounts(manager: any, offerId: string): Promise<{ productCount: number; categoryCount: number }> {
    const productCount = await manager.count(OfferProduct, { where: { offerId } });
    const categoryCount = await manager.count(OfferCategory, { where: { offerId } });
    return { productCount, categoryCount };
  }

  /** Resolves which product ids a NEW (not-yet-created) offer would target. Empty array means branch-wide (matches every product in the branch). */
  private async resolveTargetedProductIds(
    manager: any,
    params: { vendorBranchId: string; productIds: string[]; categoryIds: string[] },
  ): Promise<string[]> {
    if (params.productIds.length === 0 && params.categoryIds.length === 0) {
      return []; // branch-wide
    }
    const ids = new Set<string>(params.productIds);
    if (params.categoryIds.length > 0) {
      const products = await manager.find(Product, { where: { categoryId: In(params.categoryIds) } });
      for (const p of products) ids.add(p.id);
    }
    return [...ids];
  }

  /** Resolves which product ids an EXISTING offer targets. Empty array means branch-wide. */
  private async resolveOfferTargetedProductIds(manager: any, offer: Offer): Promise<string[]> {
    const offerProducts = await manager.find(OfferProduct, { where: { offerId: offer.id } });
    const offerCategories = await manager.find(OfferCategory, { where: { offerId: offer.id } });
    if (offerProducts.length === 0 && offerCategories.length === 0) {
      return []; // branch-wide
    }
    const ids = new Set<string>(offerProducts.map((op: OfferProduct) => op.productId));
    if (offerCategories.length > 0) {
      const categoryIds = offerCategories.map((oc: OfferCategory) => oc.productCategoryId);
      const products = await manager.find(Product, { where: { categoryId: In(categoryIds) } });
      for (const p of products) ids.add(p.id);
    }
    return [...ids];
  }

  /**
   * Admin Offers Management UI. Small, additive enrichment — the list
   * view needs to show Admin whether an offer is branch-wide/product/
   * category targeted, which the raw Offer entity alone doesn't carry.
   * Never a new business rule, just resolving the existing
   * OfferProduct/OfferCategory join rows into plain id arrays for
   * display.
   */
  async listForBranch(vendorBranchId?: string): Promise<OfferView[]> {
    const offers = await this.dataSource.getRepository(Offer).find({
      where: vendorBranchId ? { vendorBranchId } : {},
      order: { createdAt: 'DESC' },
    });
    return Promise.all(offers.map((offer) => this.withTargeting(offer)));
  }

  async getOne(id: string): Promise<OfferView> {
    const offer = await this.dataSource.getRepository(Offer).findOne({ where: { id } });
    if (!offer) {
      throw new NotFoundException('Offer not found.');
    }
    return this.withTargeting(offer);
  }

  private async withTargeting(offer: Offer): Promise<OfferView> {
    const [products, categories] = await Promise.all([
      this.dataSource.getRepository(OfferProduct).find({ where: { offerId: offer.id } }),
      this.dataSource.getRepository(OfferCategory).find({ where: { offerId: offer.id } }),
    ]);
    return {
      ...offer,
      productIds: products.map((p) => p.productId),
      categoryIds: categories.map((c) => c.productCategoryId),
      productPrices: products
        .filter((p) => p.specialPriceMinor != null || p.discountPercent != null)
        .map((p) => ({
          productId: p.productId,
          ...(p.specialPriceMinor != null ? { specialPriceMinor: Number(p.specialPriceMinor) } : { discountPercent: p.discountPercent! }),
        })),
    };
  }

  /**
   * Admin Offers Management UI. Mirrors `deactivate` exactly —
   * CONFIRMED symmetric, minimal backend adjustment (the UI's explicit
   * requirement to support both actions), no new business rule: same
   * one-field flip, same lack of any other side effect. Uses the raw
   * entity fetch (never `getOne`, which now returns the enriched
   * productIds/categoryIds shape) so `save()` only ever operates on
   * real Offer columns.
   */
  async activate(id: string): Promise<Offer> {
    const offer = await this.getRawOne(id);
    offer.isActive = true;
    return this.dataSource.getRepository(Offer).save(offer);
  }

  async deactivate(id: string): Promise<Offer> {
    const offer = await this.getRawOne(id);
    offer.isActive = false;
    return this.dataSource.getRepository(Offer).save(offer);
  }

  private async getRawOne(id: string): Promise<Offer> {
    const offer = await this.dataSource.getRepository(Offer).findOne({ where: { id } });
    if (!offer) {
      throw new NotFoundException('Offer not found.');
    }
    return offer;
  }
}
