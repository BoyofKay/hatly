'use client';

import { useEffect, useState } from 'react';
import { parseEgpToMinor } from '../../lib/money';
import { useLang } from '../../lib/ui/lang';
import { Button, LabeledInput, LabeledTextarea, Modal } from '../ui';

export type TransferRejection = { code: 'NO_TRANSFER' | 'WRONG_AMOUNT'; receivedMinor?: number; note?: string };

/**
 * F-06 (owner 2026-12-10): rejecting a transfer says why. "No transfer arrived", or "a different amount arrived" with the amount that
 * really arrived — it must be less than the amount expected (more than expected is handled manually: approve, then refund the excess).
 * The customer is then asked to send the rest, pay the rest in cash, or cancel.
 */
export function RejectTransferDialog({ open, expectedMinor, orderNumber, busy, error, onConfirm, onClose }: {
  open: boolean; expectedMinor: number | null; orderNumber?: string | null; busy?: boolean; error?: string | null;
  onConfirm: (r: TransferRejection) => void; onClose: () => void;
}) {
  const { t, money } = useLang();
  const [code, setCode] = useState<'NO_TRANSFER' | 'WRONG_AMOUNT' | null>(null);
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  useEffect(() => { if (open) { setCode(null); setAmount(''); setNote(''); } }, [open]);

  const parsed = parseEgpToMinor(amount);
  const receivedMinor = parsed.ok ? parsed.minor : null;
  const amountError =
    code !== 'WRONG_AMOUNT' || amount.trim() === ''
      ? null
      : receivedMinor == null
        ? t('Enter an amount such as 150 or 150.50.', 'أدخل مبلغًا مثل 150 أو 150.50.')
        : expectedMinor != null && receivedMinor >= expectedMinor
          ? t(`Must be less than ${money(expectedMinor)}. If the full amount or more arrived, approve the transfer instead.`, `يجب أن يكون أقل من ${money(expectedMinor)}. لو وصل المبلغ كاملًا أو أكثر، وافق على التحويل.`)
          : null;
  const ok = code === 'NO_TRANSFER' || (code === 'WRONG_AMOUNT' && receivedMinor != null && !amountError);

  const choice = (value: 'NO_TRANSFER' | 'WRONG_AMOUNT', label: string, testId: string) => (
    <label className={`flex min-h-[44px] cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 text-sm ${code === value ? 'border-hatly-orange bg-orange-50' : 'border-gray-200'}`}>
      <input type="radio" name="transfer-reject-reason" checked={code === value} onChange={() => setCode(value)} data-testid={testId} />
      <span>{label}</span>
    </label>
  );

  return (
    <Modal open={open} title={t('Reject this transfer?', 'رفض هذا التحويل؟')} onClose={() => !busy && onClose()} footer={<>
      <Button onClick={onClose} disabled={busy}>{t('Cancel', 'إلغاء')}</Button>
      <Button variant="danger" loading={busy} disabled={!ok} data-testid="transfer-reject-confirm"
        onClick={() => code && onConfirm({ code, ...(code === 'WRONG_AMOUNT' && receivedMinor != null ? { receivedMinor } : {}), ...(note.trim() ? { note: note.trim() } : {}) })}>
        {t('Reject', 'رفض')}
      </Button>
    </>}>
      <p className="text-sm text-gray-700">
        {t(`Order ${orderNumber ?? ''} — expected ${expectedMinor != null ? money(expectedMinor) : 'the amount'}. Choose why.`, `الطلب ${orderNumber ?? ''} — المتوقع ${expectedMinor != null ? money(expectedMinor) : 'المبلغ'}. اختر السبب.`)}
      </p>
      <div className="mt-3 space-y-2" role="radiogroup" aria-label={t('Reason', 'السبب')}>
        {choice('NO_TRANSFER', t('No transfer arrived', 'لم يصل أي تحويل'), 'transfer-reject-no-transfer')}
        {choice('WRONG_AMOUNT', t('A smaller amount arrived', 'وصل مبلغ أقل'), 'transfer-reject-wrong-amount')}
      </div>
      {code === 'WRONG_AMOUNT' && (
        <div className="mt-3">
          <LabeledInput label={t('Amount that arrived (EGP)', 'المبلغ اللي وصل (ج.م)')} inputMode="decimal" dir="ltr" value={amount} onChange={(e) => setAmount(e.target.value)} error={amountError} data-testid="transfer-reject-amount" />
        </div>
      )}
      <div className="mt-3">
        <LabeledTextarea label={t('Note (optional)', 'ملاحظة (اختياري)')} value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={500} />
      </div>
      <p className="mt-2 text-xs text-gray-500">
        {t('The customer is notified and chooses: send the rest, pay the rest in cash, or cancel (what arrived is refunded). Nobody can accept the order until then.', 'العميل بيوصله إشعار ويختار: يحوّل الباقي، أو يدفع الباقي كاش، أو يلغي (واللي وصل يرجعله). محدش يقدر يقبل الطلب لحد كده.')}
      </p>
      {error && <p role="alert" className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
    </Modal>
  );
}
