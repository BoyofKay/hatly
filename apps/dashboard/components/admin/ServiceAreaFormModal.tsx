'use client';

import { useState } from 'react';
import { ServiceArea, createServiceArea, updateServiceArea } from '../../lib/api/admin-service-areas';
import { apiErrorMessage } from '../../lib/api/errors';
import { parseLatLng } from '../../lib/admin/lat-lng';
import { minorToEgpInput, parseEgpToMinorAllowZero } from '../../lib/money';
import { useLang } from '../../lib/ui/lang';
import { Button, LabeledInput, Modal, useToast } from '../ui';

const km = (meters: number | null | undefined) => (meters == null ? '' : String(Number((meters / 1000).toFixed(3))));

/**
 * One form for adding and editing a service area (PD-028 forms review): names, centre (paste a link or type it), radius, and the hub with
 * its free radius and far-store surcharge (PD-024). A service area is a centre point plus a radius, not a drawn boundary. Radius and free
 * radius are typed in km and stored in metres; the surcharge is typed in EGP and stored in piastres.
 */
export function ServiceAreaFormModal({ area, onClose, onSaved }: { area?: ServiceArea; onClose: () => void; onSaved: () => void | Promise<void> }) {
  const { t } = useLang();
  const toast = useToast();
  const editing = !!area;
  const [name, setName] = useState(area?.name ?? '');
  const [nameAr, setNameAr] = useState(area?.nameAr ?? '');
  const [lat, setLat] = useState(area ? String(area.centerLatitude) : '');
  const [lng, setLng] = useState(area ? String(area.centerLongitude) : '');
  const [radius, setRadius] = useState(km(area?.radiusMeters));
  const [hubLat, setHubLat] = useState(area?.hubLatitude == null ? '' : String(area.hubLatitude));
  const [hubLng, setHubLng] = useState(area?.hubLongitude == null ? '' : String(area.hubLongitude));
  const [hubFreeKm, setHubFreeKm] = useState(km(area?.hubFreeRadiusMeters));
  const [hubPerKm, setHubPerKm] = useState(area?.farStoreSurchargePerKmMinor == null ? '' : minorToEgpInput(area.farStoreSurchargePerKmMinor));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isNum = (v: string) => v.trim() !== '' && !Number.isNaN(Number(v));

  /** Why the hub fields cannot be saved (null = fine). Both coordinates or neither. */
  function hubProblem(): string | null {
    const hasLat = hubLat.trim() !== '';
    const hasLng = hubLng.trim() !== '';
    if (hasLat !== hasLng) return t('Enter both the hub latitude and longitude, or neither.', 'أدخل خط عرض وخط طول المقر معًا، أو اتركهما فارغين.');
    if ((hasLat && Number.isNaN(Number(hubLat))) || (hasLng && Number.isNaN(Number(hubLng)))) return t('The hub point must be numbers.', 'نقطة المقر يجب أن تكون أرقامًا.');
    if (hubFreeKm.trim() !== '' && !(Number(hubFreeKm) >= 0)) return t('The free radius must be 0 or more.', 'النطاق المجاني يجب أن يكون 0 أو أكثر.');
    if (hubPerKm.trim() !== '' && !parseEgpToMinorAllowZero(hubPerKm).ok) return t('Enter the surcharge in EGP (e.g. 3 or 2.5).', 'أدخل الرسوم بالجنيه (مثل 3 أو 2.5).');
    return null;
  }

  const ok = !!name.trim() && !!nameAr.trim() && isNum(lat) && isNum(lng) && Number(radius) > 0 && hubProblem() === null;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!ok) return setError(hubProblem() ?? t('Names, centre latitude, longitude and a radius above 0 are required.', 'الاسمان وخط عرض وخط طول المركز ونصف قطر أكبر من 0 مطلوبة.'));
    const hasHub = hubLat.trim() !== '' && hubLng.trim() !== '';
    const surcharge = parseEgpToMinorAllowZero(hubPerKm);
    const input = {
      name: name.trim(),
      nameAr: nameAr.trim(),
      centerLatitude: Number(lat),
      centerLongitude: Number(lng),
      radiusMeters: Math.round(Number(radius) * 1000),
      hubLatitude: hasHub ? Number(hubLat) : null,
      hubLongitude: hasHub ? Number(hubLng) : null,
      hubFreeRadiusMeters: hubFreeKm.trim() === '' ? null : Math.round(Number(hubFreeKm) * 1000),
      farStoreSurchargePerKmMinor: hubPerKm.trim() !== '' && surcharge.ok ? surcharge.minor : null,
    };
    setBusy(true);
    setError(null);
    try {
      if (area) await updateServiceArea(area.id, input);
      else await createServiceArea(input);
      toast.push('success', editing ? t('Service area saved.', 'تم حفظ منطقة الخدمة.') : t('Service area created.', 'تم إنشاء منطقة الخدمة.'));
      await onSaved();
    } catch (err) {
      setError(apiErrorMessage(err, editing ? t('Failed to save the service area.', 'تعذّر حفظ منطقة الخدمة.') : t('Failed to create service area.', 'تعذّر إنشاء منطقة الخدمة.')));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      title={editing ? t('Edit service area', 'تعديل منطقة الخدمة') : t('New service area', 'منطقة خدمة جديدة')}
      onClose={() => !busy && onClose()}
      footer={<>
        <Button onClick={onClose} disabled={busy}>{t('Cancel', 'إلغاء')}</Button>
        <Button variant="primary" type="submit" form="sa-form" loading={busy} disabled={!ok}>{editing ? t('Save', 'حفظ') : t('Create service area', 'إنشاء المنطقة')}</Button>
      </>}
    >
      <form id="sa-form" onSubmit={save} className="space-y-3">
        <LabeledInput label={t('Name (English)', 'الاسم (إنجليزي)')} required dir="ltr" value={name} onChange={(e) => setName(e.target.value)} />
        <LabeledInput label={t('Name (Arabic)', 'الاسم (عربي)')} required dir="rtl" value={nameAr} onChange={(e) => setNameAr(e.target.value)} />
        <LabeledInput
          label={editing ? t('Move the centre: paste a Google Maps link or "lat, lng"', 'تحريك المركز: الصق رابط خرائط جوجل أو "خط العرض، خط الطول"') : t('Centre: paste a Google Maps link or "lat, lng"', 'المركز: الصق رابط خرائط جوجل أو "خط العرض، خط الطول"')}
          dir="ltr"
          placeholder="30.4170, 31.5620"
          onChange={(e) => { const p = parseLatLng(e.target.value); if (p) { setLat(String(p.lat)); setLng(String(p.lng)); } }}
        />
        <div className="grid gap-3 sm:grid-cols-3">
          <LabeledInput label={t('Centre latitude', 'خط عرض المركز')} required dir="ltr" inputMode="decimal" value={lat} onChange={(e) => setLat(e.target.value)} />
          <LabeledInput label={t('Centre longitude', 'خط طول المركز')} required dir="ltr" inputMode="decimal" value={lng} onChange={(e) => setLng(e.target.value)} />
          <LabeledInput label={t('Radius (km)', 'نصف القطر (كم)')} required dir="ltr" inputMode="decimal" placeholder="7.5" value={radius} onChange={(e) => setRadius(e.target.value)} hint={editing ? t('Increase to expand the area.', 'زِد الرقم لتوسيع المنطقة.') : undefined} />
        </div>
        {editing && <p className="text-xs text-gray-500">{t('Stores and customers outside the new circle stop being served from this area; their delivery zones stay as they are.', 'المتاجر والعملاء خارج الدائرة الجديدة لن تُخدم من هذه المنطقة؛ مناطق التوصيل تبقى كما هي.')}</p>}
        <fieldset className="space-y-3 rounded-lg border border-gray-200 p-3">
          <legend className="px-1 text-sm font-semibold text-gray-800">{t('Hub and far-store surcharge', 'المقر ورسوم المتجر البعيد')}</legend>
          <p className="text-xs text-gray-500">{t('Where drivers work from. A store (or a Hatly / Wasally "From" point) farther than the free radius adds the surcharge for each km beyond it. Leave the surcharge empty or 0 for none.', 'مكان تواجد السائقين. المتجر (أو نقطة "من" في هاتلي / وصّلي) الأبعد من النطاق المجاني يضيف الرسوم عن كل كم بعده. اترك الرسوم فارغة أو 0 لعدم احتسابها.')}</p>
          <LabeledInput label={t('Hub: paste a Google Maps link or "lat, lng"', 'المقر: الصق رابط خرائط جوجل أو "خط العرض، خط الطول"')} dir="ltr" placeholder="30.4170, 31.5620" onChange={(e) => { const p = parseLatLng(e.target.value); if (p) { setHubLat(String(p.lat)); setHubLng(String(p.lng)); } }} />
          <div className="grid gap-3 sm:grid-cols-2">
            <LabeledInput label={t('Hub latitude', 'خط عرض المقر')} dir="ltr" inputMode="decimal" value={hubLat} onChange={(e) => setHubLat(e.target.value)} hint={t('Where drivers wait; the far-store surcharge is measured from here.', 'مكان انتظار السائقين؛ تُقاس منه رسوم المتجر البعيد.')} />
            <LabeledInput label={t('Hub longitude', 'خط طول المقر')} dir="ltr" inputMode="decimal" value={hubLng} onChange={(e) => setHubLng(e.target.value)} />
            <LabeledInput label={t('Free radius (km)', 'النطاق المجاني (كم)')} dir="ltr" inputMode="decimal" value={hubFreeKm} onChange={(e) => setHubFreeKm(e.target.value)} hint={t('A store within this distance of the hub pays no surcharge. It does not change the customer\'s distance fee. Example: 0.75.', 'المتجر داخل هذه المسافة من المقر لا يدفع رسوم المتجر البعيد. لا يغيّر رسوم المسافة للعميل. مثال: 0.75.')} />
            <LabeledInput label={t('Surcharge per km beyond it (EGP)', 'الرسوم لكل كم بعده (جنيه)')} dir="ltr" inputMode="decimal" value={hubPerKm} onChange={(e) => setHubPerKm(e.target.value)} hint={t('Per km from the free radius to the store (rounded to 100 m). Example: 5 with a store 2 km from the hub and a 0.75 km free radius adds 6.50 EGP.', 'لكل كم من نهاية النطاق المجاني حتى المتجر (مقرّبة لأقرب 100 متر). مثال: 5 مع متجر على بعد 2 كم من المقر ونطاق مجاني 0.75 كم يضيف 6.50 ج.م.')} />
          </div>
          {hubProblem() && <p className="text-xs text-red-700">{hubProblem()}</p>}
        </fieldset>
        {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      </form>
    </Modal>
  );
}
