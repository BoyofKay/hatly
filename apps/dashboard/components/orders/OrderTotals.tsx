'use client';

import type { AdminOrderDetail } from '../../lib/api/admin-failed-deliveries';
import { useI18n } from '../../lib/i18n/i18n';
import { formatMinor } from '../../lib/money';
import { itemName } from '../../lib/orders/item-name';

const AD_HOC = 'AD_HOC_SERVICE';

/**
 * Displays the backend's amounts — the order's `totalMinor` / `amountDueMinor` and each segment's own `subtotalMinor` — and never
 * a browser-computed total. While any Hatly Service price is PENDING the backend leaves the total null and this shows
 * "Pending price confirmation" instead of a number that could be mistaken for final.
 */
export function OrderTotals({ detail, collapsible = false }: { detail: AdminOrderDetail; collapsible?: boolean }) {
  const { t, locale } = useI18n();
  const money = (minor: number) => `${formatMinor(minor)} ${t('currency')}`;

  // Owner 2026-12-13: only what is still charged adds up to the total; a cancelled store part and removed items are listed apart.
  const vendorSegments = detail.segments.filter((s) => s.groupType !== AD_HOC && s.status !== 'CANCELLED');
  const cancelledParts = detail.segments.filter((s) => s.groupType !== AD_HOC && s.status === 'CANCELLED' && (s.subtotalMinor ?? 0) > 0);
  const removedItems = detail.segments.filter((s) => s.status !== 'CANCELLED').flatMap((s) => s.removedItems ?? []);
  const storeName = (s: (typeof detail.segments)[number]) =>
    (locale === 'ar' ? s.storeContact?.vendorNameAr || s.vendorName : s.vendorName || s.storeContact?.vendorNameAr) ?? t('dash');
  const hatlySegments = detail.segments.filter((s) => s.groupType === AD_HOC);
  const hatlyItems = hatlySegments.flatMap((s) => s.items);
  const hatlyPending = hatlyItems.filter((i) => i.priceStatus !== 'CONFIRMED').length;
  const totalPending = detail.totalMinor == null && (detail.hasPendingHatlyServicePricing ?? hatlyPending > 0);

  const sumSegments = (segments: typeof detail.segments) => segments.reduce((sum, s) => sum + (s.subtotalMinor ?? 0), 0);
  const walletMinor = detail.walletAmountMinor ?? 0;
  const creditMinor = detail.creditAmountMinor ?? 0;

  const row = (label: string, value: string, testId: string, strong = false) => (
    <div className={`flex justify-between gap-4 ${strong ? 'border-t pt-1 font-semibold' : ''}`} data-testid={testId}>
      <dt className={strong ? '' : 'text-gray-500'}>{label}</dt>
      <dd>{value}</dd>
    </div>
  );

  const breakdown = (
      <dl className="mt-2 space-y-1">
        {vendorSegments.length > 0 && row(t('totalsVendorItems'), money(sumSegments(vendorSegments)), 'totals-vendor')}
        {hatlySegments.length > 0 &&
          row(
            t('totalsHatlyServiceItems'),
            hatlyPending > 0
              ? t('totalsHatlyServicePending', { confirmed: hatlyItems.length - hatlyPending, all: hatlyItems.length })
              : money(sumSegments(hatlySegments)),
            'totals-hatly',
          )}
        {(cancelledParts.length > 0 || removedItems.length > 0) && (
          <div className="rounded-md bg-gray-50 px-2 py-1 text-xs text-gray-500" data-testid="totals-not-charged">
            <p>{t('totalsNotCharged')}</p>
            {cancelledParts.map((s) => (
              <div key={s.id} className="flex justify-between gap-4">
                <span>{t('totalsCancelledPart', { store: storeName(s) })}</span>
                <span className="line-through">{money(s.subtotalMinor ?? 0)}</span>
              </div>
            ))}
            {removedItems.map((i) => (
              <div key={i.id} className="flex justify-between gap-4">
                <span>{t('totalsRemovedItem', { item: itemName(i, locale) ?? i.freeTextDescriptionSnapshot ?? t('dash'), qty: i.quantity })}</span>
                <span className="line-through">{i.removedAmountMinor != null ? money(i.removedAmountMinor) : t('dash')}</span>
              </div>
            ))}
          </div>
        )}
        {row(t('totalsDeliveryFee'), detail.deliveryFeeMinor != null ? money(detail.deliveryFeeMinor) : t('dash'), 'totals-delivery')}
        {detail.discountMinor > 0 && row(t('totalsDiscount'), `-${money(detail.discountMinor)}`, 'totals-discount')}
        {walletMinor > 0 && row(t('totalsWallet'), money(walletMinor), 'totals-wallet')}
        {creditMinor > 0 && row(t('totalsCredit'), money(creditMinor), 'totals-credit')}
        {row(t('totalsTotal'), totalPending ? t('totalsPending') : detail.totalMinor != null ? money(detail.totalMinor) : t('dash'), 'totals-total', true)}
        {row(
          t('totalsAmountDue'),
          totalPending ? t('totalsPending') : detail.amountDueMinor != null ? money(detail.amountDueMinor) : t('dash'),
          'totals-amount-due',
        )}
      </dl>
  );
  return (
    <div className="rounded-xl border bg-white p-3 text-sm border-gray-200" data-testid="order-totals" data-total-pending={totalPending ? 'true' : 'false'}>
      <h2 className="font-semibold">{t('totalsTitle')}</h2>
      {collapsible ? <>
        <div className="mt-3 flex items-baseline justify-between gap-2"><span className="text-gray-600">{t('totalsTotal')}</span><span className="text-lg font-semibold tabular-nums" data-testid="current-order-total">{totalPending?t('totalsPending'):detail.totalMinor!=null?money(detail.totalMinor):t('dash')}</span></div>
        <div className="mt-1 flex items-baseline justify-between gap-2"><span className="text-gray-600">{t('totalsAmountDue')}</span><span className="font-semibold tabular-nums">{totalPending?t('totalsPending'):detail.amountDueMinor!=null?money(detail.amountDueMinor):t('dash')}</span></div>
        {detail.discountMinor>0&&<p className="mt-1 text-emerald-800 text-xs">{t('totalsDiscount')}: −{money(detail.discountMinor)}</p>}
        <details className="group mt-3 border-t pt-2" data-testid="order-fees-breakdown"><summary className="flex cursor-pointer list-none items-center justify-between gap-2 py-1 text-sm font-medium text-hatly-orangeDark [&::-webkit-details-marker]:hidden">{locale==='ar'?'تفاصيل الرسوم والخصومات':'Fees & discount breakdown'}<svg className="h-4 w-4 transition-transform group-open:rotate-180" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden><path d="m6 9 6 6 6-6"/></svg></summary>{breakdown}</details>
      </> : breakdown}
      {totalPending && <p className="mt-2 text-xs text-amber-800">{t('totalsPendingNote')}</p>}
    </div>
  );
}
