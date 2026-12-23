'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { RefundToSend, VERIFY_MANUAL_PAYMENTS, listManualTransferRefunds, markRefundCustomerNotified, markRefundSent } from '../../lib/api/admin-operations';
import { apiErrorMessage } from '../../lib/api/errors';
import { useAdminPermission } from '../../lib/auth/use-admin-permission';
import { parseEgpToMinor } from '../../lib/money';
import { useLang } from '../../lib/ui/lang';
import { walletWords } from '../orders/PaymentPill';
import { Button, Card, EmptyState, ErrorState, LabeledInput, Modal, Skeleton, useToast } from '../ui';

/** Matches the search box: order number, wallet (app name or code) or customer phone. */
export function matchesRefundSearch(r: RefundToSend, q: string, wallet: string): boolean {
  const s = q.trim().toLowerCase();
  if (!s) return true;
  return [r.orderNumber, r.customerPhone, r.electronicPaymentMethod, wallet, r.customerName].some((v) => (v ?? '').toLowerCase().includes(s));
}

/**
 * Owner UAT 2026-11-28 (MT-01 points 7–9): one card per refund request. "Confirm refund" (the money was sent) asks to retype the exact amount;
 * "Confirm Refund" also notifies the customer (push); "Refund proof sent" (after the proof went out on WhatsApp) closes it. The ledger entry stays the obligation; only these two marks say the money left and the customer knows.
 */
