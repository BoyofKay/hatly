'use client';
import { ServiceAreaFormModal } from '../../../components/admin/ServiceAreaFormModal';

import { useCallback, useEffect, useState } from 'react';
import { ServiceArea, activateServiceArea, deactivateServiceArea, listServiceAreas } from '../../../lib/api/admin-service-areas';
import { apiErrorMessage } from '../../../lib/api/errors';
import { useLang } from '../../../lib/ui/lang';
import { minorToEgpInput } from '../../../lib/money';
import { Badge, Button, Card, Column, ConfirmDialog, DataTable, PageHeader, useToast } from '../../../components/ui';

/**
 * Service Areas — consumes the Phase I-B backend exactly. A service area is a centre point plus a radius (not a polygon), so the form collects exactly
 * those fields and nothing is fabricated. Add and Edit share one form (`ServiceAreaFormModal`); activating is one click, deactivating is confirmed.
 */
export default function ServiceAreasPage() {
  const { t, num } = useLang();
  const toast = useToast();
  const [areas, setAreas] = useState<ServiceArea[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<ServiceArea | null>(null);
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
          <Button size="sm" className="min-h-[36px]" onClick={() => setEditing(a)}>{t('Edit', 'تعديل')}</Button>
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
        actions={<><Button onClick={refresh} loading={loading}>{t('Refresh', 'تحديث')}</Button><Button variant="primary" onClick={() => setCreating(true)}>{t('New service area', 'منطقة خدمة جديدة')}</Button></>}
      />
      <Card pad={false}>
        <DataTable columns={columns} rows={areas ?? undefined} rowKey={(a) => a.id} loading={loading} error={error} onRetry={refresh} emptyTitle={t('No service areas yet.', 'لا توجد مناطق خدمة بعد.')} emptyHint={t('Create the first area to define where you deliver.', 'أنشئ أول منطقة لتحديد أين توصّل.')} />
      </Card>

      {(creating || editing) && (
        <ServiceAreaFormModal
          key={editing?.id ?? 'new'}
          area={editing ?? undefined}
          onClose={() => { setCreating(false); setEditing(null); }}
          onSaved={async () => { setCreating(false); setEditing(null); await refresh(); }}
        />
      )}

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
