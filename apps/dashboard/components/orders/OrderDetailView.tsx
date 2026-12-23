'use client';

import { actorRoleWords, cancellationReasonWords } from '../../lib/orders/cancellation-reason';
import { hatlyLabel } from '../../lib/staff/hatly-label';
import { listStaffAlerts, markStaffAlertRead } from '../../lib/api/staff-notifications';
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { AdminOrderDetail, OrderAddressCheck, OrderAddressPlace, acceptPriceForCustomer, declinePriceForCustomer, getAdminOrderDetail, setOrderDriverNote } from '../../lib/api/admin-failed-deliveries';
import { ExternalKindBadge } from './ExternalKindBadge';
import { MANAGE_HATLY_SERVICE_PRICING } from '../../lib/api/admin-hatly-service-pricing';
import { useAdminPermission } from '../../lib/auth/use-admin-permission';
import { I18nProvider, useI18n } from '../../lib/i18n/i18n';
import { formatMinor } from '../../lib/money';
import { DispatchDriver, listDispatchDrivers } from '../../lib/api/admin-control-tower';
import { DispatchAction } from '../../components/operations/DispatchAction';
import { markOrderCollected } from '../../lib/api/order-collection';
import { deliveryAddressText, deliveryAreaLabel } from '../../lib/delivery-address';
import { Badge, Card, ErrorState, Skeleton, StatusPill, Tabs } from '../../components/ui';
import { FINANCIAL_DIRECTION, FINANCIAL_EVENT_TYPE, FULFILLMENT, ORDER_STATUS, PAYMENT_METHOD, PAYMENT_STATUS, label } from '../../lib/admin/labels';
import { useLang } from '../../lib/ui/lang';
import { HatlyPlacesControl, HatlyServiceItem, HatlyServiceRoute } from '../../components/orders/HatlyServiceItem';
import { walletWords } from './PaymentPill';
import { OrderTotals } from '../../components/orders/OrderTotals';
import { TransferShortfallPanel } from './TransferShortfallPanel';
import { apiErrorMessage } from '../../lib/api/errors';
import { SegmentOperations } from '../../components/operations/SegmentOperations';
import { OrderExtrasPanel } from '../../components/orders/OrderExtrasPanel';
import { DispatchAttemptsList, RefundSummaryCard } from '../../components/operations/OrderRefundsAndAttempts';
import { MessageKey } from '../../lib/i18n/messages';
import { StoreMessageButton } from './StoreMessageButton';
import { AdminUnavailableItemsControl } from './AdminUnavailableItemsControl';
import { isSpecialItem, optionKind, segmentHasStoreMessage } from '../../lib/orders/store-message';
import { resolveMediaUrl } from '../../lib/media-url';
import { itemName } from '../../lib/orders/item-name';
import { AddressCorrectionCard } from './AddressCorrectionCard';

/**
 * M3b (Launch-Readiness Gap Audit, G-04). Reuses the EXISTING
 * `getAdminOrderDetail` API client function and the EXISTING
 * `GET admin/orders/:id` backend endpoint verbatim. This is deliberately a SEPARATE
 * page from `/failed-deliveries/[id]`, not a duplicate detail
 * implementation: that page's own resolution/refund forms are not
 * gated on the order actually being a failed delivery (it can already
 * be reached for any order id by direct URL, per its own top comment),
 * so reusing it as the general "open any order from search" view would
 * invite an Admin to record a failed-delivery resolution against a
 * perfectly normal order — a real, misleading UX gap, not a stylistic
 * preference. This page has no failed-delivery controls.
 *
 * Hatly Service pricing: the one mutation on this page is confirming the price of a PENDING Hatly Service request
 * (`POST admin/orders/items/:itemId/confirm-price`, gated by MANAGE_HATLY_SERVICE_PRICING). After every confirmation the order is
 * re-read from the backend; the totals shown are the backend's, never computed here.
 */
/** The order workspace body: the SAME view is the full page (`/order-search/:id`) and the drawer opened from the Orders workspace. */
export type OrderDetailSection = 'overview' | 'items' | 'delivery' | 'payments' | 'issues' | 'notes' | 'activity';
export function OrderDetailView({ orderId, embedded = false, onClose, initialSection }: { orderId: string; embedded?: boolean; onClose?: () => void; initialSection?: OrderDetailSection }) {
  // Owner request 2026-11-27: the order is the one place for its updates — opening it clears its unread notifications.
  useEffect(() => {
    listStaffAlerts(100)
      .then((r) => Promise.all(r.items.filter((x) => x.orderId === orderId && !x.isRead).map((x) => markStaffAlertRead(x.id))))
      .catch(() => undefined);
  }, [orderId]);
  return (
    <I18nProvider>
      <OrderDetailScreen orderId={orderId} embedded={embedded} onClose={onClose} initialSection={initialSection} />
    </I18nProvider>
  );
}

