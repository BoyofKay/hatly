'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { Badge, Button, Card, DataTable, FilterBar, KpiCard, LabeledInput, LabeledSelect, PageHeader } from '../../../components/ui';
import { type Vendor } from '../../../lib/api/admin-vendors';
import { useApi } from '../../../lib/ui/api';
import { useLang } from '../../../lib/ui/lang';
import { usePermissions } from '../../../lib/ui/permissions';
import { DeleteRecordButton } from '../../../components/admin/DeleteRecordButton';
import { VendorFormModal } from '../../../components/admin/VendorFormModal';

/**
 * Vendor directory — consumes `GET admin/vendors`. Add and Edit share one form (`VendorFormModal`: name and Arabic name; logo upload stays on the store page);
 * `category`/`commissionPercent` are excluded, per the closed decision. A new vendor is NEVER auto-activated here; the backend starts it inactive.
 */
export default function VendorsPage() {
  const { t, num, locale } = useLang();
  const { can } = usePermissions();
  const list = useApi<Vendor[]>('/admin/vendors');
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Vendor | null>(null);

  const all = list.data ?? [];
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return all.filter((v) => (status === '' || (status === 'ACTIVE') === v.isActive) && (!needle || `${v.name} ${v.nameAr ?? ''}`.toLowerCase().includes(needle)));
  }, [all, q, status]);

  return (
    <div>
      <PageHeader
        title={t('Vendors', 'الموردون')}
        subtitle={t('Every vendor on the platform. Open a vendor to manage its branches, staff, hours and commission.', 'كل الموردين على المنصة. افتح المورد لإدارة فروعه وموظفيه ومواعيده وعمولته.')}
        actions={can('MANAGE_VENDORS') ? <Button variant="primary" onClick={() => setOpen(true)}>{t('New Vendor', 'مورد جديد')}</Button> : undefined}
      />
      <div className="mb-4 grid grid-cols-3 gap-3 sm:max-w-xl">
        <KpiCard label={t('Vendors', 'الموردون')} value={num(all.length)} />
        <KpiCard label={t('Active', 'مفعّل')} value={num(all.filter((v) => v.isActive).length)} />
        <KpiCard label={t('Inactive', 'غير مفعّل')} value={num(all.filter((v) => !v.isActive).length)} tone={all.some((v) => !v.isActive) ? 'bad' : 'neutral'} />
      </div>
      <FilterBar onClear={() => { setQ(''); setStatus(''); }}>
        <div className="w-64"><LabeledInput label={t('Search by name', 'بحث بالاسم')} value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <div className="w-44"><LabeledSelect label={t('Status', 'الحالة')} value={status} onChange={(e) => setStatus(e.target.value)}><option value="">{t('Any', 'الكل')}</option><option value="ACTIVE">{t('Active', 'مفعّل')}</option><option value="INACTIVE">{t('Inactive', 'غير مفعّل')}</option></LabeledSelect></div>
      </FilterBar>
      <Card pad={false}>
        <DataTable
          rows={list.data ? rows : undefined}
          rowKey={(v) => v.id}
          loading={list.loading}
          error={list.error}
          status={list.status}
          onRetry={list.reload}
          emptyTitle={all.length === 0 ? t('No vendors yet. Create one to get started.', 'لا يوجد موردون بعد. أنشئ واحدًا للبدء.') : t('No vendor matches the filters.', 'لا يوجد مورد يطابق الفلاتر.')}
          columns={[
            { key: 'n', header: t('Vendor', 'المورد'), cell: (v) => <Link href={`/vendors/${v.id}`} className="font-medium text-hatly-orangeDark hover:underline"><bdi>{locale === 'ar' && v.nameAr ? v.nameAr : v.name}</bdi></Link> },
            { key: 'o', header: t('Other name', 'الاسم الآخر'), cell: (v) => <bdi className="text-gray-500">{locale === 'ar' ? v.name : v.nameAr ?? '—'}</bdi> },
            { key: 's', header: t('Status', 'الحالة'), cell: (v) => (v.isActive ? <Badge tone="green">{t('Active', 'مفعّل')}</Badge> : <Badge tone="gray">{t('Inactive', 'غير مفعّل')}</Badge>) },
            ...(can('MANAGE_VENDORS')
              ? [{
                  key: 'a',
                  header: t('Actions', 'إجراءات'),
                  cell: (v: Vendor) => (
                    <div className="flex justify-end gap-1.5">
                      <Button size="sm" onClick={() => setEditing(v)}>{t('Edit', 'تعديل')}</Button>
                      <DeleteRecordButton
                        path={`/admin/vendors/${v.id}`}
                        name={v.name}
                        what={['Store', 'المتجر']}
                        consequence={['All its branches, menus, offers and store staff are switched off with it. Refused while any branch has orders in progress.', 'يتم إيقاف كل فروعه والمنيو والعروض وموظفي المتجر. يُرفض الحذف إذا كان لأي فرع طلبات جارية.']}
                        strong
                        onDeleted={list.reload}
                      />
                    </div>
                  ),
                }]
              : []),
          ]}
        />
      </Card>
      {(open || editing) && (
        <VendorFormModal
          key={editing?.id ?? 'new'}
          vendor={editing ?? undefined}
          onClose={() => { setOpen(false); setEditing(null); }}
          onSaved={() => { setOpen(false); setEditing(null); list.reload(); }}
        />
      )}
    </div>
  );
}
