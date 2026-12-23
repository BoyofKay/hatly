'use client';

import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Async, Badge, Button, Card, ConfirmDialog, DataTable, FilterBar, KpiCard, LabeledInput, LabeledSelect, LabeledTextarea, Modal, PageHeader, Pagination, StatusPill, Tabs, useDebounced, usePaging, useToast } from '../../../components/ui';
import { send, useApi } from '../../../lib/ui/api';
import { apiErrorMessage } from '../../../lib/api/errors';
import { getCurrentUser } from '../../../lib/auth/session';
import { useLang } from '../../../lib/ui/lang';
import { usePermissions } from '../../../lib/ui/permissions';
import { fetchAdminChanges } from '../../../lib/api/changes';
import { useChangeFeed } from '../../../lib/changes/use-change-feed';
import { hatlyLabel } from '../../../lib/staff/hatly-label';

const TABS = ['ACTIVE', 'ISOLATED', 'AWAITING_CUSTOMER', 'AWAITING_OPERATIONS', 'ESCALATED', 'RESOLVED'] as const;

import { REQUIRED, ISOLATION, CasePanel } from '../../../components/operations/ExceptionCasePanel';

/** `useSearchParams` (alert deep links) needs a Suspense boundary in a statically built page. */
export default function ExceptionsPage() {
  return (
    <Suspense fallback={null}>
      <ExceptionsQueue />
    </Suspense>
  );
}