function OrderDetailScreen({ orderId, embedded, onClose, initialSection }: { orderId: string; embedded: boolean; onClose?: () => void; initialSection?: OrderDetailSection }) {
  const { t, locale } = useI18n();
  const { t: tl, money, dateTime } = useLang();
  const canConfirmPrices = useAdminPermission(MANAGE_HATLY_SERVICE_PRICING);
  const canFulfil = useAdminPermission('MANAGE_ORDER_FULFILMENT') === true;
  const canIssues = useAdminPermission('MANAGE_ORDER_ISSUES') === true;
  const [section, setSection] = useState<OrderDetailSection>(initialSection ?? 'overview');
  useEffect(() => {
    if (initialSection) return;
    const raw = new URLSearchParams(window.location.search).get('section');
    if (raw && ['overview', 'items', 'delivery', 'payments', 'issues', 'notes', 'activity'].includes(raw)) setSection(raw as OrderDetailSection);
  }, [initialSection]);
  const show = (...sections: OrderDetailSection[]) => section === 'overview' || sections.includes(section);
  const [priceBusy, setPriceBusy] = useState<'accept' | 'decline' | null>(null);
  const [priceError, setPriceError] = useState<string | null>(null);

  const [detail, setDetail] = useState<AdminOrderDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setError(null);
    try {
      setDetail(await getAdminOrderDetail(orderId));
    } catch (err: any) {
      setError(apiErrorMessage(err, t('detailFailed')));
    }
  }, [orderId, t]);

  useEffect(() => {
    if (orderId) refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderId]);

 const back = embedded ? null : (
    <Link href="/order-search" className="mb-3 inline-flex min-h-[36px] items-center gap-1 text-sm font-medium text-gray-600 hover:text-gray-900">
      <span aria-hidden className="rtl:rotate-180">←</span> {t('listTitle')}
    </Link>
  );

  if (error) return <div className={embedded ? "" : "max-w-6xl"}>{back}<ErrorState message={error} onRetry={refresh} /></div>;
  if (!detail) {
    return (
      <div className={embedded ? "space-y-4" : "max-w-6xl space-y-4"} aria-busy="true">
        {back}
        <Skeleton className="h-9 w-64" />
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3"><Skeleton className="h-64 lg:col-span-2" /><Skeleton className="h-64" /></div>
      </div>
    );
  }

  const pendingHatlyCount = detail.segments
    .filter((s) => s.groupType === 'AD_HOC_SERVICE')
    .flatMap((s) => s.items)
    .filter((i) => i.priceStatus !== 'CONFIRMED').length;
  const hasHatlyService = detail.segments.some((s) => s.groupType === 'AD_HOC_SERVICE');

  return (
    <div className={embedded ? '' : 'max-w-6xl'} data-testid={embedded ? 'order-drawer-body' : undefined}>
      {back}
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold text-gray-900 sm:text-2xl">
            {t('detailTitle', { number: detail.orderNumber })}{' '}
            <span className="text-sm font-normal text-gray-500" dir="ltr">({detail.id.slice(0, 8)})</span>
          </h1>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-gray-500">
            <StatusPill status={detail.status} label={label(ORDER_STATUS, detail.status, tl)} />
            <Badge tone={detail.fulfillmentType === 'PICKUP' ? 'blue' : 'gray'}>{label(FULFILLMENT, detail.fulfillmentType, tl)}</Badge>
            <ExternalKindBadge kind={detail.externalKind} />
            {pendingHatlyCount > 0 && <Badge tone="amber">{t('priceBadge')}</Badge>}
            {detail.totalMinor != null && <span className="font-semibold text-gray-900">{money(detail.totalMinor)}</span>}
            <span>{t('detailCreated')}: {dateTime(detail.createdAt)}</span>
          </p>
        </div>
        {embedded && (
          <Link href={`/order-search/${detail.id}?section=${section}`} className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-gray-200 px-3 text-xs font-medium text-gray-700 hover:bg-gray-50" data-testid="order-open-full">
            {tl('Open full page', 'فتح الصفحة الكاملة')} <span aria-hidden className="rtl:rotate-180">↗</span>
          </Link>
        )}
      </div>

      <Tabs value={section} onChange={(id) => setSection(id as OrderDetailSection)} tabs={[
        { id: 'overview', label: tl('Overview', 'نظرة عامة') },
        { id: 'items', label: tl('Items & stores', 'الأصناف والمتاجر') },
        { id: 'delivery', label: tl('Delivery / collection', 'التوصيل / الاستلام') },
        { id: 'payments', label: tl('Payments & refunds', 'المدفوعات والمستردات') },
        { id: 'issues', label: tl('Issues', 'المشكلات') },
        { id: 'notes', label: tl('Notes', 'الملاحظات') },
        { id: 'activity', label: tl('Activity', 'النشاط') },
      ]} />
      {(detail.cancellationReason || detail.failureReason) && (
        <div role="note" className="mb-4 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">
          {detail.cancellationReason && <p><span className="font-medium">{t('detailCancellationReason')}:</span> {tl(...cancellationReasonWords(detail.cancellationReason)!)}{detail.cancelledByName ? ` (${hatlyLabel(detail.cancelledByName, locale)})` : detail.cancelledByRole ? ` (${tl(...actorRoleWords(detail.cancelledByRole)!)})` : ''}</p>}
          {detail.failureReason && <p><span className="font-medium">{t('detailFailureReason')}:</span> {detail.failureReason}</p>}
        </div>
      )}

      <div className={embedded || section !== 'overview' ? "grid grid-cols-1 gap-4" : "grid grid-cols-1 gap-4 lg:grid-cols-3"}>
        <div className={embedded || section !== 'overview' ? "space-y-4" : "space-y-4 lg:col-span-2"}>
          {show('delivery', 'activity') && <OperationsPanel detail={detail} onChanged={refresh} />}

          {show('items') && detail.segments.some((segment) => segment.groupType !== 'AD_HOC_SERVICE') && (
            <Card title={t('opSegmentsTitle')}>
              <div data-testid="order-vendor-parts">
                <p className="text-xs text-gray-500">{t('opSegmentsHint')}</p>
                {detail.segments
                  .filter((segment) => segment.groupType !== 'AD_HOC_SERVICE')
                  .map((segment) => (
                    <SegmentOperations key={segment.id} segment={segment} onChanged={refresh} orderStatus={detail.status} />
                  ))}
              </div>
            </Card>
          )}

          {show('items', 'delivery') && detail.externalKind && detail.externalDetails && (
            <Card title={detail.externalKind === 'EXTERNAL' ? tl('External order — what Operations entered', 'طلب خارجي — ما أدخله فريق العمليات') : tl('Direct order — what Operations entered', 'طلب مباشر — ما أدخله فريق العمليات')}>
              <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-2" data-testid="external-order-details">
                <div><dt className="text-xs text-gray-500">{tl('Pickup', 'الاستلام')}</dt><dd><bdi>{(locale === 'ar' ? detail.externalDetails.pickup.textAr || detail.externalDetails.pickup.text : detail.externalDetails.pickup.text) || '—'}</bdi></dd></div>
                <div><dt className="text-xs text-gray-500">{tl('Drop-off', 'التسليم')}</dt><dd><bdi>{(locale === 'ar' ? detail.externalDetails.dropoff.textAr || detail.externalDetails.dropoff.text : detail.externalDetails.dropoff.text) || '—'}</bdi></dd></div>
                <div className="sm:col-span-2"><dt className="text-xs text-gray-500">{tl('Description', 'الوصف')}</dt><dd className="whitespace-pre-line"><bdi>{detail.externalDetails.description}</bdi></dd></div>
                <div><dt className="text-xs text-gray-500">{tl('Contact', 'جهة الاتصال')}</dt><dd><bdi>{detail.customer?.fullName || '—'}</bdi> <span dir="ltr">{detail.customer?.phone || ''}</span></dd></div>
                <div><dt className="text-xs text-gray-500">{tl('Collection', 'التحصيل')}</dt><dd className="text-xs text-gray-700">{detail.externalKind === 'EXTERNAL'
                  ? tl('The driver collects the delivery fee for Hatly. The goods money is between the store and the driver.', 'يحصّل المندوب رسوم التوصيل لهاتلي. ثمن البضاعة بين المتجر والمندوب.')
                  : tl('Cash on delivery: the goods and the delivery fee are Hatly\'s.', 'الدفع عند الاستلام: ثمن البضاعة ورسوم التوصيل لهاتلي.')}</dd></div>
              </dl>
            </Card>
          )}

          {show('delivery', 'notes') && <DriverNoteCard orderId={detail.id} initial={detail.operationsNoteForDriver ?? null} />}

          {show('delivery','issues') && detail.wasalyConsent && <WasalyConsentCard consent={detail.wasalyConsent} />}

          {show('delivery','issues') && detail.addressCheck && detail.addressCheck.flags.length > 0 && <AddressCheckCard check={detail.addressCheck} />}

          {show('delivery','issues') && <AddressCorrectionCard detail={detail} onChanged={refresh} />}

          {show('items', 'issues') && detail.priceConfirmation && (
            <div
              className={`rounded-xl border p-3 text-sm ${detail.priceConfirmation.status === 'ACCEPTED' ? 'border-green-200 bg-green-50 text-green-800' : 'border-amber-200 bg-amber-50 text-amber-900'}`}
              data-testid="order-price-confirmation"
              data-status={detail.priceConfirmation.status}
            >
              {detail.priceConfirmation.status === 'PRICING'
                ? tl('Enter the price of each custom request below. The order is not held: the store can accept and prepare and a driver is sent — but the store cannot mark it Ready for pickup, and the driver cannot pick it up, until the customer accepts the price.', 'أدخل سعر كل طلب مخصص أدناه. الطلب لا يتوقف: يمكن للمتجر القبول والتحضير ويُرسَل مندوب، لكن لا يمكن للمتجر تحويله إلى «جاهز للاستلام» ولا للمندوب استلامه قبل موافقة العميل على السعر.')
                : detail.priceConfirmation.status === 'AWAITING_CUSTOMER'
                  ? tl(`Waiting for the customer to accept the price, until ${detail.priceConfirmation.dueAt ? dateTime(detail.priceConfirmation.dueAt) : '—'}. Not accepted in time = the order is cancelled.`, `بانتظار موافقة العميل على السعر حتى ${detail.priceConfirmation.dueAt ? dateTime(detail.priceConfirmation.dueAt) : '—'}. إذا لم يوافق في الوقت يُلغى الطلب.`)
                  : detail.priceConfirmedByStaff
                    ? tl(`Operations accepted the price for the customer${detail.priceConfirmation.confirmedAt ? ` at ${dateTime(detail.priceConfirmation.confirmedAt)}` : ''}.`, `وافق فريق العمليات على السعر نيابة عن العميل${detail.priceConfirmation.confirmedAt ? ` في ${dateTime(detail.priceConfirmation.confirmedAt)}` : ''}.`)
                    : tl(`The customer accepted the price${detail.priceConfirmation.confirmedAt ? ` at ${dateTime(detail.priceConfirmation.confirmedAt)}` : ''}.`, `وافق العميل على السعر${detail.priceConfirmation.confirmedAt ? ` في ${dateTime(detail.priceConfirmation.confirmedAt)}` : ''}.`)}
              {detail.priceConfirmation.status === 'AWAITING_CUSTOMER' && canIssues && !['CANCELLED', 'DELIVERED', 'FAILED_DELIVERY'].includes(detail.status) && (
                // PD-038 (owner 2026-12-13): the customer answered by phone / WhatsApp — Operations record it for them.
                <div className="mt-2 flex flex-wrap items-center gap-2" data-testid="price-for-customer">
                  <button type="button" disabled={priceBusy !== null} data-testid="price-accept-for-customer"
                    onClick={async () => {
                      if (!window.confirm(tl('Accept this price for the customer? Confirm with the customer first.', 'الموافقة على هذا السعر نيابة عن العميل؟ تأكد من العميل أولًا.'))) return;
                      setPriceBusy('accept'); setPriceError(null);
                      try { await acceptPriceForCustomer(detail.id); await refresh(); } catch (e) { setPriceError(apiErrorMessage(e, tl('Could not accept the price.', 'تعذّرت الموافقة على السعر.'))); } finally { setPriceBusy(null); }
                    }}
                    className="min-h-[40px] rounded-lg bg-hatly-orange px-3 text-sm font-semibold text-white hover:bg-hatly-orangeDark disabled:opacity-50">
                    {priceBusy === 'accept' ? '…' : tl('Customer accepted (by phone)', 'العميل وافق (بالهاتف)')}
                  </button>
                  <button type="button" disabled={priceBusy !== null} data-testid="price-decline-for-customer"
                    onClick={async () => {
                      const ids = detail.priceConfirmation?.declineSegmentIds ?? [];
                      const names = detail.segments.filter((g) => ids.includes(g.id))
                        .map((g) => (locale === 'ar' ? g.storeContact?.vendorNameAr || g.vendorName : g.vendorName || g.storeContact?.vendorNameAr) ?? '').filter(Boolean);
                      const stores = (names.length ? names : detail.priceConfirmation?.declineStores ?? []).join(locale === 'ar' ? '، ' : ', ');
                      const partOnly = detail.priceConfirmation?.declineCancels === 'PART';
                      if (!window.confirm(partOnly
                        ? tl(`The customer declined the price? Only the custom (off-menu) items from ${stores} will be removed; the rest of the order continues.`, `العميل رفض السعر؟ ستُحذف فقط الأصناف الخاصة (من خارج القائمة) من ${stores}، ويستمر باقي الطلب.`)
                        : tl('The customer declined the price? The order will be cancelled.', 'العميل رفض السعر؟ سيتم إلغاء الطلب.'))) return;
                      setPriceBusy('decline'); setPriceError(null);
                      try { await declinePriceForCustomer(detail.id); await refresh(); } catch (e) { setPriceError(apiErrorMessage(e, tl('Could not record the decline.', 'تعذّر تسجيل الرفض.'))); } finally { setPriceBusy(null); }
                    }}
                    className="min-h-[40px] rounded-lg border border-red-300 bg-white px-3 text-sm font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50">
                    {priceBusy === 'decline' ? '…' : detail.priceConfirmation?.declineCancels === 'PART'
                      ? tl('Customer declined — remove the custom items', 'العميل رفض — حذف الأصناف الخاصة')
                      : tl('Customer declined — cancel the order', 'العميل رفض — إلغاء الطلب')}
                  </button>
                  {priceError && <p role="alert" className="w-full text-xs text-red-700">{priceError}</p>}
                </div>
              )}
            </div>
          )}

          {show('items', 'issues') && detail.priceNotice && (
            <div
              className={`rounded-xl border p-3 text-sm ${detail.priceNotice.status === 'PRICING' ? 'border-amber-200 bg-amber-50 text-amber-900' : 'border-green-200 bg-green-50 text-green-800'}`}
              data-testid="order-price-notice"
              data-status={detail.priceNotice.status}
            >
              {detail.priceNotice.status === 'PRICING'
                ? tl('Enter the price of each custom request below. The order is not held: the customer is told the price and may acknowledge it (optional).', 'أدخل سعر كل طلب مخصص أدناه. الطلب مستمر ولا يتوقف: يُبلَّغ العميل بالسعر ويمكنه تأكيد اطّلاعه عليه (اختياري).')
                : detail.priceNotice.status === 'PRICE_SET'
                  ? tl(`The customer was told the price${detail.priceNotice.readyAt ? ` at ${dateTime(detail.priceNotice.readyAt)}` : ''}. Acknowledging it is optional; the order carries on.`, `أُبلغ العميل بالسعر${detail.priceNotice.readyAt ? ` في ${dateTime(detail.priceNotice.readyAt)}` : ''}. تأكيد الاطّلاع اختياري، والطلب مستمر.`)
                  : tl(`The customer acknowledged the price${detail.priceNotice.acknowledgedAt ? ` at ${dateTime(detail.priceNotice.acknowledgedAt)}` : ''}.`, `أكّد العميل اطّلاعه على السعر${detail.priceNotice.acknowledgedAt ? ` في ${dateTime(detail.priceNotice.acknowledgedAt)}` : ''}.`)}
            </div>
          )}

          {show('items') && <Card title={t('detailItems')}>
            {hasHatlyService && (
              <p className={`mb-2 text-xs ${pendingHatlyCount > 0 ? 'font-medium text-amber-800' : 'text-gray-500'}`} data-testid="hatly-pending-summary">
                {pendingHatlyCount > 0 ? (detail.status === 'DELIVERED' ? t('hsDeliveredNoPrice') : t('hsPendingCount', { count: pendingHatlyCount })) : t('hsAllConfirmed')}
              </p>
            )}
            <div className="space-y-3 text-sm">
              {detail.segments.map((segment) => (
                <div key={segment.id} className="border-t border-gray-100 pt-3 first:border-0 first:pt-0">
                  <p className="flex flex-wrap items-center gap-2 text-xs text-gray-500">
                    <span>{t('detailSegment')} <span dir="ltr">{segment.id.slice(0, 8)}</span></span>
                    <Badge>{segment.groupType === 'AD_HOC_SERVICE' ? tl('Hatly Service', 'خدمة هاتلي') : tl('Vendor order', 'طلب من متجر')}</Badge>
                    <StatusPill status={segment.status} label={label(ORDER_STATUS, segment.status, tl)} />
                    {segmentHasStoreMessage(segment) && segment.status !== 'CANCELLED' && <StoreMessageButton orderNumber={detail.orderNumber} segment={segment} />}
                  </p>
                  {segment.groupType !== 'AD_HOC_SERVICE' && (segment.vendorName || segment.storeContact?.phones?.length) ? (
                    <p className="mt-1 text-xs text-gray-600" data-testid={`segment-store-${segment.id}`}>
                      <span className="font-medium">{locale === 'ar' ? segment.storeContact?.vendorNameAr || segment.vendorName : segment.vendorName}</span>
                      {(segment.storeContact?.phones ?? []).map((p) => (
                        <span key={p.number} className="ms-2">📞 <a href={`tel:${p.number}`} dir="ltr" className="hover:underline">{p.number}</a>{p.whatsapp ? ' 💬' : ''}</span>
                      ))}
                      {segment.payStoreMinor != null && <span className="ms-2">· {tl('Driver pays the store', 'يدفع المندوب للمتجر')} <span className="tabular-nums font-medium">{money(segment.payStoreMinor)}</span></span>}
                    </p>
                  ) : null}
                  {segment.groupType === 'AD_HOC_SERVICE' ? (
                    <>
                      <p className="mt-1 text-sm font-medium">{t('hsHeading')}</p>
                      {segment.hatlyService && <HatlyServiceRoute service={segment.hatlyService} detail={detail} />}
                      {segment.items.map((item) => (
                        <HatlyServiceItem key={item.id} item={item} orderStatus={detail.status} canConfirm={canConfirmPrices} onChanged={refresh} />
                      ))}
                      {segment.hatlyService?.serviceType === 'BUY_FROM_PLACE' && !detail.externalKind && segment.hatlyService?.feeCalculation?.chargeMinor != null && segment.items[0] && (
                        <HatlyPlacesControl
                          itemId={segment.items[0].id}
                          canSet={canConfirmPrices}
                          currentPlaces={segment.hatlyService.feeCalculation.places ?? null}
                          locked={['DELIVERED', 'CANCELLED', 'FAILED_DELIVERY'].includes(detail.status)
                            || detail.segments.some((sg) => sg.items.some((i) => i.actualAmountMinor != null))}
                          onChanged={refresh}
                        />
                      )}
                      <PickupPhotos urls={detail.pickupPhotos?.[segment.id] ?? []} />
                    </>
                  ) : (
                    <ul className="mt-1 divide-y divide-gray-50">
                      {segment.items.map((item) => (
                        item.productId === null ? (
                          // VN-09 (owner 2026-11-28): a store's custom request is priced by Operations on behalf of the store.
                          <li key={item.id} className="py-1.5" data-testid={`custom-request-${item.id}`}>
                            <p className="text-xs font-medium text-blue-800">{tl('Custom request', 'طلب مخصّص')}</p>
                            <HatlyServiceItem item={item} orderStatus={detail.status} canConfirm={canConfirmPrices} onChanged={refresh} />
                          </li>
                        ) : (
                        <li key={item.id} className={isSpecialItem(item) ? 'my-1 rounded-lg border border-red-200 bg-red-50 px-2 py-1.5' : 'py-1.5'} data-testid={isSpecialItem(item) ? `special-item-${item.id}` : undefined}>
                          <div className="flex items-baseline justify-between gap-3">
                            <span className="min-w-0"><bdi>{itemName(item, locale) ?? item.freeTextDescription ?? t('detailCustomItem')}</bdi> <span className="text-gray-500">&times; {item.quantity}</span></span>
                            {/* UAT 2026-11-29: the LINE amount (as ordered), not the unit price — a weighed item's unit price is per kg. */}
                            {(item.estimatedAmountMinor ?? (item.unitPriceMinor != null ? item.unitPriceMinor * item.quantity : null)) != null && (
                              <span className="shrink-0 tabular-nums text-gray-600" data-testid={`item-amount-${item.id}`}>{money((item.estimatedAmountMinor ?? item.unitPriceMinor! * item.quantity)!)}</span>
                            )}
                          </div>
                          <ItemSpecials item={item} />
                          {item.requestedWeightGrams != null && (
                            <p className="text-xs text-gray-500">{tl('Ordered', 'المطلوب')} {(item.requestedWeightGrams / 1000).toFixed(3)} {tl('kg', 'كجم')}{item.actualWeightGrams != null && <> · {tl('Final', 'الفعلي')} {(item.actualWeightGrams / 1000).toFixed(3)} {tl('kg', 'كجم')}</>}{item.unitPriceMinor != null && <> · <span className="tabular-nums">{money(item.unitPriceMinor)}</span> {tl('per kg', 'للكيلو')}</>}</p>
                          )}
                          {item.requestedWeightGrams == null && item.quantity > 1 && item.unitPriceMinor != null && (
                            <p className="text-xs text-gray-500"><span className="tabular-nums">{money(item.unitPriceMinor)}</span> {tl('each', 'للقطعة')}</p>
                          )}
                          {/* VN-09: the weight difference as its own line, with its sign; the totals already include it. */}
                          {item.finalAmountMinor != null && item.estimatedAmountMinor != null && item.finalAmountMinor !== item.estimatedAmountMinor && (
                            <div className={`mt-0.5 flex items-baseline justify-between gap-3 text-xs ${item.finalAmountMinor > item.estimatedAmountMinor ? 'text-red-700' : 'text-green-700'}`} data-testid={`weight-adjustment-${item.id}`}>
                              <span>{tl('Adjustment of weight', 'تعديل الوزن')}</span>
                              <span className="tabular-nums" dir="ltr">{item.finalAmountMinor > item.estimatedAmountMinor ? '+' : '-'} {money(Math.abs(item.finalAmountMinor - item.estimatedAmountMinor))}</span>
                            </div>
                          )}
                        </li>
                        )
                      ))}
                    </ul>
                  )}
                  {segment.groupType !== 'AD_HOC_SERVICE' && canFulfil && (
                    <AdminUnavailableItemsControl segmentId={segment.id} segmentStatus={segment.status} orderStatus={detail.status} items={segment.items} onDone={refresh} />
                  )}
                </div>
              ))}
            </div>
          </Card>}

          {show('payments') && <Card title={t('detailFinancialEvents')}>
            {detail.financialEvents.length === 0 ? (
              <p className="text-sm text-gray-500">{t('detailNone')}</p>
            ) : (
              <ul className="divide-y divide-gray-100 text-sm">
                {detail.financialEvents.map((e: any) => (
                  <li key={e.id} className="flex items-center justify-between gap-3 py-1.5">
                    <span className="min-w-0">{label(FINANCIAL_EVENT_TYPE, e.type, tl)} <span className="text-xs text-gray-500">({label(FINANCIAL_DIRECTION, e.direction, tl)})</span></span>
                    <span className="shrink-0 tabular-nums">{e.amountMinor != null ? money(e.amountMinor) : t('dash')}</span>
                  </li>
                ))}
              </ul>
            )}
            {detail.hatlyFundedDiscount && detail.hatlyFundedDiscount.recordedMinor > 0 && (
              <p className="mt-2 text-xs text-gray-600" data-testid="hatly-funded-net">
                {t('opHatlyFundedNet', {
                  recorded: formatMinor(detail.hatlyFundedDiscount.recordedMinor),
                  restored: formatMinor(detail.hatlyFundedDiscount.restoredMinor),
                  net: formatMinor(detail.hatlyFundedDiscount.netMinor),
                })}
              </p>
            )}
          </Card>}
        </div>

        <aside className="space-y-4">
          {show('delivery', 'payments', 'issues') && <Card title={t('detailCustomer')}>
            <dl className="space-y-2 text-sm">
              <Fact label={t('detailCustomer')}>{detail.customer?.fullName ?? detail.customerId}{detail.customer?.phone && <span dir="ltr" className="ms-2 text-gray-500">{detail.customer.phone}</span>}</Fact>
              {/* UAT 2026-11-29: a Hatly / Wasally order goes by its route (shown with the request), not the customer's saved address. */}
              {detail.deliveryAddress && !detail.segments.some((g) => g.hatlyService?.route) && <Fact label={t('detailDeliveryAddress')}><span data-testid="order-delivery-address">{deliveryAddressText(detail.deliveryAddress, locale)}</span></Fact>}
              {/* Owner request 2026-12-13: the customer's neighbourhood (delivery zone | village) at a glance, for every order type. */}
              {deliveryAreaLabel(detail.deliveryAddress, locale) && <Fact label={t('detailNeighbourhood')}><span data-testid="order-customer-neighbourhood">{deliveryAreaLabel(detail.deliveryAddress, locale)}</span></Fact>}
              <Fact label={t('detailDriver')}>{detail.driver?.fullName ?? t('dash')}{detail.driver?.phone && <span dir="ltr" className="ms-2 text-gray-500">{detail.driver.phone}</span>}</Fact>
              <Fact label={t('detailPayment')}>
                <span className="inline-flex flex-wrap items-center gap-1.5">
                  {label(PAYMENT_METHOD, detail.paymentMethod, tl)}
                  {detail.electronicPaymentMethod && <span className="rounded bg-orange-50 px-1.5 py-0.5 text-xs font-medium text-hatly-orangeDark" data-testid="order-wallet">{walletWords(detail.electronicPaymentMethod, tl)}</span>}
                  {detail.payment && <><StatusPill status={detail.payment.status} label={label(PAYMENT_STATUS, detail.payment.status, tl)} /><span className="tabular-nums text-gray-600">{money(detail.payment.amountMinor ?? 0)}</span></>}
                  {/* Jump to the transfer of THIS order (verify it, or record a refund) — the page opens on this order number. */}
                  {detail.paymentMethod === 'MANUAL_TRANSFER' && (
                    <Link href={`/manual-transfer?order=${encodeURIComponent(detail.orderNumber)}`} className="text-xs font-medium text-hatly-orangeDark hover:underline" data-testid="order-open-transfer">
                      {tl('Open this transfer', 'فتح هذا التحويل')} <span aria-hidden className="rtl:rotate-180">→</span>
                    </Link>
                  )}
                </span>
              </Fact>
              {detail.status === 'FAILED_DELIVERY' && (
                <Fact label={tl('Failed delivery', 'توصيل فاشل')}>
                  <Link href={`/failed-deliveries/${detail.id}`} className="text-sm font-medium text-hatly-orangeDark hover:underline">{tl('Open the failed-delivery case', 'فتح حالة التوصيل الفاشل')} <span aria-hidden className="rtl:rotate-180">→</span></Link>
                </Fact>
              )}
            </dl>
          </Card>}
          {show('payments') && detail.payment && <TransferShortfallPanel orderId={detail.id} payment={detail.payment} onChanged={refresh} />}
          {show('payments') && <OrderTotals detail={detail} />}
          {show('payments') && detail.refundSummary && <RefundSummaryCard summary={detail.refundSummary} />}
          {show('issues','notes','activity') && <OrderExtrasPanel orderId={detail.id} status={detail.status} onChanged={refresh} section={section === 'overview' ? 'all' : section as 'issues' | 'notes' | 'activity'} />}
        </aside>
      </div>
    </div>
  );
}

