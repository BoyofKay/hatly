/** Drag to sort (owner request 2026-12-01). Pure helpers, unit-tested. */

/** The list with the item at `from` moved to position `to` (both in the original list's indexes). Out-of-range → unchanged copy. */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  const out = list.slice();
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return out;
  const [item] = out.splice(from, 1);
  out.splice(to, 0, item);
  return out;
}

/**
 * Owner request 2026-12-06: several rows dragged together. The `selected` rows (kept in their current relative order) move as one
 * block next to `targetId`: after it when dragged downwards, before it when dragged upwards. A target inside the selection → unchanged.
 */
export function moveMany<T>(list: readonly T[], selected: readonly T[], target: T): T[] {
  const pick = new Set(selected);
  if (pick.size === 0 || pick.has(target) || !list.includes(target)) return list.slice();
  const block = list.filter((x) => pick.has(x));
  const rest = list.filter((x) => !pick.has(x));
  const downwards = list.indexOf(target) > list.findIndex((x) => pick.has(x));
  const at = rest.indexOf(target) + (downwards ? 1 : 0);
  return [...rest.slice(0, at), ...block, ...rest.slice(at)];
}

/** The ids between two rows (inclusive), for Shift+click selection. */
export function rangeOf<T>(list: readonly T[], a: T, b: T): T[] {
  const i = list.indexOf(a), j = list.indexOf(b);
  if (i < 0 || j < 0) return [b].filter((x) => list.includes(x));
  return list.slice(Math.min(i, j), Math.max(i, j) + 1);
}

/** Products shown in menu order: grouped by their category's order, then the product order inside it (unknown categories last). */
export function menuOrder<P extends { id: string; categoryId: string; sortOrder?: number; createdAt?: string }>(
  products: readonly P[],
  categories: readonly { id: string }[],
): P[] {
  const rank = new Map(categories.map((c, i) => [c.id, i]));
  return products
    .map((p, i) => ({ p, i }))
    .sort((a, b) =>
      (rank.get(a.p.categoryId) ?? 1e9) - (rank.get(b.p.categoryId) ?? 1e9) ||
      (a.p.sortOrder ?? 0) - (b.p.sortOrder ?? 0) ||
      a.i - b.i, // the server's own order (newest first) for ties
    )
    .map(({ p }) => p);
}
