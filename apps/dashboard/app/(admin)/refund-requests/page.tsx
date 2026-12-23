'use client';

import { useEffect, useState } from 'react';
import { RefundRequests } from '../../../components/operations/RefundRequests';
import { PageHeader } from '../../../components/ui';
import { useLang } from '../../../lib/ui/lang';
import { usePermissions } from '../../../lib/ui/permissions';

export default function RefundRequestsPage() {
  const { t } = useLang();
  const { loaded, can } = usePermissions();
  const [order, setOrder] = useState('');
  useEffect(() => { setOrder(new URLSearchParams(window.location.search).get('order') ?? ''); }, []);
  return <div className="max-w-6xl">
    <PageHeader compact title={t('Refund requests', 'طلبات الاسترداد')} subtitle={t('Confirm the money was sent, then record that the proof was sent to the customer.', 'أكد إرسال المبلغ، ثم سجّل إرسال الإثبات إلى العميل.')} />
    {!loaded ? <p>{t('Loading…','جارٍ التحميل…')}</p> : can('VERIFY_MANUAL_PAYMENTS') ? <RefundRequests initialSearch={order} /> : <p role="alert">{t('You do not have permission to view refund requests.', 'ليست لديك صلاحية عرض طلبات الاسترداد.')}</p>}
  </div>;
}
