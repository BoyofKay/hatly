/**
 * Readable audit entries (owner plan, PD-028 follow-up "Step C"): for a change to one record (a route with an `:id`), the audit row
 * also says WHAT changed — each changed field with its value before and after — instead of only the names of the fields sent.
 *
 * How: the record is read by primary key just before the action and again after it succeeded; the two are compared column by column.
 * Only tables listed below are read (route segment → table), only by `id`, and only uuid ids — nothing from the request reaches SQL
 * except as a bound parameter. A wrong or missing match simply records no changes.
 *
 * Kept out on purpose (the log is an index of who touched what, not a copy of personal or payment data):
 *  - secrets (passwords, tokens, codes, keys, hashes) — never listed at all;
 *  - personal and payment details (phone, e-mail, national id, addresses, coordinates, bank/wallet/payout details) — listed as
 *    "changed" without values;
 *  - bookkeeping columns (created/updated time, version, search index).
 */

/** Route segment after `/admin/` or `/vendor/` → table whose `id` is the route's `:id`. */
export const AUDIT_TABLES: Record<string, string> = {
  'admin:vendors': 'vendors',
  'admin:vendor-branches': 'vendor_branches',
  'admin:products': 'products',
  'admin:product-categories': 'product_categories',
  'admin:catalog-products': 'catalog_products',
  'admin:offers': 'offers',
  'admin:promotions': 'promotions',
  'admin:delivery-zones': 'delivery_zones',
  'admin:service-areas': 'service_areas',
  'admin:sectors': 'marketplace_sectors',
  'admin:subcategories': 'marketplace_subcategories',
  'admin:home-banners': 'home_banners',
  'admin:vehicle-types': 'vehicle_types',
  'admin:drivers': 'drivers',
  'admin:customers': 'users',
  'admin:users': 'users',
  'admin:staff': 'users',
  'admin:vendor-staff': 'vendor_staff',
  'admin:orders': 'orders',
  'admin:employee-loans': 'employee_loans',
  'admin:cash-remainders': 'driver_cash_remainders',
  'admin:branch-change-requests': 'vendor_branch_change_requests',
  'admin:product-change-requests': 'product_change_requests',
  'admin:password-reset-requests': 'password_reset_requests',
  'admin:account-deletion-requests': 'account_deletion_requests',
  'admin:ops-alerts': 'ops_alerts',
  'admin:dispatch-alerts': 'dispatch_alerts',
  'admin:manual-transfer-payments': 'payments',
  'vendor:products': 'products',
  'vendor:branches': 'vendor_branches',
  'vendor:categories': 'product_categories',
  'vendor:orders': 'orders',
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SECRET = /pass(word|code)?|secret|token|otp|hash|key|mfa|salt|^code$|_code$/i;
const PERSONAL = /phone|e?mail|national|address|lat(itude)?$|lng$|lon(gitude)?$|location|geo|iban|account|wallet_number|instapay|payout|card|bank|ip_address|device/i;
const SKIP = /^(created_at|updated_at|deleted_at|version|search_vector|search_document|id)$/;
const MAX_FIELDS = 25;
const MAX_LEN = 120;

export interface FieldChange { field: string; before: string | null; after: string | null; hidden?: boolean }

/** `/api/v1/admin/offers/:id/pause` → `admin:offers`; null when the route has no `:id` or the area is unknown. */
export function auditTableFor(routeTemplate: string, params: Record<string, string> | undefined): { table: string; id: string } | null {
  const id = params?.id;
  if (!id || !UUID.test(id)) return null;
  const m = routeTemplate.match(/\/(admin|vendor)\/([^/]+)\/:id(\/|$)/);
  if (!m) return null;
  const table = AUDIT_TABLES[`${m[1]}:${m[2]}`];
  return table ? { table, id } : null;
}

function show(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s.length > MAX_LEN ? `${s.slice(0, MAX_LEN)}…` : s;
}

/** Field-by-field difference between two snapshots of one row (null `after` = the row was deleted). */
export function diffRows(before: Record<string, unknown> | null, after: Record<string, unknown> | null): FieldChange[] {
  if (!before) return [];
  const out: FieldChange[] = [];
  const keys = new Set([...Object.keys(before), ...Object.keys(after ?? {})]);
  for (const key of keys) {
    if (SKIP.test(key) || SECRET.test(key)) continue;
    const a = before[key];
    const b = after ? after[key] : null;
    if (JSON.stringify(a ?? null) === JSON.stringify(b ?? null)) continue;
    if (!after) continue; // deleted: the row itself is the change; values are not copied
    if (PERSONAL.test(key)) out.push({ field: key, before: null, after: null, hidden: true });
    else out.push({ field: key, before: show(a), after: show(b) });
    if (out.length >= MAX_FIELDS) break;
  }
  return out;
}
