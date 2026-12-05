import { IsInt, ValidateIf, IsLatitude, IsLongitude, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

/** `isActive` has its own dedicated activate/deactivate endpoints, not a generic PATCH field — matches the established Vendor/Sector/Category convention. */
export class UpdateServiceAreaDto {
  @IsOptional()
  @IsString()
  @MaxLength(150)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  nameAr?: string;

  @IsOptional()
  @IsLatitude()
  centerLatitude?: number;

  @IsOptional()
  @IsLongitude()
  centerLongitude?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(200000)
  radiusMeters?: number;

  /** PD-024 hub point (both or neither). */
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsLatitude()
  hubLatitude?: number | null;

  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsLongitude()
  hubLongitude?: number | null;

  /** Free radius around the hub, in metres (no surcharge inside it). */
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsInt()
  @Min(0)
  @Max(200000)
  hubFreeRadiusMeters?: number | null;

  /** Far-store surcharge per km beyond the free radius, in piastres. */
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsInt()
  @Min(0)
  @Max(1000000)
  farStoreSurchargePerKmMinor?: number | null;
}
