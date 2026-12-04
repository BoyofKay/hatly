import { IsBoolean, IsOptional, IsUUID } from 'class-validator';

export class AssignDriverDto {
  @IsOptional()
  @IsUUID()
  driverId?: string;

  /** PD-021 D: the operator confirmed the "another delivery zone" warning. */
  @IsOptional()
  @IsBoolean()
  overrideZoneRule?: boolean;

  /** PD-021 D: the operator confirmed assigning over the driver's capacity (needs OVERRIDE_DISPATCH). */
  @IsOptional()
  @IsBoolean()
  overrideCapacity?: boolean;
}
