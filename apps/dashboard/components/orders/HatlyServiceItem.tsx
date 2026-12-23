'use client';

import { useEffect, useRef, useState } from 'react';
import type { AdminOrderDetail, AdminHatlyService } from '../../lib/api/admin-failed-deliveries';
import { classifyPricingError, confirmHatlyServicePrice, setHatlyPlaces } from '../../lib/api/admin-hatly-service-pricing';
import { useI18n } from '../../lib/i18n/i18n';
import type { MessageKey } from '../../lib/i18n/messages';
import { formatMinor, parseEgpToMinorAllowZero } from '../../lib/money';
import { resolveMediaUrl } from '../../lib/media-url';
import { deliveryAddressText, deliveryAreaLabel } from '../../lib/delivery-address';
import { useLang } from '../../lib/ui/lang';

type Item = AdminOrderDetail['segments'][number]['items'][number];

const NOT_PRICEABLE_STATUSES = ['DELIVERED', 'CANCELLED', 'FAILED_DELIVERY'];

function coords(lat: number | null, lng: number | null) {
  return lat != null && lng != null ? { lat, lng } : null;
}

/**
 * Origin → destination of a Hatly / Wasally request. From PD-012 on the order carries its frozen route (label, coordinates, and whether each end
 * was the customer's choice or the service default). An order placed before that has no route: it is shown by the earlier semantics (the chosen
 * place and the customer's own address).
 */
export function HatlyServiceRoute({ service, detail }: { service: AdminHatlyService; detail: AdminOrderDetail }) {
  const { t, locale } = useI18n();
  if (service.route) {
    const text = (p: NonNullable<AdminHatlyService['route']>['origin']) =>
      t('hsRoutePoint', {
        label: (locale === 'ar' ? p.labelAr || p.label : p.label) ?? t('dash'),
        lat: p.latitude,
        lng: p.longitude,
        source: p.source === 'DEFAULT' ? t('hsRouteDefault') : p.source === 'ADDRESS' ? t('hsRouteAddress') : t('hsRouteCustomer'),
      });
    return (
      <dl className="mt-1 grid grid-cols-[auto,1fr] gap-x-3 gap-y-0.5 text-sm" data-testid="hatly-route">
        <dt className="text-gray-500">{t('hsServiceType')}</dt>
        <dd>{service.serviceType === 'BUY_FROM_PLACE' ? t('hsTypeBuy') : service.serviceType === 'DELIVER_TO_PLACE' ? t('hsTypeDeliver') : t('dash')}</dd>
        <dt className="text-gray-500">{t('hsFrom')}</dt>
        <dd data-testid="hatly-route-origin">{text(service.route.origin)}</dd>
        <dt className="text-gray-500">{t('hsTo')}</dt>
        <dd data-testid="hatly-route-destination">{text(service.route.destination)}</dd>
        {deliveryAreaLabel(detail.deliveryAddress, locale) && (
          <>
            <dt className="text-gray-500">{t('detailNeighbourhood')}</dt>
            <dd data-testid="hatly-route-neighbourhood">{deliveryAreaLabel(detail.deliveryAddress, locale)}</dd>
          </>
        )}
        {service.feeCalculation && <div className="col-span-2"><details className="group mt-2 rounded-md border border-gray-200 p-2" data-testid="route-fee-breakdown"><summary className="flex cursor-pointer list-none justify-between gap-2 font-medium text-sm text-hatly-orangeDark [&::-webkit-details-marker]:hidden">{locale==='ar'?'تفصيل رسوم التوصيل':'Delivery fee breakdown'}<svg className="h-4 w-4 transition-transform group-open:rotate-180" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden><path d="m6 9 6 6 6-6"/></svg></summary><dl className="mt-2 grid grid-cols-[auto,1fr] gap-x-2 text-sm"><FeeCalculation c={service.feeCalculation}/></dl></details></div>}
      </dl>
    );
  }
  const address = detail.deliveryAddress;
  const customerAddress = address ? t('hsCustomerAddress', { address: deliveryAddressText(address, locale) }) : t('dash');
  const placeName = (locale === 'ar' ? service.placeNameAr || service.placeName : service.placeName) ?? t('dash');
  const buy = service.serviceType === 'BUY_FROM_PLACE';
  const placeCoords = buy ? coords(service.pickupLatitude, service.pickupLongitude) : coords(service.destinationLatitude, service.destinationLongitude);
  const place = placeCoords ? t('hsPlaceLocation', { name: placeName, lat: placeCoords.lat, lng: placeCoords.lng }) : placeName;
  return (
    <dl className="mt-1 grid grid-cols-[auto,1fr] gap-x-3 gap-y-0.5 text-sm">
      <dt className="text-gray-500">{t('hsServiceType')}</dt>
      <dd>{buy ? t('hsTypeBuy') : service.serviceType === 'DELIVER_TO_PLACE' ? t('hsTypeDeliver') : t('dash')}</dd>
      <dt className="text-gray-500">{t('hsFrom')}</dt>
      <dd>{buy ? place : customerAddress}</dd>
      <dt className="text-gray-500">{t('hsTo')}</dt>
      <dd>{buy ? customerAddress : place}</dd>
    </dl>
  );
}

