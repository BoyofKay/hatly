'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { AdminOrderListItem, searchAdminOrders } from '../../../lib/api/admin-order-search';
import { apiErrorMessage } from '../../../lib/api/errors';
import { ORDER_STATUS, PAYMENT_STATUS, label } from '../../../lib/admin/labels';
import { useLang } from '../../../lib/ui/lang';
import { usePermissions } from '../../../lib/ui/permissions';
import { Card, DataTable, DateRange, FilterBar, LabeledInput, LabeledSelect, PageHeader, Pagination, StatusPill, useDebounced } from '../../../components/ui';
import { Drawer } from '../../../components/ui/Drawer';
import { OrderDetailView } from '../../../components/orders/OrderDetailView';

const OUTCOMES = ['DELIVERED', 'COLLECTED', 'CANCELLED', 'FAILED_DELIVERY'] as const;
export default function OrderOutcomesPage() {
  const { t, dateTime, money } = useLang();
  const { loaded, can } = usePermissions();
  const canView = loaded && can('VIEW_ORDERS');
  const [status, setStatus] = useState('ALL');
  const [q, setQ] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const query = useDebounced(q);
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<{ data: AdminOrderListItem[]; meta: { total: number; page: number; limit: number } }>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [openId, setOpenId] = useState<string | null>(null);
  useEffect(() => { setPage(1); }, [status, query, from, to]);
  useEffect(() => {
    if (!canView) return;
    let cancelled = false;
    setLoading(true); setError(null);
    searchAdminOrders({ page, limit: 25, statuses: status === 'ALL' ? OUTCOMES.join(',') : status, search: query.trim() || undefined, from: from || undefined, to: to || undefined })
      .then(r => { if (!cancelled) setResult(r); })
      .catch(e => { if (!cancelled) setError(apiErrorMessage(e, t('Could not load outcomes.', 'تعذّر تحميل النتائج.'))); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [canView, page, query, status, from, to, refresh, t]);
  return <div className="space-y-4">
    <PageHeader title={t('Order Outcomes', 'نتائج الطلبات')} subtitle={t('Completed, cancelled and failed orders. Financial follow-up is separate from order completion.', 'الطلبات المكتملة والملغاة والتوصيلات الفاشلة. المتابعة المالية منفصلة عن اكتمال الطلب.')} />
    {loaded && !canView ? <p role="alert">{t('You do not have permission to view orders.', 'ليست لديك صلاحية عرض الطلبات.')}</p> : <>
      <div className="flex flex-wrap gap-2">
        {can('MANAGE_ORDER_ISSUES') && <Link className="rounded-lg border border-gray-200 bg-white px-4 py-2 text-sm font-semibold text-hatly-orangeDark" href="/failed-deliveries">{t('Resolve failed deliveries', 'معالجة التوصيلات الفاشلة')}</Link>}
        {can('VERIFY_MANUAL_PAYMENTS') && <Link className="rounded-lg border border-gray-200 bg-white px-4 py-2 text-sm font-semibold text-hatly-orangeDark" href="/refund-requests">{t('Refund requests & proof', 'طلبات وإثباتات الاسترداد')}</Link>}
        {can('VERIFY_MANUAL_PAYMENTS','VIEW_FINANCIALS') && <Link className="rounded-lg border border-gray-200 bg-white px-4 py-2 text-sm font-semibold text-hatly-orangeDark" href="/refunds">{t('Refund records', 'سجل المستردات')}</Link>}
      </div>
      <FilterBar>
        <LabeledInput label={t('Search', 'بحث')} value={q} onChange={e => setQ(e.target.value)} />
        <LabeledSelect label={t('Outcome', 'النتيجة')} value={status} onChange={e => setStatus(e.target.value)}>
          <option value="ALL">{t('All outcomes', 'كل النتائج')}</option>{OUTCOMES.map(v => <option key={v} value={v}>{label(ORDER_STATUS, v, t)}</option>)}
        </LabeledSelect>
        <DateRange from={from} to={to} onChange={(f, tt) => { setFrom(f); setTo(tt); }} />
      </FilterBar>
      <Card pad={false}>
        <DataTable rows={result?.data} rowKey={r => r.id} loading={loading} error={error} onRetry={() => setRefresh(v => v + 1)} emptyTitle={t('No matching outcomes', 'لا توجد نتائج مطابقة')} columns={[
          { key:'order', header:t('Order','الطلب'), cell:r=><button className="font-mono font-semibold text-hatly-orangeDark hover:underline" onClick={()=>setOpenId(r.id)}><bdi>{r.orderNumber}</bdi></button> },
          { key:'status', header:t('Outcome','النتيجة'), cell:r=><StatusPill status={r.status} label={label(ORDER_STATUS,r.status,t)} /> },
          { key:'at', header:t('Created','تاريخ الإنشاء'), cell:r=>dateTime(r.createdAt) },
          { key:'customer', header:t('Customer','العميل'), cell:r=><bdi>{r.customer?.fullName ?? '—'}</bdi> },
          { key:'payment', header:t('Payment status','حالة الدفع'), cell:r=>r.paymentStatus ? <StatusPill status={r.paymentStatus} label={label(PAYMENT_STATUS,r.paymentStatus,t)}/> : '—' },
          { key:'total', header:t('Total','الإجمالي'), align:'end', cell:r=>r.totalMinor == null ? '—' : money(r.totalMinor) },
          { key:'action', header:'', cell:r=>r.status === 'FAILED_DELIVERY' && can('MANAGE_ORDER_ISSUES') ? <Link className="font-medium text-hatly-orangeDark hover:underline" href={`/failed-deliveries/${r.id}`}>{t('View case','عرض الحالة')}</Link> : <button className="font-medium text-hatly-orangeDark hover:underline" onClick={()=>setOpenId(r.id)}>{t('Details','التفاصيل')}</button> },
        ]}/>
        {result && <Pagination page={result.meta.page} total={result.meta.total} limit={result.meta.limit} onPage={setPage}/>}
      </Card>
      <Drawer open={Boolean(openId)} onClose={() => { setOpenId(null); setRefresh(v => v + 1); }} title={t('Order details', 'تفاصيل الطلب')} testId="outcome-order-drawer" widthClass="sm:max-w-[1100px]">
        {openId && <OrderDetailView orderId={openId} embedded key={openId}/>}
      </Drawer>
    </>}
  </div>;
}
