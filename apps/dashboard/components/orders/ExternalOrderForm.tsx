'use client';

import { useEffect, useId, useMemo, useState } from 'react';
import Link from 'next/link';
import { LocationFromLink } from '../admin/LocationFromLink';
import { SearchableSelect } from '../ui/SearchableSelect';
import { ExternalKind, ExternalOrderFormOptions, createExternalOrder, getExternalOrderFormOptions } from '../../lib/api/external-orders';
import { apiErrorMessage } from '../../lib/api/errors';
import { useLang } from '../../lib/ui/lang';

const input = 'mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-hatly-orange focus:outline-none focus:ring-2 focus:ring-hatly-orange/30';

type Pin = { lat: number | null; lng: number | null };
export type CreatedExternalOrder = { orderId: string; orderNumber: string; deliveryFeeMinor: number };

/**
 * PD-039 (owner 2026-12-13): the "new External / Direct order" form, shared by the External orders page (expands under the top button) and the
 * Operations board on Home and Orders (opens in a popup). The caller checks MANAGE_EXTERNAL_ORDERS before showing it; the backend checks it again.
 *  - External order: a store needs a Hatly driver. The driver collects the delivery fee for Hatly; the goods money is between the store
 *    and the driver.
 *  - Direct order: a customer ordered by phone / WhatsApp. Cash on delivery; Operations enter the price.
 */
