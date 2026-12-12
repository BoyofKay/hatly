import { IsIn, IsOptional, IsString, IsUrl, ValidateIf, MaxLength } from 'class-validator';

/**
 * CONFIRMED (Phase I-A, Chunk 1): mirrors CreateVendorDto's own scope
 * — `category`/`commissionPercent` are never touched here either;
 * `isActive` has its own dedicated activate/deactivate endpoints, not
 * a generic PATCH field, matching the established
 * Offers/MarketplaceSector convention.
 */
export class UpdateVendorDto {
  @IsOptional()
  @IsString()
  @MaxLength(150)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  nameAr?: string;

  /** An absolute https address, or '' to remove the logo (owner UAT 2026-11-28, BP-04). */
  @IsOptional()
  @ValidateIf((o: { logoUrl?: string }) => o.logoUrl !== '')
  @IsUrl()
  logoUrl?: string;

  /** Only '' (remove the banner) — a banner is set by uploading it (POST admin/vendors/:id/cover). */
  @IsOptional()
  @IsIn([''])
  coverImageUrl?: string;

  /** PD-036 (owner 2026-12-12): AUTO (default), CHIPS or TILES — how the store's categories appear in the customer app. */
  @IsOptional()
  @IsIn(['AUTO', 'CHIPS', 'TILES'])
  categoryView?: 'AUTO' | 'CHIPS' | 'TILES';
}
