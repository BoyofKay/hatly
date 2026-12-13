'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Card, PageHeader } from '../../../components/ui';
import { LocationFromLink } from '../../../components/admin/LocationFromLink';
import { ExternalKindBadge } from '../../../components/orders/ExternalKindBadge';
import { AdminOrderListItem, searchAdminOrders } from '../../../lib/api/admin-order-search';
import { ExternalKind, ExternalOrderFormOptions, createExternalOrder, getExternalOrderFormOptions } from '../../../lib/api/external-orders';
import { apiErrorMessage } from '../../../lib/api/errors';
import { ORDER_STATUS, label } from '../../../lib/admin/labels';
import { useLang } from '../../../lib/ui/lang';
import { usePermissions } from '../../../lib/ui/permissions';

const input = 'mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-hatly-orange focus:outline-none focus:ring-2 focus:ring-hatly-orange/30';

type Pin = { lat: number | null; lng: number | null };

/**
 * PD-039 (owner 2026-12-13): Operations record an order that did not come through the app.
 *  - External order: a store needs a Hatly driver. The driver collects the delivery fee for Hatly; the goods money is between the store
 *    and the driver.
 *  - Direct order: a customer ordered by phone / WhatsApp. Cash on delivery; Operations enter the price (and accept it for the customer
 *    when the price switch is ON).
 * Both are dispatched like every order (automatic, or assign / reassign on the board).
 */
