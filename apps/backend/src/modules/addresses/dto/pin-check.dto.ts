import { IsLatitude, IsLongitude, IsOptional, IsUUID } from 'class-validator';

/** POST /addresses/pin-check (PD-035): a map pin, and the neighborhood / village the customer chose, if any. */
export class PinCheckDto {
  @IsLatitude()
  latitude: number;

  @IsLongitude()
  longitude: number;

  @IsOptional()
  @IsUUID()
  deliveryZoneId?: string;
}
