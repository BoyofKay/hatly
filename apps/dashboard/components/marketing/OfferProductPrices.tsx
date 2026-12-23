'use client';
import { minorToEgpInput, parseEgpToMinor } from '../../lib/money';
import { useLang } from '../../lib/ui/lang';
import type { OfferProductPrice } from '../../lib/api/admin-offers';

/**
 * PD-056: in a flash sale every chosen product can have its own sale price — "price after discount" in EGP, or "% off" its normal
 * price — or keep the offer's price. One row per chosen product, used by the create form and the edit window.
 */
export type PriceRow = { kind: 'OFFER' | 'PRICE' | 'PERCENT'; value: string };
export type PriceRows = Record<string, PriceRow>;
type ProductLite = { id: string; name: string; nameAr?: string | null; priceMinor?: number | null };

export function rowsFromPrices(prices: OfferProductPrice[] | undefined): PriceRows {
  const rows: PriceRows = {};
  for (const p of prices ?? []) {
    if (p.specialPriceMinor != null) rows[p.productId] = { kind: 'PRICE', value: minorToEgpInput(p.specialPriceMinor) };
    else if (p.discountPercent != null) rows[p.productId] = { kind: 'PERCENT', value: String(p.discountPercent) };
  }
  return rows;
}

/** The rows for the chosen products as the API wants them, or an error message pair [en, ar]. */
export function pricesFromRows(rows: PriceRows, productIds: string[], products: ProductLite[]): { ok: true; prices: OfferProductPrice[] } | { ok: false; error: [string, string] } {
  const prices: OfferProductPrice[] = [];
  for (const id of productIds) {
    const row = rows[id];
    if (!row || row.kind === 'OFFER') continue;
    const name = products.find((p) => p.id === id)?.name ?? '';
    if (row.kind === 'PRICE') {
      const m = parseEgpToMinor(row.value);
      if (!m.ok) return { ok: false, error: [`Enter the price after discount for ${name} in EGP, e.g. 75 or 49.50.`, `أدخل السعر بعد الخصم لـ ${name} بالجنيه، مثل 75 أو 49.50.`] };
      prices.push({ productId: id, specialPriceMinor: m.minor });
    } else {
      const n = Number(row.value);
      if (!Number.isInteger(n) || n < 1 || n > 99) return { ok: false, error: [`Enter the % off for ${name} as a whole number from 1 to 99.`, `أدخل نسبة الخصم لـ ${name} كرقم صحيح من 1 إلى 99.`] };
      prices.push({ productId: id, discountPercent: n });
    }
  }
  return { ok: true, prices };
}

/** True when every chosen product has its own price, so the offer's shared price is not needed. */
export function allPriced(rows: PriceRows, productIds: string[]): boolean {
  return productIds.length > 0 && productIds.every((id) => rows[id] && rows[id].kind !== 'OFFER');
}

export function OfferProductPrices({ productIds, products, rows, onChange }: { productIds: string[]; products: ProductLite[]; rows: PriceRows; onChange: (rows: PriceRows) => void }) {
  const { t, locale } = useLang();
  if (productIds.length === 0) return null;
  const set = (id: string, row: PriceRow) => onChange({ ...rows, [id]: row });
  const preview = (p: ProductLite, row: PriceRow): string => {
    if (p.priceMinor == null) return '';
    if (row.kind === 'PERCENT') {
      const n = Number(row.value);
      return Number.isInteger(n) && n >= 1 && n <= 99 ? `= ${minorToEgpInput(Math.round((p.priceMinor * (100 - n)) / 100))}` : '';
    }
    if (row.kind === 'PRICE') {
      const m = parseEgpToMinor(row.value);
      return m.ok && m.minor < p.priceMinor ? `−${Math.round(((p.priceMinor - m.minor) * 100) / p.priceMinor)}%` : '';
    }
    return '';
  };
  return (
    <fieldset className="rounded-lg border border-gray-200 p-2" data-testid="offer-product-prices">
      <legend className="px-1 text-xs font-semibold text-gray-700">{t('Price for each product', 'السعر لكل منتج')}</legend>
      <p className="mb-2 text-xs text-gray-500">
        {t('Give a product its own price after discount or its own % off, or leave it on the offer price.', 'حدّد لكل منتج سعره بعد الخصم أو نسبة خصمه، أو اتركه على سعر العرض.')}
      </p>
      <div className="space-y-2">
        {productIds.map((id) => {
          const p = products.find((x) => x.id === id);
          const row = rows[id] ?? { kind: 'OFFER', value: '' };
          return (
            <div key={id} className="space-y-1 border-b border-gray-100 pb-2 text-sm last:border-0 last:pb-0">
              <p className="break-words font-medium">
                <bdi>{(locale === 'ar' ? p?.nameAr || p?.name : p?.name) ?? id}</bdi>
                {p?.priceMinor != null && <span className="font-normal text-gray-500"> · {t('now', 'الآن')} <bdi dir="ltr">{minorToEgpInput(p.priceMinor)}</bdi></span>}
              </p>
              <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label={t('Price type', 'نوع السعر')}
                value={row.kind}
                onChange={(e) => set(id, { kind: e.target.value as PriceRow['kind'], value: '' })}
                className="min-h-[36px] rounded-lg border border-gray-300 bg-white px-2 py-1 text-sm"
              >
                <option value="OFFER">{t('Offer price', 'سعر العرض')}</option>
                <option value="PRICE">{t('Price after discount (EGP)', 'السعر بعد الخصم (ج.م)')}</option>
                <option value="PERCENT">{t('% off', 'نسبة الخصم %')}</option>
              </select>
              {row.kind === 'OFFER' ? (
                null
              ) : (
                <input
                  aria-label={row.kind === 'PRICE' ? t('Price after discount (EGP)', 'السعر بعد الخصم (ج.م)') : t('% off', 'نسبة الخصم %')}
                  inputMode="decimal"
                  dir="ltr"
                  required
                  value={row.value}
                  onChange={(e) => set(id, { kind: row.kind, value: row.kind === 'PERCENT' ? e.target.value.replace(/\D/g, '') : e.target.value })}
                  className="min-h-[36px] w-28 rounded-lg border border-gray-300 bg-white px-2 py-1 text-sm"
                />
              )}
              <bdi dir="ltr" className="text-xs text-gray-500">{p ? preview(p, row) : ''}</bdi>
              </div>
            </div>
          );
        })}
      </div>
    </fieldset>
  );
}
