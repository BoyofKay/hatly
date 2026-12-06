import { ArrayMaxSize, ArrayMinSize, IsArray, IsOptional, IsString, IsUUID, MaxLength, Matches } from 'class-validator';

export const MAX_OUTLINE_POINTS = 500;

/** Save (or, with `points: null`, clear) one delivery zone's drawn outline. Each point is [latitude, longitude]. */
export class SaveZoneOutlineDto {
  @IsUUID() serviceAreaId: string;
  @IsString() @MaxLength(150) @Matches(/\S/) zoneName: string;
  @IsString() @MaxLength(150) @Matches(/\S/) zoneNameAr: string;

  @IsOptional() @IsArray() @ArrayMinSize(3) @ArrayMaxSize(MAX_OUTLINE_POINTS)
  points?: unknown[] | null;
}
