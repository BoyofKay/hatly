'use client';

import { useMemo, useState } from 'react';
import { Button, Card } from '../ui';
import { setRecommendedVendors, type Vendor } from '../../lib/api/admin-vendors';
import { apiErrorMessage } from '../../lib/api/errors';
import { useLang } from '../../lib/ui/lang';

/**
 * PD-058 (owner 2026-12-24): the stores in the customer Home's "Recommended" row, in order. A separate row from "Featured stores", which
 * stays the best-rated stores. Each change saves the complete list at once.
 */
export function RecommendedStoresCard({ vendors, onSaved }: { vendors: Vendor[]; onSaved: () => void }) {
  const { t, locale } = useLang();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chosen = useMemo(
    () => vendors.filter((v) => v.recommendedOrder != null).sort((a, b) => (a.recommendedOrder as number) - (b.recommendedOrder as number)),
    [vendors],
  );
  const label = (v: Vendor) => (locale === 'ar' && v.nameAr ? v.nameAr : v.name);

  const save = async (ids: string[]) => {
    setBusy(true);
    setError(null);
    try {
      await setRecommendedVendors(ids);
      onSaved();
    } catch (err) {
      setError(apiErrorMessage(err, t('The Recommended list was not saved.', 'لم يتم حفظ قائمة المقترحة.')));
    } finally {
      setBusy(false);
    }
  };
  const ids = chosen.map((v) => v.id);
  const move = (i: number, by: -1 | 1) => {
    const next = [...ids];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    void save(next);
  };

  return (
    <Card title={t('Recommended on Home', 'مقترحة في الرئيسية')} className="mb-4" testId="recommended-stores">
      <p className="mb-2 text-xs text-gray-500">
        {t('Shown in their own "Recommended stores" row on the customer Home, in this order (↑ ↓). Add or remove a store with its "Recommend" button in the list below. "Featured stores" stays the best-rated stores. Needs customer app 1.27.', 'تظهر في صف «متاجر مقترحة» خاص بها في الصفحة الرئيسية للعميل بهذا الترتيب (↑ ↓). أضف متجرًا أو أزله بزر «اقتراح» الخاص به في القائمة بالأسفل. «متاجر مميزة» تبقى الأعلى تقييمًا. يحتاج تطبيق العميل 1.27.')}
      </p>
      {chosen.length === 0 ? (
        <p className="text-sm text-gray-500">{t('No store is recommended yet — the row is hidden. Use "☆ Recommend" on a store below.', 'لا يوجد متجر مقترح بعد — الصف مخفي. استخدم «☆ اقتراح» على أي متجر بالأسفل.')}</p>
      ) : (
        <ol className="divide-y divide-gray-100 rounded-lg border border-gray-100">
          {chosen.map((v, i) => (
            <li key={v.id} className="flex items-center gap-2 px-3 py-1.5 text-sm" data-testid={`recommended-${v.id}`}>
              <span className="w-5 tabular-nums text-xs text-gray-500">{i + 1}</span>
              <bdi className="flex-1 font-medium text-gray-900">{label(v)}</bdi>
              {!v.isActive && <span className="text-xs text-amber-700">{t('inactive — hidden from customers', 'غير مفعّل — مخفي عن العملاء')}</span>}
              <Button size="sm" variant="ghost" disabled={busy || i === 0} onClick={() => move(i, -1)} aria-label={t(`Move ${v.name} up`, `تحريك ${label(v)} لأعلى`)}>↑</Button>
              <Button size="sm" variant="ghost" disabled={busy || i === chosen.length - 1} onClick={() => move(i, 1)} aria-label={t(`Move ${v.name} down`, `تحريك ${label(v)} لأسفل`)}>↓</Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void save(ids.filter((id) => id !== v.id))} data-testid={`recommended-remove-${v.id}`}>{t('Remove', 'إزالة')}</Button>
            </li>
          ))}
        </ol>
      )}
      {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
    </Card>
  );
}

/** PD-058 (owner 2026-12-24): one button per store row — "☆ Recommend" adds it at the end of the Recommended row, "★ Recommended #n" removes it. */
export function RecommendToggle({ vendor, vendors, onSaved }: { vendor: Vendor; vendors: Vendor[]; onSaved: () => void }) {
  const { t } = useLang();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ids = vendors.filter((v) => v.recommendedOrder != null).sort((a, b) => (a.recommendedOrder as number) - (b.recommendedOrder as number)).map((v) => v.id);
  const on = vendor.recommendedOrder != null;
  const place = ids.indexOf(vendor.id) + 1;
  const toggle = async () => {
    setBusy(true);
    setError(null);
    try {
      await setRecommendedVendors(on ? ids.filter((id) => id !== vendor.id) : [...ids, vendor.id]);
      onSaved();
    } catch (err) {
      setError(apiErrorMessage(err, t('Not saved.', 'لم يُحفظ.')));
    } finally {
      setBusy(false);
    }
  };
  if (!on && !vendor.isActive) return null; // only active stores can be recommended
  return (
    <span className="inline-flex items-center gap-1">
      <Button size="sm" variant={on ? 'primary' : 'secondary'} loading={busy} onClick={() => void toggle()} data-testid={`recommend-toggle-${vendor.id}`}
        title={on ? t('Remove from the Recommended row', 'إزالة من صف المقترحة') : t('Add to the Recommended row on Home', 'إضافة إلى صف المقترحة في الرئيسية')}>
        {on ? t(`★ Recommended #${place}`, `★ مقترح #${place}`) : t('☆ Recommend', '☆ اقتراح')}
      </Button>
      {error && <span role="alert" className="text-xs text-red-700">{error}</span>}
    </span>
  );
}
