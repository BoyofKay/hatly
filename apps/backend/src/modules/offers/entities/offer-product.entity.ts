import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import { BaseEntity } from '../../../database/base.entity';
import { Offer } from './offer.entity';
import { Product } from '../../products/entities/product.entity';

/**
 * Direct Product targeting for an Offer — one of two separate join
 * tables (see OfferCategory for the other), per the approved design:
 * never a generic polymorphic target table. Live FK to `products` is
 * appropriate here (unlike historical/snapshot tables elsewhere in
 * this codebase) — Offer targeting reflects CURRENT catalog state, and
 * Products are never hard-deleted (soft-delete only), so the FK always
 * resolves. Unique on (offerId, productId) — see the migration.
 */
@Entity({ name: 'offer_products' })
export class OfferProduct extends BaseEntity {
  @ManyToOne(() => Offer)
  @JoinColumn({ name: 'offer_id' })
  offer: Offer;

  @Index()
  @Column({ name: 'offer_id' })
  offerId: string;

  @ManyToOne(() => Product)
  @JoinColumn({ name: 'product_id' })
  product: Product;

  @Index()
  @Column({ name: 'product_id' })
  productId: string;

  /**
   * PD-056 (owner 2026-12-23), FLASH_SALE only: this product's OWN price after discount. At most one of this and [discountPercent];
   * with neither, the offer's shared `specialPriceMinor` applies (as before).
   */
  @Column({ name: 'special_price_minor', type: 'bigint', nullable: true, transformer: { to: (v?: number | null) => v, from: (v: string | null) => (v == null ? null : Number(v)) } })
  specialPriceMinor?: number | null;

  /** PD-056, FLASH_SALE only: this product's own % off its price (1–99); the sale price is the price less this %, rounded. */
  @Column({ name: 'discount_percent', type: 'int', nullable: true })
  discountPercent?: number | null;
}

/** PD-056: the sale price of one product under a flash sale — its own price, else its own % off, else the offer's shared price. */
export function flashSalePriceFor(
  offer: { specialPriceMinor?: number | null },
  own: { specialPriceMinor?: number | null; discountPercent?: number | null } | undefined,
  basePriceMinor: number | null | undefined,
): number | null {
  if (own?.specialPriceMinor != null) return Number(own.specialPriceMinor);
  if (own?.discountPercent != null) {
    if (basePriceMinor == null) return null;
    return Math.round((basePriceMinor * (100 - own.discountPercent)) / 100);
  }
  return offer.specialPriceMinor != null ? Number(offer.specialPriceMinor) : null;
}
