'use client';

import { listStaffAlerts } from '../../lib/api/staff-notifications';
import { unreadByOrder } from '../../lib/notifications/group-by-order';
import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useApi } from '../../lib/ui/api';
import { useChangeFeed } from '../../lib/changes/use-change-feed';
import { fetchAdminChanges } from '../../lib/api/changes';
import { useLang } from '../../lib/ui/lang';
import { usePermissions } from '../../lib/ui/permissions';
import { apiErrorMessage } from '../../lib/api/errors';
import { DriverPicker } from './DriverPicker';
import { I18nProvider } from '../../lib/i18n/i18n';
import { updateSegmentOnBehalf } from '../../lib/api/admin-operations';
import { assignDriver } from '../../lib/api/admin-dispatch';
import { DispatchDriver } from '../../lib/api/admin-control-tower';
import { DispatchAction } from './DispatchAction';
import { RejectPart } from './RejectReason';
import { ExternalKindBadge } from '../orders/ExternalKindBadge';
import { Modal, useToast } from '../ui';
import { ExternalOrderForm } from '../orders/ExternalOrderForm';
import { Drawer } from '../ui/Drawer';
import { OrderDetailView } from '../orders/OrderDetailView';
import { CasePanel } from './ExceptionCasePanel';
import { ManualTransferQueue } from './ManualTransferQueue';
import { isActiveWorkspaceOrder, matchesWorkspaceQueue, type WorkspaceQueue } from '../../lib/orders/workspace-queues';
import { PAYMENT_STATUS, PAYMENT_METHOD, ORDER_STATUS, label } from '../../lib/admin/labels';
import { useBoardShown, useShellFacts } from '../shell/ops-shell-context';

/**
 * Operations board (stage 1 of the Admin simplification, 2026-11-13): every live order in ONE list, most urgent first, with the next step
 * as a button on the row — accept for the store (or accept and start preparing, approved shortcut), start preparing, ready, assign to the
 * suggested driver (same ranking as automatic dispatch) or another one. Every button is an existing endpoint with its own permission; the
 * board re-reads the backend after each action and every 10 s. Stage 4: a pending store part can be rejected from the row with a ready-made
 * reason (two taps in place). Refunds and other irreversible steps stay in the order.
 */
type Reason = 'FAILED_DELIVERY' | 'STORE_NOT_ACCEPTED' | 'DRIVER_OFFLINE' | 'NEEDS_DRIVER' | 'VERIFY_TRANSFER' | 'NEW' | 'DRIVER_NOT_ACKNOWLEDGED' | 'PREPARATION_LATE' | 'READY_FOR_CUSTOMER' | 'PREPARING' | 'WITH_DRIVER';

const REASON: Record<Reason, { en: string; ar: string; tone: string; bar: string }> = {
  FAILED_DELIVERY: { en: 'Failed delivery — decide', ar: 'توصيل فاشل — قرار مطلوب', tone: 'bg-red-50 text-red-800', bar: 'bg-red-600' },
  STORE_NOT_ACCEPTED: { en: 'Store has not accepted', ar: 'المتجر لم يقبل', tone: 'bg-red-50 text-red-800', bar: 'bg-red-600' },
  DRIVER_OFFLINE: { en: 'Driver offline', ar: 'المندوب غير متصل', tone: 'bg-red-50 text-red-800', bar: 'bg-red-600' },
  NEEDS_DRIVER: { en: 'Needs a driver', ar: 'يحتاج مندوبًا', tone: 'bg-orange-50 text-orange-800', bar: 'bg-orange-500' },
  VERIFY_TRANSFER: { en: 'Verify the transfer', ar: 'تحقق من التحويل', tone: 'bg-orange-50 text-orange-800', bar: 'bg-orange-500' },
  NEW: { en: 'New order', ar: 'طلب جديد', tone: 'bg-orange-50 text-orange-800', bar: 'bg-orange-500' },
  DRIVER_NOT_ACKNOWLEDGED: { en: 'Driver has not acknowledged', ar: 'المندوب لم يؤكد', tone: 'bg-amber-50 text-amber-800', bar: 'bg-amber-500' },
  PREPARATION_LATE: { en: 'Preparation late', ar: 'التحضير متأخر', tone: 'bg-amber-50 text-amber-800', bar: 'bg-amber-500' },
  READY_FOR_CUSTOMER: { en: 'Ready for the customer', ar: 'جاهز لاستلام العميل', tone: 'bg-blue-50 text-blue-800', bar: 'bg-blue-500' },
  PREPARING: { en: 'In preparation', ar: 'قيد التحضير', tone: 'bg-gray-100 text-gray-700', bar: 'bg-gray-300' },
  WITH_DRIVER: { en: 'With the driver', ar: 'مع المندوب', tone: 'bg-green-50 text-green-800', bar: 'bg-green-500' },
};
const FILTERS: Array<{ id: WorkspaceQueue; en: string; ar: string }> = [
  { id: 'urgent', en: 'Needs action', ar: 'يحتاج إجراء' },
  { id: 'all', en: 'All live', ar: 'كل الطلبات الجارية' },
  { id: 'NEW', en: 'New', ar: 'جديدة' },
  { id: 'PRICE', en: 'Pricing', ar: 'التسعير' },
  { id: 'VERIFY_TRANSFER', en: 'Transfers', ar: 'التحويلات' },
  { id: 'STORES', en: 'Stores', ar: 'المتاجر' },
  { id: 'DISPATCH', en: 'Dispatch attention', ar: 'الإسناد يحتاج متابعة' },
  { id: 'NEEDS_DRIVER', en: 'Ready to assign', ar: 'جاهزة للإسناد' },
  { id: 'PREPARING', en: 'Preparing', ar: 'قيد التحضير' },
  { id: 'WITH_DRIVER', en: 'Delivery / collection', ar: 'التوصيل / الاستلام' },
  { id: 'EXCEPTIONS', en: 'Exceptions', ar: 'الاستثناءات' },
];
const SEG_STATUS: Record<string, [string, string]> = {
  PENDING: ['waiting to accept', 'بانتظار القبول'], CONFIRMED: ['accepted', 'مقبول'], PREPARING: ['preparing', 'قيد التحضير'],
  READY_FOR_PICKUP: ['ready', 'جاهز'], CANCELLED: ['rejected', 'مرفوض'], PICKED_UP: ['picked up', 'تم الاستلام'],
};

