import { IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';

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
}
