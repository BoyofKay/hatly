import { IsBoolean, IsInt, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

/** PD-051: Operations correct the delivery address of an order before pickup. Amounts are never read from the body. */
export class CorrectOrderAddressDto {
  @IsUUID()
  deliveryZoneId: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  line1?: string;

  @IsOptional()
  @IsBoolean()
  keepPin?: boolean;

  /** What the preview showed (PD-051): saving is refused if the result is no longer the same. Checked only, never used as an amount. */
  @IsOptional()
  @IsInt()
  expectedNewNetFeeMinor?: number | null;

  @IsOptional()
  @IsInt()
  expectedNewTotalMinor?: number | null;

  @IsString()
  @MinLength(3)
  @MaxLength(300)
  reason: string;
}
