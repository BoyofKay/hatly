import { IsInt, ValidateIf, IsLatitude, IsLongitude, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

export class CreateServiceAreaDto {
  @IsString()
  @MaxLength(150)
  name: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  nameAr?: string;

  @IsLatitude()
  centerLatitude: number;

  @IsLongitude()
  centerLongitude: number;

  @IsInt()
  @Min(1)
  @Max(200000)
  radiusMeters: number;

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
