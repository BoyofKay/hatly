/** Drag to sort (owner request 2026-12-01). Pure helpers, unit-tested. */

/** The list with the item at `from` moved to position `to` (both in the original list's indexes). Out-of-range → unchanged copy. */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  const out = list.slice();
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return out;
  const [item] = out.splice(from, 1);
  out.splice(to, 0, item);
  return out;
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