/** Owner 2026-12-07: the customer's choices, extras, removals and note, in red so Operations do not miss them. */
function ItemSpecials({ item }: { item: AdminOrderDetail['segments'][number]['items'][number] }) {
  const { t: tl, locale } = useLang();
  const lang = locale;
  const opts = item.options ?? [];
  if (opts.length === 0 && !item.notes?.trim()) return null;
  const v = (o: (typeof opts)[number]) => (lang === 'ar' ? o.valueNameAr || o.valueName : o.valueName);
  const g = (o: (typeof opts)[number]) => (lang === 'ar' ? o.nameAr || o.name : o.name);
  const strip = (x: string) => x.replace(/^\s*(without|بدون|من غير)\s+/i, '');
  const choices = opts.filter((o) => optionKind(o) === 'CHOICE');
  const extras = opts.filter((o) => optionKind(o) === 'EXTRA');
  const removed = opts.filter((o) => optionKind(o) === 'REMOVE');
  return (
    <ul className="mt-1 space-y-0.5 text-xs font-medium text-red-700" data-testid={`item-specials-${item.id}`}>
      {choices.map((o, i) => <li key={`c${i}`}>• {g(o)}: {v(o)}</li>)}
      {extras.length > 0 && <li>• {tl('Extra', 'زيادة')}: {extras.map(v).join(lang === 'ar' ? '، ' : ', ')}</li>}
      {removed.length > 0 && <li>• {tl('Without', 'بدون')}: {removed.map((o) => strip(v(o))).join(lang === 'ar' ? '، ' : ', ')}</li>}
      {item.notes?.trim() && <li>• {tl("Customer's note", 'ملاحظة العميل')}: {item.notes.trim()}</li>}
    </ul>
  );
}

