import { ArrayMaxSize, ArrayMinSize, IsArray, IsDefined, IsString, IsUUID, MaxLength, Matches, ValidateIf } from 'class-validator';

export const MAX_OUTLINE_POINTS = 500;

/** Save (or, with `points: null`, clear) one delivery zone's drawn outline. Each point is [latitude, longitude]. */
export class SaveZoneOutlineDto {
  @IsUUID() serviceAreaId: string;
  @IsString() @MaxLength(150) @Matches(/\S/) zoneName: string;
  @IsString() @MaxLength(150) @Matches(/\S/) zoneNameAr: string;

  /** Required: the corners, or an explicit null to clear. A missing field is refused (it must never clear by accident). */
  @IsDefined() @ValidateIf((o) => o.points !== null) @IsArray() @ArrayMinSize(3) @ArrayMaxSize(MAX_OUTLINE_POINTS)
  points: unknown[] | null;
}
