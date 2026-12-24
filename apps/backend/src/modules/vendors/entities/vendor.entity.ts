import { Column, Entity, OneToMany } from 'typeorm';
import { BaseEntity } from '../../../database/base.entity';
import { VendorBranch } from './vendor-branch.entity';

@Entity({ name: 'vendors' })
export class Vendor extends BaseEntity {
  @Column({ type: 'varchar', length: 150 })
  name: string;

  @Column({ name: 'name_ar', type: 'varchar', length: 150, nullable: true })
  nameAr?: string | null;

  // Inert Phase-1 legacy column: superseded by marketplace sectors, never written by the
  // application. Nullable since migration 1700003900000 (it was NOT NULL with no default, which
  // made every Vendor INSERT fail with a 500).
  @Column({ type: 'varchar', length: 50, nullable: true })
  category?: string | null;

  @Column({ name: 'logo_url', type: 'varchar', nullable: true })
  logoUrl?: string | null;

  /** Wide banner shown at the top of the store page (customer app). Optional. */
  @Column({ name: 'cover_image_url', type: 'varchar', nullable: true })
  coverImageUrl?: string | null;

  /**
   * Owner decision 2026-12-12 (PD-036): how this store's menu categories appear in the customer app. AUTO: large tiles when the store has
   * many categories (STORE_TILES_FROM categories or more), small chips otherwise; CHIPS / TILES: always that view. Same for every branch.
   */
  @Column({ name: 'category_view', type: 'varchar', length: 10, default: 'AUTO' })
  categoryView: StoreCategoryView;

  @Column({ name: 'commission_percent', type: 'numeric', precision: 5, scale: 2, default: 0 })
  commissionPercent: number;

  @Column({ name: 'is_active', type: 'boolean', default: true })
  isActive: boolean;

  /** PD-045: the store's place in the admin-arranged order of all stores (1 = first); null = not arranged (after, newest first). */
  @Column({ name: 'display_order', type: 'int', nullable: true })
  displayOrder?: number | null;

  /** PD-058: the store's place in the admin's "Recommended" Home row (1 = first); null = not recommended. */
  @Column({ name: 'recommended_order', type: 'int', nullable: true })
  recommendedOrder?: number | null;

  @OneToMany(() => VendorBranch, (branch) => branch.vendor)
  branches: VendorBranch[];
}

export type StoreCategoryView = 'AUTO' | 'CHIPS' | 'TILES';
export const STORE_CATEGORY_VIEWS: readonly StoreCategoryView[] = ['AUTO', 'CHIPS', 'TILES'];
