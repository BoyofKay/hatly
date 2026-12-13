'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Card, PageHeader } from '../../../components/ui';
import { ExternalKindBadge } from '../../../components/orders/ExternalKindBadge';
import { ExternalOrderForm } from '../../../components/orders/ExternalOrderForm';
import { AdminOrderListItem, searchAdminOrders } from '../../../lib/api/admin-order-search';
import { ORDER_STATUS, label } from '../../../lib/admin/labels';
import { useLang } from '../../../lib/ui/lang';
import { usePermissions } from '../../../lib/ui/permissions';

/**
 * PD-039 (owner 2026-12-13): Operations record an order that did not come through the app.
 *  - External order: a store needs a Hatly driver. The driver collects the delivery fee for Hatly; the goods money is between the store
 *    and the driver.
 *  - Direct order: a customer ordered by phone / WhatsApp. Cash on delivery; Operations enter the price (and accept it for the customer
 *    when the price switch is ON).
 * Both are dispatched like every order (automatic, or assign / reassign on the board).
 */
export default function ExternalOrdersPage() {
  const { t, dateTime } = useLang();
  const { can } = usePermissions();
  const allowed = can('MANAGE_EXTERNAL_ORDERS');
  const [formOpen, setFormOpen] = useState(false);
  const [recent, setRecent] = useState<AdminOrderListItem[]>([]);

  const loadRecent = () => searchAdminOrders({ externalKind: 'ANY', limit: 20, page: 1 }).then((r) => setRecent(r.data)).catch(() => undefined);
  useEffect(() => {
    if (!allowed) return;
    void loadRecent();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allowed]);

  if (!allowed) {
    return (
      <div className="max-w-3xl">
        <PageHeader title={t('External and direct orders', 'الطلبات الخارجية والمباشرة')} />
        <p className="text-sm text-gray-600">{t('You need the "External and direct orders" permission.', 'تحتاج صلاحية «الطلبات الخارجية والمباشرة».')}</p>
      </div>
    );
  }

  return (
    <div className="max-w-4xl space-y-4">
      <PageHeader
        title={t('External and direct orders', 'الطلبات الخارجية والمباشرة')}
        subtitle={t('Orders that did not come through the app. They are dispatched like every order: automatically, or assign / reassign on the Operations board.', 'طلبات لم تأتِ من التطبيق. تُوزَّع مثل أي طلب: تلقائيًا، أو بالإسناد وإعادة الإسناد من لوحة التشغيل.')}
        actions={
          <button type="button" onClick={() => setFormOpen((v) => !v)} aria-expanded={formOpen} aria-controls="external-form-panel" data-testid="external-new-toggle"
            className="min-h-[40px] rounded-lg bg-hatly-orange px-4 text-sm font-semibold text-white shadow-sm hover:bg-hatly-orangeDark">
            {formOpen ? t('Close the form', 'إغلاق النموذج') : t('+ New external / direct order', '+ طلب خارجي / مباشر جديد')}
          </button>
        }
      />

      {formOpen && (
        <div id="external-form-panel">
          <Card title={t('New order', 'طلب جديد')}>
            <ExternalOrderForm onCreated={() => void loadRecent()} />
          </Card>
        </div>
      )}

      <Card title={t('Recent external and direct orders', 'أحدث الطلبات الخارجية والمباشرة')}>
        {recent.length === 0 ? (
          <p className="text-sm text-gray-500">{t('None yet.', 'لا يوجد بعد.')}</p>
        ) : (
          <ul className="divide-y divide-gray-100" data-testid="external-recent">
            {recent.map((o) => (
              <li key={o.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                <Link href={`/order-management?order=${o.id}`} className="font-mono font-bold hover:underline"><bdi>{o.orderNumber}</bdi></Link>
                <ExternalKindBadge kind={o.externalKind} />
                <span className="text-xs text-gray-600">{label(ORDER_STATUS, o.status, t)}</span>
                <span className="text-xs text-gray-500"><bdi>{o.customer?.fullName || '—'}</bdi> <span dir="ltr">{o.customer?.phone || ''}</span></span>
                <span className="ms-auto text-xs text-gray-400">{dateTime(o.createdAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
