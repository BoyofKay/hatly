'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Badge, Button, Card, DataTable, FilterBar, KpiCard, LabeledInput, LabeledSelect, PageHeader } from '../../../components/ui';
import { reorderVendors, type Vendor } from '../../../lib/api/admin-vendors';
import { useDragSort } from '../../../components/ui/DragSort';
import { apiErrorMessage } from '../../../lib/api/errors';
import { useApi } from '../../../lib/ui/api';
import { useLang } from '../../../lib/ui/lang';
import { usePermissions } from '../../../lib/ui/permissions';
import { CopyAppLinkButton } from '../../../components/marketing/CopyAppLinkButton';
import { DeleteRecordButton } from '../../../components/admin/DeleteRecordButton';
import { VendorFormModal } from '../../../components/admin/VendorFormModal';
import { OpenCloseModal } from '../../../components/admin/OpenCloseModal';
import { RecommendedStoresCard, RecommendToggle } from '../../../components/admin/RecommendedStoresCard';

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
  const [openClose, setOpenClose] = useState(false);
  const canOpenClose = can('OPEN_CLOSE_VENDOR_BRANCHES') || can('MANAGE_BUSINESS_CONFIG');

  // PD-045: the list is in the order customers see the stores. Arranging works on the whole list, so only while no filter is set.
  const [ordered, setOrdered] = useState<Vendor[] | null>(null);
  const [orderError, setOrderError] = useState<string | null>(null);
  useEffect(() => setOrdered(null), [list.data]); // fresh data from the server replaces the local copy (after a save, add or delete)
  const all = ordered ?? list.data ?? [];
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return all.filter((v) => (status === '' || (status === 'ACTIVE') === v.isActive) && (!needle || `${v.name} ${v.nameAr ?? ''}`.toLowerCase().includes(needle)));
  }, [all, q, status]);
  const canArrange = can('MANAGE_VENDORS') && q.trim() === '' && status === '';
  const saveOrder = async (ids: string[]) => {
    setOrderError(null);
    setOrdered(ids.map((id) => all.find((v) => v.id === id)!).filter(Boolean));
    try {
      setOrdered(await reorderVendors(ids));
      list.reload();
    } catch (err) {
      setOrderError(apiErrorMessage(err, t('The new order was not saved.', 'لم يتم حفظ الترتيب الجديد.')));
      setOrdered(null);
      list.reload();
    }
  };
  const sort = useDragSort(all.map((v) => v.id), (ids) => void saveOrder(ids), 'vendors');

  return (
    <div>
      <PageHeader
        title={t('Vendors', 'الموردون')}
        subtitle={t('Every vendor on the platform. Open a vendor to manage its branches, staff, hours and commission.', 'كل الموردين على المنصة. افتح المورد لإدارة فروعه وموظفيه ومواعيده وعمولته.')}
        actions={(canOpenClose || can('MANAGE_VENDORS')) ? (
          <div className="flex flex-wrap gap-2">
            {/* Owner 2026-12-15: close / open all stores and the Hatly services from one popup. */}
            {canOpenClose && <Button onClick={() => setOpenClose(true)} data-testid="vendors-open-close">{t('Open / close stores & services', 'فتح / إغلاق المتاجر والخدمات')}</Button>}
            {can('MANAGE_VENDORS') && <Button variant="primary" onClick={() => setOpen(true)}>{t('New Vendor', 'مورد جديد')}</Button>}
          </div>
        ) : undefined}
      />
      <OpenCloseModal open={openClose} onClose={() => { setOpenClose(false); list.reload(); }} />
      <div className="mb-4 grid grid-cols-3 gap-3 sm:max-w-xl">
        <KpiCard label={t('Vendors', 'الموردون')} value={num(all.length)} />
        <KpiCard label={t('Active', 'مفعّل')} value={num(all.filter((v) => v.isActive).length)} />
        <KpiCard label={t('Inactive', 'غير مفعّل')} value={num(all.filter((v) => !v.isActive).length)} tone={all.some((v) => !v.isActive) ? 'bad' : 'neutral'} />
      </div>
      {can('MANAGE_VENDORS') && list.data && <RecommendedStoresCard vendors={list.data} onSaved={list.reload} />}
      <FilterBar onClear={() => { setQ(''); setStatus(''); }}>
        <div className="w-64"><LabeledInput label={t('Search by name', 'بحث بالاسم')} value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <div className="w-44"><LabeledSelect label={t('Status', 'الحالة')} value={status} onChange={(e) => setStatus(e.target.value)}><option value="">{t('Any', 'الكل')}</option><option value="ACTIVE">{t('Active', 'مفعّل')}</option><option value="INACTIVE">{t('Inactive', 'غير مفعّل')}</option></LabeledSelect></div>
      </FilterBar>
      <p className="mb-2 text-sm text-gray-500">
        {canArrange
          ? t('Customers see the stores in this order (each section shows its own stores in it). Drag the dots or use the arrows; it is saved at once. Stores never moved follow, newest first.', 'يرى العملاء المتاجر بهذا الترتيب (كل قسم يعرض متاجره به). اسحب النقاط أو استخدم الأسهم، ويُحفظ فورًا. المتاجر التي لم تُرتَّب تأتي بعدها، الأحدث أولًا.')
          : can('MANAGE_VENDORS') ? t('Clear the filters to arrange the stores.', 'امسح الفلاتر لترتيب المتاجر.') : null}
      </p>
      {orderError && <p role="alert" className="mb-2 text-sm text-red-700">{orderError}</p>}
      <Card pad={false}>
        <DataTable
          rowProps={canArrange ? (v) => sort.rowProps(v.id) : undefined}
          rows={list.data ? rows : undefined}
          rowKey={(v) => v.id}
          loading={list.loading}
          error={list.error}
          status={list.status}
          onRetry={list.reload}
          emptyTitle={all.length === 0 ? t('No vendors yet. Create one to get started.', 'لا يوجد موردون بعد. أنشئ واحدًا للبدء.') : t('No vendor matches the filters.', 'لا يوجد مورد يطابق الفلاتر.')}
          columns={[
            ...(canArrange
              ? [{ key: 'order', header: t('Order', 'الترتيب'), cell: (v: Vendor) => (
                  <span className="flex items-center gap-1.5">
                    {sort.handle(v.id, t(`Drag to reorder ${v.name}`, `اسحب لترتيب ${v.nameAr || v.name}`))}
                    <span className="tabular-nums text-xs text-gray-500">{v.displayOrder ?? '—'}</span>
                  </span>
                ) }]
              : []),
            { key: 'n', header: t('Vendor', 'المورد'), cell: (v) => <Link href={`/vendors/${v.id}`} className="font-medium text-hatly-orangeDark hover:underline"><bdi>{locale === 'ar' && v.nameAr ? v.nameAr : v.name}</bdi></Link> },
            { key: 'o', header: t('Other name', 'الاسم الآخر'), cell: (v) => <bdi className="text-gray-500">{locale === 'ar' ? v.name : v.nameAr ?? '—'}</bdi> },
            { key: 's', header: t('Status', 'الحالة'), cell: (v) => (v.isActive ? <Badge tone="green">{t('Active', 'مفعّل')}</Badge> : <Badge tone="gray">{t('Inactive', 'غير مفعّل')}</Badge>) },
            ...(can('MANAGE_VENDORS')
              ? [{
                  key: 'a',
                  header: t('Actions', 'إجراءات'),
                  cell: (v: Vendor) => (
                    <div className="flex items-center justify-end gap-1.5">
                      <RecommendToggle vendor={v} vendors={list.data ?? []} onSaved={list.reload} />
                      <CopyAppLinkButton kind="vendor" id={v.id} />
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
