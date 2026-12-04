import { IsInt, IsOptional, IsString, IsUUID, IsUrl, Min, MaxLength, IsEnum } from 'class-validator';
import { InventoryMode } from '../inventory-mode.enum';
import { PricingUnit } from '../pricing-unit.enum';

/**
 * CONFIRMED (Phase I-A, Chunk 2): `vendorBranchId` is deliberately NOT
 * editable — branch ownership stays immutable after creation (the
 * critical isolation rule). `categoryId` MAY be reassigned — but only
 * validated in AdminProductsService to still belong to the product's
 * own (unchangeable) branch, never a cross-branch move.
 *
 * `pricingUnit`: owner decision 2026-12-02 (reverses the Chunk 3 lock — "everything must be editable"): an admin may switch a
 * product between PIECE and WEIGHT. The price must be re-entered in the new unit in the same request (and the quantity when
 * stock is TRACKED); the product leaves every open cart; placed orders keep their own unit snapshot. Rules in ProductsService.
 *
 * `isAvailable` has its own dedicated activate/deactivate endpoints.
 * Rating/Best-Selling cache fields are never present here — see
 * CreateProductDto's own comment.
 *
 * CHUNK 12A addition: `inventoryMode`/`quantity` — the OPEN/TRACKED
 * transition rules (quantity required+>=0 when moving to/staying
 * TRACKED, normalized to null on TRACKED→OPEN) are enforced in
 * AdminProductsService, not here, matching this DTO's existing
 * shape-only-validation convention.
 */
export class UpdateProductDto {
  /** Sold by PIECE or by WEIGHT (per kg). Changing it needs priceMinor (and quantity when TRACKED) in the same request. */
  @IsOptional()
  @IsEnum(PricingUnit)
  pricingUnit?: PricingUnit;

  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  nameAr?: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsString()
  descriptionAr?: string;

  @IsOptional()
  @IsUrl()
  imageUrl?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  priceMinor?: number;

  @IsOptional()
  @IsEnum(InventoryMode)
  inventoryMode?: InventoryMode;

  @IsOptional()
  @IsInt()
  @Min(0)
  quantity?: number;
}