export function ExternalOrderForm({ onCreated }: { onCreated?: (order: CreatedExternalOrder) => void }) {
  const { t, money, locale: lang } = useLang();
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
  const [created, setCreated] = useState<CreatedExternalOrder | null>(null);
  const radioName = useId();

  useEffect(() => {
    getExternalOrderFormOptions().then(setOptions).catch((e) => setLoadError(apiErrorMessage(e, t('Could not load the form.', 'تعذّر تحميل النموذج.'))));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const zoneName = (z: ExternalOrderFormOptions['zones'][number]) => {
    const area = lang === 'ar' ? z.areaNameAr ?? z.areaName : z.areaName ?? z.areaNameAr;
    const name = lang === 'ar' ? z.nameAr || z.name : z.name || z.nameAr;
    return area ? `${area} — ${name}` : name;
  };
  const zoneOptions = useMemo(
    () => (options?.zones ?? [])
      .map((z) => ({ value: z.id, label: zoneName(z), keywords: [z.name, z.nameAr, z.areaName, z.areaNameAr, z.city, z.cityAr].filter(Boolean).join(' ') }))
      .sort((a, b) => a.label.localeCompare(b.label, lang)),
    [options, lang], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const storeOptions = useMemo(
    () => {
      // Owner 2026-12-13: one language per row — the store's name in the reader's language; the branch name is added (in the same
      // language) only when one store has several branches.
      const stores = options?.stores ?? [];
      const storeName = (s: (typeof stores)[number]) => (lang === 'ar' ? s.nameAr || s.name : s.name || s.nameAr || '');
      const count = new Map<string, number>();
      for (const s of stores) count.set(storeName(s), (count.get(storeName(s)) ?? 0) + 1);
      return stores
        .map((s) => {
          const branch = lang === 'ar' ? s.branchNameAr || s.branchName : s.branchName;
          const name = storeName(s);
          return {
            value: s.id,
            label: (count.get(name) ?? 0) > 1 && branch && branch !== name ? `${name} · ${branch}` : name,
            keywords: [s.name, s.nameAr, s.branchName, s.branchNameAr].filter(Boolean).join(' '),
          };
        })
        .sort((a, b) => a.label.localeCompare(b.label, lang));
    },
    [options, lang],
  );

  const reset = () => {
    setStoreId(''); setPickupText(''); setPickupPin({ lat: null, lng: null }); setZoneId(''); setDropoffText(''); setDropoffPin({ lat: null, lng: null });
    setContactName(''); setContactPhone(''); setDescription(''); setShowPickupMap(false); setShowDropoffMap(false);
  };

  const submit = async () => {
    setError(null);
    if (kind === 'DIRECT' && !contactPhone.trim()) return setError(t('A Direct order needs the customer\'s phone number.', 'الطلب المباشر يحتاج رقم هاتف العميل.'));
    if (!zoneId) return setError(t('Choose the drop-off neighbourhood or village.', 'اختر حي أو قرية التسليم.'));
    if (!description.trim()) return setError(t('Write what the driver should pick up or buy.', 'اكتب ما يجب أن يستلمه المندوب أو يشتريه.'));
    setBusy(true);
    try {
      const result = await createExternalOrder({
        kind,
        contactName: contactName.trim() || null,
        contactPhone: contactPhone.trim() || null,
        description: description.trim(),
        pickup: { text: pickupText.trim(), latitude: pickupPin.lat, longitude: pickupPin.lng, vendorBranchId: storeId || null },
        dropoff: { text: dropoffText.trim(), latitude: dropoffPin.lat, longitude: dropoffPin.lng, deliveryZoneId: zoneId },
      });
      setCreated(result);
      reset();
      onCreated?.(result);
    } catch (e) {
      setError(apiErrorMessage(e, t('Could not create the order.', 'تعذّر إنشاء الطلب.')));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {created && (
        <div role="status" className="rounded-xl border border-green-200 bg-green-50 p-3 text-sm text-green-800" data-testid="external-created">
          {t('Order created:', 'تم إنشاء الطلب:')} <bdi className="font-mono font-semibold">{created.orderNumber}</bdi> — {t('delivery fee', 'رسوم التوصيل')} {money(created.deliveryFeeMinor)}.{' '}
          <Link className="font-semibold underline" href={`/order-management?order=${created.orderId}`}>{t('Open the order', 'افتح الطلب')}</Link>
        </div>
      )}
      {loadError && <p role="alert" className="text-sm text-red-700">{loadError}</p>}

      <div className="space-y-4" data-testid="external-form">
        <fieldset>
          <legend className="text-sm font-medium">{t('Type', 'النوع')}</legend>
          <div className="mt-1 grid grid-cols-1 gap-2 sm:grid-cols-2">
            {(['EXTERNAL', 'DIRECT'] as const).map((k) => (
              <label key={k} className={`flex cursor-pointer items-start gap-2 rounded-lg border p-3 text-sm ${kind === k ? 'border-hatly-orange bg-orange-50' : 'border-gray-200'}`}>
                <input type="radio" name={radioName} value={k} checked={kind === k} onChange={() => setKind(k)} className="mt-1 accent-hatly-orange" data-testid={`kind-${k}`} />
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
            <div className="block text-xs font-medium text-gray-600">
              <span aria-hidden>{t('Registered store (optional)', 'متجر مسجّل (اختياري)')}</span>
              <SearchableSelect value={storeId} onChange={setStoreId} options={storeOptions} allowEmpty className={input} testId="pickup-store"
                ariaLabel={t('Registered store (optional)', 'متجر مسجّل (اختياري)')}
                emptyLabel={t('— Not a registered store —', '— ليس متجرًا مسجّلًا —')} placeholder={t('Type to search stores…', 'اكتب للبحث عن متجر…')} />
            </div>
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
            <div className="block text-xs font-medium text-gray-600">
              <span aria-hidden>{t('Neighbourhood / village', 'الحي / القرية')} <span className="text-red-600">*</span></span>
              <SearchableSelect value={zoneId} onChange={setZoneId} options={zoneOptions} className={input} testId="dropoff-zone"
                ariaLabel={t('Neighbourhood / village (required)', 'الحي / القرية (مطلوب)')}
                placeholder={t('Type to search neighbourhoods or villages…', 'اكتب للبحث عن حي أو قرية…')} />
            </div>
            <label className="block text-xs font-medium text-gray-600">
              {t('Address (optional)', 'العنوان (اختياري)')}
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

    </div>
  );
}
