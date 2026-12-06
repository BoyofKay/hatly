'use client';
import { parseLatLng } from '../../../lib/admin/lat-lng';

import { useCallback, useEffect, useState } from 'react';
import { ServiceArea, activateServiceArea, createServiceArea, deactivateServiceArea, listServiceAreas, updateServiceArea } from '../../../lib/api/admin-service-areas';
import { apiErrorMessage } from '../../../lib/api/errors';
import { useLang } from '../../../lib/ui/lang';
import { minorToEgpInput, parseEgpToMinorAllowZero } from '../../../lib/money';
import { Badge, Button, Card, Column, ConfirmDialog, DataTable, LabeledInput, Modal, PageHeader, useToast } from '../../../components/ui';

/**
 * Service Areas — consumes the Phase I-B backend exactly. A service area is a centre point plus a radius (not a polygon), so the form collects exactly
 * those fields and nothing is fabricated. Renaming and activating are one click; deactivating is confirmed.
 */
export default function ServiceAreasPage() {
  const { t, num } = useLang();
  const toast = useToast();
  const [areas, setAreas] = useState<ServiceArea[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [lat, setLat] = useState('');
  const [lng, setLng] = useState('');
  const [radius, setRadius] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const [renaming, setRenaming] = useState<ServiceArea | null>(null);
  const [newName, setNewName] = useState('');
  const [newNameAr, setNewNameAr] = useState('');
  const [editLat, setEditLat] = useState('');
  const [editLng, setEditLng] = useState('');
  const [editRadius, setEditRadius] = useState('');
  // PD-024 hub (owner 2026-12-05): point, free radius (km) and far-store surcharge per km (EGP).
  const [hubLat, setHubLat] = useState('');
  const [hubLng, setHubLng] = useState('');
  const [hubFreeKm, setHubFreeKm] = useState('');
  const [hubPerKm, setHubPerKm] = useState('');
  const [nameAr, setNameAr] = useState('');
  const [deactivate, setDeactivate] = useState<ServiceArea | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setError(null);
    setLoading(true);
    try {
      setAreas(await listServiceAreas());
    } catch (err: any) {
      setError(apiErrorMessage(err, t('Failed to load service areas.', 'تعذّر تحميل مناطق الخدمة.')));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (isSubmitting) return;
    const centerLatitude = Number(lat);
    const centerLongitude = Number(lng);
    const radiusMeters = Math.round(Number(radius) * 1000); // typed in km (7.5), stored in metres
    if (!nameAr.trim()) return setCreateError(t('Enter the Arabic name too.', 'أدخل الاسم العربي أيضًا.'));
    if ([lat, lng, radius].some((v) => !v.trim()) || [centerLatitude, centerLongitude, radiusMeters].some((n) => Number.isNaN(n))) return setCreateError(t('Latitude, longitude and radius must all be valid numbers.', 'خط العرض وخط الطول ونصف القطر يجب أن تكون كلها أرقامًا صحيحة.'));
    setIsSubmitting(true);
    setCreateError(null);
    try {
      await createServiceArea({ name: name.trim(), nameAr: nameAr.trim(), centerLatitude, centerLongitude, radiusMeters });
      setName(''); setNameAr(''); setLat(''); setLng(''); setRadius('');
      setCreating(false);
      toast.push('success', t('Service area created.', 'تم إنشاء منطقة الخدمة.'));
      await refresh();
    } catch (err: any) {
      setCreateError(apiErrorMessage(err, t('Failed to create service area.', 'تعذّر إنشاء منطقة الخدمة.')));
    } finally {
      setIsSubmitting(false);
    }
  }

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

  function hubInput() {
    const has = hubLat.trim() !== '' && hubLng.trim() !== '';
    return {
      hubLatitude: has ? Number(hubLat) : null,
      hubLongitude: has ? Number(hubLng) : null,
      hubFreeRadiusMeters: hubFreeKm.trim() === '' ? null : Math.round(Number(hubFreeKm) * 1000),
      farStoreSurchargePerKmMinor: (() => { const p = parseEgpToMinorAllowZero(hubPerKm); return hubPerKm.trim() !== '' && p.ok ? p.minor : null; })(),
    };
  }

  async function run(fn: () => Promise<unknown>, ok: string, fail: string, done: () => void) {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    try {
      await fn();
      toast.push('success', ok);
      done();
      await refresh();
    } catch (err: any) {
      setActionError(apiErrorMessage(err, fail));
    } finally {
      setBusy(false);
    }
  }

  const columns: Column<ServiceArea>[] = [
    { key: 'name', header: t('Name', 'الاسم'), cell: (a) => <span className="font-medium text-gray-900">{a.name}</span> },
    { key: 'center', header: t('Centre', 'المركز'), cell: (a) => <span dir="ltr" className="text-xs text-gray-600">{a.centerLatitude}, {a.centerLongitude}</span> },
    { key: 'radius', header: t('Radius', 'نصف القطر'), align: 'end', cell: (a) => `${num(Number((a.radiusMeters / 1000).toFixed(1)))} ${t('km', 'كم')}` },
    { key: 'hub', header: t('Far-store surcharge', 'رسوم المتجر البعيد'), cell: (a) => (a.hubLatitude != null && (a.farStoreSurchargePerKmMinor ?? 0) > 0 ? `${minorToEgpInput(a.farStoreSurchargePerKmMinor)} ${t('EGP/km after', 'جنيه/كم بعد')} ${num(Number(((a.hubFreeRadiusMeters ?? 0) / 1000).toFixed(1)))} ${t('km', 'كم')}` : t('None', 'لا يوجد')) },
    { key: 'status', header: t('Status', 'الحالة'), cell: (a) => <Badge tone={a.isActive ? 'green' : 'gray'}>{a.isActive ? t('Active', 'نشط') : t('Inactive', 'غير نشط')}</Badge> },
    {
      key: 'actions', header: '', align: 'end',
      cell: (a) => (
        <span className="inline-flex gap-2">
          <Button size="sm" className="min-h-[36px]" onClick={() => { setActionError(null); setNewName(a.name); setNewNameAr(a.nameAr ?? ''); setEditLat(String(a.centerLatitude)); setEditLng(String(a.centerLongitude)); setEditRadius(String(Number((a.radiusMeters / 1000).toFixed(3)))); setHubLat(a.hubLatitude == null ? '' : String(a.hubLatitude)); setHubLng(a.hubLongitude == null ? '' : String(a.hubLongitude)); setHubFreeKm(a.hubFreeRadiusMeters == null ? '' : String(Number((a.hubFreeRadiusMeters / 1000).toFixed(3)))); setHubPerKm(a.farStoreSurchargePerKmMinor == null ? '' : minorToEgpInput(a.farStoreSurchargePerKmMinor)); setRenaming(a); }}>{t('Edit', 'تعديل')}</Button>
          {a.isActive
            ? <Button size="sm" className="min-h-[36px]" onClick={() => { setActionError(null); setDeactivate(a); }}>{t('Deactivate', 'إيقاف')}</Button>
            : <Button size="sm" variant="primary" className="min-h-[36px]" loading={busy} onClick={() => void run(() => activateServiceArea(a.id), t('Service area activated.', 'تم تفعيل منطقة الخدمة.'), t('Failed to update service area.', 'تعذّر تحديث منطقة الخدمة.'), () => undefined)}>{t('Activate', 'تفعيل')}</Button>}
        </span>
      ),
    },
  ];

  return (
    <div className="max-w-5xl">
      <PageHeader
        title={t('Service Areas', 'مناطق الخدمة')}
        subtitle={t('Each area is a centre point and a radius — not a drawn boundary.', 'كل منطقة هي نقطة مركز ونصف قطر — وليست حدودًا مرسومة.')}
        actions={<><Button onClick={refresh} loading={loading}>{t('Refresh', 'تحديث')}</Button><Button variant="primary" onClick={() => { setCreateError(null); setCreating(true); }}>{t('New service area', 'منطقة خدمة جديدة')}</Button></>}
      />
      <Card pad={false}>
        <DataTable columns={columns} rows={areas ?? undefined} rowKey={(a) => a.id} loading={loading} error={error} onRetry={refresh} emptyTitle={t('No service areas yet.', 'لا توجد مناطق خدمة بعد.')} emptyHint={t('Create the first area to define where you deliver.', 'أنشئ أول منطقة لتحديد أين توصّل.')} />
      </Card>

      <Modal
        open={creating}
        title={t('New service area', 'منطقة خدمة جديدة')}
        onClose={() => !isSubmitting && setCreating(false)}
        footer={<><Button onClick={() => setCreating(false)} disabled={isSubmitting}>{t('Cancel', 'إلغاء')}</Button><Button variant="primary" type="submit" form="sa-create" loading={isSubmitting}>{isSubmitting ? t('Creating...', 'جارٍ الإنشاء...') : t('Create service area', 'إنشاء المنطقة')}</Button></>}
      >
        <form id="sa-create" onSubmit={handleCreate} className="space-y-3">
          <LabeledInput label={t('Name (English)', 'الاسم (إنجليزي)')} required value={name} onChange={(e) => setName(e.target.value)} />
          <LabeledInput label={t('Name (Arabic)', 'الاسم (عربي)')} required dir="rtl" value={nameAr} onChange={(e) => setNameAr(e.target.value)} />
          <div className="grid gap-3 sm:grid-cols-3">
            <LabeledInput label={t('Centre latitude', 'خط عرض المركز')} required dir="ltr" inputMode="decimal" value={lat} onChange={(e) => setLat(e.target.value)} />
            <LabeledInput label={t('Centre longitude', 'خط طول المركز')} required dir="ltr" inputMode="decimal" value={lng} onChange={(e) => setLng(e.target.value)} />
            <LabeledInput label={t('Radius (km)', 'نصف القطر (كم)')} required dir="ltr" inputMode="decimal" placeholder="7.5" value={radius} onChange={(e) => setRadius(e.target.value)} />
          </div>
          {createError && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{createError}</p>}
        </form>
      </Modal>

      <Modal
        open={!!renaming}
        title={t('Edit service area', 'تعديل منطقة الخدمة')}
        onClose={() => !busy && setRenaming(null)}
        footer={<><Button onClick={() => setRenaming(null)} disabled={busy}>{t('Cancel', 'إلغاء')}</Button><Button variant="primary" type="submit" form="sa-rename" loading={busy} disabled={!newName.trim() || !newNameAr.trim() || !(Number(editRadius) > 0) || Number.isNaN(Number(editLat)) || Number.isNaN(Number(editLng)) || hubProblem() !== null}>{t('Save', 'حفظ')}</Button></>}
      >
        <form id="sa-rename" onSubmit={(e) => { e.preventDefault(); if (renaming) void run(() => updateServiceArea(renaming.id, { name: newName.trim(), nameAr: newNameAr.trim(), centerLatitude: Number(editLat), centerLongitude: Number(editLng), radiusMeters: Math.round(Number(editRadius) * 1000), ...hubInput() }), t('Service area saved.', 'تم حفظ منطقة الخدمة.'), t('Failed to save the service area.', 'تعذّر حفظ منطقة الخدمة.'), () => setRenaming(null)); }} className="space-y-3">
          <LabeledInput label={t('Name (English)', 'الاسم (إنجليزي)')} required value={newName} onChange={(e) => setNewName(e.target.value)} />
          <LabeledInput label={t('Name (Arabic)', 'الاسم (عربي)')} required dir="rtl" value={newNameAr} onChange={(e) => setNewNameAr(e.target.value)} />
          <LabeledInput label={t('Move the centre: paste a Google Maps link or "lat, lng"', 'تحريك المركز: الصق رابط خرائط جوجل أو "خط العرض، خط الطول"')} dir="ltr" placeholder="30.4170, 31.5620" onChange={(e) => { const p = parseLatLng(e.target.value); if (p) { setEditLat(String(p.lat)); setEditLng(String(p.lng)); } }} />
          <div className="grid gap-3 sm:grid-cols-3">
            <LabeledInput label={t('Centre latitude', 'خط عرض المركز')} dir="ltr" inputMode="decimal" value={editLat} onChange={(e) => setEditLat(e.target.value)} />
            <LabeledInput label={t('Centre longitude', 'خط طول المركز')} dir="ltr" inputMode="decimal" value={editLng} onChange={(e) => setEditLng(e.target.value)} />
            <LabeledInput label={t('Radius (km)', 'نصف القطر (كم)')} dir="ltr" inputMode="decimal" value={editRadius} onChange={(e) => setEditRadius(e.target.value)} hint={t('Increase to expand the area.', 'زِد الرقم لتوسيع المنطقة.')} />
          </div>
          <p className="text-xs text-gray-500">{t('Stores and customers outside the new circle stop being served from this area; their delivery zones stay as they are.', 'المتاجر والعملاء خارج الدائرة الجديدة لن تُخدم من هذه المنطقة؛ مناطق التوصيل تبقى كما هي.')}</p>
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
          {actionError && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{actionError}</p>}
        </form>
      </Modal>

      <ConfirmDialog
        open={!!deactivate}
        title={t('Deactivate this service area?', 'إيقاف منطقة الخدمة هذه؟')}
        message={deactivate ? t(`"${deactivate.name}" will be marked inactive. You can activate it again at any time.`, `ستُوسَم "${deactivate.name}" كغير نشطة. يمكنك تفعيلها مجددًا في أي وقت.`) : ''}
        confirmLabel={t('Deactivate', 'إيقاف')}
        danger
        busy={busy}
        error={actionError}
        onConfirm={() => deactivate && void run(() => deactivateServiceArea(deactivate.id), t('Service area deactivated.', 'تم إيقاف منطقة الخدمة.'), t('Failed to update service area.', 'تعذّر تحديث منطقة الخدمة.'), () => setDeactivate(null))}
        onClose={() => setDeactivate(null)}
      />
    </div>
  );
}
