import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource, EntityManager, In } from 'typeorm';
import { Offer } from './entities/offer.entity';
import { OfferProduct, flashSalePriceFor } from './entities/offer-product.entity';
import { OfferCategory } from './entities/offer-category.entity';
import { OfferConsumption } from './entities/offer-consumption.entity';
import { DiscountType } from './discount-type.enum';
import { ITEM_MECHANISMS, OfferFundedBy, OfferMechanism } from './offer-mechanism.enum';
import { planBuyXGetY } from './buy-x-get-y';
import { PricingUnit } from '../products/pricing-unit.enum';
import { FinancialEventService } from '../finance/financial-event.service';
import { FinancialEvent } from '../finance/entities/financial-event.entity';
import { FinancialEventDirection, FinancialEventType } from '../finance/financial-event-type.enum';

export interface OfferCandidateItem {
  cartItemId: string;
  vendorBranchId: string;
  productId: string;
  categoryId: string;
  quantity: number;
  /** The whole unit as the customer buys it: product base price + every selected option's price. */
  unitPriceMinor: number;
  /**
   * The product's own base price, WITHOUT options. A flash-sale special price replaces ONLY this part (paid options are added
   * on top of the promotional base, never absorbed into the discount). When a caller omits it the whole unit price is used,
   * which is only correct for a product with no priced options.
   */
  basePriceMinor?: number;
  pricingUnit: PricingUnit | null | undefined;
}

export interface OfferItemPlan {
  offer: Offer;
  discountedQuantity: number;
  discountPerUnitMinor: number;
  discountAmountMinor: number;
  originalUnitPriceMinor: number;
  /** FLASH_SALE: the sale price used for THIS product (PD-056: its own price / % off, else the offer's shared price). */
  specialPriceMinor?: number | null;
}

export interface OfferSegmentPlan {
  offer: Offer;
  eligibleSubtotalMinor: number;
  discountAmountMinor: number;
}

export interface OfferPreviewResult {
  offerId: string;
  mechanism: OfferMechanism;
  /** FLASH_SALE only — the real replacement price, unambiguous (never derived from discountType/Value). */
  specialPriceMinor: number | null;
  /** Legacy/compat fields — populated for FLASH_SALE only, kept so no existing consumer breaks. Never meaningful for SUBTOTAL_DISCOUNT. */
  discountType: DiscountType | null;
  discountValue: number | null;
  discountedQuantity: number | null;
  discountAmountMinor: number | null;
}

/**
 * Customer Offers Integration. A lightweight, non-authoritative
 * per-item SUBTOTAL_DISCOUNT signal — CONFIRMED not the same as a real
 * discount amount (that requires the full eligible-subtotal
 * calculation across the whole segment, which needs locked,
 * transactional state a read-only cart preview must never hold — see
 * planSubtotalDiscountForSegment's own comment). This only answers
 * "does an active Subtotal Discount currently target this item,"
 * for the Cart to show a concise promotional indicator — never a
 * computed discount amount, never authoritative.
 */
export interface SubtotalDiscountPreviewResult {
  offerId: string;
  discountType: DiscountType;
  discountValue: number;
}

export interface ActiveOfferSummary {
  mechanism: OfferMechanism;
  /** FLASH_SALE only — the real replacement price. Undefined/omitted for SUBTOTAL_DISCOUNT. */
  specialPriceMinor?: number;
  /**
   * FLASH_SALE only — at most this many UNITS per order get the special price (the rest are charged the normal price, exactly
   * as checkout plans it). Omitted = no per-order cap. Lets a client ESTIMATE a quantity's total consistently with checkout;
   * the server still computes every payable amount.
   */
  perOrderLimit?: number;
  /** BUY_X_GET_Y only (PD-027): buy this many, this many more get getDiscountPercent % off (100 = free). */
  buyQuantity?: number;
  getQuantity?: number;
  getDiscountPercent?: number;
  /** BUY_X_GET_Y only: the offer, so pieces of different products in the same offer count together. */
  offerId?: string;
  nameAr?: string | null;
  name?: string;
  /** PD-060 (owner 2026-12-24): when the offer ends (ISO-8601), for the Offers page's "Ending soon" row. Additive. */
  endAt?: string;
}

/** PD-027: the part of a discount the store pays, by the offer's "who pays" (STORE: all of it; SHARED: its percentage; HATLY: none). */
export function storePartOf(offer: Pick<Offer, 'fundedBy' | 'storeSharePercent'>, discountMinor: number): number {
  const d = Math.max(0, Math.round(Number(discountMinor) || 0));
  if (offer.fundedBy === OfferFundedBy.STORE) return d;
  if (offer.fundedBy === OfferFundedBy.SHARED) return Math.min(d, Math.round((d * Number(offer.storeSharePercent ?? 0)) / 100));
  return 0;
}

/**
 * Structured error thrown when a FLASH_SALE's cumulative per-customer
 * or global allocation cannot satisfy the requested quantity —
 * CONFIRMED (approved decision 2): the checkout REJECTS outright, it
 * never silently reduces or splits the requested quantity. Carries
 * enough structured data for the Customer UI to show limit/consumed/
 * remaining/requested, per the explicit requirement.
 */
export class FlashSaleLimitExceededException extends BadRequestException {
  constructor(params: {
    offerId: string;
    productId: string;
    limitType: 'CUSTOMER' | 'GLOBAL';
    limit: number;
    alreadyConsumed: number;
    remaining: number;
    requested: number;
  }) {
    super({
      message: 'This Flash Sale quantity is no longer available at that amount.',
      details: { code: 'FLASH_SALE_LIMIT_EXCEEDED', ...params },
    });
  }
}

/**
 * Offers - Final System. ONE service, TWO clearly separated
 * calculation paths - CONFIRMED per the approved design: "do not mix
 * discounted quantity logic with eligible subtotal logic." Each
 * mechanism gets its own plan type (OfferItemPlan for FLASH_SALE,
 * OfferSegmentPlan for SUBTOTAL_DISCOUNT) and its own private
 * calculation methods below - never a shared/generic code path that
 * blurs the two.
 *
 * WEIGHT products are never eligible for EITHER mechanism (decision
 * C, unconditional) - the existing "WEIGHT products are never
 * eligible" rule already covers FLASH_SALE too; extending Flash Sale
 * to weighted products would be a genuinely new business decision
 * this chunk does not invent.
 *
 * Two-phase, because Order/OrderVendorSegment/OrderItem rows don't
 * exist yet when Offer eligibility must first be locked and decided:
 *   1. planFlashSaleForCart / planSubtotalDiscountForSegment - called
 *      BEFORE any Order/OrderVendorSegment/OrderItem row is created.
 *      Lock every distinct touched Offer row (pessimistic_write, same
 *      discipline as OrderItemWeightRecordService/OrderCreationService's
 *      own cart lock) and check all limits against that now-locked,
 *      guaranteed-consistent state.
 *   2. finalizeConsumption - called AFTER every OrderItem/
 *      OrderVendorSegment has been saved. Writes the OfferConsumption
 *      row(s) and increments/saves each touched Offer's derived cache
 *      counters exactly once.
 * Both phases run inside the SAME caller-supplied transaction/manager
 * as order creation - the row locks acquired in phase 1 are held for
 * the whole transaction, which is what makes phase 2's writes safe
 * under concurrent order-creation attempts against the same Offer.
 *
 * MUTUAL EXCLUSION (decision 6): enforced primarily at Offer
 * creation/update time (see AdminOffersService). As defense in depth,
 * planSubtotalDiscountForSegment excludes any item that already
 * received a FLASH_SALE plan from its eligible subtotal.
 */
