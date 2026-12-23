'use client';

import { createContext, ReactNode, Suspense, useContext, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { ApiState, useApi } from '../../lib/ui/api';
import { useChangeFeed } from '../../lib/changes/use-change-feed';
import { fetchAdminChanges } from '../../lib/api/changes';
import { useLang } from '../../lib/ui/lang';
import { usePermissions } from '../../lib/ui/permissions';
import { isActiveWorkspaceOrder, matchesWorkspaceQueue, type WorkspaceQueue } from '../../lib/orders/workspace-queues';
import { useShellFacts } from '../shell/ops-shell-context';

export const WORKSPACE_FILTERS: Array<{ id: WorkspaceQueue; en: string; ar: string }> = [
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
  { id: 'EXCEPTIONS', en: 'Orders with issues', ar: 'طلبات بها مشكلات' },
];

export const WORKSPACE_PATHS = ['/operations', '/stores-now', '/control-tower', '/manual-transfer', '/exceptions'] as const;
export function isWorkspacePath(pathname: string) {
  return WORKSPACE_PATHS.some(p => p === pathname);
}

const queueHref = (id: WorkspaceQueue) => id === 'urgent' ? '/operations' : `/operations?queue=${id}`;

type WorkspaceState = { board: ApiState<any>; filter: WorkspaceQueue; items: any[]; contentWidth: number | null };
const WorkspaceContext = createContext<WorkspaceState | null>(null);
export function useWorkspace() {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) throw new Error('Operations board requires the Workspace layout');
  return ctx;
}
/** Specialists use the actual available width, not the overall screen width with two sidebars. */
export function useWorkspaceContentWidth() {
  return useContext(WorkspaceContext)?.contentWidth ?? null;
}

export function WorkspaceLayout({ children }: { children: ReactNode }) {
  return <Suspense fallback={<div className="h-20 animate-pulse rounded-lg bg-gray-100" aria-busy="true" />}><WorkspaceFrame>{children}</WorkspaceFrame></Suspense>;
}