export function RefundRequests({ initialSearch = '' }: { initialSearch?: string } = {}) {
  const { t, money, dateTime } = useLang();
  const toast = useToast();
  const canMark = useAdminPermission(VERIFY_MANUAL_PAYMENTS);
  const [rows, setRows] = useState<RefundToSend[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState(initialSearch);
  useEffect(() => { if (initialSearch) setQ(initialSearch); }, [initialSearch]);
  const [confirming, setConfirming] = useState<RefundToSend | null>(null);
  const [typed, setTyped] = useState('');
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  /** The result of the last action, shown ON the card it belongs to (UAT 2026-11-28: a toast alone was easy to miss). */
  // Kept as a kind (or the server's error text), translated when shown — so switching language translates it too.
  const [cardMsg, setCardMsg] = useState<Record<string, { ok: boolean; kind: 'confirmed' | 'saving' | 'closed' | 'error'; error?: string }>>({});
  const msgText = (m: { kind: string; error?: string }) =>
    m.kind === 'confirmed'
      ? t('Refund confirmed. The customer got a notification. Send the refund proof on WhatsApp, then press "Refund proof sent".', 'تم تأكيد الاسترداد ووصل العميل إشعار. أرسل إثبات الاسترداد على واتساب ثم اضغط "تم إرسال إثبات الاسترداد".')
      : m.kind === 'saving'
        ? t('Saving…', 'جارٍ الحفظ…')
        : m.kind === 'closed'
          ? t('Done — the request is closed.', 'تم — أُغلق الطلب.')
          : m.error ?? t('Failed to save.', 'تعذّر الحفظ.');

  const load = useCallback(async () => {
    setError(null);
    try {
      setRows(await listManualTransferRefunds(undefined, true));
    } catch (err) {
      setError(apiErrorMessage(err, t('Failed to load refund requests.', 'تعذّر تحميل طلبات الاسترداد.')));
    }
  }, [t]);
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const shown = useMemo(() => (rows ?? []).filter((r) => matchesRefundSearch(r, q, walletWords(r.electronicPaymentMethod, t))), [rows, q, t]);
  const typedMinor = (() => { const r = parseEgpToMinor(typed); return r.ok ? r.minor : null; })();

  async function confirmSent() {
    if (!confirming || busyId) return;
    if (typedMinor !== confirming.amountMinor) {
      setDialogError(t(`The amount must be exactly ${money(confirming.amountMinor)}.`, `يجب أن يكون المبلغ ${money(confirming.amountMinor)} بالضبط.`));
      return;
    }
    setBusyId(confirming.eventId);
    try {
      await markRefundSent(confirming.eventId);
      setCardMsg((m) => ({ ...m, [confirming.eventId]: { ok: true, kind: 'confirmed' } }));
      toast.push('success', t('Refund confirmed; the customer was notified.', 'تم تأكيد الاسترداد وإشعار العميل.'));
      setConfirming(null);
      await load();
    } catch (err) {
      setDialogError(apiErrorMessage(err, t('Failed to confirm the refund.', 'تعذّر تأكيد الاسترداد.')));
      await load();
    } finally {
      setBusyId(null);
    }
  }

  async function notified(r: RefundToSend) {
    if (busyId) return;
    setBusyId(r.eventId);
    setCardMsg((m) => ({ ...m, [r.eventId]: { ok: true, kind: 'saving' } }));
    try {
      await markRefundCustomerNotified(r.eventId);
      toast.push('success', t('Done: the refund proof was sent to the customer. The request is closed.', 'تم: أُرسل إثبات الاسترداد للعميل وأُغلق الطلب.'));
      // Keep the card on screen a moment with its result, then refresh (a closed request leaves the list).
      setCardMsg((m) => ({ ...m, [r.eventId]: { ok: true, kind: 'closed' } }));
      setTimeout(() => void load(), 1500);
    } catch (err) {
      setCardMsg((m) => ({ ...m, [r.eventId]: { ok: false, kind: 'error', error: apiErrorMessage(err, t('Failed to save.', 'تعذّر الحفظ.')) } }));
      await load();
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div data-testid="refund-requests">
      <div className="mb-2 flex flex-wrap items-end gap-3">
        <p className="py-2 text-sm text-gray-700" data-testid="refund-requests-count">{t('Refund requests awaiting', 'طلبات استرداد معلّقة')}: <strong className="tabular-nums" data-testid="refund-requests-count-value">{rows ? rows.length : '—'}</strong></p>
        <div className="min-w-0 flex-1 basis-64"><LabeledInput label={t('Search', 'بحث')} placeholder={t('Order number, wallet or customer phone', 'رقم الطلب أو المحفظة أو هاتف العميل')} value={q} onChange={(e) => setQ(e.target.value)} data-testid="refund-search" /></div>
      </div>
      {error && !rows ? (
        <ErrorState message={error} onRetry={load} />
      ) : !rows ? (
        <div className="space-y-3" aria-busy="true">{[0, 1].map((i) => <Skeleton key={i} className="h-32" />)}</div>
      ) : shown.length === 0 ? (
        <Card pad={false}><EmptyState compact title={q ? t('No refund request matches.', 'لا يوجد طلب استرداد مطابق.') : t('No refund requests awaiting.', 'لا توجد طلبات استرداد معلّقة.')} /></Card>
      ) : (
        <ul className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {shown.map((r) => (
            <li key={r.eventId} className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm" data-testid={`refund-${r.eventId}`}>
              <p className="text-xs font-semibold uppercase tracking-wide text-red-700">{t('Refund Request', 'طلب استرداد')}</p>
              <p className="mt-1 text-2xl font-semibold tabular-nums text-red-600" dir="ltr">- {money(r.amountMinor)}</p>
              <dl className="mt-3 grid grid-cols-[auto,1fr] gap-x-3 gap-y-1 text-sm">
                <dt className="text-gray-500">{t('Order', 'الطلب')}</dt>
                <dd>{r.orderId ? <Link href={`/order-management?order=${r.orderId}`} className="font-mono text-xs font-semibold text-hatly-orangeDark hover:underline" dir="ltr">{r.orderNumber ?? r.orderId.slice(0, 8)}</Link> : '—'}</dd>
                <dt className="text-gray-500">{t('Customer', 'العميل')}</dt>
                <dd className="min-w-0 truncate"><bdi>{r.customerName ?? '—'}</bdi>{r.customerPhone && <> · <a href={`tel:${r.customerPhone}`} dir="ltr" className="text-hatly-orangeDark hover:underline">{r.customerPhone}</a></>}</dd>
                {r.electronicPaymentMethod && <><dt className="text-gray-500">{t('Wallet', 'المحفظة')}</dt><dd>{walletWords(r.electronicPaymentMethod, t)}</dd></>}
                <dt className="text-gray-500">{t('Recorded', 'تاريخ التسجيل')}</dt>
                <dd>{dateTime(r.recordedAt)}</dd>
                {r.sentAt && <><dt className="text-gray-500">{t('Sent', 'أُرسل')}</dt><dd className="text-green-700">{dateTime(r.sentAt)}</dd></>}
              </dl>
              {cardMsg[r.eventId] && (
                <p role={cardMsg[r.eventId].ok ? 'status' : 'alert'} className={`mt-2 rounded-lg px-3 py-2 text-sm ${cardMsg[r.eventId].ok ? 'bg-green-50 text-green-800' : 'bg-red-50 text-red-700'}`} data-testid={`refund-msg-${r.eventId}`}>
                  {msgText(cardMsg[r.eventId])}
                </p>
              )}
              {canMark === false && <p className="mt-2 text-xs text-gray-500">{t('You do not have permission to confirm refunds.', 'ليست لديك صلاحية تأكيد الاسترداد.')}</p>}
              {canMark === true && (
                <div className="mt-3 flex flex-wrap gap-2">
                  {!r.sentAt ? (
                    <Button variant="primary" className="min-h-[44px] flex-1 sm:flex-none" onClick={() => { setTyped(''); setDialogError(null); setConfirming(r); }} data-testid={`refund-mark-sent-${r.eventId}`}>{t('Confirm Refund', 'تأكيد الاسترداد')}</Button>
                  ) : (
                    <Button variant="primary" className="min-h-[44px] flex-1 sm:flex-none" loading={busyId === r.eventId} onClick={() => void notified(r)} data-testid={`refund-notified-${r.eventId}`}>{t('Refund proof sent', 'تم إرسال إثبات الاسترداد')}</Button>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      <Modal
        open={!!confirming}
        title={t('Record this refund?', 'تسجيل هذا الاسترداد؟')}
        onClose={() => !busyId && setConfirming(null)}
        footer={<>
          <Button onClick={() => setConfirming(null)} disabled={!!busyId}>{t('Cancel', 'إلغاء')}</Button>
          <Button variant="primary" loading={!!busyId} disabled={typedMinor === null} onClick={() => void confirmSent()} data-testid="refund-confirm-submit">{t('Confirm Refund', 'تأكيد الاسترداد')}</Button>
        </>}
      >
        {confirming && (
          <div className="space-y-3">
            <p className="text-sm text-gray-700">{t(`Record a refund of ${money(confirming.amountMinor)} for ${confirming.orderNumber ?? 'this order'}. This cannot be undone.`, `تسجيل استرداد بقيمة ${money(confirming.amountMinor)} للطلب ${confirming.orderNumber ?? ''}. لا يمكن التراجع.`)}</p>
            <LabeledInput label={t('Type the refunded amount (EGP)', 'اكتب المبلغ المسترد (ج.م)')} inputMode="decimal" dir="ltr" value={typed} onChange={(e) => { setTyped(e.target.value); setDialogError(null); }} hint={t(`Must match ${money(confirming.amountMinor)}.`, `يجب أن يطابق ${money(confirming.amountMinor)}.`)} data-testid="refund-confirm-amount" />
            {dialogError && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{dialogError}</p>}
          </div>
        )}
      </Modal>
    </div>
  );
}
