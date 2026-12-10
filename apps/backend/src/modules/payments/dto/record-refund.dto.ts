import { IsInt, IsOptional, IsString, IsUUID, Min } from 'class-validator';

export class RecordRefundDto {
  @IsInt()
  @Min(1)
  amountMinor: number;

  @IsOptional()
  @IsString()
  reason?: string;

  /** F-42: one id per refund form on the page, so a double click or a retry records the refund once. */
  @IsOptional()
  @IsUUID()
  requestId?: string;
}
