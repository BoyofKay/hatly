import { IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

/**
 * Operations enter the price of a Hatly request or a store's custom request. Owner 2026-12-13: 0 is allowed with a written reason
 * (checked in AdHocPurchaseRecordService.confirmHatlyServicePrice); the store and driver paths keep PriceCustomItemDto (>= 1).
 */
export class ConfirmHatlyServicePriceDto {
  @IsInt()
  @Min(0)
  amountMinor: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  zeroPriceReason?: string;

  /**
   * PD-046 (owner 2026-12-14): how many places the driver shops from for a Hatly request (1 = one place, no extra fee). Each place after
   * the first adds the "Additional vendor delivery fee" (REGISTERED_VENDOR_ADDITIONAL_VENDOR_FEE_MINOR) to the delivery fee.
   */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10)
  places?: number;
}

/**
 * PD-046 (owner 2026-12-14): Operations may set the number of places on its own (e.g. a request that goes ahead without a price). 1 confirms
 * the request is from one place (no extra fee).
 */
export class SetHatlyPlacesDto {
  @IsInt()
  @Min(1)
  @Max(10)
  places!: number;
}