/**
 * One Hatly Service request with its price state. PENDING: a price input + "Confirm price" (when the admin holds
 * MANAGE_HATLY_SERVICE_PRICING). CONFIRMED: the amount. The order is always re-read from the backend after a confirmation
 * (`onChanged`) — nothing here computes a total.
 */
export function HatlyServiceItem({
  item,
  orderStatus,
  canConfirm,
  onChanged,
}: {
  item: Item;
  orderStatus: string;
  /** `null` while the admin's permissions are still loading (or could not be read): treated as "not allowed". */
  canConfirm: boolean | null;
  onChanged: () => Promise<void>;
}) {
  const { t } = useI18n();
  const [value, setValue] = useState('');
  const [zeroReason, setZeroReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const [notice, setNotice] = useState<MessageKey | null>(null);
  const inFlight = useRef(false); // state updates are async: a ref is what actually stops a rapid double-click
  const mounted = useRef(true);
  // Set in the effect body too: React StrictMode (dev) runs mount → cleanup → mount, and the cleanup alone would leave it false.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const pending = item.priceStatus !== 'CONFIRMED';
  const finished = NOT_PRICEABLE_STATUSES.includes(orderStatus);
  const inputId = `price-${item.id}`;
  const typed = parseEgpToMinorAllowZero(value);
  const isZero = typed.ok && typed.minor === 0;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (inFlight.current || canConfirm !== true) return;
    // Owner 2026-12-13: 0 is allowed, but only with a written reason (the backend checks the same rule).
    const parsed = parseEgpToMinorAllowZero(value);
    if (!parsed.ok) {
      setNotice(null);
      setError(parsed.reason === 'EMPTY' ? 'errEmpty' : 'errFormat');
      return;
    }
    if (parsed.minor === 0 && zeroReason.trim().length < 5) {
      setNotice(null);
      setError('errZeroReason');
      return;
    }
    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const confirmed = await confirmHatlyServicePrice(item.id, parsed.minor, parsed.minor === 0 ? zeroReason.trim() : undefined);
      await onChanged();
      if (mounted.current) setNotice(confirmed.alreadyApplied ? 'hsAlreadyApplied' : 'hsConfirmSuccess');
    } catch (err) {
      const failure = classifyPricingError(err);
      if (mounted.current) setError(failure.message);
      // A conflict means another admin/driver already priced it: show the current authoritative state, not a stale form.
      if (failure.kind === 'CONFLICT') await onChanged().catch(() => undefined);
    } finally {
      inFlight.current = false;
      if (mounted.current) setSubmitting(false);
    }
  }

  return (
    <div className="mt-2 rounded border border-gray-200 p-3" data-testid={`hatly-item-${item.id}`} data-price-status={item.priceStatus ?? ''}>
      <p className="font-medium">{item.freeTextDescription ?? t('hsNoDescription')}</p>
      {item.notes?.trim() && <p className="mt-1 rounded bg-red-50 px-2 py-1 text-xs font-semibold text-red-800"><bdi>{item.notes}</bdi></p>}
      <p className="text-xs text-gray-500">
        {t('hsQuantity')}: {item.quantity}
      </p>

      {item.voiceNoteUrl && (
        <div className="mt-2" data-testid="hatly-item-voice">
          <p className="text-xs text-gray-500">{t('hsVoiceNote')}</p>
          <audio controls preload="none" src={resolveMediaUrl(item.voiceNoteUrl)} className="mt-1 w-full max-w-sm" />
        </div>
      )}

      {item.imageUrls && item.imageUrls.length > 0 && (
        <div className="mt-2">
          <p className="text-xs text-gray-500">{t('hsImages')}</p>
          <div className="mt-1 flex flex-wrap gap-2">
            {item.imageUrls.map((url) => (
              <a key={url} href={resolveMediaUrl(url)} target="_blank" rel="noreferrer">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={resolveMediaUrl(url)} alt={t('hsImages')} className="h-16 w-16 rounded object-cover" />
              </a>
            ))}
          </div>
        </div>
      )}

      {!pending ? (
        <p className="mt-2 text-sm" data-testid="price-confirmed">
          <span className="text-gray-500">{t('hsPriceConfirmed')}: </span>
          <span className="font-medium">
            {formatMinor(item.actualAmountMinor ?? 0)} {t('currency')}
          </span>
          {item.zeroPriceReason && (
            <span className="mt-1 block text-xs text-gray-600" data-testid="price-zero-reason">
              {t('hsZeroReasonShown')}: <bdi>{item.zeroPriceReason}</bdi>
            </span>
          )}
        </p>
      ) : (
        <div className="mt-2">
          <p className="inline-block rounded bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800" data-testid="price-pending">
            {t('hsPricePending')}
          </p>
          {finished ? (
            <p className="mt-2 text-xs text-gray-500">{t('errNotPriceable')}</p>
          ) : canConfirm === true ? (
            <form onSubmit={submit} className="mt-2 flex flex-wrap items-start gap-2" noValidate>
              <div>
                <label htmlFor={inputId} className="block text-xs text-gray-600">
                  {t('hsPriceInputLabel')}
                </label>
                <input
                  id={inputId}
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  value={value}
                  onChange={(e) => {
                    setValue(e.target.value);
                    setError(null);
                  }}
                  disabled={submitting}
                  aria-invalid={error != null && error.startsWith('err')}
                  aria-describedby={`${inputId}-hint`}
                  className="w-36 rounded-lg border px-2 py-1.5 text-sm disabled:opacity-60 border-gray-300 bg-white shadow-sm focus:border-hatly-orange focus:outline-none focus:ring-2 focus:ring-hatly-orange/30 disabled:bg-gray-100"
                  dir="ltr"
                />
              </div>
              {isZero && (
                <div className="basis-full">
                  <label htmlFor={`${inputId}-zero`} className="block text-xs text-gray-600">
                    {t('hsZeroReasonLabel')}
                  </label>
                  <input
                    id={`${inputId}-zero`}
                    type="text"
                    maxLength={500}
                    value={zeroReason}
                    onChange={(e) => {
                      setZeroReason(e.target.value);
                      setError(null);
                    }}
                    disabled={submitting}
                    data-testid="price-zero-reason-input"
                    aria-required="true"
                    dir="auto"
                    className="w-full max-w-md rounded-lg border border-gray-300 bg-white px-2 py-1.5 text-sm shadow-sm focus:border-hatly-orange focus:outline-none focus:ring-2 focus:ring-hatly-orange/30 disabled:bg-gray-100"
                  />
                </div>
              )}
              <button
                type="submit"
                disabled={submitting}
                className="mt-[18px] rounded-lg bg-hatly-orange px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50 shadow-sm hover:bg-hatly-orangeDark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-hatly-orange/40"
              >
                {submitting ? t('hsConfirming') : t('hsConfirmPrice')}
              </button>
              <p id={`${inputId}-hint`} className="basis-full text-xs text-gray-500">
                {t('hsPriceInputHint')}
              </p>
            </form>
          ) : (
            <div className="mt-2">
              <button type="button" disabled className="rounded bg-gray-200 px-3 py-1.5 text-sm font-medium text-gray-500">
                {t('hsConfirmPrice')}
              </button>
              <p className="mt-1 text-xs text-gray-600" data-testid="no-permission">
                {canConfirm === false ? t('hsNoPermission') : t('hsPermissionLoading')}
              </p>
            </div>
          )}
        </div>
      )}

      <div aria-live="polite">
        {error && (
          <p className="mt-2 text-sm text-red-700" role="alert" data-testid="price-error">
            {t(error)}
          </p>
        )}
        {notice && (
          <p className="mt-2 text-sm text-green-700" role="status" data-testid="price-notice">
            {t(notice)}
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * PD-046 (owner 2026-12-14): the number of places a Hatly request is shopped from, set by Operations on its own — with or without a price.
 * Each place after the first adds the "Additional vendor delivery fee" setting. Starts at 1 so Operations can confirm a one-place request
 * too. Set once, before the price (the server refuses it afterwards and says so); once saved — or once a price is recorded — it stays on
 * the order as a read-only line.
 */
export function HatlyPlacesControl({ itemId, canSet, currentPlaces, locked, onChanged }: {
  itemId: string;
  canSet: boolean | null;
  /** The saved count; null = not set yet. */
  currentPlaces: number | null;
  /** True once the count can no longer be set (a price recorded, or the order finished). */
  locked: boolean;
  onChanged: () => Promise<void>;
}) {
  const { t } = useI18n();
  const [places, setPlaces] = useState('1');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (currentPlaces != null || locked || canSet !== true) {
    const n = currentPlaces ?? 1;
    return (
      <p className="mt-2 rounded border border-gray-200 bg-gray-50 px-3 py-2 text-sm" data-testid="hatly-places-saved">
        <span className="text-gray-600">{t('hsPlacesLabel')}: </span>
        <span className="font-semibold tabular-nums" dir="ltr">{n}</span>
        <span className="ms-2 text-xs text-gray-500">{currentPlaces != null ? t('hsPlacesSaved') : locked ? t('hsPlacesNotSet') : ''}</span>
      </p>
    );
  }
  async function save(e: React.FormEvent) {
    e.preventDefault();
    const n = Number(places);
    if (!Number.isInteger(n) || n < 1 || n > 10) {
      setError(t('errPlaces'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await setHatlyPlaces(itemId, n);
      await onChanged();
    } catch (err) {
      setError(placesErrorMessage(err) ?? t(classifyPricingError(err).message));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={save} noValidate className="mt-2 flex flex-wrap items-end gap-2 rounded border border-dashed border-gray-300 p-3" data-testid="hatly-places-form">
      <div>
        <label htmlFor={`places-${itemId}`} className="block text-xs text-gray-600">{t('hsPlacesLabel')}</label>
        <input
          id={`places-${itemId}`}
          type="number"
          min={1}
          max={10}
          step={1}
          dir="ltr"
          value={places}
          disabled={busy}
          onChange={(e) => { setPlaces(e.target.value); setError(null); }}
          data-testid="hatly-places-input"
          className="w-20 rounded-lg border border-gray-300 bg-white px-2 py-1.5 text-sm shadow-sm focus:border-hatly-orange focus:outline-none focus:ring-2 focus:ring-hatly-orange/30 disabled:bg-gray-100"
        />
      </div>
      <button type="submit" disabled={busy} className="rounded-lg border border-hatly-orange px-3 py-1.5 text-sm font-medium text-hatly-orangeDark disabled:opacity-50 hover:bg-orange-50">
        {busy ? t('hsConfirming') : t('hsPlacesSave')}
      </button>
      <p className="basis-full text-xs text-gray-500">{t('hsPlacesHint')}</p>
      {error && <p className="basis-full text-sm text-red-700" role="alert" data-testid="hatly-places-error">{error}</p>}
    </form>
  );
}

function placesErrorMessage(err: unknown): string | null {
  const code = (err as { response?: { data?: { error?: { details?: { code?: string } } } } })?.response?.data?.error?.details?.code;
  const msg = (err as { response?: { data?: { error?: { message?: string } } } })?.response?.data?.error?.message;
  return code && code.startsWith('HATLY_PLACES') && msg ? msg : null;
}

/**
 * Owner UAT 2026-11-29 (RT-03): the delivery fee of a Hatly / Wasally order, step by step, exactly as it was frozen at placement:
 * distance (method) → rounded distance → × rate per 100 m (at least the minimum) = base fee → × multiplier = the fee charged.
 */
function FeeCalculation({ c }: { c: NonNullable<AdminHatlyService['feeCalculation']> }) {
  const { t: tl, money } = useLang();
  const km = (m: number | null) => (m == null ? '—' : `${(m / 1000).toFixed(2)} ${tl('km', 'كم')}`);
  const method = c.distanceMethod === 'ROAD'
    ? tl('road distance (routing service)', 'مسافة الطريق (خدمة الخرائط)')
    : c.distanceMethod === 'STRAIGHT_LINE'
      ? tl(`straight line × ${c.roadFactorUsed ?? 1.3} road factor`, `خط مستقيم × ${c.roadFactorUsed ?? 1.3} معامل الطريق`)
      : c.pricingSource === 'DELIVERY_ZONE' ? tl('area fixed fee', 'رسوم المنطقة الثابتة') : '—';
  const row = (label: string, value: string, testId: string, strong = false) => (
    <>
      <dt className="text-gray-500">{label}</dt>
      <dd className={`tabular-nums ${strong ? 'font-semibold' : ''}`} data-testid={testId}>{value}</dd>
    </>
  );
  return (
    <>
      <dt className="col-span-2 mt-2 text-xs font-semibold uppercase tracking-wide text-gray-500">{tl('Delivery fee calculation', 'حساب رسوم التوصيل')}</dt>
      {row(tl('Method', 'الطريقة'), method, 'fee-calc-method')}
      {c.rawDistanceMeters != null && c.distanceMethod === 'STRAIGHT_LINE' && row(tl('Straight-line distance', 'المسافة بخط مستقيم'), km(Math.round(c.rawDistanceMeters / (c.roadFactorUsed ?? 1.3))), 'fee-calc-straight')}
      {c.rawDistanceMeters != null && row(c.distanceMethod === 'STRAIGHT_LINE' ? tl('Distance with road factor', 'المسافة بعد معامل الطريق') : tl('Road distance', 'مسافة الطريق'), km(c.rawDistanceMeters), 'fee-calc-raw')}
      {c.roundedDistanceMeters != null && row(tl('Priced distance', 'المسافة المحتسبة'), km(c.roundedDistanceMeters), 'fee-calc-rounded')}
      {c.pricePer100mMinorUsed != null && row(tl('Rate per 100 m', 'السعر لكل 100 م'), money(c.pricePer100mMinorUsed), 'fee-calc-rate')}
      {c.longDistancePricePer100mMinorUsed != null && c.longDistanceFromMetersUsed != null && row(tl(`Rate per 100 m after ${km(c.longDistanceFromMetersUsed)}`, `السعر لكل 100 م بعد ${km(c.longDistanceFromMetersUsed)}`), money(c.longDistancePricePer100mMinorUsed), 'fee-calc-long-rate')}
      {c.minimumDeliveryFeeMinorUsed != null && row(tl('Minimum fee', 'الحد الأدنى للرسوم'), money(c.minimumDeliveryFeeMinorUsed), 'fee-calc-minimum')}
      {c.maximumDeliveryFeeMinorUsed != null && row(tl('Maximum fee', 'الحد الأقصى للرسوم'), money(c.maximumDeliveryFeeMinorUsed), 'fee-calc-maximum')}
      {c.baseFeeMinor != null && row(tl('Base fee', 'الرسوم الأساسية'), money(c.baseFeeMinor), 'fee-calc-base')}
      {c.multiplierUsed != null && row(tl('Hatly multiplier', 'معامل هاتلي'), `× ${c.multiplierUsed}`, 'fee-calc-multiplier')}
      {c.chargeMinor != null && row(tl('Delivery fee charged', 'رسوم التوصيل المحصلة'), money(c.chargeMinor), 'fee-calc-charge', !c.extraPlacesChargeMinor)}
      {c.places != null && c.places > 1 && c.extraPlacesChargeMinor != null && c.extraPlaceFeeMinorUsed != null && (
        <>
          {row(tl(`Extra places (${c.places - 1} × ${money(c.extraPlaceFeeMinorUsed)})`, `أماكن إضافية (${c.places - 1} × ${money(c.extraPlaceFeeMinorUsed)})`), money(c.extraPlacesChargeMinor), 'fee-calc-extra-places')}
          {c.chargeMinor != null && row(tl(`Delivery fee for ${c.places} places`, `رسوم التوصيل لعدد ${c.places} أماكن`), money(c.chargeMinor + c.extraPlacesChargeMinor), 'fee-calc-total-places', true)}
        </>
      )}
    </>
  );
}
