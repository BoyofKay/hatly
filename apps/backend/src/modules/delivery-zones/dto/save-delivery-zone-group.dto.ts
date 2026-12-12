import { Type } from 'class-transformer';
import { ArrayMinSize, IsArray, IsIn, IsBoolean, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateNested, IsNumber } from 'class-validator';
import { MAX_ZONE_DELIVERY_FEE_MINOR } from './create-delivery-zone.dto';

const SINGLE_NAME = /^[^,،;|\r\n]+$/;

export class NeighborhoodEntryDto {
  @IsOptional() @IsUUID() id?: string;
  @IsString() @MaxLength(150) @Matches(/\S/) @Matches(SINGLE_NAME) name: string;
  @IsString() @MaxLength(150) @Matches(/\S/) @Matches(SINGLE_NAME) nameAr: string;
  @IsInt() @Min(0) @Max(MAX_ZONE_DELIVERY_FEE_MINOR) deliveryFeeMinor: number;
  @IsBoolean() isActive: boolean;
  /**
   * Owner decision 2026-11-29: the neighborhood / village centre point — used as the location of an address that has no map pin (Hatly /
   * Wasally route pricing). Both or neither; null clears it; must lie inside the service area.
   */
  @IsOptional() @IsNumber() @Min(-90) @Max(90) centerLatitude?: number | null;
  @IsOptional() @IsNumber() @Min(-180) @Max(180) centerLongitude?: number | null;
}

export class SaveDeliveryZoneGroupDto {
  /** Original group locator; null for a brand-new parent. */
  @IsOptional() @IsUUID() originalServiceAreaId?: string;
  @IsOptional() @IsString() originalZoneName?: string;
  @IsOptional() @IsString() originalZoneNameAr?: string;

  @IsUUID() serviceAreaId: string;
  @IsString() @MaxLength(150) @Matches(/\S/) @Matches(SINGLE_NAME) zoneName: string;
  @IsString() @MaxLength(150) @Matches(/\S/) @Matches(SINGLE_NAME) zoneNameAr: string;
  @IsInt() @Min(0) @Max(100000) displayOrder: number;
  @IsBoolean() isActive: boolean;
  /**
   * Owner decision 2026-12-12 (PD-035): a TOWN or VILLAGE delivery zone — picks the address check distances for all its
   * neighborhoods / villages. Omitted (an older panel): unchanged; a new zone is a VILLAGE.
   */
  @IsOptional() @IsIn(['TOWN', 'VILLAGE']) areaType?: 'TOWN' | 'VILLAGE';

  @IsArray() @ArrayMinSize(1) @ValidateNested({each:true}) @Type(() => NeighborhoodEntryDto)
  neighborhoods: NeighborhoodEntryDto[];
}