export default function ExternalOrdersPage() {
  const { t, money, dateTime, locale: lang } = useLang();
  const { can } = usePermissions();
  const allowed = can('MANAGE_EXTERNAL_ORDERS');
  const [options, setOptions] = useState<ExternalOrderFormOptions | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [kind, setKind] = useState<ExternalKind>('EXTERNAL');
  const [storeId, setStoreId] = useState('');
  const [pickupText, setPickupText] = useState('');
  const [pickupPin, setPickupPin] = useState<Pin>({ lat: null, lng: null });
  const [zoneId, setZoneId] = useState('');
  const [dropoffText, setDropoffText] = useState('');
  const [dropoffPin, setDropoffPin] = useState<Pin>({ lat: null, lng: null });
  const [contactName, setContactName] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [description, setDescription] = useState('');
  const [showPickupMap, setShowPickupMap] = useState(false);
  const [showDropoffMap, setShowDropoffMap] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ orderId: string; orderNumber: string; deliveryFeeMinor: number } | null>(null);
  const [recent, setRecent] = useState<AdminOrderListItem[]>([]);

  const loadRecent = () => searchAdminOrders({ externalKind: 'ANY', limit: 20, page: 1 }).then((r) => setRecent(r.data)).catch(() => undefined);
  useEffect(() => {
    if (!allowed) return;
    getExternalOrderFormOptions().then(setOptions).catch((e) => setLoadError(apiErrorMessage(e, t('Could not load the form.', 'تعذّر تحميل النموذج.'))));
    void loadRecent();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allowed]);

  const zoneName = (z: ExternalOrderFormOptions['zones'][number]) => {
    const area = lang === 'ar' ? z.areaNameAr ?? z.areaName : z.areaName ?? z.areaNameAr;
    const name = lang === 'ar' ? z.nameAr || z.name : z.name || z.nameAr;
    return area ? `${area} — ${name}` : name;
  };
  const zones = useMemo(() => (options?.zones ?? []).slice().sort((a, b) => zoneName(a).localeCompare(zoneName(b), lang)), [options, lang]); // eslint-disable-line react-hooks/exhaustive-deps

  const reset = () => {
    setStoreId(''); setPickupText(''); setPickupPin({ lat: null, lng: null }); setZoneId(''); setDropoffText(''); setDropoffPin({ lat: null, lng: null });
    setContactName(''); setContactPhone(''); setDescription(''); setShowPickupMap(false); setShowDropoffMap(false);
  };

  const submit = async () => {
    setError(null);
    if (kind === 'DIRECT' && !contactPhone.trim()) return setError(t('A Direct order needs the customer\'s phone number.', 'الطلب المباشر يحتاج رقم هاتف العميل.'));
    if (!zoneId) return setError(t('Choose the drop-off neighbourhood or village.', 'اختر حي أو قرية التسليم.'));
    if (!dropoffText.trim()) return setError(t('Write the drop-off address.', 'اكتب عنوان التسليم.'));
    if (!description.trim()) return setError(t('Write what the driver should pick up or buy.', 'اكتب ما يجب أن يستلمه المندوب أو يشتريه.'));
    setBusy(true);
    try {
      const result = await createExternalOrder({
        kind,
        contactName: contactName.trim() || null,
        contactPhone: contactPhone.trim() || null,
        description: description.trim(),
        pickup: { text: pickupText.trim(), latitude: pickupPin.lat, longitude: pickupPin.lng, vendorBranchId: kind === 'EXTERNAL' && storeId ? storeId : null },
        dropoff: { text: dropoffText.trim(), latitude: dropoffPin.lat, longitude: dropoffPin.lng, deliveryZoneId: zoneId },
      });
      setCreated(result);
      reset();
      void loadRecent();
    } catch (e) {
      setError(apiErrorMessage(e, t('Could not create the order.', 'تعذّر إنشاء الطلب.')));
    } finally {
      setBusy(false);
    }
  };

  if (!allowed) {
    return (
      <div className="max-w-3xl">
        <PageHeader title={t('External and direct orders', 'الطلبات الخارجية والمباشرة')} />
        <p className="text-sm text-gray-600">{t('You need the "External and direct orders" permission.', 'تحتاج صلاحية «الطلبات الخارجية والمباشرة».')}</p>
      </div>
    );
  }

  return (
    <div className="max-w-4xl space-y-4">
      <PageHeader
        title={t('External and direct orders', 'الطلبات الخارجية والمباشرة')}
        subtitle={t('Orders that did not come through the app. They are dispatched like every order: automatically, or assign / reassign on the Operations board.', 'طلبات لم تأتِ من التطبيق. تُوزَّع مثل أي طلب: تلقائيًا، أو بالإسناد وإعادة الإسناد من لوحة التشغيل.')}
      />

      {created && (
        <div role="status" className="rounded-xl border border-green-200 bg-green-50 p-3 text-sm text-green-800" data-testid="external-created">
          {t('Order created:', 'تم إنشاء الطلب:')} <bdi className="font-mono font-semibold">{created.orderNumber}</bdi> — {t('delivery fee', 'رسوم التوصيل')} {money(created.deliveryFeeMinor)}.{' '}
          <Link className="font-semibold underline" href={`/order-management?order=${created.orderId}`}>{t('Open the order', 'افتح الطلب')}</Link>
        </div>
      )}
      {loadError && <p role="alert" className="text-sm text-red-700">{loadError}</p>}

      <Card title={t('New order', 'طلب جديد')}>
        <div className="space-y-4" data-testid="external-form">
          <fieldset>
            <legend className="text-sm font-medium">{t('Type', 'النوع')}</legend>
            <div className="mt-1 grid grid-cols-1 gap-2 sm:grid-cols-2">
              {(['EXTERNAL', 'DIRECT'] as const).map((k) => (
                <label key={k} className={`flex cursor-pointer items-start gap-2 rounded-lg border p-3 text-sm ${kind === k ? 'border-hatly-orange bg-orange-50' : 'border-gray-200'}`}>
                  <input type="radio" name="kind" value={k} checked={kind === k} onChange={() => setKind(k)} className="mt-1 accent-hatly-orange" data-testid={`kind-${k}`} />
                  <span>
                    <span className="block font-semibold">{k === 'EXTERNAL' ? t('External order', 'طلب خارجي') : t('Direct order', 'طلب مباشر')}</span>
                    <span className="block text-xs text-gray-600">
                      {k === 'EXTERNAL'
                        ? t('A store needs a Hatly driver. The driver collects the delivery fee; the goods money is between the store and the driver.', 'متجر يحتاج مندوبًا من هاتلي. يحصّل المندوب رسوم التوصيل، وثمن البضاعة بين المتجر والمندوب.')
                        : t('A customer ordered by phone or WhatsApp. Cash on delivery; Operations enter the price.', 'عميل طلب بالهاتف أو واتساب. الدفع عند الاستلام؛ فريق العمليات يُدخل السعر.')}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <h3 className="text-sm font-semibold">{t('Pickup', 'الاستلام')}</h3>
              {kind === 'EXTERNAL' && (
                <label className="block text-xs font-medium text-gray-600">
                  {t('Registered store (optional)', 'متجر مسجّل (اختياري)')}
                  <select value={storeId} onChange={(e) => setStoreId(e.target.value)} className={input} data-testid="pickup-store">
                    <option value="">{t('— Not a registered store —', '— ليس متجرًا مسجّلًا —')}</option>
                    {(options?.stores ?? []).map((s) => (
                      <option key={s.id} value={s.id}>{(lang === 'ar' ? s.nameAr ?? s.name : s.name) + (s.branchName && s.branchName !== s.name ? ` · ${s.branchName}` : '')}</option>
                    ))}
                  </select>
                </label>
              )}
              <label className="block text-xs font-medium text-gray-600">
                {t('Pickup place', 'مكان الاستلام')}
                <input value={pickupText} onChange={(e) => setPickupText(e.target.value)} maxLength={300} className={input} data-testid="pickup-text"
                  placeholder={t('Shop name, street, landmark', 'اسم المحل، الشارع، علامة مميزة')} />
              </label>
              <button type="button" className="text-xs font-medium text-hatly-orangeDark hover:underline" onClick={() => setShowPickupMap((v) => !v)}>
                {pickupPin.lat != null ? t('Pin set — change', 'تم تحديد الموقع — تغيير') : t('Add a pin or a maps link (optional)', 'أضف موقعًا أو رابط خرائط (اختياري)')}
              </button>
              {showPickupMap && <LocationFromLink lat={pickupPin.lat} lng={pickupPin.lng} onChange={(lat, lng) => setPickupPin({ lat, lng })} />}
              <p className="text-xs text-gray-500">{t('No pin: the store\'s location, else Hatly\'s default starting point, prices the fee.', 'بدون موقع: تُحسب رسوم التوصيل من موقع المتجر، وإن لم يوجد فمن نقطة البداية الافتراضية لهاتلي.')}</p>
            </div>

            <div className="space-y-2">
              <h3 className="text-sm font-semibold">{t('Drop-off', 'التسليم')}</h3>
              <label className="block text-xs font-medium text-gray-600">
                {t('Neighbourhood / village', 'الحي / القرية')} <span className="text-red-600">*</span>
                <select value={zoneId} onChange={(e) => setZoneId(e.target.value)} className={input} data-testid="dropoff-zone" required>
                  <option value="">{t('Choose…', 'اختر…')}</option>
                  {zones.map((z) => <option key={z.id} value={z.id}>{zoneName(z)}</option>)}
                </select>
              </label>
              <label className="block text-xs font-medium text-gray-600">
                {t('Address', 'العنوان')} <span className="text-red-600">*</span>
                <input value={dropoffText} onChange={(e) => setDropoffText(e.target.value)} maxLength={300} className={input} data-testid="dropoff-text"
                  placeholder={t('Street, building, floor, landmark', 'الشارع، العمارة، الدور، علامة مميزة')} />
              </label>
              <button type="button" className="text-xs font-medium text-hatly-orangeDark hover:underline" onClick={() => setShowDropoffMap((v) => !v)}>
                {dropoffPin.lat != null ? t('Pin set — change', 'تم تحديد الموقع — تغيير') : t('Add a pin or a maps link (optional)', 'أضف موقعًا أو رابط خرائط (اختياري)')}
              </button>
              {showDropoffMap && <LocationFromLink lat={dropoffPin.lat} lng={dropoffPin.lng} onChange={(lat, lng) => setDropoffPin({ lat, lng })} />}
              <p className="text-xs text-gray-500">{t('No pin: the neighbourhood\'s centre point prices the fee.', 'بدون موقع: تُحسب رسوم التوصيل من مركز الحي.')}</p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <label className="block text-xs font-medium text-gray-600">
              {t('Customer name', 'اسم العميل')} <span className="text-gray-400">({t('optional', 'اختياري')})</span>
              <input value={contactName} onChange={(e) => setContactName(e.target.value)} maxLength={120} className={input} data-testid="contact-name" />
            </label>
            <label className="block text-xs font-medium text-gray-600">
              {t('Customer phone', 'هاتف العميل')} {kind === 'DIRECT' ? <span className="text-red-600">*</span> : <span className="text-gray-400">({t('optional', 'اختياري')})</span>}
              <input dir="ltr" inputMode="tel" value={contactPhone} onChange={(e) => setContactPhone(e.target.value)} maxLength={20} className={input} data-testid="contact-phone" placeholder="01xxxxxxxxx" />
            </label>
          </div>

          <label className="block text-xs font-medium text-gray-600">
            {kind === 'EXTERNAL' ? t('What to deliver', 'المطلوب توصيله') : t('What to buy', 'المطلوب شراؤه')} <span className="text-red-600">*</span>
            <textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={1000} rows={3} className={input} data-testid="description" />
          </label>

          {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
          <div className="flex justify-end">
            <button type="button" onClick={() => void submit()} disabled={busy || !options} data-testid="external-submit"
              className="min-h-[44px] rounded-lg bg-hatly-orange px-5 text-sm font-semibold text-white hover:bg-hatly-orangeDark disabled:opacity-50">
              {busy ? '…' : t('Create the order', 'إنشاء الطلب')}
            </button>
          </div>
        </div>
      </Card>

      <Card title={t('Recent external and direct orders', 'أحدث الطلبات الخارجية والمباشرة')}>
        {recent.length === 0 ? (
          <p className="text-sm text-gray-500">{t('None yet.', 'لا يوجد بعد.')}</p>
        ) : (
          <ul className="divide-y divide-gray-100" data-testid="external-recent">
            {recent.map((o) => (
              <li key={o.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                <Link href={`/order-management?order=${o.id}`} className="font-mono font-bold hover:underline"><bdi>{o.orderNumber}</bdi></Link>
                <ExternalKindBadge kind={o.externalKind} />
                <span className="text-xs text-gray-600">{label(ORDER_STATUS, o.status, t)}</span>
                <span className="text-xs text-gray-500"><bdi>{o.customer?.fullName || '—'}</bdi> <span dir="ltr">{o.customer?.phone || ''}</span></span>
                <span className="ms-auto text-xs text-gray-400">{dateTime(o.createdAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
