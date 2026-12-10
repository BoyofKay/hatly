import { IsIn, IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';

export class RejectManualTransferDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  /** F-06 (owner 2026-12-10): why — nothing arrived, or a smaller amount arrived. Omitted = the older terminal rejection. */
  @IsOptional()
  @IsIn(['NO_TRANSFER', 'WRONG_AMOUNT'])
  code?: 'NO_TRANSFER' | 'WRONG_AMOUNT';

  /** F-06: for WRONG_AMOUNT, the amount (minor units) that really arrived in this transfer; less than the amount expected. */
  @IsOptional()
  @IsInt()
  @Min(1)
  receivedMinor?: number;
}
