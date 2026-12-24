import { ArrayMaxSize, ArrayUnique, IsArray, IsUUID } from 'class-validator';

/** PD-058: the complete "Recommended" list, first store first. An empty list removes every store from the row. */
export class SetRecommendedVendorsDto {
  @IsArray()
  @ArrayMaxSize(30)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  ids: string[];
}
