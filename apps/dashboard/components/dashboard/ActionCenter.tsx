'use client';

import Link from 'next/link';
import { useApi } from '../../lib/ui/api';
import { useLang } from '../../lib/ui/lang';
import { usePermissions } from '../../lib/ui/permissions';

/** Home shows only non-order approvals not covered by the Operations Workspace or Outcomes. */
export function ActionCenter() {
  const { t, num } = useLang();
  const { can } = usePermissions();
  const products = useApi<any[]>(can('MANAGE_CATALOG', 'CATALOG_VIEW') ? '/admin/product-change-requests' : null, { status: 'PENDING' }, { refreshInterval: 60_000 });
  const stores = useApi<any[]>(can('MANAGE_VENDORS') ? '/admin/branch-change-requests' : null, { status: 'PENDING' }, { refreshInterval: 60_000 });
  const open = [
    {id:'product-requests', count: products.data?.length ?? 0, en:'Product requests', ar:'طلبات المنتجات', href:'/product-requests'},
    {id:'store-requests', count: stores.data?.length ?? 0, en:'Store requests', ar:'طلبات المتاجر', href:'/branch-requests'},
  ].filter(x=>x.count>0);
  if (!open.length) return null;
  return <section aria-label={t('Pending approvals','الموافقات المعلّقة')} data-testid="action-center" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2">
    <h2 className="text-xs font-semibold text-gray-800">{t('Pending approvals','الموافقات المعلّقة')}</h2>
    {open.map(x=><Link key={x.id} href={x.href} data-testid={`action-${x.id}`} className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-900 hover:underline"><span className="rounded bg-amber-100 px-1.5 font-semibold tabular-nums">{num(x.count)}</span>{t(x.en,x.ar)}</Link>)}
  </section>;
}
