'use client';

import { useState } from 'react';
import { Badge, Button, LabeledInput, Modal, useToast } from '../ui';
import { send, useApi } from '../../lib/ui/api';
import { apiClient } from '../../lib/api/client';
import { apiErrorMessage } from '../../lib/api/errors';
import { useLang } from '../../lib/ui/lang';

interface Batch { id: string; label: string; prefix: string; quantity: number; total: number; claimed: number; redeemed: number; disabled: number; disabledAt: string | null; createdAt: string }

/**
 * Owner decisions 2026-12-04 (PD-020): a Voucher deal is used through unique codes generated here — for flyers and street events (the
 * sales team prints the QR sheet; a walk-in customer scans it after signing up and the code becomes theirs), influencers, or apologies.
 * Each code works once, for the one customer who claimed it.
 */
export function VoucherCodes({ promotion, onClose }: { promotion: { id: string; name: string; nameAr: string | null }; onClose: () => void }) {
  const { t, dateTime, num } = useLang();
  const toast = useToast();
  const batches = useApi<Batch[]>(`/admin/promotions/${promotion.id}/batches`);
  const [label, setLabel] = useState('');
  const [quantity, setQuantity] = useState('100');
  const [prefix, setPrefix] = useState('HTL');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const create = async () => {
    setBusy(true); setError(null);
    try {
      await send('post', `/admin/promotions/${promotion.id}/batches`, { label: label.trim() || undefined, quantity: Number(quantity), prefix });
      toast.push('success', t('Codes generated.', 'تم إنشاء الأكواد.'));
      setLabel(''); batches.reload();
    } catch (e) { setError(apiErrorMessage(e, t('Could not generate the codes.', 'تعذّر إنشاء الأكواد.'))); }
    finally { setBusy(false); }
  };

  const downloadCsv = async (b: Batch) => {
    try {
      const res = await apiClient.get(`/admin/promotions/batches/${b.id}/codes`);
      const rows = (res.data.data as Array<{ code: string; customerName: string | null; claimedAt: string | null; redeemedAt: string | null; disabledAt: string | null }>);
      const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
      const link = (code: string) => `${window.location.origin}/v/${code}`;
      const csv = ['code,link,claimed_by,claimed_at,used_at,disabled_at', ...rows.map((r) => [r.code, link(r.code), r.customerName, r.claimedAt, r.redeemedAt, r.disabledAt].map(esc).join(','))].join('\n');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
      a.download = `vouchers-${b.prefix}-${b.label.replace(/[^A-Za-z0-9]+/g, '-')}.csv`;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (e) { toast.push('error', apiErrorMessage(e, t('Could not download.', 'تعذّر التنزيل.'))); }
  };

  const toggle = async (b: Batch) => {
    try { await send('post', `/admin/promotions/batches/${b.id}/disable`, { disabled: !b.disabledAt }); batches.reload(); }
    catch (e) { toast.push('error', apiErrorMessage(e, t('The change was refused.', 'لم يتم قبول التغيير.'))); }
  };

  return (
    <Modal open wide title={t(`Codes & QR — ${promotion.name}`, `الأكواد ورموز QR — ${promotion.nameAr || promotion.name}`)} onClose={onClose}>
      <div className="space-y-4">
        <p className="text-xs text-gray-500">{t('Each code works once, for the one customer who scans or types it first (it then shows in their "My vouchers"). Print the QR sheet for street events; download the list for influencers or messages.',
          'كل كود يعمل مرة واحدة، للعميل الذي يمسحه أو يكتبه أولًا (ويظهر في «قسائمي»). اطبع ورقة QR للفعاليات الميدانية؛ ونزّل القائمة للمؤثرين أو الرسائل.')}</p>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-4 sm:items-end">
          <LabeledInput label={t('Batch name (e.g. Street event Belbeis)', 'اسم الدفعة (مثال: فعالية بلبيس)')} value={label} onChange={(e) => setLabel(e.target.value)} />
          <LabeledInput label={t('How many codes (1 to 5000)', 'عدد الأكواد (من 1 إلى 5000)')} inputMode="numeric" dir="ltr" value={quantity} onChange={(e) => setQuantity(e.target.value.replace(/\D/g, ''))} />
          <LabeledInput label={t('Prefix (2 to 4 English letters)', 'البادئة (من 2 إلى 4 أحرف إنجليزية)')} dir="ltr" value={prefix} onChange={(e) => setPrefix(e.target.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4))} />
          <Button variant="primary" loading={busy} onClick={() => void create()} data-testid="voucher-generate">{t('Generate codes', 'إنشاء الأكواد')}</Button>
        </div>
        {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
        <ul className="divide-y rounded-lg border border-gray-200">
          {(batches.data ?? []).length === 0 && <li className="px-3 py-4 text-center text-sm text-gray-500">{t('No codes yet.', 'لا توجد أكواد بعد.')}</li>}
          {(batches.data ?? []).map((b) => (
            <li key={b.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm" data-testid={`batch-${b.id}`}>
              <span className="font-medium">{b.label}</span>
              <span className="text-xs text-gray-500">{dateTime(b.createdAt)}</span>
              <span className="text-xs text-gray-600">{t(`Codes: ${num(b.total)} · given: ${num(b.claimed)} · used: ${num(b.redeemed)}`, `الأكواد: ${num(b.total)} · مُنحت لعملاء: ${num(b.claimed)} · استُخدمت: ${num(b.redeemed)}`)}</span>
              {b.disabledAt && <Badge tone="gray">{t('Disabled', 'موقوفة')}</Badge>}
              <span className="ms-auto flex flex-wrap gap-2">
                <a className="rounded-lg border border-gray-300 bg-white px-2.5 py-1.5 text-xs font-medium text-gray-800 hover:bg-gray-50" href={`/print/vouchers/${b.id}?name=${encodeURIComponent(promotion.nameAr || promotion.name)}`} target="_blank" rel="noreferrer">{t('Print QR sheet', 'طباعة ورقة QR')}</a>
                <Button size="sm" onClick={() => void downloadCsv(b)}>{t('Download list', 'تنزيل القائمة')}</Button>
                <Button size="sm" onClick={() => void toggle(b)}>{b.disabledAt ? t('Enable', 'تفعيل') : t('Disable all', 'إيقاف الكل')}</Button>
              </span>
            </li>
          ))}
        </ul>
      </div>
    </Modal>
  );
}