function WorkspaceFrame({ children }: { children: ReactNode }) {
  const { t } = useLang();
  const { can } = usePermissions();
  const pathname = usePathname();
  const router = useRouter();
  const params = useSearchParams();
  const canOrders = can('VIEW_ORDERS');
  const canTransfer = can('VERIFY_MANUAL_PAYMENTS');
  const facts = useShellFacts();
  // One live board request/feed for the whole Workspace, including the board itself. Do not fetch order data for transfer-only roles.
  const board = useApi<any>(canOrders ? '/admin/operations/board' : null, undefined, { refreshInterval: 0 });
  const exceptions = useApi<any>(canOrders ? '/admin/order-exceptions/summary' : null, undefined, { refreshInterval: 30_000 });
  const alerts = useApi<any[]>(canOrders ? '/admin/alerts' : null, undefined, { refreshInterval: 60_000 });
  useChangeFeed((since) => fetchAdminChanges('orders,exceptions', since), () => { board.reload(); exceptions.reload(); }, canOrders, { safetyReloadMs: 60_000 });
  const items: any[] = useMemo(() => (board.data?.items ?? []).filter(isActiveWorkspaceOrder), [board.data]);
  const counts = useMemo(() => Object.fromEntries(WORKSPACE_FILTERS.map(f => [f.id, items.filter(i => matchesWorkspaceQueue(i, f.id)).length])), [items]);
  // A queue is a shareable board filter. Dedicated routes retain their existing URL and query parameters.
  const filter = WORKSPACE_FILTERS.find(f => f.id === params.get('queue'))?.id ?? 'urgent';
  const ex = exceptions.data;
  const openAlerts = (alerts.data ?? []).filter(a => !a.acknowledged).length;
  const assignments = facts?.openDispatchAlerts?.ASSIGNMENT_ERROR;
  const views = [
    { href: '/stores-now', en: 'Store overview', ar: 'نظرة المتاجر', allowed: canOrders, count: facts?.pendingAcceptanceOverdue },
    { href: '/control-tower', en: 'Driver control tower', ar: 'مركز متابعة المندوبين', allowed: canOrders, count: assignments, testId: 'board-other-assign-errors' },
    { href: '/manual-transfer', en: 'Transfer verification', ar: 'التحقق من التحويل', allowed: canTransfer, count: facts?.transfersToVerify },
    { href: '/exceptions', en: 'Exception cases', ar: 'حالات الاستثناء', allowed: canOrders, count: ex ? (ex.awaitingOperations ?? 0) + (ex.escalated ?? 0) : undefined, testId: 'board-other-exceptions' },
  ].filter(v => v.allowed);
  const selected = pathname === '/operations' && canOrders ? filter : views.some(v => v.href === pathname) ? pathname : '';
  const content = useRef<HTMLDivElement>(null);
  const [contentWidth, setContentWidth] = useState<number | null>(null);
  useEffect(() => {
    const node = content.current;
    if (!node) return;
    const measure = () => setContentWidth(Math.round(node.getBoundingClientRect().width));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const linkCls = (on: boolean) => `flex min-h-8 items-center justify-between gap-2 rounded-md px-2 py-1.5 text-start text-xs font-medium ${on ? 'bg-orange-50 text-hatly-orangeDark ring-1 ring-inset ring-orange-200' : 'text-gray-800 hover:bg-gray-100'}`;
  const countBadge = (n: number | undefined, hot = false) => <span className={`shrink-0 tabular-nums rounded px-1.5 py-0.5 font-semibold ${hot && n ? 'bg-red-100 text-red-800' : 'bg-gray-100 text-gray-700'}`}>{n ?? '—'}</span>;
  const hasRail = canOrders || views.length > 0;

  return <WorkspaceContext.Provider value={{ board, items, filter, contentWidth }}>
    <div data-testid="workspace-layout" className={hasRail ? 'grid grid-cols-1 items-start gap-3 lg:grid-cols-[175px_minmax(0,1fr)]' : 'min-w-0'}>
      {hasRail && <aside className="min-w-0 rounded-lg border border-gray-200 bg-white p-2 lg:sticky lg:top-20 lg:max-h-[calc(100vh-6rem)] lg:overflow-y-auto" data-testid="workspace-queue-rail">
        <div className="flex items-center gap-2 lg:hidden">
          <label htmlFor="mobile-work-queue" className="shrink-0 text-xs font-semibold text-gray-600">{t('Workspace','مساحة العمل')}</label>
          <select id="mobile-work-queue" data-testid="mobile-work-queue" className="min-w-0 flex-1 rounded-md border border-gray-300 bg-white px-2 py-2 text-sm" value={selected} onChange={e => {
            const value = e.target.value;
            const queue = WORKSPACE_FILTERS.find(f => f.id === value);
            if (queue && canOrders) router.push(queueHref(queue.id));
            else if (views.some(v => v.href === value) || value === '/alerts' && canOrders && openAlerts > 0) router.push(value);
          }}>
            {!selected && <option value="" disabled>{t('Choose a view','اختر عرضًا')}</option>}
            {canOrders && <optgroup label={t('Work queues','قوائم العمل')}>
              {WORKSPACE_FILTERS.map(f => <option key={f.id} value={f.id}>{t(f.en,f.ar)} ({board.data ? counts[f.id] ?? 0 : '—'})</option>)}
            </optgroup>}
            <optgroup label={t('Dedicated views','عروض متخصصة')}>
              {views.map(v => <option key={v.href} value={v.href}>{t(v.en,v.ar)}{v.count != null ? ` (${v.count})` : ''}</option>)}
              {canOrders && openAlerts > 0 && <option value="/alerts">{t('System alerts','تنبيهات النظام')} ({openAlerts})</option>}
            </optgroup>
          </select>
        </div>
        <nav aria-label={t('Workspace navigation','التنقل في مساحة العمل')} className="hidden lg:block">
          {canOrders && <>
            <h2 className="px-2 pb-1 text-xs font-semibold text-gray-600">{t('Work queues','قوائم العمل')}</h2>
            <div className="grid gap-0.5">
              {WORKSPACE_FILTERS.map(f => {
                const n = board.data ? counts[f.id] ?? 0 : undefined;
                const on = pathname === '/operations' && filter === f.id;
                return <Link key={f.id} href={queueHref(f.id)} data-testid={`board-filter-${f.id}`} aria-current={on ? 'page' : undefined} className={linkCls(on)}><span>{t(f.en,f.ar)}</span>{countBadge(n,f.id==='urgent')}</Link>;
              })}
            </div>
          </>}
          <div className={canOrders ? 'mt-1 border-t border-gray-200 pt-2' : ''} data-testid="board-other-work">
            <h2 className="px-2 pb-1 text-xs font-semibold text-gray-500">{t('Dedicated views','عروض متخصصة')}</h2>
            {views.map(v => <Link key={v.href} href={v.href} aria-current={pathname === v.href ? 'page' : undefined} data-testid={v.testId ?? `workspace-view-${v.href.slice(1)}`} className={linkCls(pathname === v.href)}>
              <span className="min-w-0">{t(v.en,v.ar)}
                {v.href === '/control-tower' && !!assignments && <span className="block text-red-700">{t('Assignment errors','أخطاء الإسناد')}: {assignments}</span>}
                {v.href === '/exceptions' && ex && <span className={`block text-[11px] leading-snug ${v.count ? 'text-red-700' : 'text-gray-500'}`}>{t('Awaiting operations','بانتظار العمليات')}: {ex.awaitingOperations ?? 0}{(ex.escalated ?? 0)>0 && <> · {t('Escalated','مُصعَّدة')}: {ex.escalated}</>}</span>}
              </span>
              {(v.href === '/stores-now' || v.href === '/manual-transfer') && countBadge(v.count, true)}
            </Link>)}
            {canOrders && openAlerts > 0 && <Link href="/alerts" className={linkCls(false)} data-testid="board-other-alerts"><span>{t('System alerts','تنبيهات النظام')}</span>{countBadge(openAlerts,true)}</Link>}
          </div>
        </nav>
      </aside>}
      <div ref={content} className="min-w-0" data-testid="workspace-content">{children}</div>
    </div>
  </WorkspaceContext.Provider>;
}