/** F-17 (owner 2026-12-10): the driver's photos of a Wasaly item, taken at pickup. */
function PickupPhotos({ urls }: { urls: string[] }) {
  const { t: tl } = useLang();
  if (urls.length === 0) return null;
  return (
    <div className="mt-2" data-testid="pickup-photos">
      <p className="text-xs text-gray-500">{tl('Driver photos at pickup', 'صور المندوب عند الاستلام')}</p>
      <div className="mt-1 flex flex-wrap gap-2">
        {urls.map((url) => (
          <a key={url} href={resolveMediaUrl(url)} target="_blank" rel="noreferrer">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={resolveMediaUrl(url)} alt={tl('Pickup photo', 'صورة الاستلام')} className="h-16 w-16 rounded object-cover" />
          </a>
        ))}
      </div>
    </div>
  );
}

/** F-17: what the customer accepted before placing the Wasaly request (the full text is kept on the server with the order). */
function WasalyConsentCard({ consent }: { consent: NonNullable<AdminOrderDetail['wasalyConsent']> }) {
  const { t: tl, dateTime } = useLang();
  const device = [consent.platform, consent.locale].filter(Boolean).join(' · ');
  return (
    <div className="rounded-xl border border-green-200 bg-green-50 p-3 text-sm text-green-900" data-testid="wasaly-consent">
      <p className="font-medium">
        {tl(`The customer accepted the Wasaly conditions (${consent.acceptedGroups.length} groups) at ${dateTime(consent.acceptedAt)}.`,
          `وافق العميل على شروط وصّلي لمكان (عدد البنود: ${consent.acceptedGroups.length}) في ${dateTime(consent.acceptedAt)}.`)}
      </p>
      <p className="mt-0.5 text-xs text-green-800">
        {tl('Version', 'الإصدار')} <span dir="ltr">{consent.version}</span>{consent.appVersion && <> · {tl('App', 'التطبيق')} <span dir="ltr">{consent.appVersion}</span></>}{device && <> · <span dir="ltr">{device}</span></>}
      </p>
    </div>
  );
}

