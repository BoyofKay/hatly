import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsUUID } from 'class-validator';

/** The complete new order of a branch's menu categories (owner request 2026-12-01: drag to sort). */
export class ReorderCategoriesDto {
  @IsUUID()
  vendorBranchId: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  ids: string[];
}

/** The complete new order of the products in one category. */
export class ReorderProductsDto {
  @IsUUID()
  categoryId: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(1000)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  ids: string[];
}

/** The complete new order of one product's option groups (owner request 2026-12-05: customers see them in this order). */
export class ReorderOptionGroupsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  ids: string[];
}

/** The complete new order of one option group's values (owner request 2026-12-06). */
export class ReorderOptionValuesDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  ids: string[];
}