function age(iso: string | null, now: number, ar: boolean) {
  if (!iso) return '';
  const m = Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));
  if (m < 60) return ar ? `${m} د` : `${m}m`;
  const h = Math.floor(m / 60);
  return ar ? `${h} س` : `${h}h`;
}

/** The reassign box (DispatchAction) reads its words from the pages' I18nProvider — the board brings its own, so it works on Home too. */
export function OperationsBoard() {
  return (
    <I18nProvider>
      <Board />
    </I18nProvider>
  );
}

/**
 * Stage 5 (2026-11-14): work that is NOT a row on the board, in one strip above it — so the board is the one place to look. Each chip opens the
 * page that resolves it. The orders the board already lists (new, not accepted, needs a driver, late, driver offline…) are not repeated here;
 * the shell banner, which listed them too, steps aside while the board is on screen. Counts are the backend's own (VIEW_ORDERS reads).
 */
function OtherWork() {
  const { t } = useLang();
  const facts = useShellFacts();
  const exceptions = useApi<any>('/admin/order-exceptions/summary', undefined, { refreshInterval: 30_000 });
  const alerts = useApi<any[]>('/admin/alerts', undefined, { refreshInterval: 60_000 });
  const ex = exceptions.data;
  const openAlerts = (alerts.data ?? []).filter((a) => !a.acknowledged).length;
  const chips: Array<{ id: string; n: number; en: string; ar: string; href: string; strong?: boolean }> = [
    { id: 'exceptions', n: ex?.awaitingOperations ?? 0, en: 'order issues waiting for Operations', ar: 'مشكلة طلب بانتظار العمليات', href: '/exceptions', strong: true },
    { id: 'escalated', n: ex?.escalated ?? 0, en: 'escalated to a supervisor', ar: 'مُصعَّدة لمشرف', href: '/exceptions', strong: true },
    { id: 'assign-errors', n: facts?.openDispatchAlerts?.ASSIGNMENT_ERROR ?? 0, en: 'automatic assignment errors', ar: 'خطأ في الإسناد التلقائي', href: '/control-tower', strong: true },
    { id: 'alerts', n: openAlerts, en: 'alerts (stock, integrations…)', ar: 'تنبيه (المخزون، التكاملات…)', href: '/alerts' },
  ].filter((c) => c.n > 0);
  if (chips.length === 0) return null;
  return (
    <div className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-gray-200 bg-white p-2" data-testid="board-other-work">
      <span className="px-1 text-xs font-semibold text-gray-600">{t('Also waiting:', 'أيضًا بانتظارك:')}</span>
      {chips.map((c) => (
        <Link key={c.id} href={c.href} data-testid={`board-other-${c.id}`}
          className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-full border px-3 text-xs font-medium ${c.strong ? 'border-red-200 bg-red-50 text-red-800 hover:bg-red-100' : 'border-gray-200 bg-gray-50 text-gray-800 hover:bg-gray-100'}`}>
          <span className="font-bold">{c.n}</span> {t(c.en, c.ar)}
        </Link>
      ))}
    </div>
  );
}

function Board() {
  useBoardShown();
  const { t, money, locale, dateTime } = useLang();
  const ar = locale === 'ar';
  const home = usePathname() === '/home';
  const { can } = usePermissions();
  const toast = useToast();
  const canStore = can('MANAGE_ORDER_FULFILMENT');
  const canAssign = can('ASSIGN_REASSIGN_ORDERS');
  // Owner 2026-12-13: the same "new External / Direct order" form as the External orders page, in a popup beside the search box.
  const canExternal = can('MANAGE_EXTERNAL_ORDERS');
  const [externalOpen, setExternalOpen] = useState(false);
  // Owner remark 2026-12-08: no full reload every 10 s. The board reloads when an order or store part changes (a tiny "anything new?" check
  // every 8 s), and once a minute regardless, because some flags are time-based (store not accepting, driver not acknowledging, late).
  // If the change check is unavailable it falls back to a full reload every 20 s.
  const board = useApi<any>('/admin/operations/board', undefined, { refreshInterval: 0 });
  useChangeFeed((since) => fetchAdminChanges('orders,exceptions', since), () => board.reload(), true, { safetyReloadMs: 60_000 });
  // Owner request 2026-11-27: each order row also shows its own unread notifications, so one place holds the order's updates and actions.
  const [orderAlerts, setOrderAlerts] = useState<Map<string, number>>(new Map());
  useEffect(() => {
    let stop = false;
    const load = () => listStaffAlerts(100).then((r) => !stop && setOrderAlerts(unreadByOrder(r.items))).catch(() => undefined);
    void load();
    const id = setInterval(load, 30_000);
    return () => { stop = true; clearInterval(id); };
  }, []);
  const drivers = useApi<DispatchDriver[]>(canAssign ? '/admin/control-tower/drivers' : null, undefined, { refreshInterval: 20_000 });
  const [filter, setFilter] = useState<WorkspaceQueue>('urgent');
  const [perspective, setPerspective] = useState<'order' | 'driver'>('order');
  const [detail, setDetail] = useState<{ id: string; tab?: 'items' | 'delivery' | 'payments' | 'issues' } | null>(null);
  const [exceptionId, setExceptionId] = useState<string | null>(null);
  const [transfer, setTransfer] = useState<{ id: string; orderNumber: string } | null>(null);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [other, setOther] = useState<string | null>(null);
  /** Stage 2: orders ticked for one "assign to…" (board order = most urgent first). */
  const [selected, setSelected] = useState<string[]>([]);
  const [bulkOpen, setBulkOpen] = useState(false);
  const busyRef = useRef(false);
  const now = Date.now();

  const items: any[] = (board.data?.items ?? []).filter(isActiveWorkspaceOrder);
  const counts = Object.fromEntries(FILTERS.map(f => [f.id, items.filter(i => matchesWorkspaceQueue(i, f.id)).length]));
  const shown = useMemo(() => {
    const text = q.trim().toLowerCase();
    const found = items.filter(i => matchesWorkspaceQueue(i, filter)
      && (!text || i.orderNumber.toLowerCase().includes(text) || (i.area ?? '').toLowerCase().includes(text)
        || i.segments.some((g: any) => `${g.vendorName ?? ''} ${g.vendorNameAr ?? ''} ${g.placeName ?? ''}`.toLowerCase().includes(text))
        || (i.driver?.name ?? '').toLowerCase().includes(text)));
    return perspective === 'driver' ? [...found].sort((a,b) => (a.driver?.name ?? '').localeCompare(b.driver?.name ?? '') || (a.driver?.id ?? '').localeCompare(b.driver?.id ?? '') || (b.score ?? 0) - (a.score ?? 0)) : found;
  }, [items, filter, q, perspective]);

  // A ticked order that no longer needs a driver (assigned meanwhile, cancelled…) silently drops out of the selection.
  const needing = useMemo(() => new Set(items.filter((i) => i.reason === 'NEEDS_DRIVER').map((i) => i.id)), [items]);
  const picked = items.filter((i) => selected.includes(i.id) && needing.has(i.id));
  const toggle = (id: string) => setSelected((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  const sortedDrivers = useMemo(() => [...(drivers.data ?? [])].sort((a, b) => Number(b.isOnline) - Number(a.isOnline) || (a.activeCount ?? 0) / (a.capacity ?? 1) - (b.activeCount ?? 0) / (b.capacity ?? 1)), [drivers.data]);

  /** One driver for several orders: the existing assign endpoint once per order, in board order; the backend checks each (capacity R18). */
  async function assignMany(orders: any[], driver: { id: string; name: string }) {
    if (busyRef.current || orders.length === 0) return;
    busyRef.current = true;
    setBusy('bulk');
    const done: string[] = [];
    const refused: Array<{ order: string; why: string }> = [];
    try {
      for (let k = 0; k < orders.length; k++) {
        const o = orders[k];
        try {
          await assignDriver(o.id, driver.id, { confirmOverrides: true, canOverrideCapacity: can('OVERRIDE_DISPATCH') });
          done.push(o.orderNumber);
        } catch (e) {
          const reason = (e as any)?.response?.data?.error?.details?.reason;
          const why = reason === 'AT_CAPACITY' ? t('the driver is full', 'المندوب وصل لسعته') : reason === 'OFFLINE' ? t('the driver is offline', 'المندوب غير متصل') : apiErrorMessage(e, t('refused', 'مرفوض'));
          refused.push({ order: o.orderNumber, why });
          // full / offline concerns the driver, not the order: the rest would be refused for the same reason
          if (reason === 'AT_CAPACITY' || reason === 'OFFLINE') {
            for (const rest of orders.slice(k + 1)) refused.push({ order: rest.orderNumber, why });
            break;
          }
        }
      }
      if (done.length) toast.push('success', t(`${done.length} order(s) assigned to ${driver.name}: ${done.join(', ')}.`, `أُسند ${done.length} طلب إلى ${driver.name}: ${done.join('، ')}.`));
      if (refused.length) {
        const groups = new Map<string, string[]>();
        for (const r of refused) groups.set(r.why, [...(groups.get(r.why) ?? []), r.order]);
        toast.push('error', [...groups].map(([why, os]) => t(`Not assigned (${why}): ${os.join(', ')}. They stay selected.`, `لم يُسند (${why}): ${os.join('، ')}. ما زالت محددة.`)).join(' '));
      }
      setSelected((cur) => cur.filter((id) => !orders.some((o) => o.id === id && done.includes(o.orderNumber))));
      if (!refused.length) setBulkOpen(false);
    } finally {
      board.reload();
      drivers.reload();
      busyRef.current = false;
      setBusy(null);
    }
  }

  async function act(key: string, fn: () => Promise<void>, ok: string) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(key);
    try {
      await fn();
      toast.push('success', ok);
    } catch (e) {
      toast.push('error', apiErrorMessage(e, t('The action could not be completed. The board was refreshed.', 'تعذّر تنفيذ الإجراء. تم تحديث اللوحة.')));
    } finally {
      board.reload();
      drivers.reload();
      busyRef.current = false;
      setBusy(null);
    }
  }

  const storeName = (g: any) => (ar ? g.vendorNameAr ?? g.vendorName : g.vendorName) ?? g.placeName ?? t('Store', 'المتجر');

  return (
    <div data-testid="operations-board">
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4" data-testid="workload-summary">
        {(['urgent','VERIFY_TRANSFER','DISPATCH','EXCEPTIONS'] as WorkspaceQueue[]).map(key=>{
          const f=FILTERS.find(x=>x.id===key)!; const n=counts[key]??0;
          return <button key={key} type="button" onClick={()=>setFilter(key)} aria-pressed={filter===key} className={`rounded-xl border bg-white p-3 text-start transition-colors ${filter===key?'border-hatly-orange ring-1 ring-hatly-orange/30':'border-gray-200 hover:border-gray-400'}`}>
            <span className="block text-xs font-medium text-gray-600">{t(f.en,f.ar)}</span><span className={`mt-1 block text-2xl font-semibold tabular-nums ${n>0&&(key==='urgent'||key==='EXCEPTIONS')?'text-red-700':'text-gray-900'}`}>{board.data?n:'—'}</span>
          </button>
        })}
      </div>
      <OtherWork />
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[190px_minmax(0,1fr)]">
      <aside className="rounded-xl border border-gray-200 bg-white p-2 lg:sticky lg:top-3" data-testid="workspace-queue-rail">
        <h2 className="px-2 py-2 text-xs font-semibold text-gray-600">{t('Work queues','قوائم العمل')}</h2>
        <div className="grid grid-cols-2 gap-1 lg:grid-cols-1">
        {FILTERS.map(f=>{
          const n=counts[f.id]??0;const on=filter===f.id;
          return <button key={f.id} type="button" data-testid={`board-filter-${f.id}`} aria-pressed={on} onClick={()=>setFilter(f.id)} className={`flex min-h-10 items-center justify-between gap-2 rounded-lg px-2 py-2 text-start text-xs font-medium ${on?'bg-orange-50 text-hatly-orangeDark ring-1 ring-inset ring-orange-200':'text-gray-800 hover:bg-gray-100'}`}><span>{t(f.en,f.ar)}</span><span className={`tabular-nums rounded px-1.5 py-0.5 font-semibold ${f.id==='urgent'&&n>0?'bg-red-100 text-red-800':'bg-gray-100 text-gray-700'}`}>{board.data?n:'—'}</span></button>
        })}
        </div>
        <div className="mt-3 border-t border-gray-200 pt-2 space-y-1"><p className="px-2 py-1 text-xs text-gray-600 font-semibold">{t('Operational views','عروض العمليات')}</p>
          <Link href="/stores-now" className="block rounded-md px-2 py-2 text-xs font-medium text-gray-700 hover:bg-gray-100">{t('Store overview','نظرة المتاجر')}</Link>
          <Link href="/control-tower" className="block rounded-md px-2 py-2 text-xs font-medium text-gray-700 hover:bg-gray-100">{t('Driver control tower','مركز متابعة المندوبين')}</Link>
          {can('VERIFY_MANUAL_PAYMENTS')&&<Link href="/manual-transfer" className="block rounded-md px-2 py-2 text-xs font-medium text-gray-700 hover:bg-gray-100">{t('Full transfer queue','كل التحويلات')}</Link>}
          <Link href="/exceptions" className="block rounded-md px-2 py-2 text-xs font-medium text-gray-700 hover:bg-gray-100">{t('Full exception queue','كل الاستثناءات')}</Link>
          {home&&<><Link href="/order-outcomes" className="block px-2 py-2 text-xs font-medium text-gray-700">{t('Order Outcomes','نتائج الطلبات')}</Link><Link href="/order-management" className="block px-2 py-2 text-xs font-medium text-gray-700">{t('All Orders','كل الطلبات')}</Link></>}
        </div>
      </aside>
      <section className="min-w-0" aria-label={t('Active work','العمل النشط')}>
      <div className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-gray-200 bg-white p-3">
        <div className="min-w-0 flex-1"><h2 className="font-semibold text-gray-900">{t(FILTERS.find(f=>f.id===filter)!.en,FILTERS.find(f=>f.id===filter)!.ar)}</h2><p className="text-xs text-gray-600">{board.data ? t(`${shown.length} matching orders`,`${shown.length} طلب مطابق`) : t('Loading orders…','جاري تحميل الطلبات…')}</p></div>
        <div className="flex rounded-lg border p-0.5 text-xs">{(['order','driver'] as const).map(p=><button key={p} type="button" aria-pressed={perspective===p} onClick={()=>setPerspective(p)} className={`rounded-md px-3 py-2 ${perspective===p?'bg-gray-900 text-white':'text-gray-700 hover:bg-gray-100'}`}>{p==='order'?t('By order','حسب الطلب'):t('By driver','حسب المندوب')}</button>)}</div>
        <input value={q} onChange={e=>setQ(e.target.value)} data-testid="board-search" aria-label={t('Search active orders','بحث الطلبات النشطة')} placeholder={t('Order, store or driver','رقم الطلب أو المتجر أو المندوب')} className="min-h-10 min-w-0 flex-1 rounded-lg border border-gray-300 px-3 text-sm sm:flex-none sm:w-56"/>
        {canExternal && <button type="button" onClick={()=>setExternalOpen(true)} data-testid="board-new-external" className="min-h-10 rounded-lg bg-hatly-orange px-3 text-sm font-semibold text-white hover:bg-hatly-orangeDark">{t('+ New external / direct order','+ طلب خارجي / مباشر جديد')}</button>}
      </div>
      {canExternal && (
        <Modal open={externalOpen} wide title={t('New external / direct order', 'طلب خارجي / مباشر جديد')} onClose={() => setExternalOpen(false)}>
          <ExternalOrderForm onCreated={() => board.reload()} />
        </Modal>
      )}

      {canAssign && filter === 'NEEDS_DRIVER' && shown.length > 1 && (
        <div className="mb-2 flex justify-end">
          <button type="button" data-testid="board-select-all" onClick={() => setSelected(shown.map((i) => i.id))}
            className="min-h-[36px] rounded-lg px-3 text-sm font-medium text-hatly-orangeDark hover:bg-orange-50">{t(`Select all ${shown.length}`, `تحديد الكل (${shown.length})`)}</button>
        </div>
      )}
      {board.data?.storesPaused && <p role="status" className="mb-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm font-medium text-red-800" data-testid="board-stores-paused">{t('All stores are paused: customers cannot order from any store. Orders already placed carry on.', 'كل المتاجر متوقفة مؤقتًا: لا يمكن للعملاء الطلب من أي متجر. والطلبات القائمة تستمر.')} <Link href="/vendors" className="underline">{t('Stores', 'المتاجر')}</Link></p>}
      {board.data?.truncated && <p className="mb-2 rounded-lg bg-gray-100 px-3 py-2 text-xs text-gray-700" data-testid="board-truncated">{t(`Showing the newest ${items.length} of ${board.data.totalLive} live orders. Older ones are in Orders.`, `يُعرض أحدث ${items.length} من ${board.data.totalLive} طلبًا جاريًا. الأقدم في صفحة الطلبات.`)} <Link href="/order-management" className="font-medium text-hatly-orangeDark underline">{t('Orders', 'الطلبات')}</Link></p>}
      {board.error && <p role="alert" className="mb-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">{t('Could not refresh the board. Retrying…', 'تعذّر تحديث اللوحة. جارٍ إعادة المحاولة…')}</p>}
      {!board.data && board.loading && <p className="py-10 text-center text-sm text-gray-500">{t('Loading…', 'جارٍ التحميل…')}</p>}
      {board.data && shown.length === 0 && (
        <p className="rounded-xl bg-green-50 px-4 py-8 text-center text-sm font-medium text-green-800" data-testid="board-empty">
          ✓ {filter === 'urgent' ? t('Nothing needs action right now.', 'لا شيء يحتاج إجراء الآن.') : t('No orders here.', 'لا توجد طلبات هنا.')}
        </p>
      )}

      <ul className="space-y-2">
        {shown.map((o, index) => {
          const r = REASON[o.reason as Reason] ?? {en:o.reason,ar:o.reason,tone:"bg-gray-100 text-gray-700",bar:"bg-gray-300"};
          const live = o.segments.filter((g: any) => g.status !== 'CANCELLED');
          const suggested = o.suggestedDrivers?.[0];
          return (
            <li key={o.id} className="rounded-xl border border-gray-200 bg-white" data-testid={`board-row-${o.orderNumber}`} data-reason={o.reason}>
              {perspective === 'driver' && (index === 0 || shown[index - 1].driver?.id !== o.driver?.id) && <div className="border-b bg-gray-50 px-5 py-2 text-xs font-bold text-gray-700">{o.driver?.name ?? t('Unassigned / no driver', 'غير مسند / بدون مندوب')}</div>}
              <div className="border-b border-gray-100 px-4 py-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    {canAssign && o.reason === 'NEEDS_DRIVER' && (
                      <input type="checkbox" checked={selected.includes(o.id)} onChange={() => toggle(o.id)} data-testid="board-select"
                        aria-label={t(`Select ${o.orderNumber} to assign`, `تحديد ${o.orderNumber} للإسناد`)} className="h-5 w-5 accent-hatly-orange" />
                    )}
                    <button type="button" onClick={() => setDetail({ id: o.id })} className="text-base font-bold text-gray-900 hover:text-hatly-orangeDark hover:underline"><bdi>{o.orderNumber}</bdi></button>
                    <ExternalKindBadge kind={(o as any).externalKind} />
                    <span className="text-xs text-gray-600">{label(ORDER_STATUS,o.status,t)}</span>
                    <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${r.tone}`} data-testid="board-reason">{t(r.en, r.ar)}</span>
                    {o.priceHold && <span className="rounded-full bg-amber-50 px-2 py-1 text-xs font-semibold text-amber-900">{t('Price work', 'التسعير')}</span>}
                    {o.unverifiedTransfer && <span className="rounded-full bg-amber-50 px-2 py-1 text-xs font-semibold text-amber-900">{t('Unverified transfer', 'تحويل غير مؤكد')}</span>}
                    {o.storeAcceptanceLate && o.reason !== 'STORE_NOT_ACCEPTED' && <span className="rounded-full bg-red-50 px-2 py-1 text-xs font-semibold text-red-800">{t('Store acceptance late', 'تأخر قبول المتجر')}</span>}
                    {o.preparationLate && o.reason !== 'PREPARATION_LATE' && <span className="rounded-full bg-amber-50 px-2 py-1 text-xs font-semibold text-amber-900">{t('Preparation late', 'التحضير متأخر')}</span>}
                    {o.exceptions?.length > 0 && <span className="rounded-full bg-red-50 px-2 py-1 text-xs font-semibold text-red-800">{t('Open exceptions','استثناءات مفتوحة')} ({o.exceptions.length})</span>}
                    {o.openDispatchAlerts?.length > 0 && <button type="button" onClick={() => setDetail({ id: o.id, tab: 'delivery' })} className="rounded-full bg-amber-50 px-2 py-1 text-xs font-semibold text-amber-900">{t('Dispatch alerts', 'تنبيهات الإسناد')} ({o.openDispatchAlerts.length})</button>}
                    {o.addressReview && (
                      <button type="button" onClick={() => setDetail({ id: o.id, tab: 'delivery' })} className="rounded-full bg-red-50 px-2 py-0.5 text-xs font-semibold text-red-800 ring-1 ring-inset ring-red-200" data-testid="board-address-review"
                        title={t('The address may not match the neighborhood it was priced on', 'قد لا يطابق العنوان المنطقة المحسوب عليها')}>{t('Check the address', 'راجع العنوان')}</button>
                    )}
                    <span className="text-xs text-gray-500">{age(o.createdAt, now, ar)}</span>
                    {(orderAlerts.get(o.id) ?? 0) > 0 && (
                      <Link href={`/order-management?order=${o.id}`} className="rounded-full bg-red-50 px-2 py-0.5 text-xs font-semibold text-red-800 ring-1 ring-inset ring-red-200" data-testid="board-order-alerts"
                        title={t('Unread notifications for this order', 'إشعارات غير مقروءة لهذا الطلب')}>🔔 {orderAlerts.get(o.id)}</Link>
                    )}
                  </div>
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(235px,1.3fr)]">
                <div className="min-w-0 px-4 py-3 md:border-e border-gray-100">
                  <p className="text-xs font-semibold text-gray-600">{t('Stores / preparation','المتاجر / التحضير')}</p>
                  <ul className="mt-2 space-y-2">{o.segments.map((g:any)=><li key={g.id} className="flex items-start justify-between gap-2 text-sm"><span className="min-w-0 font-medium"><bdi>{storeName(g)}</bdi></span><span className={`shrink-0 text-xs font-medium ${g.status==='CANCELLED'?'text-red-700':g.status==='PENDING'?'text-amber-800':g.status==='READY_FOR_PICKUP'?'text-emerald-800':'text-gray-600'}`}>{t(...(SEG_STATUS[g.status]??[g.status,g.status]))}</span></li>)}</ul>
                  <button type="button" onClick={()=>setDetail({id:o.id,tab:'items'})} className="mt-2 text-xs font-medium text-hatly-orangeDark hover:underline">{t('View items & requests','عرض الأصناف والطلبات')}</button>
                </div>
                <div className="min-w-0 border-t md:border-t-0 xl:border-e border-gray-100 px-4 py-3">
                  <p className="text-xs font-semibold text-gray-600">{t('Payment & delivery','الدفع والتوصيل')}</p>
                  <p className="mt-2 text-sm font-semibold tabular-nums">{o.totalMinor!=null?money(o.totalMinor):t('Price pending','السعر معلق')}</p><p className="text-xs text-gray-700">{label(PAYMENT_METHOD,o.paymentMethod,t)}{o.paymentStatus&&<> · {label(PAYMENT_STATUS,o.paymentStatus,t)}</>}</p>
                  {o.amountDueMinor!=null&&<p className="mt-1 text-xs text-gray-600">{t('Amount due','المبلغ المستحق')}: {money(o.amountDueMinor)}</p>}
                  <p className="mt-2 text-xs text-gray-600">{o.fulfillmentType==='PICKUP'?t('Customer pickup','استلام العميل'):<bdi>{o.area??t('Delivery','توصيل')}</bdi>}</p>
                  {o.fulfillmentType!=='PICKUP'&&<p className={`mt-1 text-sm font-medium ${!o.driver||!o.driver.online?'text-amber-900':'text-gray-800'}`}>{o.driver?<><bdi>{o.driver.name}</bdi>{!o.driver.online&&<> · {t('offline','غير متصل')}</>}</>:t('No driver assigned','لم يتم إسناد مندوب')}</p>}
                </div>
                <div className="min-w-0 bg-gray-50/80 border-t xl:border-t-0 md:col-span-2 xl:col-span-1 px-4 py-3 flex flex-col gap-2">
                  <p className="text-xs font-semibold text-gray-600">{t('Next actions','الإجراءات التالية')}</p>
                  {o.exceptions?.map((e:any)=><button key={e.id} type="button" onClick={()=>setExceptionId(e.id)} className="min-h-10 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-start text-sm font-semibold text-red-800">{t('Resolve exception','معالجة الاستثناء')} · {e.priority==='HIGH'?t('High','عالي'):t('Normal','عادي')}</button>)}
                  {o.addressReview&&<button type="button" onClick={()=>setDetail({id:o.id,tab:'delivery'})} className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm font-medium text-amber-900">{t('Review corrected address / location','مراجعة العنوان / الموقع')}</button>}
                  {(o.priceHold === 'PRICE_NEEDED' || o.priceHold === 'PRICING') && (
                    // PD-038: an order waiting for its price is not held — the store actions stay below; only READY / pickup wait.
                    <button type="button" onClick={() => setDetail({ id: o.id, tab: 'items' })} data-testid="board-price-needed"
                      className="inline-flex min-h-[40px] items-center justify-center rounded-lg bg-hatly-orange px-3 text-sm font-semibold text-white hover:bg-hatly-orangeDark">
                      {t('Enter the price', 'أدخل السعر')}
                    </button>
                  )}
                  {o.priceHold === 'AWAITING_CUSTOMER' && (
                    // PD-038: priced, the customer must accept (switch ON). Operations may accept or decline for the customer on the order page.
                    <button type="button" onClick={() => setDetail({ id: o.id, tab: 'items' })} data-testid="board-price-hold"
                      className="inline-flex min-h-[40px] items-center justify-center rounded-lg border border-amber-300 bg-amber-50 px-3 text-sm font-semibold text-amber-900">
                      {t('Waiting for the customer to accept the price', 'بانتظار موافقة العميل على السعر')}
                    </button>
                  )}
                  {o.unverifiedTransfer && ['PENDING', 'CONFIRMED', 'PREPARING'].includes(o.status) ? (
                    <button type="button" onClick={() => can('VERIFY_MANUAL_PAYMENTS') ? setTransfer({ id: o.id, orderNumber: o.orderNumber }) : setDetail({ id: o.id, tab: 'payments' })} className="inline-flex min-h-[40px] items-center justify-center rounded-lg bg-hatly-orange px-3 text-sm font-semibold text-white hover:bg-hatly-orangeDark" data-testid="board-verify-transfer">{can('VERIFY_MANUAL_PAYMENTS') ? t('Verify the transfer', 'تحقق من التحويل') : t('View payment status', 'عرض حالة الدفع')}</button>
                  ) : (
                    live.filter((g: any) => g.groupType !== 'AD_HOC_SERVICE' && ['PENDING', 'CONFIRMED', 'PREPARING'].includes(g.status)).map((g: any) => (
                      <div key={g.id} className="flex flex-wrap items-center gap-2" data-testid={`board-seg-${g.id}`}>
                        <span className="min-w-0 flex-1 truncate text-sm"><bdi className="font-medium">{storeName(g)}</bdi> <span className="text-xs text-gray-500">· {t(...(SEG_STATUS[g.status] ?? [g.status, g.status]))}</span></span>
                        {canStore && g.status === 'PENDING' && (
                          <>
                            <button type="button" disabled={busy !== null} data-testid="board-accept-prepare"
                              onClick={() => act(`ap-${g.id}`, async () => { await updateSegmentOnBehalf(g.id, { status: 'CONFIRMED' }); await updateSegmentOnBehalf(g.id, { status: 'PREPARING' }); }, t(`${o.orderNumber}: accepted and preparing for ${storeName(g)}.`, `${o.orderNumber}: قُبل وبدأ التحضير نيابة عن ${storeName(g)}.`))}
                              className="min-h-[40px] rounded-lg bg-hatly-orange px-3 text-sm font-semibold text-white hover:bg-hatly-orangeDark disabled:opacity-50">
                              {busy === `ap-${g.id}` ? '…' : t('Accept & start preparing', 'قبول وبدء التحضير')}
                            </button>
                            <button type="button" disabled={busy !== null} data-testid="board-accept"
                              onClick={() => act(`a-${g.id}`, () => updateSegmentOnBehalf(g.id, { status: 'CONFIRMED' }), t(`${o.orderNumber}: accepted for ${storeName(g)}.`, `${o.orderNumber}: قُبل نيابة عن ${storeName(g)}.`))}
                              className="min-h-[40px] rounded-lg border border-gray-300 bg-white px-3 text-sm font-medium text-gray-800 hover:bg-gray-50 disabled:opacity-50">
                              {t('Accept only', 'قبول فقط')}
                            </button>
                            <RejectPart segmentId={g.id} orderNumber={o.orderNumber} storeName={storeName(g)} disabled={busy !== null} run={act} />
                          </>
                        )}
                        {canStore && g.status === 'CONFIRMED' && (
                          <button type="button" disabled={busy !== null} data-testid="board-prepare"
                            onClick={() => act(`p-${g.id}`, () => updateSegmentOnBehalf(g.id, { status: 'PREPARING' }), t(`${o.orderNumber}: preparing.`, `${o.orderNumber}: بدأ التحضير.`))}
                            className="min-h-[40px] rounded-lg bg-hatly-orange px-3 text-sm font-semibold text-white hover:bg-hatly-orangeDark disabled:opacity-50">{t('Start preparing', 'بدء التحضير')}</button>
                        )}
                        {canStore && g.status === 'PREPARING' && (
                          <button type="button" disabled={busy !== null} data-testid="board-ready"
                            onClick={() => act(`r-${g.id}`, () => updateSegmentOnBehalf(g.id, { status: 'READY_FOR_PICKUP' }), t(`${o.orderNumber}: ready.`, `${o.orderNumber}: جاهز.`))}
                            className="min-h-[40px] rounded-lg bg-hatly-orange px-3 text-sm font-semibold text-white hover:bg-hatly-orangeDark disabled:opacity-50">{t('Ready', 'جاهز')}</button>
                        )}
                      </div>
                    ))
                  )}

                  {o.reason === 'NEEDS_DRIVER' && canAssign && (
                    <div className="flex flex-wrap items-center gap-2">
                      {suggested ? (
                        <button type="button" disabled={busy !== null} data-testid="board-assign-suggested"
                          onClick={() => act(`as-${o.id}`, () => assignDriver(o.id, suggested.id, { confirmOverrides: true, canOverrideCapacity: can('OVERRIDE_DISPATCH') }), t(`${o.orderNumber} assigned to ${suggested.name}.`, `أُسند ${o.orderNumber} إلى ${suggested.name}.`))}
                          className="min-h-[40px] flex-1 rounded-lg bg-hatly-orange px-3 text-sm font-semibold text-white hover:bg-hatly-orangeDark disabled:opacity-50">
                          {busy === `as-${o.id}` ? '…' : <>{t('Assign to', 'إسناد إلى')} <bdi>{suggested.name}</bdi> <span className="font-normal opacity-90">({suggested.active}/{suggested.capacity})</span></>}
                        </button>
                      ) : (
                        <span className="flex-1 text-xs text-amber-800">{t('No eligible driver suggested right now — choose one.', 'لا يوجد مندوب مقترح الآن — اختر مندوبًا.')}</span>
                      )}
                      <button type="button" onClick={() => setOther(other === o.id ? null : o.id)} className="min-h-[40px] rounded-lg border border-gray-300 bg-white px-3 text-sm font-medium text-gray-800 hover:bg-gray-50" data-testid="board-assign-other">{t('Another driver…', 'مندوب آخر…')}</button>
                    </div>
                  )}
                  {o.reason === 'NEEDS_DRIVER' && other === o.id && canAssign && (
                    <DriverPicker orderId={o.id} count={1} drivers={drivers.data ?? []} busy={busy !== null} onClose={() => setOther(null)}
                      onPick={(d) => act(`as-${o.id}`, async () => { await assignDriver(o.id, d.id, { confirmOverrides: true, canOverrideCapacity: can('OVERRIDE_DISPATCH') }); setOther(null); }, t(`${o.orderNumber} assigned to ${d.name}.`, `أُسند ${o.orderNumber} إلى ${d.name}.`))} />
                  )}
                  {(o.reason === 'DRIVER_OFFLINE' || o.reason === 'DRIVER_NOT_ACKNOWLEDGED') && o.status === 'ASSIGNED_TO_DRIVER' && canAssign && (
                    <DispatchAction orderId={o.id} orderNumber={o.orderNumber} status={o.status} currentDriver={o.driver ? { id: o.driver.id, fullName: o.driver.name } : null}
                      drivers={sortedDrivers}
                      onChanged={(res) => { setOther(null); toast.push(res.ok ? 'success' : 'error', res.message); board.reload(); drivers.reload(); }} />
                  )}
                  {o.driver?.phone && ['DRIVER_OFFLINE', 'DRIVER_NOT_ACKNOWLEDGED'].includes(o.reason) && (
                    <a href={`tel:${o.driver.phone}`} className="inline-flex min-h-[40px] items-center justify-center rounded-lg border border-gray-300 px-3 text-sm font-medium text-gray-800" data-testid="board-call-driver">{t('Call the driver', 'اتصل بالمندوب')} <bdi className="ms-1">{o.driver.phone}</bdi></a>
                  )}
                  {['ASSIGNED_TO_DRIVER', 'PICKED_UP', 'ON_THE_WAY', 'READY_FOR_PICKUP'].includes(o.status) && <button type="button" onClick={() => setDetail({ id: o.id, tab: 'delivery' })} className="rounded-lg border border-gray-200 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50">{t('Delivery / collection details', 'تفاصيل التوصيل / الاستلام')}</button>}
                  <button type="button" onClick={()=>setDetail({id:o.id})} className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-800 hover:bg-gray-100">{t('Open order workspace','فتح مساحة الطلب')}</button>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      </section>
      </div>

      {exceptionId && <CasePanel id={exceptionId} canCancel={can('MANAGE_ORDER_ISSUES')} canAct={canStore} onClose={() => { setExceptionId(null); board.reload(); }} onChanged={() => board.reload()} money={money} dateTime={dateTime} />}
      <Drawer open={Boolean(detail)} onClose={() => { setDetail(null); board.reload(); drivers.reload(); }} title={t('Order details', 'تفاصيل الطلب')} testId="workspace-order-drawer" widthClass="sm:max-w-[1100px]">
        {detail && <OrderDetailView key={detail.id} orderId={detail.id} embedded initialSection={detail.tab} />}
      </Drawer>
      <Drawer open={Boolean(transfer)} onClose={() => { setTransfer(null); board.reload(); }} title={t('Verify transfer', 'التحقق من التحويل')} testId="workspace-transfer-drawer">
        {transfer && <ManualTransferQueue key={transfer.id} orderNumber={transfer.orderNumber} embedded onChanged={() => board.reload()} />}
      </Drawer>
      {canAssign && picked.length > 0 && (
        <div className="sticky bottom-3 z-20 mt-3 rounded-2xl border border-gray-300 bg-white p-3 shadow-lg" data-testid="board-bulk-bar">
          <div className="flex flex-wrap items-center gap-2">
            <span className="flex-1 text-sm font-semibold text-gray-900" data-testid="board-bulk-count">{t(`${picked.length} order(s) selected`, `${picked.length} طلب محدد`)}
              <span className="ms-2 font-normal text-gray-500"><bdi>{picked.map((i) => i.orderNumber).join(ar ? '، ' : ', ')}</bdi></span></span>
            <button type="button" disabled={busy !== null} onClick={() => setBulkOpen((v) => !v)} data-testid="board-bulk-assign"
              className="min-h-[40px] rounded-lg bg-hatly-orange px-4 text-sm font-semibold text-white hover:bg-hatly-orangeDark disabled:opacity-50">
              {busy === 'bulk' ? '…' : t('Assign to…', 'إسناد إلى…')}</button>
            <button type="button" onClick={() => { setSelected([]); setBulkOpen(false); }} data-testid="board-bulk-clear"
              className="min-h-[40px] rounded-lg border border-gray-300 px-3 text-sm text-gray-700 hover:bg-gray-50">{t('Clear', 'إلغاء التحديد')}</button>
          </div>
          {bulkOpen && (
            <div className="mt-2">
              <DriverPicker orderId={picked[0].id} count={picked.length} drivers={drivers.data ?? []} busy={busy !== null} onClose={() => setBulkOpen(false)}
                onPick={(d) => assignMany(picked, d)} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