/** "customer-android/68" → "Android, build 68"; null → the app did not say (older than build 52). */
function appLabel(clientApp: string | null | undefined, tl: (en: string, ar: string) => string): string {
  const m = /^customer-(android|ios)\/(\d+)$/.exec(clientApp ?? '');
  if (!m) return tl('an app older than build 52 (it does not say its version)', 'تطبيق أقدم من إصدار 52 (لا يرسل رقم إصداره)');
  return `${m[1] === 'ios' ? 'iPhone' : 'Android'}, ${tl('build', 'إصدار')} ${m[2]}`;
}

/**
 * PD-050 (owner 2026-12-16): the address may not match the neighborhood / village the order was priced on. Information for Operations
 * only — the order was placed and priced as usual; call the customer, and cancel or go ahead.
 */
function AddressCheckCard({ check }: { check: OrderAddressCheck }) {
  const { t: tl, money, locale } = useLang();
  const name = (p: OrderAddressPlace) => (locale === 'ar' ? (p.zoneNameAr && p.zoneNameAr !== p.nameAr ? `${p.zoneNameAr} / ${p.nameAr}` : p.nameAr) : p.name);
  const kind = (p: OrderAddressPlace) => (p.areaType === 'VILLAGE' ? tl('village', 'قرية') : tl('town', 'مدينة'));
  const km = (m: number | null | undefined) => (m == null ? '' : `${(m / 1000).toFixed(1)} ${tl('km', 'كم')}`);
  const lines: string[] = [];
  if (check.flags.includes('TEXT_NAMES_OTHER_PLACE')) {
    for (const p of check.placesNamed) {
      lines.push(tl(`The typed address names ${name(p)} (${kind(p)}, area fee ${money(p.deliveryFeeMinor)}), but the order was priced on ${check.chosen ? name(check.chosen) : '—'}.`,
        `العنوان المكتوب يذكر ${name(p)} (${kind(p)}، رسوم المنطقة ${money(p.deliveryFeeMinor)})، لكن الطلب محسوب على ${check.chosen ? name(check.chosen) : '—'}.`));
    }
  }
  if (check.flags.includes('PIN_FAR')) {
    lines.push(tl(`The map pin is ${km(check.pinDistanceMeters)} from the chosen neighborhood${check.pinNearer ? ` and nearer ${name(check.pinNearer)}` : ''}.`,
      `دبوس الخريطة على بعد ${km(check.pinDistanceMeters)} من المنطقة المختارة${check.pinNearer ? ` وأقرب إلى ${name(check.pinNearer)}` : ''}.`));
  }
  if (check.flags.includes('PIN_NOT_CHECKED')) {
    lines.push(tl('The map pin was never checked against the neighborhood (saved by an older app): the fee was worked out from the neighborhood centre, and the pin may be wherever the map opened.',
      'لم يتم فحص دبوس الخريطة مع المنطقة (حُفظ من تطبيق قديم): الرسوم محسوبة من مركز المنطقة، وقد يكون الدبوس حيث فُتحت الخريطة فقط.'));
  }
  if (check.flags.includes('OLD_APP')) {
    lines.push(tl(`Placed from ${appLabel(check.clientApp, tl)}, which does not check the address against the map (from build 59).`,
      `الطلب من ${appLabel(check.clientApp, tl)}، وهو لا يفحص العنوان مع الخريطة (متاح من إصدار 59).`));
  }
  const strong = check.review;
  return (
    <div className={`rounded-xl border p-3 text-sm ${strong ? 'border-red-200 bg-red-50 text-red-900' : 'border-amber-200 bg-amber-50 text-amber-900'}`} data-testid="order-address-check" role={strong ? 'alert' : 'status'}>
      <p className="font-medium">{strong ? tl('Check the address before this order goes out', 'راجع العنوان قبل خروج الطلب') : tl('Address note', 'ملاحظة على العنوان')}</p>
      <ul className="mt-1 list-disc space-y-0.5 ps-5">{lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
      {strong && <p className="mt-1 text-xs">{tl('Call the customer to confirm where to deliver. The order was placed and priced as usual; nothing was changed.', 'اتصل بالعميل لتأكيد مكان التوصيل. الطلب مسجل ومحسوب كالمعتاد ولم يتغير شيء.')}</p>}
    </div>
  );
}

function Fact({ label: l, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-gray-500">{l}</dt>
      <dd className="text-gray-900">{children}</dd>
    </div>
  );
}

/**
 * Control Tower milestone — the order's delivery & dispatch state, its "no eligible driver" alerts, its status timeline, and
 * (for an admin holding ASSIGN_REASSIGN_ORDERS) the same assign / reassign control the Control Tower uses. After an action the
 * order is re-read from the backend.
 */
function OperationsPanel({ detail, onChanged }: { detail: AdminOrderDetail; onChanged: () => Promise<void> | void }) {
  const { t } = useI18n();
  const { t: tl, dateTime, locale } = useLang();
  const canAssign = useAdminPermission('ASSIGN_REASSIGN_ORDERS');
  const [drivers, setDrivers] = useState<DispatchDriver[] | null>(null);
  const [driversError, setDriversError] = useState<string | null>(null);
  const [flash, setFlash] = useState<{ ok: boolean; message: string } | null>(null);
  const dispatchable = detail.fulfillmentType === 'DELIVERY' && (detail.status === 'READY_FOR_PICKUP' || detail.status === 'ASSIGNED_TO_DRIVER');

  useEffect(() => {
    if (canAssign !== true || !dispatchable) return;
    let cancelled = false;
    listDispatchDrivers()
      .then((list) => !cancelled && setDrivers(list))
      .catch((err) => !cancelled && setDriversError(apiErrorMessage(err, t('dxDriversFailed'))));
    return () => {
      cancelled = true;
    };
  }, [canAssign, dispatchable, detail.status, detail.driver?.id, t]);

  const fmt = (iso: string | null | undefined) => (iso ? dateTime(iso) : t('dash'));

  return (
    <section className="rounded-xl border border-gray-200 bg-white p-4 text-sm shadow-sm" data-testid="order-operations">
      <h2 className="text-sm font-semibold text-gray-900">{t('odOperations')}</h2>
      {detail.fulfillmentType !== 'DELIVERY' ? (
        <>
          <p className="mt-1 text-gray-600">{t('odPickupOrder')}</p>
          <PickupCollection detail={detail} onChanged={onChanged} />
        </>
      ) : (
        <>
          {!detail.delivery && <p className="mt-1 text-gray-600">{t('odNoDeliveryYet')}</p>}
          {detail.delivery && (
            <dl className="mt-1 grid grid-cols-[auto,1fr] gap-x-3 gap-y-0.5">
              <dt className="text-gray-500">{t('odAssignedAt')}</dt>
              <dd data-testid="od-assigned-at">{fmt(detail.delivery.assignedAt)}</dd>
              {detail.delivery.acceptDeadlineAt && (
                <>
                  <dt className="text-gray-500">{t('odAcceptDeadline')}</dt>
                  <dd>{fmt(detail.delivery.acceptDeadlineAt)}</dd>
                </>
              )}
              {detail.delivery.assignedAt && (
                <>
                  <dt className="text-gray-500">{t('odAcknowledgedAt')}</dt>
                  <dd data-testid="od-acknowledged-at">{detail.delivery.acknowledgedAt ? fmt(detail.delivery.acknowledgedAt) : t('odNotAcknowledged')}</dd>
                </>
              )}
              <dt className="text-gray-500">{t('odPickedUpAt')}</dt>
              <dd>{fmt(detail.delivery.pickedUpAt)}</dd>
              <dt className="text-gray-500">{t('odDeliveredAt')}</dt>
              <dd>{fmt(detail.delivery.deliveredAt)}</dd>
              <dt className="text-gray-500">{t('odReassignments')}</dt>
              <dd data-testid="od-reassignments">{detail.delivery.reassignmentCount}</dd>
            </dl>
          )}
          {flash && (
            <p role="status" data-testid="od-flash" className={`mt-2 text-xs ${flash.ok ? 'text-green-700' : 'text-amber-800'}`}>
              {flash.message}
            </p>
          )}
          {dispatchable && canAssign === false && <p className="mt-2 text-xs text-gray-500">{t('dxNoPermission')}</p>}
          {dispatchable && canAssign === true && driversError && <p className="mt-2 text-xs text-red-600">{driversError}</p>}
          {dispatchable && canAssign === true && drivers && (
            <div className="mt-2">
              <DispatchAction
                orderId={detail.id}
                orderNumber={detail.orderNumber}
                status={detail.status}
                currentDriver={detail.driver}
                drivers={drivers}
                onChanged={async (outcome) => {
                  setFlash(outcome);
                  await onChanged();
                }}
              />
            </div>
          )}
        </>
      )}

      {detail.dispatchAlerts && detail.dispatchAlerts.length > 0 && (
        <div className="mt-3">
          <h3 className="text-xs font-medium uppercase text-gray-500">{t('odDispatchAlerts')}</h3>
          <ul className="mt-1 space-y-0.5" data-testid="od-alerts">
            {detail.dispatchAlerts.map((a) => (
              <li key={a.id}>
                {t(`opReason_${a.reason}` as MessageKey)}{a.detail ? ` (${a.detail})` : ''} — {fmt(a.createdAt)} ·{' '}
                <span className={a.resolvedAt ? 'text-green-700' : 'text-amber-800'}>{a.resolvedAt ? `${t('ctAlertResolved')} ${fmt(a.resolvedAt)}` : t('ctAlertOpen')}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {detail.dispatchAttempts && <DispatchAttemptsList attempts={detail.dispatchAttempts} />}

      {detail.timeline && detail.timeline.length > 0 && (
        <div className="mt-3">
          <h3 className="text-xs font-medium uppercase text-gray-500">{t('odTimeline')}</h3>
          <ol className="mt-1 space-y-0.5" data-testid="od-timeline">
            {detail.timeline.map((e, i) => (
              <li key={`${e.status}-${e.at}-${i}`} className="relative border-s-2 border-gray-200 ps-3 pb-2 last:pb-0">
                <span aria-hidden className="absolute -start-[5px] top-1.5 h-2 w-2 rounded-full bg-hatly-orange" />
                <span className="font-medium">{label(ORDER_STATUS, e.status, tl)}</span> — {fmt(e.at)}
                {(e.actorName || e.actorRole) && <span className="ms-1 text-gray-500">({t('odBy', { role: e.actorName ? hatlyLabel(e.actorName, locale)! : tl(...actorRoleWords(e.actorRole)!) })})</span>}
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}

/**
 * U2 — the admin support fallback for a PICKUP order the customer collected (normally the branch confirms it). Needs
 * MANAGE_ORDER_ISSUES, the same permission the backend requires of an ADMIN moving an order; confirmed before sending,
 * double-click safe, and the order is always re-read afterwards (whoever won, the page shows the backend's truth).
 */
function PickupCollection({ detail, onChanged }: { detail: AdminOrderDetail; onChanged: () => Promise<void> | void }) {
  const { t } = useI18n();
  const canCollect = useAdminPermission('MANAGE_ORDER_ISSUES');
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState<{ ok: boolean; message: string } | null>(null);
  const busyRef = useRef(false);

  if (detail.status === 'COLLECTED') {
    return (
      <p className="mt-2 text-green-700" data-testid="od-collected" role="status">
        {flash?.ok ? flash.message : t('odPickupCollectedDone')}
      </p>
    );
  }
  if (detail.status !== 'READY_FOR_PICKUP') return null;

  async function collect() {
    if (busyRef.current) return;
    if (!window.confirm(t('odPickupCollectConfirm', { order: detail.orderNumber }))) return;
    busyRef.current = true;
    setBusy(true);
    setFlash(null);
    try {
      await markOrderCollected(detail.id);
      setFlash({ ok: true, message: t('odPickupCollected', { order: detail.orderNumber }) });
    } catch (err) {
      setFlash({ ok: false, message: apiErrorMessage(err, t('odPickupCollectFailed')) });
    } finally {
      await onChanged();
      busyRef.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="mt-2">
      {canCollect === true && (
        <button data-testid="od-mark-collected" onClick={collect} disabled={busy} className="rounded-lg border px-3 py-1 font-medium disabled:opacity-50 border-gray-300 bg-white text-gray-700 hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-hatly-orange/40">
          {busy ? t('odPickupCollecting') : t('odPickupCollect')}
        </button>
      )}
      {canCollect === false && <p className="text-xs text-gray-500">{t('odPickupCollectNoPermission')}</p>}
      {flash && !flash.ok && (
        <p role="alert" data-testid="od-collect-error" className="mt-1 text-xs text-red-600">
          {flash.message}
        </p>
      )}
    </div>
  );
}

/**
 * Owner decision 2026-11-27: Operations can write a note for the driver on any order (shown in the driver app next to the customer's
 * note). Editing needs MANAGE_ORDER_FULFILMENT; everyone who can open the order sees it.
 */
function DriverNoteCard({ orderId, initial }: { orderId: string; initial: string | null }) {
  const { t: tl } = useLang();
  const canEdit = useAdminPermission('MANAGE_ORDER_FULFILMENT');
  const [saved, setSaved] = useState<string | null>(initial);
  const [text, setText] = useState(initial ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  useEffect(() => { setSaved(initial); setText(initial ?? ''); }, [initial]);
  if (!canEdit && !saved) return null;
  const save = async () => {
    setBusy(true);
    setError(null);
    setDone(false);
    try {
      const next = await setOrderDriverNote(orderId, text);
      setSaved(next);
      setText(next ?? '');
      setDone(true);
    } catch (e) {
      setError(apiErrorMessage(e, tl('The note was not saved.', 'لم تُحفظ الملاحظة.')));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title={tl('Note for the driver', 'ملاحظة للمندوب')}>
      {canEdit ? (
        <div className="space-y-2" data-testid="driver-note">
          <textarea
            value={text}
            maxLength={1000}
            rows={2}
            onChange={(e) => { setText(e.target.value); setDone(false); }}
            placeholder={tl('E.g. ask for the large pack; call the customer before buying.', 'مثال: اطلب العبوة الكبيرة؛ اتصل بالعميل قبل الشراء.')}
            className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-hatly-orange focus:outline-none"
            data-testid="driver-note-input"
          />
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={save}
              disabled={busy || text.trim() === (saved ?? '')}
              className="rounded-lg bg-hatly-orange px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
              data-testid="driver-note-save"
            >
              {busy ? tl('Saving…', 'جارٍ الحفظ…') : tl('Save note', 'حفظ الملاحظة')}
            </button>
            {done && <span className="text-xs text-green-700">{saved ? tl('Saved — the driver sees it.', 'تم الحفظ — يراها المندوب.') : tl('Note removed.', 'أُزيلت الملاحظة.')}</span>}
            {error && <span role="alert" className="text-xs text-red-700">{error}</span>}
          </div>
        </div>
      ) : (
        <p className="whitespace-pre-wrap text-sm text-gray-800">{saved}</p>
      )}
    </Card>
  );
}
