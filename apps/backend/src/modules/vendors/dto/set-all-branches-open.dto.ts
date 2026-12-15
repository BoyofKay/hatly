import { IsBoolean } from 'class-validator';

/** Owner 2026-12-15: open or close every active store branch at once (the "Open / close" popup on the Vendors page). */
export class SetAllBranchesOpenDto {
  @IsBoolean()
  open!: boolean;
}
