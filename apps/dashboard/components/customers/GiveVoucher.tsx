'use client';

import { useState } from 'react';
import { Button, LabeledSelect, Modal, useToast } from '../ui';
import { send, useApi } from '../../lib/ui/api';
import { apiErrorMessage } from '../../lib/api/errors';
import { useLang } from '../../lib/ui/lang';

/** Owner decisions 2026-12-04: give one customer a personal voucher (an apology, a win-back). It appears in their "My vouchers". */
export function GiveVoucher({ customerId, customerName }: { customerId: string; customerName: string }) {
  const { t, dateTime } = useLang();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const promos = useApi<Array<{ id: string; name: string; nameAr: string | null; kind: string; state: string; endsAt: string }>>(open ? '/admin/promotions' : null);
  const vouchers = (promos.data ?? []).filter((p) => p.kind === 'VOUCHER' && (p.state === 'RUNNING' || p.state === 'SCHEDULED'));
  const [promotionId, setPromotionId] = useState('');
  const [busy, setBusy] = useState(false);

  const give = async () => {
    setBusy(true);
    try {
      await send('post', `/admin/promotions/${promotionId}/batches`, { quantity: 1, customerId, label: `Personal — ${customerName}` });
      toast.push('success', t('Voucher given. It shows in the customer’s “My vouchers”.', 'تم منح القسيمة. تظهر في «قسائمي» لدى العميل.'));
      setOpen(false);
    } catch (e) { toast.push('error', apiErrorMessage(e, t('Could not give the voucher.', 'تعذّر منح القسيمة.'))); }
    finally { setBusy(false); }
  };

  return (
    <>
      <Button size="sm" data-testid="give-voucher" onClick={() => setOpen(true)}>{t('Give voucher', 'منح قسيمة')}</Button>
      <Modal open={open} title={t(`Give a voucher to ${customerName}`, `منح قسيمة لـ ${customerName}`)} onClose={() => !busy && setOpen(false)}
        footer={<><Button onClick={() => setOpen(false)} disabled={busy}>{t('Cancel', 'إلغاء')}</Button><Button variant="primary" loading={busy} disabled={!promotionId} onClick={() => void give()}>{t('Give', 'منح')}</Button></>}>
        {vouchers.length === 0 && !promos.loading ? (
          <p className="text-sm text-gray-600">{t('No voucher deal is running. Create one in Promotions (type: Unique voucher codes).', 'لا يوجد عرض قسائم جارٍ. أنشئ واحدًا في العروض الترويجية (النوع: قسائم بأكواد فريدة).')}</p>
        ) : (
          <LabeledSelect label={t('Voucher deal', 'عرض القسيمة')} value={promotionId} onChange={(e) => setPromotionId(e.target.value)}>
            <option value="">{t('Choose…', 'اختر…')}</option>
            {vouchers.map((p) => <option key={p.id} value={p.id}>{p.nameAr ? `${p.name} — ${p.nameAr}` : p.name} · {t('until', 'حتى')} {dateTime(p.endsAt)}</option>)}
          </LabeledSelect>
        )}
      </Modal>
    </>
  );
}
