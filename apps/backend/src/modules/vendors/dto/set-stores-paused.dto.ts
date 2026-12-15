import { IsBoolean } from 'class-validator';

/** PD-049 (owner 2026-12-15): pause / resume all stores (each store's own open switch is kept). */
export class SetStoresPausedDto {
  @IsBoolean()
  paused!: boolean;
}