function ExceptionsQueue() {
  const { t, num, money, dateTime, locale } = useLang();
  const { can } = usePermissions();
  const [tab, setTab] = useState<string>('ACTIVE');
  const [q, setQ] = useState('');
  const [assigned, setAssigned] = useState('');
  const search = useDebounced(q);
  const { page, setPage, limit } = usePaging(JSON.stringify([tab, search, assigned]));
  const status = tab === 'ACTIVE' || tab === 'ISOLATED' ? undefined : tab;
  const list = useApi<any[]>('/admin/order-exceptions', { status, isolated: tab === 'ISOLATED' ? 'true' : undefined, q: search || undefined, assignedTo: assigned || undefined, page, limit });
  const summary = useApi<any>('/admin/order-exceptions/summary');
  const [openId, setOpenId] = useState<string | null>(null);
  // Live updates: the list and the counts reload when the change feed (D-72) reports a change in exceptions — not on a timer. If the feed is
  // unavailable the hook falls back to the previous 20 s refresh by itself.
  const feedMode = useChangeFeed((since) => fetchAdminChanges('exceptions', since), async () => { list.reload(); summary.reload(); });
  // A link from an alert opens that case directly.
  const wanted = useSearchParams().get('case');
  useEffect(() => { if (wanted && /^[0-9a-f-]{36}$/i.test(wanted)) setOpenId(wanted); }, [wanted]);
  // From an order (Control Tower → "Exceptions queue"): open that order's case once the list has it.
  const wantedOrder = useSearchParams().get('order');
  useEffect(() => {
    if (!wantedOrder || wanted) return;
    const hit = (list.data ?? []).find((x: any) => (x.orderId ?? x.order?.id) === wantedOrder);
    if (hit) setOpenId(hit.id);
  }, [wantedOrder, wanted, list.data]);
  const ageText = (s: number) => (s < 3600 ? `${Math.max(1, Math.round(s / 60))} ${t('min', 'د')}` : s < 172800 ? `${Math.round(s / 3600)} ${t('h', 'س')}` : `${Math.round(s / 86400)} ${t('d', 'ي')}`);
  const sm = summary.data;

  return (
    <div>
      {feedMode === 'legacy' && <p className="mb-2 text-xs text-gray-500" data-testid="exceptions-refresh-mode">{t('Refreshing every 20 seconds.', 'يتم التحديث كل 20 ثانية.')}</p>}
      <PageHeader
        title={t('Order exceptions', 'استثناءات الطلبات')}
        subtitle={t('Cases that need a person. For an unavailable product the customer either continues without it or cancels the whole order; with no answer, call the customer and record what they decided — silence is never consent.', 'حالات تحتاج إلى شخص. عند عدم توفر منتج، إما يكمل العميل بدونه أو يلغي الطلب كاملًا؛ وعند عدم الرد اتصل بالعميل وسجّل قراره — الصمت لا يُعد موافقة.')}
      />
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-7">
        <KpiCard label={t('Open', 'مفتوحة')} value={num(sm?.open ?? 0)} />
        <KpiCard label={t('Awaiting customer', 'بانتظار العميل')} value={num(sm?.awaitingCustomer ?? 0)} />
        <KpiCard label={t('Awaiting Operations', 'بانتظار العمليات')} value={num(sm?.awaitingOperations ?? 0)} tone={sm?.awaitingOperations ? 'bad' : 'neutral'} />
        <KpiCard label={t('Escalated', 'مُصعَّدة')} value={num(sm?.escalated ?? 0)} tone={sm?.escalated ? 'bad' : 'neutral'} />
        <KpiCard label={t('Unassigned', 'غير معيّنة')} value={num(sm?.unassigned ?? 0)} />
        <KpiCard label={t('Needs a person (isolated)', 'تحتاج إلى شخص (معزولة)')} value={num(sm?.isolated ?? 0)} tone={sm?.isolated ? 'bad' : 'neutral'} />
        <KpiCard label={t('Oldest open', 'الأقدم مفتوحة')} value={sm?.open ? ageText(sm.oldestOpenSeconds) : '—'} />
      </div>
      <Tabs tabs={TABS.map((id) => ({ id, label: { ACTIVE: t('Active', 'النشطة'), ISOLATED: t('Needs review', 'تحتاج مراجعة'), AWAITING_CUSTOMER: t('Awaiting customer', 'بانتظار العميل'), AWAITING_OPERATIONS: t('Awaiting Operations', 'بانتظار العمليات'), ESCALATED: t('Escalated', 'مُصعَّدة'), RESOLVED: t('Closed', 'المغلقة') }[id] }))} value={tab} onChange={setTab} />
      <FilterBar onClear={() => { setQ(''); setAssigned(''); }}>
        <div className="w-60"><LabeledInput label={t('Order number or customer', 'رقم الطلب أو العميل')} value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <div className="w-48"><LabeledSelect label={t('Assigned to', 'المسؤول')} value={assigned} onChange={(e) => setAssigned(e.target.value)}><option value="">{t('Anyone', 'أي شخص')}</option><option value="me">{t('Me', 'أنا')}</option><option value="none">{t('Nobody', 'لا أحد')}</option></LabeledSelect></div>
      </FilterBar>
      <Card pad={false}>
        <DataTable rows={list.data} rowKey={(r: any) => r.id} loading={list.loading} error={list.error} status={list.status} onRetry={list.reload} emptyTitle={t('No cases here', 'لا توجد حالات')} columns={[
          { key: 'age', header: t('Age', 'العمر'), cell: (r: any) => <span className={r.ageSeconds > 3600 && r.status !== 'RESOLVED' ? 'font-medium text-red-700' : ''}>{ageText(r.ageSeconds)}</span> },
          { key: 'o', header: t('Order', 'الطلب'), cell: (r: any) => <button className="font-medium text-hatly-orangeDark hover:underline" onClick={() => setOpenId(r.id)}>{r.order.orderNumber}</button> },
          { key: 'c', header: t('Customer', 'العميل'), cell: (r: any) => <bdi>{r.customer.name}</bdi> },
          { key: 'v', header: t('Vendor', 'المورد'), cell: (r: any) => <bdi>{r.vendor ?? '—'}</bdi> },
          { key: 'i', header: t('Items', 'المنتجات'), align: 'end', cell: (r: any) => num(r.itemCount) },
          { key: 's', header: t('Status', 'الحالة'), cell: (r: any) => <span className="flex flex-wrap items-center gap-1"><StatusPill status={r.status} />{r.priority === 'HIGH' && <Badge tone="red">{t('High', 'عالية')}</Badge>}{r.isolation && <Badge tone="amber" title={ISOLATION[r.isolation.code] ? t(...ISOLATION[r.isolation.code]) : r.isolation.code}>{t('Nothing changed — needs a person', 'لم يتغيّر شيء — تحتاج إلى شخص')}</Badge>}</span> },
          { key: 'who', header: t('Responsible', 'المسؤول'), cell: (r: any) => (r.responsible ? <bdi>{hatlyLabel(r.responsible.name, locale) ?? '—'}</bdi> : <span className="text-red-700">{t('Nobody yet', 'لا أحد بعد')}</span>) },
          { key: 'next', header: t('Next step', 'الخطوة التالية'), cell: (r: any) => (r.requiredAction ? <span className="text-xs text-gray-700">{t(...(REQUIRED[r.requiredAction] ?? REQUIRED.REVIEW))}</span> : '—') },
          { key: 'd', header: t('Customer decision', 'قرار العميل'), cell: (r: any) => (r.customerDecision ? (r.customerDecision === 'CONTINUE_WITHOUT' ? t('Continue without', 'الاستمرار بدونها') : t('Cancel order', 'إلغاء الطلب')) : '—') },
          { key: 'a', header: '', align: 'end', cell: (r: any) => <Button size="sm" onClick={() => setOpenId(r.id)}>{t('Open', 'فتح')}</Button> },
        ]} />
        {list.meta && <Pagination page={page} limit={limit} total={list.meta.total} onPage={setPage} />}
      </Card>
      {openId && <CasePanel id={openId} canCancel={can('MANAGE_ORDER_ISSUES')} canAct={can('MANAGE_ORDER_FULFILMENT')} onClose={() => setOpenId(null)} onChanged={() => { list.reload(); summary.reload(); }} money={money} dateTime={dateTime} />}
    </div>
  );
}
