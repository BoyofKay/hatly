'use client';

import { useState } from 'react';
import { restAsCash } from '../../lib/api/admin-manual-transfer';
import { apiErrorMessage } from '../../lib/api/errors';
import { useAdminPermission } from '../../lib/auth/use-admin-permission';
import { useLang } from '../../lib/ui/lang';
import { Button, ConfirmDialog, useToast } from '../ui';

/**
 * F-06 (owner 2026-12-10): the transfer of this order was rejected and the customer has not chosen yet. Shows why and what arrived, and
 * lets Operations collect the rest in cash on delivery (the store sees the order at once). Cancelling uses the order's own Cancel action;
 * what arrived is then refunded through Refund Requests automatically.
 */
export function TransferShortfallPanel({ orderId, payment, onChanged }: {
  orderId: string;
  payment: { status: string; amountMinor: number | null; receivedMinor?: number; rejectionCode?: string | null; rejectionReason?: string | null };
  onChanged: () => void;
}) {
  const { t, money } = useLang();
  const toast = useToast();
  const canVerify = useAdminPermission('VERIFY_MANUAL_PAYMENTS') === true;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (payment.status !== 'AWAITING_CUSTOMER') return null;
  const received = Number(payment.receivedMinor ?? 0);
  const amount = Number(payment.amountMinor ?? 0);
  const rest = Math.max(0, amount - received);

  async function convert() {
    setBusy(true);
    setError(null);
    try {
      await restAsCash(orderId);
      toast.push('success', t('The rest is now cash on delivery. The store can see the order.', 'الباقي بقى كاش عند الاستلام. المتجر يقدر يشوف الطلب.'));
      setOpen(false);
      onChanged();
    } catch (err) {
      setError(apiErrorMessage(err, t('Could not convert to cash.', 'تعذّر التحويل إلى كاش.')));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div role="status" className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900" data-testid="transfer-shortfall">
      <p className="font-semibold">
        {payment.rejectionCode === 'NO_TRANSFER'
          ? t('Transfer rejected: no transfer arrived.', 'التحويل اترفض: مفيش تحويل وصل.')
          : t(`Transfer rejected: only ${money(received)} of ${money(amount)} arrived.`, `التحويل اترفض: وصل ${money(received)} بس من ${money(amount)}.`)}
      </p>
      {payment.rejectionReason && <p className="mt-1 text-xs"><bdi>{payment.rejectionReason}</bdi></p>}
      <p className="mt-1">{t('Waiting for the customer to send the rest, pay it in cash, or cancel. Nobody can accept the order meanwhile.', 'مستنيين العميل يحوّل الباقي، أو يدفعه كاش، أو يلغي. محدش يقدر يقبل الطلب لحد كده.')}</p>
      {canVerify && (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button className="min-h-[44px]" onClick={() => { setError(null); setOpen(true); }} data-testid="transfer-rest-as-cash">
            {t(`Collect the rest in cash (${money(rest)})`, `تحصيل الباقي كاش (${money(rest)})`)}
          </Button>
          <span className="self-center text-xs">{t('To cancel, use Cancel order; what arrived is refunded automatically.', 'للإلغاء استخدم «إلغاء الطلب»؛ اللي وصل بيترد تلقائي.')}</span>
        </div>
      )}
      <ConfirmDialog
        open={open}
        title={t('Collect the rest in cash?', 'تحصيل الباقي كاش؟')}
        message={t(`The order becomes cash on delivery for ${money(rest)}${received > 0 ? `; the ${money(received)} that arrived stays paid` : ''}. The store sees the order now.`, `الطلب هيبقى كاش عند الاستلام بمبلغ ${money(rest)}${received > 0 ? `؛ والـ ${money(received)} اللي وصلوا محسوبين مدفوعين` : ''}. المتجر هيشوف الطلب دلوقتي.`)}
        confirmLabel={t('Convert to cash', 'تحويل لكاش')}
        busy={busy}
        error={error}
        onConfirm={() => void convert()}
        onClose={() => setOpen(false)}
      />
    </div>
  );
}
