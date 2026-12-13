/**
 * Owner 2026-12-13: on an External / Direct order the pickup and drop-off are shown in the reader's language. The order stores one text per
 * end (what Operations typed, else the store's English name / the neighbourhood's Arabic name); these helpers work out the English and
 * Arabic forms when the order is read, so orders already created read correctly too.
 */
import { DeliveryAddressSnapshot, ExternalOrderDetails } from '../../orders/entities/order.entity';

type Query = (sql: string, params?: unknown[]) => Promise<any[]>;
export interface Bilingual { en: string; ar: string }
export interface BranchNames { name: string; nameAr: string | null; branchName: string }

type Zone = NonNullable<DeliveryAddressSnapshot['deliveryZone']>;

/** "Parent | Village" in one language, falling back to the other language's names. Null without a zone. */
export function zoneLabel(zone: Zone | null | undefined, arabic: boolean): string | null {
  if (!zone) return null;
  const pick = (ar?: string | null, en?: string | null) => (arabic ? ar || en : en || ar) || null;
  const name = pick(zone.nameAr, zone.name);
  if (!name) return null;
  const parent = pick(zone.zoneNameAr, zone.zoneName);
  return parent ? `${parent} | ${name}` : name;
}

/** The labels the order was created with when nobody typed an address (any language / format), so they are not taken as typed text. */
function automaticDropoffLabels(zone: Zone | null | undefined): Set<string> {
  const out = new Set<string>();
  if (!zone) return out;
  for (const arabic of [true, false]) {
    const l = zoneLabel(zone, arabic);
    if (l) out.add(l);
  }
  if (zone.nameAr) out.add(zone.nameAr);
  if (zone.name) out.add(zone.name);
  if (zone.zoneNameAr && zone.nameAr) out.add(`${zone.zoneNameAr} | ${zone.nameAr}`);
  return out;
}

/** The text Operations actually typed for the drop-off ('' when the stored text is only the neighbourhood's name). */
export function typedDropoff(details: ExternalOrderDetails | null | undefined, address: DeliveryAddressSnapshot | null | undefined): string {
  const text = (details?.dropoff?.text ?? '').trim();
  return text && !automaticDropoffLabels(address?.deliveryZone).has(text) ? text : '';
}

/** English / Arabic names of the registered stores an External / Direct order starts at. */
export async function pickupBranchNames(query: Query, ids: string[]): Promise<Map<string, BranchNames>> {
  const unique = [...new Set(ids.filter(Boolean))];
  if (unique.length === 0) return new Map();
  const rows = await query(
    `SELECT b.id, coalesce(v.name, b.name) AS name, coalesce(nullif(v.name_ar, ''), nullif(b.name_ar, '')) AS name_ar, b.name AS branch_name
       FROM vendor_branches b LEFT JOIN vendors v ON v.id = b.vendor_id WHERE b.id = ANY($1)`,
    [unique],
  );
  return new Map(rows.map((r) => [r.id as string, { name: r.name as string, nameAr: (r.name_ar as string | null) || null, branchName: r.branch_name as string }]));
}

/** Pickup and drop-off in both languages, or null for an order that is not External / Direct. */
export function externalLabels(
  order: { externalKind?: string | null; externalDetails?: ExternalOrderDetails | null; deliveryAddressSnapshot?: DeliveryAddressSnapshot | null },
  branches: Map<string, BranchNames>,
): { pickup: Bilingual; dropoff: Bilingual; typedDropoff: string } | null {
  const d = order.externalDetails;
  if (!order.externalKind || !d) return null;
  const branch = d.pickup?.vendorBranchId ? branches.get(d.pickup.vendorBranchId) : undefined;
  const typedPickup = (d.pickup?.text ?? '').trim();
  const pickupIsStore = !!branch && (!typedPickup || typedPickup === branch.name || typedPickup === branch.branchName);
  const pickup = pickupIsStore ? { en: branch!.name, ar: branch!.nameAr || branch!.name } : { en: typedPickup, ar: typedPickup };
  const typed = typedDropoff(d, order.deliveryAddressSnapshot);
  const zone = order.deliveryAddressSnapshot?.deliveryZone;
  const dropoff = typed ? { en: typed, ar: typed } : { en: zoneLabel(zone, false) ?? '', ar: zoneLabel(zone, true) ?? '' };
  return { pickup, dropoff, typedDropoff: typed };
}
