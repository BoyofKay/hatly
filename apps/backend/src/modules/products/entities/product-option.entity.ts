import { Column, Entity, FindOptionsOrder, Index, JoinColumn, ManyToOne, OneToMany } from 'typeorm';
import { BaseEntity } from '../../../database/base.entity';
import { Product } from './product.entity';
import { ProductOptionValue } from './product-option-value.entity';

/**
 * A selectable group on a product — e.g. "Size" (isRequired,
 * allowsMultiple=false) or "Extra toppings" (optional,
 * allowsMultiple=true). Cart validation (see cart.service.ts) reads
 * isRequired/allowsMultiple directly off this table — never trusts a
 * client's claim about which options are required.
 */
@Entity({ name: 'product_options' })
export class ProductOption extends BaseEntity {
  @ManyToOne(() => Product, (product) => product.options, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'product_id' })
  product: Product;

  @Index()
  @Column({ name: 'product_id' })
  productId: string;

  @Column({ type: 'varchar', length: 100 })
  name: string;

  @Column({ name: 'name_ar', type: 'varchar', length: 100, nullable: true })
  nameAr?: string | null;

  @Column({ name: 'is_required', type: 'boolean', default: false })
  isRequired: boolean;

  @Column({ name: 'allows_multiple', type: 'boolean', default: false })
  allowsMultiple: boolean;

  /**
   * Explicit selection limits. The EFFECTIVE rule (see option-selection.ts) also honours the original flags, so a group written before these
   * columns existed behaves exactly as before: `isRequired` ⇒ at least one; `!allowsMultiple` ⇒ at most one.
   */
  @Column({ name: 'min_selections', type: 'int', default: 0 })
  minSelections: number;

  /** Null = no cap (only meaningful when `allowsMultiple`). */
  @Column({ name: 'max_selections', type: 'int', nullable: true })
  maxSelections: number | null;

  /** Order customers see this group in on the item (admin-arranged; 0 = first). New groups go last. */
  @Column({ name: 'sort_order', type: 'int', default: 0 })
  sortOrder: number;

  @OneToMany(() => ProductOptionValue, (value) => value.option)
  values: ProductOptionValue[];
}

/**
 * The order of an item's option groups wherever they are listed (item page, admin editor): the admin's
 * arrangement, then the order they were added; values in the order they were added.
 */
export const OPTION_GROUP_ORDER: FindOptionsOrder<ProductOption> = { sortOrder: 'ASC', createdAt: 'ASC', id: 'ASC', values: { sortOrder: 'ASC', createdAt: 'ASC', id: 'ASC' } };
