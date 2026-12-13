/** Owner 2026-12-13: an order line shows the product's Arabic name in Arabic and its English name in English (each falls back to the other). */
export function itemName(
  item: { productNameSnapshot?: string | null; productNameArSnapshot?: string | null },
  locale: string,
): string | null {
  const en = item.productNameSnapshot?.trim() || null;
  const ar = item.productNameArSnapshot?.trim() || null;
  return locale === 'ar' ? ar ?? en : en ?? ar;
}