@Injectable()
export class OfferConsumptionService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly financialEventService: FinancialEventService,
  ) {}

  /**
   * BEST-EFFORT CART PREVIEW ONLY, FLASH_SALE items only. No row lock;
   * only perOrderLimit is enforced. Order creation
   * (planFlashSaleForCart) is the ONLY authoritative path and always
   * re-validates independently. SUBTOTAL_DISCOUNT preview is
   * intentionally out of scope for this method.
   */
  async previewOffersForItems(items: OfferCandidateItem[]): Promise<{
    flashSalePreviews: Map<string, OfferPreviewResult>;
    subtotalDiscountPreviews: Map<string, SubtotalDiscountPreviewResult>;
  }> {
    const flashSalePreviews = new Map<string, OfferPreviewResult>();
    const subtotalDiscountPreviews = new Map<string, SubtotalDiscountPreviewResult>();
    const now = new Date();
    const manager = this.dataSource.manager;

    for (const item of items) {
      if (item.pricingUnit === PricingUnit.WEIGHT) continue;

      const offers = await this.findMatchingActiveOffers(manager, {
        vendorBranchId: item.vendorBranchId,
        productId: item.productId,
        categoryId: item.categoryId,
        now,
        mechanism: OfferMechanism.FLASH_SALE,
      });
      if (offers.length > 0) {
        const own = await this.ownPricesFor(manager, item.productId);
        let best: { offer: Offer; discountPerUnitMinor: number; specialPriceMinor: number | null } | null = null;
        for (const offer of offers) {
          const base = item.basePriceMinor ?? item.unitPriceMinor;
          const specialPriceMinor = flashSalePriceFor(offer, own.get(offer.id), base);
          const discountPerUnitMinor = this.computeFlashSaleDiscountPerUnit(specialPriceMinor, base);
          if (discountPerUnitMinor <= 0) continue;
          if (!best || discountPerUnitMinor > best.discountPerUnitMinor) {
            best = { offer, discountPerUnitMinor, specialPriceMinor };
          }
        }
        if (best) {
          const discountedQuantity =
            best.offer.perOrderLimit != null ? Math.min(item.quantity, best.offer.perOrderLimit) : item.quantity;
          if (discountedQuantity > 0) {
            flashSalePreviews.set(item.cartItemId, {
              offerId: best.offer.id,
              mechanism: OfferMechanism.FLASH_SALE,
              specialPriceMinor: best.specialPriceMinor,
              discountType: DiscountType.FIXED,
              discountValue: best.specialPriceMinor ?? 0,
              discountedQuantity,
              discountAmountMinor: discountedQuantity * best.discountPerUnitMinor,
            });
          }
        }
      }

      // Customer Offers Integration. Lightweight, non-authoritative
      // SUBTOTAL_DISCOUNT existence check — mutually exclusive with
      // FLASH_SALE by construction (creation-time validation prevents
      // both from ever matching the same product), so this never
      // needs to pick between the two.
      const subtotalOffers = await this.findMatchingActiveOffers(manager, {
        vendorBranchId: item.vendorBranchId,
        productId: item.productId,
        categoryId: item.categoryId,
        now,
        mechanism: OfferMechanism.SUBTOTAL_DISCOUNT,
      });
      if (subtotalOffers.length > 0) {
        const offer = subtotalOffers[0];
        subtotalDiscountPreviews.set(item.cartItemId, {
          offerId: offer.id,
          discountType: offer.discountType ?? DiscountType.PERCENTAGE,
          discountValue: offer.discountValue ?? 0,
        });
      }
    }

    return { flashSalePreviews, subtotalDiscountPreviews };
  }

  /**
   * Customer Product-Level Offers Display. Batch-resolves active
   * offers for MANY products in ONE pass — CONFIRMED, exactly 3
   * queries regardless of how many products are given (one for active
   * Offers in the branch, one for OfferProduct rows, one for
   * OfferCategory rows), never a per-product call to
   * `findMatchingActiveOffers`. Resolution happens entirely in memory
   * after that. Same active/targeting rules as everywhere else in
   * this service — not a second implementation.
   *
   * Every offer considered is already scoped to `vendorBranchId` by
   * the very first query — CONFIRMED branch isolation, a Vendor A
   * offer can never be resolved against a Vendor B product because
   * this method is never called with the wrong branch id for a given
   * product in the first place (the caller is responsible for that,
   * same as every other branch-scoped query in this codebase).
   */
  async resolveActiveOffersForProducts(
    params: {
      vendorBranchId: string;
      /**
       * `priceMinor` / `pricingUnit` are OPTIONAL and let the display follow the SAME eligibility checkout applies: a WEIGHT
       * product is never eligible for either mechanism, and a flash sale whose special price is not below the product's
       * price gives no discount, so neither may be advertised. Callers that do not know them keep the previous behaviour.
       */
      products: Array<{ productId: string; categoryId: string; priceMinor?: number; pricingUnit?: string }>;
    },
  ): Promise<Map<string, ActiveOfferSummary>> {
    const result = new Map<string, ActiveOfferSummary>();
    if (params.products.length === 0) return result;

    const manager = this.dataSource.manager;
    const now = new Date();
    const activeOffers = await manager.find(Offer, {
      where: { vendorBranchId: params.vendorBranchId, isActive: true },
    });
    // In its validity window AND not already used up: a flash sale whose global allocation is exhausted is rejected at checkout
    // (FlashSaleLimitExceededException), so it must not be advertised either. (The per-CUSTOMER lifetime limit depends on who is
    // asking and stays a checkout-time rule.)
    const validOffers = activeOffers.filter(
      (o) =>
        o.startAt <= now &&
        now < o.endAt &&
        !(o.mechanism === OfferMechanism.FLASH_SALE && o.totalAllocationLimit != null && o.consumedUnitsCount >= o.totalAllocationLimit),
    );
    if (validOffers.length === 0) return result;

    const offerIds = validOffers.map((o) => o.id);
    const [offerProducts, offerCategories] = await Promise.all([
      manager.find(OfferProduct, { where: { offerId: In(offerIds) } }),
      manager.find(OfferCategory, { where: { offerId: In(offerIds) } }),
    ]);

    // Precompute, per offer id, its explicit product/category targets
    // — and separately, which offers have NO targeting rows at all
    // (branch-wide). CONFIRMED: "no targeting rows" (branch-wide) is
    // never confused with "targeting rows exist but didn't match this
    // product" — these are built from two disjoint sets below, never
    // inferred from an empty per-product match result.
    const productIdsByOfferId = new Map<string, Set<string>>();
    const ownByOfferProduct = new Map<string, OfferProduct>(); // PD-056: `${offerId}:${productId}` -> its own price / % off
    for (const row of offerProducts) {
      ownByOfferProduct.set(`${row.offerId}:${row.productId}`, row);
      if (!productIdsByOfferId.has(row.offerId)) productIdsByOfferId.set(row.offerId, new Set());
      productIdsByOfferId.get(row.offerId)!.add(row.productId);
    }
    const categoryIdsByOfferId = new Map<string, Set<string>>();
    for (const row of offerCategories) {
      if (!categoryIdsByOfferId.has(row.offerId)) categoryIdsByOfferId.set(row.offerId, new Set());
      categoryIdsByOfferId.get(row.offerId)!.add(row.productCategoryId);
    }
    const offersWithNoTargeting = validOffers.filter(
      (o) => !productIdsByOfferId.has(o.id) && !categoryIdsByOfferId.has(o.id),
    );

    for (const product of params.products) {
      // Decision C (see the class comment): WEIGHT products are never eligible for either mechanism.
      if (product.pricingUnit === PricingUnit.WEIGHT) continue;
      const matching = validOffers.filter((offer) => {
        if (productIdsByOfferId.get(offer.id)?.has(product.productId)) return true;
        if (categoryIdsByOfferId.get(offer.id)?.has(product.categoryId)) return true;
        return offersWithNoTargeting.some((o) => o.id === offer.id);
      });
      if (matching.length === 0) continue;

      // FLASH_SALE: "best offer wins" — same precedent as checkout
      // planning (highest per-unit discount). SUBTOTAL_DISCOUNT: any
      // one match is sufficient — the customer only ever receives a
      // presence signal, never a computed amount, so there is no
      // "best" to choose between (decision explicitly not reopened).
      // PD-056: each product's sale price is its own price / % off in that offer, else the offer's shared price. A % off needs the
      // product's price; a caller that does not pass it still learns there IS a flash sale (presence only, no price).
      const flashSaleMatches = matching
        .filter((o) => o.mechanism === OfferMechanism.FLASH_SALE)
        .map((o) => ({ offer: o, price: flashSalePriceFor(o, ownByOfferProduct.get(`${o.id}:${product.productId}`), product.priceMinor) }))
        // Checkout discounts `max(0, unitPrice - specialPrice)`; with a price that is not below the product's there is none.
        .filter((m) => (product.priceMinor == null ? true : m.price != null && m.price < product.priceMinor));
      if (flashSaleMatches.length > 0) {
        // the lowest sale price is the best offer (the same choice checkout makes: the biggest discount)
        const best = flashSaleMatches.reduce((a, b) => ((b.price ?? Infinity) < (a.price ?? Infinity) ? b : a));
        result.set(product.productId, {
          mechanism: OfferMechanism.FLASH_SALE,
          specialPriceMinor: best.price ?? undefined,
          endAt: best.offer.endAt.toISOString(),
          ...(best.offer.perOrderLimit != null ? { perOrderLimit: best.offer.perOrderLimit } : {}),
        });
        continue; // mutual exclusion — never also set SUBTOTAL_DISCOUNT for the same product
      }

      const bxgy = matching.find((o) => o.mechanism === OfferMechanism.BUY_X_GET_Y && !o.couponCode);
      if (bxgy) {
        result.set(product.productId, {
          mechanism: OfferMechanism.BUY_X_GET_Y,
          offerId: bxgy.id,
          name: bxgy.name,
          nameAr: bxgy.nameAr ?? null,
          buyQuantity: bxgy.buyQuantity ?? undefined,
          getQuantity: bxgy.getQuantity ?? undefined,
          getDiscountPercent: bxgy.getDiscountPercent ?? undefined,
          endAt: bxgy.endAt.toISOString(),
          ...(bxgy.perOrderLimit != null ? { perOrderLimit: bxgy.perOrderLimit } : {}),
        });
        continue;
      }

      const subtotalMatch = matching.find((o) => o.mechanism === OfferMechanism.SUBTOTAL_DISCOUNT);
      if (subtotalMatch) {
        result.set(product.productId, { mechanism: OfferMechanism.SUBTOTAL_DISCOUNT, endAt: subtotalMatch.endAt.toISOString() });
      }
    }

    return result;
  }

  /**
   * FLASH_SALE planning - one plan per eligible cart item. Exceeding
   * the per-customer or global CUMULATIVE allocation now REJECTS
   * (throws FlashSaleLimitExceededException) rather than silently
   * clamping - CONFIRMED approved decision 2. perOrderLimit (a
   * per-single-order cap) still clamps rather than rejects - that
   * rule is unrelated to the approved decision, which is specifically
   * about the CUMULATIVE limits.
   */
  async planFlashSaleForCart(
    manager: EntityManager,
    params: { customerId: string; items: OfferCandidateItem[]; readOnly?: boolean },
  ): Promise<{ plans: Map<string, OfferItemPlan>; lockedOffers: Map<string, Offer> }> {
    const plans = new Map<string, OfferItemPlan>();
    const lockedOffers = new Map<string, Offer>();
    const now = new Date();

    for (const item of params.items) {
      if (item.pricingUnit === PricingUnit.WEIGHT) continue;

      const matching = await this.findMatchingActiveOffers(manager, {
        vendorBranchId: item.vendorBranchId,
        productId: item.productId,
        categoryId: item.categoryId,
        now,
        mechanism: OfferMechanism.FLASH_SALE,
      });
      if (matching.length === 0) continue;

      for (const offer of matching) {
        if (!lockedOffers.has(offer.id)) {
          // A checkout QUOTE (readOnly) must not hold offer rows; only order creation locks them.
          const locked = await manager.findOne(Offer, {
            where: { id: offer.id },
            ...(params.readOnly ? {} : { lock: { mode: 'pessimistic_write' as const } }),
          });
          if (locked) lockedOffers.set(offer.id, locked);
        }
      }

      const candidates = matching.map((o) => lockedOffers.get(o.id)).filter((o): o is Offer => !!o);
      if (candidates.length === 0) continue;

      const own = await this.ownPricesFor(manager, item.productId);
      let best: { offer: Offer; discountPerUnitMinor: number; specialPriceMinor: number | null } | null = null;
      for (const offer of candidates) {
        const base = item.basePriceMinor ?? item.unitPriceMinor;
        const specialPriceMinor = flashSalePriceFor(offer, own.get(offer.id), base);
        const discountPerUnitMinor = this.computeFlashSaleDiscountPerUnit(specialPriceMinor, base);
        if (discountPerUnitMinor <= 0) continue;
        if (!best || discountPerUnitMinor > best.discountPerUnitMinor) {
          best = { offer, discountPerUnitMinor, specialPriceMinor };
        }
      }
      if (!best) continue;

      let allowed = item.quantity;
      if (best.offer.perOrderLimit != null) {
        allowed = Math.min(allowed, best.offer.perOrderLimit);
      }

      if (best.offer.perCustomerLifetimeLimit != null) {
        const alreadyConsumed = await this.sumCustomerConsumedQuantity(manager, best.offer.id, params.customerId);
        const remaining = Math.max(0, best.offer.perCustomerLifetimeLimit - alreadyConsumed);
        if (allowed > remaining) {
          throw new FlashSaleLimitExceededException({
            offerId: best.offer.id,
            productId: item.productId,
            limitType: 'CUSTOMER',
            limit: best.offer.perCustomerLifetimeLimit,
            alreadyConsumed,
            remaining,
            requested: allowed,
          });
        }
      }

      if (best.offer.totalAllocationLimit != null) {
        const remaining = Math.max(0, best.offer.totalAllocationLimit - best.offer.consumedUnitsCount);
        if (allowed > remaining) {
          throw new FlashSaleLimitExceededException({
            offerId: best.offer.id,
            productId: item.productId,
            limitType: 'GLOBAL',
            limit: best.offer.totalAllocationLimit,
            alreadyConsumed: best.offer.consumedUnitsCount,
            remaining,
            requested: allowed,
          });
        }
      }

      if (allowed <= 0) continue;

      plans.set(item.cartItemId, {
        offer: best.offer,
        discountedQuantity: allowed,
        discountPerUnitMinor: best.discountPerUnitMinor,
        discountAmountMinor: allowed * best.discountPerUnitMinor,
        originalUnitPriceMinor: item.unitPriceMinor,
        specialPriceMinor: best.specialPriceMinor,
      });
    }

    return { plans, lockedOffers };
  }

  /**
   * PD-027 — BUY_X_GET_Y planning, per store: every active (automatic, codeless) Buy X get Y offer of the store is applied to the cart
   * lines it targets (lines already on a flash sale are left out). The rule itself is `planBuyXGetY` (cheapest pieces, rounds, limits).
   * The offers' rows are locked like the flash-sale path when an order is created (never for a quote). Limits never reject: the
   * customer simply gets fewer discounted pieces. Two Buy X get Y offers never share a product (checked when the offer is saved).
   */
  async planBuyXGetYForCart(
    manager: EntityManager,
    params: { customerId: string; items: OfferCandidateItem[]; excludeCartItemIds?: Set<string>; readOnly?: boolean },
  ): Promise<Map<string, OfferItemPlan>> {
    const plans = new Map<string, OfferItemPlan>();
    const now = new Date();
    const byBranch = new Map<string, OfferCandidateItem[]>();
    for (const item of params.items) {
      if (item.pricingUnit === PricingUnit.WEIGHT || params.excludeCartItemIds?.has(item.cartItemId)) continue;
      byBranch.set(item.vendorBranchId, [...(byBranch.get(item.vendorBranchId) ?? []), item]);
    }
    for (const [vendorBranchId, items] of byBranch) {
      const offers = (await manager.find(Offer, { where: { vendorBranchId, mechanism: OfferMechanism.BUY_X_GET_Y, isActive: true } }))
        .filter((o) => !o.couponCode && o.startAt <= now && now < o.endAt)
        .sort((a, b) => a.id.localeCompare(b.id));
      for (const candidate of offers) {
        const offer = params.readOnly
          ? candidate
          : (await manager.findOne(Offer, { where: { id: candidate.id }, lock: { mode: 'pessimistic_write' as const } })) ?? candidate;
        const lines: OfferCandidateItem[] = [];
        for (const item of items) {
          if (plans.has(item.cartItemId)) continue;
          if (await this.offerTargetsProduct(manager, offer, vendorBranchId, item.productId, item.categoryId)) lines.push(item);
        }
        if (lines.length === 0) continue;
        let maxPieces: number | null = null;
        if (offer.totalAllocationLimit != null) maxPieces = Math.max(0, offer.totalAllocationLimit - Number(offer.consumedUnitsCount ?? 0));
        if (offer.perCustomerLifetimeLimit != null) {
          const used = await this.sumCustomerConsumedQuantity(manager, offer.id, params.customerId);
          const left = Math.max(0, offer.perCustomerLifetimeLimit - used);
          maxPieces = maxPieces == null ? left : Math.min(maxPieces, left);
        }
        const plan = planBuyXGetY(
          lines.map((l) => ({ cartItemId: l.cartItemId, quantity: l.quantity, unitPriceMinor: l.unitPriceMinor })),
          {
            buyQuantity: offer.buyQuantity ?? 0,
            getQuantity: offer.getQuantity ?? 0,
            getDiscountPercent: offer.getDiscountPercent ?? 0,
            maxRoundsPerOrder: offer.perOrderLimit ?? null,
            maxDiscountedPieces: maxPieces,
            budgetLeftMinor: offer.budgetCapMinor != null ? Math.max(0, Number(offer.budgetCapMinor) - Number(offer.consumedDiscountMinor ?? 0)) : null,
          },
        );
        for (const [cartItemId, line] of plan.lines) {
          const item = lines.find((l) => l.cartItemId === cartItemId)!;
          plans.set(cartItemId, {
            offer,
            discountedQuantity: line.pieces,
            discountPerUnitMinor: Math.round(line.discountMinor / line.pieces),
            discountAmountMinor: line.discountMinor,
            originalUnitPriceMinor: item.unitPriceMinor,
          });
        }
      }
    }
    return plans;
  }

  /**
   * SUBTOTAL_DISCOUNT planning - one plan per VendorBranch segment,
   * never per item. items here must already be scoped to ONE
   * VendorBranch's segment by the caller. alreadyFlashSaledCartItemIds
   * - items that already received a FLASH_SALE plan are excluded from
   * this segment's eligible subtotal (mutual exclusion, decision 6).
   *
   * Per-customer cumulative USE-COUNT limit is checked separately via
   * checkSubtotalDiscountCustomerLimit (needs customerId) - the caller
   * must call both before accepting a plan.
   */
  async planSubtotalDiscountForSegment(
    manager: EntityManager,
    params: { vendorBranchId: string; items: OfferCandidateItem[]; alreadyFlashSaledCartItemIds: Set<string>; readOnly?: boolean },
  ): Promise<{ plan: OfferSegmentPlan | null; lockedOffer: Offer | null }> {
    const now = new Date();
    const eligibleItems = params.items.filter(
      (item) => item.pricingUnit !== PricingUnit.WEIGHT && !params.alreadyFlashSaledCartItemIds.has(item.cartItemId),
    );
    if (eligibleItems.length === 0) return { plan: null, lockedOffer: null };

    const candidateOfferIds = new Set<string>();
    for (const item of eligibleItems) {
      const matching = await this.findMatchingActiveOffers(manager, {
        vendorBranchId: params.vendorBranchId,
        productId: item.productId,
        categoryId: item.categoryId,
        now,
        mechanism: OfferMechanism.SUBTOTAL_DISCOUNT,
      });
      for (const o of matching) candidateOfferIds.add(o.id);
    }
    if (candidateOfferIds.size === 0) return { plan: null, lockedOffer: null };

    let bestPlan: OfferSegmentPlan | null = null;
    let bestLockedOffer: Offer | null = null;

    for (const offerId of candidateOfferIds) {
      const locked = await manager.findOne(Offer, {
        where: { id: offerId },
        ...(params.readOnly ? {} : { lock: { mode: 'pessimistic_write' as const } }),
      });
      if (!locked) continue;

      const targetedItems: OfferCandidateItem[] = [];
      for (const item of eligibleItems) {
        if (await this.offerTargetsProduct(manager, locked, item.vendorBranchId, item.productId, item.categoryId)) {
          targetedItems.push(item);
        }
      }
      if (targetedItems.length === 0) continue;

      const eligibleSubtotalMinor = targetedItems.reduce((sum, i) => sum + i.quantity * i.unitPriceMinor, 0);

      let discountAmountMinor = this.computeSubtotalDiscount(locked, eligibleSubtotalMinor);
      if (discountAmountMinor <= 0) continue;

      if (locked.totalAllocationLimit != null && locked.consumedUnitsCount >= locked.totalAllocationLimit) {
        continue;
      }

      if (locked.budgetCapMinor != null) {
        const remainingBudget = Math.max(0, locked.budgetCapMinor - locked.consumedDiscountMinor);
        if (remainingBudget <= 0) continue;
        discountAmountMinor = Math.min(discountAmountMinor, remainingBudget);
      }

      if (!bestPlan || discountAmountMinor > bestPlan.discountAmountMinor) {
        bestPlan = { offer: locked, eligibleSubtotalMinor, discountAmountMinor };
        bestLockedOffer = locked;
      }
    }

    return { plan: bestPlan, lockedOffer: bestLockedOffer };
  }

  /**
   * COUPON (PD-006). Validates a code the customer entered and plans its discount for the ONE vendor segment it belongs to —
   * a coupon never spreads across unrelated vendors. Everything is decided here on the server: validity window, active flag,
   * scope (vendor branch / product / category, via the offer's targeting), minimum eligible subtotal, per-customer and global
   * use limits, and the budget cap. Items already discounted by a Flash Sale and weighed items are never eligible (the same
   * rules as automatic subtotal discounts). A rejected code is reported with a machine-readable reason, never thrown, so a
   * quote can show it while an order creation can refuse it.
   */
  async planCouponForCart(
    manager: EntityManager,
    params: {
      code: string;
      customerId: string;
      segments: Array<{ groupIndex: number; vendorBranchId: string; items: OfferCandidateItem[] }>;
      alreadyFlashSaledCartItemIds: Set<string>;
      readOnly?: boolean;
    },
  ): Promise<
    | { status: 'APPLIED'; groupIndex: number; vendorBranchId: string; plan: OfferSegmentPlan; code: string }
    | { status: 'REJECTED'; reasonCode: string; message: string }
  > {
    const reject = (reasonCode: string, message: string) => ({ status: 'REJECTED' as const, reasonCode, message });
    const code = params.code.trim().toUpperCase();

    const found = await manager
      .createQueryBuilder(Offer, 'offer')
      .where('lower(offer.coupon_code) = lower(:code)', { code })
      .getOne();
    if (!found || found.mechanism !== OfferMechanism.SUBTOTAL_DISCOUNT) {
      return reject('COUPON_NOT_FOUND', 'This coupon code is not valid.');
    }
    const now = new Date();
    if (!found.isActive) return reject('COUPON_INACTIVE', 'This coupon is not active.');
    if (now < found.startAt) return reject('COUPON_NOT_STARTED', 'This coupon is not active yet.');
    if (now >= found.endAt) return reject('COUPON_EXPIRED', 'This coupon has expired.');

    const segment = params.segments.find((s) => s.vendorBranchId === found.vendorBranchId);
    if (!segment) {
      return reject('COUPON_NOT_APPLICABLE_TO_CART', 'This coupon only applies to a vendor that is not in your cart.');
    }

    const offer = await manager.findOne(Offer, {
      where: { id: found.id },
      ...(params.readOnly ? {} : { lock: { mode: 'pessimistic_write' as const } }),
    });
    if (!offer) return reject('COUPON_NOT_FOUND', 'This coupon code is not valid.');

    const eligibleItems = segment.items.filter(
      (item) => item.pricingUnit !== PricingUnit.WEIGHT && !params.alreadyFlashSaledCartItemIds.has(item.cartItemId),
    );
    const targetedItems: OfferCandidateItem[] = [];
    for (const item of eligibleItems) {
      if (await this.offerTargetsProduct(manager, offer, item.vendorBranchId, item.productId, item.categoryId)) {
        targetedItems.push(item);
      }
    }
    if (targetedItems.length === 0) {
      return reject('COUPON_NO_ELIGIBLE_ITEMS', 'None of the items in your cart are eligible for this coupon.');
    }

    const eligibleSubtotalMinor = targetedItems.reduce((sum, i) => sum + i.quantity * i.unitPriceMinor, 0);
    if (offer.minimumEligibleSubtotalMinor != null && eligibleSubtotalMinor < offer.minimumEligibleSubtotalMinor) {
      return reject('COUPON_MINIMUM_NOT_MET', 'Your eligible items do not reach the minimum for this coupon.');
    }
    if (offer.totalAllocationLimit != null && offer.consumedUnitsCount >= offer.totalAllocationLimit) {
      return reject('COUPON_USAGE_LIMIT_REACHED', 'This coupon has reached its usage limit.');
    }
    if (!(await this.checkSubtotalDiscountCustomerLimit(manager, { offer, customerId: params.customerId }))) {
      return reject('COUPON_CUSTOMER_LIMIT_REACHED', 'You have already used this coupon the maximum number of times.');
    }

    let discountAmountMinor = this.computeSubtotalDiscount(offer, eligibleSubtotalMinor);
    if (discountAmountMinor <= 0) return reject('COUPON_NO_ELIGIBLE_ITEMS', 'This coupon gives no discount on your cart.');
    if (offer.budgetCapMinor != null) {
      const remainingBudget = Math.max(0, offer.budgetCapMinor - offer.consumedDiscountMinor);
      if (remainingBudget <= 0) return reject('COUPON_BUDGET_EXHAUSTED', 'This coupon is no longer available.');
      discountAmountMinor = Math.min(discountAmountMinor, remainingBudget);
    }

    return {
      status: 'APPLIED',
      groupIndex: segment.groupIndex,
      vendorBranchId: segment.vendorBranchId,
      plan: { offer, eligibleSubtotalMinor, discountAmountMinor },
      code: offer.couponCode ?? code,
    };
  }

  async checkSubtotalDiscountCustomerLimit(
    manager: EntityManager,
    params: { offer: Offer; customerId: string },
  ): Promise<boolean> {
    if (params.offer.perCustomerLifetimeLimit == null) return true;
    // PD-014: a discount given back (its segment rejected / its order cancelled) no longer counts as one of the customer's uses.
    const usedCount = await manager.count(OfferConsumption, {
      where: { offerId: params.offer.id, customerId: params.customerId, isReversed: false },
    });
    return usedCount < params.offer.perCustomerLifetimeLimit;
  }

  private async sumCustomerConsumedQuantity(manager: EntityManager, offerId: string, customerId: string): Promise<number> {
    // Offers Final System — Flash Sale cancellation reversal:
    // reversed rows are excluded from the customer's cumulative
    // usage, per the FINAL approved rule.
    const { sum } = await manager
      .createQueryBuilder(OfferConsumption, 'c')
      .select('COALESCE(SUM(c.quantity_consumed), 0)', 'sum')
      .where('c.offer_id = :offerId AND c.customer_id = :customerId AND c.is_reversed = false', { offerId, customerId })
      .getRawOne();
    return Number(sum);
  }

  async finalizeConsumption(
    manager: EntityManager,
    params: {
      customerId: string;
      orderId: string;
      itemPlans: Map<string, OfferItemPlan>;
      orderItemIdByCartItemId: Map<string, string>;
      segmentPlans?: Array<{ plan: OfferSegmentPlan; orderVendorSegmentId: string }>;
    },
  ): Promise<void> {
    const touchedOffers = new Map<string, Offer>();

    for (const [cartItemId, plan] of params.itemPlans) {
      const orderItemId = params.orderItemIdByCartItemId.get(cartItemId);
      if (!orderItemId) continue;

      await manager.save(
        OfferConsumption,
        manager.create(OfferConsumption, {
          offerId: plan.offer.id,
          customerId: params.customerId,
          orderId: params.orderId,
          mechanismSnapshot: plan.offer.mechanism === OfferMechanism.BUY_X_GET_Y ? OfferMechanism.BUY_X_GET_Y : OfferMechanism.FLASH_SALE,
          orderItemId,
          quantityConsumed: plan.discountedQuantity,
          discountAppliedMinor: plan.discountAmountMinor,
          originalUnitPriceMinorSnapshot: plan.originalUnitPriceMinor,
          specialPriceMinorSnapshot: plan.offer.mechanism === OfferMechanism.FLASH_SALE ? plan.specialPriceMinor ?? plan.offer.specialPriceMinor : null,
          storeShareMinor: storePartOf(plan.offer, plan.discountAmountMinor),
        }),
      );

      const tracked = touchedOffers.get(plan.offer.id) ?? plan.offer;
      tracked.consumedUnitsCount = (tracked.consumedUnitsCount ?? 0) + plan.discountedQuantity;
      tracked.consumedDiscountMinor = (tracked.consumedDiscountMinor ?? 0) + plan.discountAmountMinor;
      touchedOffers.set(plan.offer.id, tracked);
    }

    for (const { plan, orderVendorSegmentId } of params.segmentPlans ?? []) {
      await manager.save(
        OfferConsumption,
        manager.create(OfferConsumption, {
          offerId: plan.offer.id,
          customerId: params.customerId,
          orderId: params.orderId,
          mechanismSnapshot: OfferMechanism.SUBTOTAL_DISCOUNT,
          orderVendorSegmentId,
          quantityConsumed: 1,
          discountAppliedMinor: plan.discountAmountMinor,
          discountTypeSnapshot: plan.offer.discountType,
          discountValueSnapshot: plan.offer.discountValue,
          eligibleSubtotalMinorSnapshot: plan.eligibleSubtotalMinor,
          storeShareMinor: storePartOf(plan.offer, plan.discountAmountMinor),
        }),
      );

      const tracked = touchedOffers.get(plan.offer.id) ?? plan.offer;
      tracked.consumedUnitsCount = (tracked.consumedUnitsCount ?? 0) + 1;
      tracked.consumedDiscountMinor = (tracked.consumedDiscountMinor ?? 0) + plan.discountAmountMinor;
      touchedOffers.set(plan.offer.id, tracked);
    }

    for (const offer of touchedOffers.values()) {
      await manager.save(Offer, offer);
    }
  }

  /**
   * Offers Final System — Flash Sale cancellation reversal (FINAL
   * approved rule). Called from OrderStateMachineService.transition()
   * inside the SAME locked order-cancellation transaction — never a
   * second transaction. Scoped by orderId only — never touches another
   * order's or customer's consumption. SUBTOTAL_DISCOUNT consumption
   * is deliberately untouched (this rule is FLASH_SALE-only, per the
   * approved instruction) — the `mechanismSnapshot` filter below is
   * what enforces that.
   *
   * IDEMPOTENT: the `isReversed: false` filter means a second call for
   * the same (already-reversed) order finds zero rows and is a
   * complete no-op — the Offer's derived cache is never decremented
   * twice for the same consumption. `Math.max(0, ...)` additionally
   * guards against ever driving a cache column negative, even in a
   * hypothetical data-inconsistency scenario.
   *
   * Historical record is NEVER deleted or overwritten beyond the two
   * new columns — quantityConsumed, discountAppliedMinor, and every
   * snapshot field remain exactly as originally written, preserving
   * full audit history.
   */
  async reverseFlashSaleConsumptionForOrder(
    manager: EntityManager,
    orderId: string,
    /**
     * Partial vendor cancellation: when given, ONLY the consumptions of these order items are reversed (the items of
     * the cancelled segment); the other vendors' flash-sale allocations stay consumed. Omitted = the whole order, as
     * before.
     */
    onlyOrderItemIds?: string[],
  ): Promise<void> {
    if (onlyOrderItemIds && onlyOrderItemIds.length === 0) return;
    const consumptions = await manager.find(OfferConsumption, {
      where: {
        orderId,
        mechanismSnapshot: In(ITEM_MECHANISMS),
        isReversed: false,
        ...(onlyOrderItemIds ? { orderItemId: In(onlyOrderItemIds) } : {}),
      },
    });
    if (consumptions.length === 0) return; // nothing to reverse — already reversed, or no FLASH_SALE consumption on this order

    // Lock every distinct touched Offer row BEFORE mutating any cache
    // counter — same pessimistic_write discipline as consumption
    // itself, so a concurrent checkout against the same Offer can
    // never read a stale consumedUnitsCount mid-reversal.
    const offerIds = [...new Set(consumptions.map((c) => c.offerId))];
    const lockedOffers = new Map<string, Offer>();
    for (const offerId of offerIds) {
      const locked = await manager.findOne(Offer, { where: { id: offerId }, lock: { mode: 'pessimistic_write' } });
      if (locked) lockedOffers.set(offerId, locked);
    }

    const now = new Date();
    for (const consumption of consumptions) {
      consumption.isReversed = true;
      consumption.reversedAt = now;
      await manager.save(OfferConsumption, consumption);

      const offer = lockedOffers.get(consumption.offerId);
      if (offer) {
        offer.consumedUnitsCount = Math.max(0, offer.consumedUnitsCount - consumption.quantityConsumed);
        offer.consumedDiscountMinor = Math.max(0, offer.consumedDiscountMinor - consumption.discountAppliedMinor);
      }
    }

    for (const offer of lockedOffers.values()) {
      await manager.save(Offer, offer);
    }
    await this.releaseStoreParts(manager, consumptions, lockedOffers);
    await this.recordDiscountRestorations(manager, orderId, consumptions);
  }

  /**
   * PD-027: a reversed discount is no longer given, so the store's part of it leaves the order part too — the driver pays the store
   * that much more (STORE) or the store no longer owes it at settlement (SHARED / a Hatly offer with a store share). Never below 0.
   */
  private async releaseStoreParts(manager: EntityManager, reversed: OfferConsumption[], offers: Map<string, Offer>): Promise<void> {
    for (const c of reversed) {
      const part = Number(c.storeShareMinor ?? 0);
      if (part <= 0) continue;
      const column = offers.get(c.offerId)?.fundedBy === OfferFundedBy.STORE ? 'store_paid_discount_minor' : 'store_share_owed_minor';
      if (c.orderVendorSegmentId) {
        await manager.query(`UPDATE order_vendor_segments SET ${column} = greatest(0, ${column} - $2) WHERE id = $1`, [c.orderVendorSegmentId, part]);
      } else if (c.orderItemId) {
        await manager.query(
          `UPDATE order_vendor_segments s SET ${column} = greatest(0, s.${column} - $2) FROM order_items i WHERE i.id = $1 AND s.id = i.order_vendor_segment_id`,
          [c.orderItemId, part],
        );
      }
    }
  }

  /**
   * PD-014 — discount / coupon restoration. A SUBTOTAL_DISCOUNT (automatic offer OR coupon: a coupon is an offer with a code) is
   * consumed per vendor SEGMENT, in ONE OfferConsumption row that carries the whole discount of that segment. Rejecting the segment
   * therefore removes exactly that segment's discount (100 % of what is attributable to it — the discount is never spread over other
   * vendors, so there is no apportioning and no rounding), and this gives its entitlement back, once:
   *   - the row is marked reversed (kept as history — never deleted), so the customer's per-customer limit stops counting it;
   *   - `offer.consumedUnitsCount` −1 (the usage limit) and `offer.consumedDiscountMinor` − the row's discount (the budget cap), each
   *     never below 0 and never by more than the row itself recorded, so the offer can never be credited beyond what was consumed.
   * Money is untouched here: the customer never paid the discount, so the refund (wallet / transfer / amount due) is computed from the
   * reduced order total by the existing partial-cancellation logic and is not changed by restoring the entitlement.
   *
   * Exactly once: only rows still `isReversed = false` are touched, under the caller's order lock and a pessimistic lock on the Offer
   * row; a repeat finds nothing. `onlySegmentIds` limits it to the rejected segment(s); omitted = every segment of the order.
   */
  async reverseSubtotalDiscountConsumptionForOrder(manager: EntityManager, orderId: string, onlySegmentIds?: string[]): Promise<void> {
    if (onlySegmentIds && onlySegmentIds.length === 0) return;
    const consumptions = await manager.find(OfferConsumption, {
      where: {
        orderId,
        mechanismSnapshot: OfferMechanism.SUBTOTAL_DISCOUNT,
        isReversed: false,
        ...(onlySegmentIds ? { orderVendorSegmentId: In(onlySegmentIds) } : {}),
      },
    });
    if (consumptions.length === 0) return;

    const lockedOffers = new Map<string, Offer>();
    for (const offerId of [...new Set(consumptions.map((c) => c.offerId))].sort()) {
      const locked = await manager.findOne(Offer, { where: { id: offerId }, lock: { mode: 'pessimistic_write' } });
      if (locked) lockedOffers.set(offerId, locked);
    }

    const now = new Date();
    for (const consumption of consumptions) {
      consumption.isReversed = true;
      consumption.reversedAt = now;
      await manager.save(OfferConsumption, consumption);
      const offer = lockedOffers.get(consumption.offerId);
      if (offer) {
        offer.consumedUnitsCount = Math.max(0, offer.consumedUnitsCount - Math.max(1, consumption.quantityConsumed));
        offer.consumedDiscountMinor = Math.max(0, offer.consumedDiscountMinor - Number(consumption.discountAppliedMinor));
      }
    }
    for (const offer of lockedOffers.values()) await manager.save(Offer, offer);
    await this.releaseStoreParts(manager, consumptions, lockedOffers);
    await this.recordDiscountRestorations(manager, orderId, consumptions);
  }

  /**
   * PD-015 - appends the compensating HATLY_FUNDED_OFFER_DISCOUNT_RESTORED event for each consumption row that has JUST been reversed,
   * inside the caller's transaction (so it commits or rolls back with the rejection/cancellation). The original event is never modified.
   * Called only with rows this call flipped from `isReversed=false` (under the order lock), and keyed per consumption row, so a repeat or
   * a concurrent request can neither double-compensate nor compensate something that was never recorded. If the original event does not
   * exist (an order that never recorded one) nothing is compensated - a restoration without an original would make the net negative.
   */
  private async recordDiscountRestorations(manager: EntityManager, orderId: string, reversed: OfferConsumption[]): Promise<void> {
    // PD-027: only Hatly's part was recorded as Hatly's cost, so only Hatly's part is given back (the store's part left with the order).
    const hatlyPart = (c: OfferConsumption) => Math.max(0, Number(c.discountAppliedMinor) - Number(c.storeShareMinor ?? 0));
    const positive = reversed.filter((c) => hatlyPart(c) > 0);
    if (positive.length === 0) return;
    const original = await manager.getRepository(FinancialEvent).findOne({
      where: { idempotencyKey: `hatly-funded-offer-discount:${orderId}` },
    });
    if (!original) return;

    // A flash-sale consumption belongs to an ITEM; its segment is the item's segment. A subtotal discount carries its segment directly.
    const itemIds = positive.filter((c) => !c.orderVendorSegmentId && c.orderItemId).map((c) => c.orderItemId as string);
    const segmentByItem = new Map<string, string>();
    if (itemIds.length > 0) {
      const rows: Array<{ id: string; order_vendor_segment_id: string }> = await manager.query(
        'SELECT id, order_vendor_segment_id FROM order_items WHERE id = ANY($1::uuid[])',
        [itemIds],
      );
      for (const r of rows) segmentByItem.set(r.id, r.order_vendor_segment_id);
    }
    for (const c of positive) {
      await this.financialEventService.record(
        {
          type: FinancialEventType.HATLY_FUNDED_OFFER_DISCOUNT_RESTORED,
          direction: FinancialEventDirection.INFORMATIONAL,
          idempotencyKey: `hatly-funded-offer-discount-restored:${c.id}`,
          amountMinor: hatlyPart(c),
          orderId,
          orderVendorSegmentId: c.orderVendorSegmentId ?? (c.orderItemId ? segmentByItem.get(c.orderItemId) ?? null : null),
          // No vendorBranchId on purpose: settlement derives a vendor's first activity from ANY event carrying one, and this
          // informational event must not influence it. The branch is reachable through the linked segment.
          relatedEventId: original.id,
          reason: 'Hatly-funded promotional discount restored: its vendor part was rejected or the order was cancelled (compensates HATLY_FUNDED_OFFER_DISCOUNT_RECORDED; the original is unchanged).',
        },
        manager,
      );
    }
  }

  async recordHatlyFundedDiscountEvent(orderId: string, totalDiscountMinor: number): Promise<void> {
    if (totalDiscountMinor <= 0) return;
    await this.financialEventService.record({
      type: FinancialEventType.HATLY_FUNDED_OFFER_DISCOUNT_RECORDED,
      direction: FinancialEventDirection.INFORMATIONAL,
      idempotencyKey: `hatly-funded-offer-discount:${orderId}`,
      amountMinor: totalDiscountMinor,
      orderId,
      reason: 'Hatly-funded promotional discount (the part stores pay is not included, PD-027) - Vendor commission basis is unaffected (see OrderFinancialEventsService).',
    });
  }

  /** The special price replaces the product's BASE price only; options stay payable on top (see OfferCandidateItem.basePriceMinor). */
  private computeFlashSaleDiscountPerUnit(specialPriceMinor: number | null, basePriceMinor: number): number {
    if (specialPriceMinor == null) return 0;
    return Math.max(0, basePriceMinor - specialPriceMinor);
  }

  /** PD-056: this product's own price / % off in each offer that lists it (offer id -> row). One query. */
  private async ownPricesFor(manager: EntityManager, productId: string): Promise<Map<string, OfferProduct>> {
    const rows = await manager.find(OfferProduct, { where: { productId } });
    return new Map(rows.filter((r) => r.specialPriceMinor != null || r.discountPercent != null).map((r) => [r.offerId, r]));
  }

  private computeSubtotalDiscount(offer: Offer, eligibleSubtotalMinor: number): number {
    if (offer.minimumEligibleSubtotalMinor != null && eligibleSubtotalMinor < offer.minimumEligibleSubtotalMinor) {
      return 0;
    }

    let calculated: number;
    if (offer.discountType === DiscountType.PERCENTAGE) {
      calculated = Math.round((eligibleSubtotalMinor * (offer.discountValue ?? 0)) / 10000);
    } else {
      calculated = Math.min(offer.discountValue ?? 0, eligibleSubtotalMinor);
    }

    if (offer.maximumDiscountMinor != null) {
      calculated = Math.min(calculated, offer.maximumDiscountMinor);
    }

    return Math.max(0, calculated);
  }

  private async findMatchingActiveOffers(
    manager: EntityManager,
    params: { vendorBranchId: string; productId: string; categoryId: string; now: Date; mechanism: OfferMechanism },
  ): Promise<Offer[]> {
    // Sequential on purpose: `manager` is frequently a TRANSACTION's
    // manager, i.e. ONE pg connection. Firing three queries at once on
    // a single connection is deprecated in node-postgres 8 ("Calling
    // client.query() when the client is already executing a query") and
    // becomes an error in pg 9 — flagged by the real-database
    // integration suite. Same three queries, same results.
    const byProduct = await manager.find(OfferProduct, { where: { productId: params.productId } });
    const byCategory = await manager.find(OfferCategory, { where: { productCategoryId: params.categoryId } });
    const branchOffers = await manager.find(Offer, { where: { vendorBranchId: params.vendorBranchId, mechanism: params.mechanism } });

    const targetedOfferIds = new Set([...byProduct.map((r) => r.offerId), ...byCategory.map((r) => r.offerId)]);

    const branchWideOfferIds = new Set<string>();
    for (const offer of branchOffers) {
      const hasProductTargets = await manager.count(OfferProduct, { where: { offerId: offer.id } });
      if (hasProductTargets > 0) continue;
      const hasCategoryTargets = await manager.count(OfferCategory, { where: { offerId: offer.id } });
      if (hasCategoryTargets > 0) continue;
      branchWideOfferIds.add(offer.id);
    }

    const candidateOfferIds = [...new Set([...targetedOfferIds, ...branchWideOfferIds])];
    if (candidateOfferIds.length === 0) return [];

    const offers = await manager.find(Offer, {
      where: { id: In(candidateOfferIds), vendorBranchId: params.vendorBranchId, mechanism: params.mechanism },
    });
    // A coupon offer (one with a code) is NEVER applied automatically — only when its code is entered (see planCouponForCart).
    return offers.filter((o) => !o.couponCode && o.isActive && o.startAt <= params.now && params.now < o.endAt);
  }

  private async offerTargetsProduct(
    manager: EntityManager,
    offer: Offer,
    vendorBranchId: string,
    productId: string,
    categoryId: string,
  ): Promise<boolean> {
    if (offer.vendorBranchId !== vendorBranchId) return false;
    const directCount = await manager.count(OfferProduct, { where: { offerId: offer.id, productId } });
    if (directCount > 0) return true;
    const categoryCount = await manager.count(OfferCategory, { where: { offerId: offer.id, productCategoryId: categoryId } });
    if (categoryCount > 0) return true;
    const anyProductTargets = await manager.count(OfferProduct, { where: { offerId: offer.id } });
    const anyCategoryTargets = await manager.count(OfferCategory, { where: { offerId: offer.id } });
    return anyProductTargets === 0 && anyCategoryTargets === 0;
  }
}
