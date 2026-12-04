import { Role } from './role.enum';

/**
 * A phone number is unique per ACCOUNT TYPE (owner decision 2026-12-04): one person may hold a customer account, a driver account and
 * one dashboard account (Hatly staff OR store staff — they share one sign-in page) at the same time, each with its own password.
 * Mirrors the generated `users.account_kind` column (migration 1700011600000).
 */
export type AccountKind = 'CUSTOMER' | 'DRIVER' | 'DASHBOARD';

export const DASHBOARD_ROLES: Role[] = [Role.VENDOR, Role.VENDOR_MANAGER, Role.ADMIN, Role.SUPER_ADMIN];

export function accountKindOf(role: Role | string): AccountKind {
  return role === Role.CUSTOMER ? 'CUSTOMER' : role === Role.DRIVER ? 'DRIVER' : 'DASHBOARD';
}

export function rolesOfKind(kind: AccountKind): Role[] {
  return kind === 'CUSTOMER' ? [Role.CUSTOMER] : kind === 'DRIVER' ? [Role.DRIVER] : DASHBOARD_ROLES;
}
