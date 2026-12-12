import type { OpsAlert } from '../api/ops-alerts';

/** Several alerts about one order shown as ONE card (owner UAT 2026-11-29): the first (most urgent) leads, the others are listed under it. */
export type GroupedAlert = OpsAlert & { groupIds: string[]; also: OpsAlert[] };

/**
 * Groups alerts by order, keeping the input order (so sort urgent-first before calling). Alerts without an order (driver alerts) stay
 * on their own. The group is urgent if any alert is; it counts as seen / solved only when every alert in it is; the store parts waiting
 * for acceptance are merged (each store once).
 */
export function groupAlertsByOrder(alerts: OpsAlert[]): GroupedAlert[] {
  const out: GroupedAlert[] = [];
  const byOrder = new Map<string, GroupedAlert>();
  for (const a of alerts) {
    const g = a.orderId ? byOrder.get(a.orderId) : undefined;
    if (!g) {
      const lead: GroupedAlert = { ...a, groupIds: [a.id], also: [], pendingParts: [...(a.pendingParts ?? [])] };
      out.push(lead);
      if (a.orderId) byOrder.set(a.orderId, lead);
      continue;
    }
    g.groupIds.push(a.id);
    g.also.push(a);
    for (const p of a.pendingParts ?? []) if (!g.pendingParts!.some((q) => q.segmentId === p.segmentId)) g.pendingParts!.push(p);
    if (a.priority === 'CRITICAL') g.priority = 'CRITICAL';
    if (!a.acknowledgedAt) { g.acknowledgedAt = null; g.acknowledgedBy = null; }
    if (!a.resolvedAt) { g.resolvedAt = null; g.resolution = null; }
    if (a.priceHold && (!g.priceHold || g.priceHold === 'PRICE_NEEDED')) g.priceHold = a.priceHold;
    if (Date.parse(a.openedAt) < Date.parse(g.openedAt)) g.openedAt = a.openedAt;
  }
  // A price-held order offers no store acceptance, whichever alert carried the parts.
  // PD-037: PRICE_NEEDED (acceptance off) does not hold the order — the store parts stay.
  for (const g of out) if (g.priceHold === 'PRICING' || g.priceHold === 'AWAITING_CUSTOMER') g.pendingParts = [];
  return out;
}
