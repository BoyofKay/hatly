'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import {
  ManualTransferPayment,
  TransferByOrder,
  approvePayment,
  findTransferByOrderNumber,
  listNotConfirmedPayments,
  listUnderReviewPayments,
  rejectPayment,
} from '../../lib/api/admin-manual-transfer';
import { apiErrorMessage } from '../../lib/api/errors';
import { useLang } from '../../lib/ui/lang';
import { ago } from '../../lib/ui/time';
import { methodWords, walletWords } from '../orders/PaymentPill';
import { RejectTransferDialog, TransferRejection } from '../operations/RejectTransferDialog';
import { useWorkspaceContentWidth } from './WorkspaceLayout';
import { Button, Card, ConfirmDialog, EmptyState, ErrorState, PageHeader, Skeleton, StatusPill, useToast } from '../ui';

/**
 * Manual Transfer verification — consumes the existing `admin/manual-transfer-payments` exactly. The system never reads the customer's screenshot: the
 * admin decides by judgment, matching the frozen business rule. Approve / reject are backend-authoritative (the payment state machine, not this page,
 * prevents a double decision) and each is confirmed in a dialog first. Refund obligations have their own Order Outcomes queue.
 */
export function ManualTransferQueue({ orderNumber, embedded = false, onChanged }: { orderNumber?: string; embedded?: boolean; onChanged?: () => void } = {}) {
  const { t, money, dateTime, locale } = useLang();
  const contentWidth = useWorkspaceContentWidth();
  const toast = useToast();
  const [payments, setPayments] = useState<ManualTransferPayment[] | null>(null);
  // Owner 2026-12-25: transfers the customer has not confirmed in the app; approvable when the money is seen in Hatly's wallet.
  const [waiting, setWaiting] = useState<ManualTransferPayment[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [action, setAction] = useState<{ kind: 'approve' | 'reject'; payment: ManualTransferPayment } | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const [q, setQ] = useState('');
  const matches = (p: ManualTransferPayment) => {
    if (embedded && orderNumber) return p.orderNumber === orderNumber;
    const s = q.trim().toLowerCase();
    if (!s) return true;
    return [p.orderNumber, p.customerPhone, p.customerName, p.electronicPaymentMethod, walletWords(p.electronicPaymentMethod, t), p.hatlyNumber].some((v) => (v ?? '').toLowerCase().includes(s));
  };

  const refresh = useCallback(async () => {
    setError(null);
    setLoading(true);
    try {
      const [review, notConfirmed] = await Promise.all([listUnderReviewPayments(), listNotConfirmedPayments().catch(() => [] as ManualTransferPayment[])]);
      setPayments(review);
      setWaiting(notConfirmed);
    } catch (err: any) {
      setError(apiErrorMessage(err, t('Failed to load pending transfers.', 'تعذّر تحميل التحويلات المعلّقة.')));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Opened for one order (?order=HT-…, e.g. "Verify the transfer" on the operations board): that transfer is highlighted and scrolled
  // to, and the refund box below is pre-filled with the same order number.
  const [focusOrder, setFocusOrder] = useState<string | null>(null);
  // Bug fix 2026-11-27: opening an order used to pre-fill the REFUND box, so an order whose transfer is not waiting for review (customer
  // has not confirmed sending yet, or it is already approved) looked like a refund screen. Now the order's own transfer status is shown
  // at the top, and the refund box is only pre-filled when that transfer is really paid.
  const [focusInfo, setFocusInfo] = useState<TransferByOrder | 'none' | null>(null);
  useEffect(() => {
    const o = orderNumber ?? new URLSearchParams(window.location.search).get('order');
    if (!o) return;
    setFocusOrder(o);
    if (embedded) setQ(o);
    findTransferByOrderNumber(o)
      .then((r) => { setFocusInfo(r);  })
      .catch(() => setFocusInfo('none'));
  }, [orderNumber, embedded]);
  useEffect(() => {
    if (!focusOrder || !payments) return;
    document.querySelector(`[data-testid="transfer-${CSS.escape(focusOrder)}"]`)?.scrollIntoView({ block: 'center' });
  }, [focusOrder, payments]);

  async function decide(rejection?: TransferRejection) {
    if (!action || busy) return;
    setBusy(true);
    setActionError(null);
    try {
      if (action.kind === 'approve') await approvePayment(action.payment.id);
      else if (rejection) await rejectPayment(action.payment.id, rejection);
      else return;
      toast.push('success', action.kind === 'approve' ? t('Transfer approved as paid.', 'تمت الموافقة على التحويل كمدفوع.') : t('Transfer rejected.', 'تم رفض التحويل.'));
      setAction(null);
      await refresh();
      onChanged?.();
      if (focusOrder) findTransferByOrderNumber(focusOrder).then(setFocusInfo).catch(() => setFocusInfo('none'));
    } catch (err: any) {
      // Includes "already PAID/REJECTED by another admin" — the backend's own terminal-state guard, surfaced plainly.
      setActionError(apiErrorMessage(err, action.kind === 'approve' ? t('Failed to approve.', 'تعذّرت الموافقة.') : t('Failed to reject.', 'تعذّر الرفض.')));
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  /** F-06: what this transfer must bring — the amount minus what already arrived in an earlier, short transfer. */
  const expectedOf = (p: ManualTransferPayment): number | null => (p.amountMinor == null ? null : Number(p.amountMinor) - Number(p.receivedMinor ?? 0));

  return (
    <div className="space-y-2">
      {!embedded && <PageHeader
        compact
        title={t('Manual Transfer Verification', 'التحقق من التحويلات اليدوية')}
        subtitle={t('Confirm Hatly received the money before approval releases the order.', 'تأكد من وصول المبلغ لهاتلي قبل الموافقة والإفراج عن الطلب.')}
        actions={<Button onClick={refresh} loading={loading}>{t('Refresh', 'تحديث')}</Button>}
      />}

      {focusOrder && focusInfo && !(payments ?? []).some((p) => p.orderNumber === focusOrder) && (
        <div role="status" className="mb-4 rounded-xl border border-hatly-orange/40 bg-orange-50 p-4 text-sm text-gray-800" data-testid="transfer-focus">
          <p className="font-semibold"><bdi dir="ltr">{focusOrder}</bdi>{' — '}
            {focusInfo === 'none'
              ? t('no bank transfer was found for this order.', 'لا يوجد تحويل بنكي لهذا الطلب.')
              : focusInfo.status === 'PAID'
                ? t('the transfer is already approved as paid; the order was released.', 'التحويل معتمد كمدفوع بالفعل؛ تم الإفراج عن الطلب.')
                : focusInfo.status === 'AWAITING_CUSTOMER'
                  ? t('the transfer was rejected; waiting for the customer to send the rest, pay it in cash, or cancel.', 'التحويل اترفض؛ مستنيين العميل يحوّل الباقي أو يدفعه كاش أو يلغي.')
                : focusInfo.status === 'REJECTED'
                  ? t('the transfer was rejected.', 'تم رفض التحويل.')
                  : focusInfo.status === 'UNDER_REVIEW'
                    ? t('the transfer is waiting for review.', 'التحويل بانتظار المراجعة.')
                    : t('the customer has not confirmed the transfer in the app yet. If the money already arrived, approve it in "Customer has not confirmed the transfer yet" below.', 'العميل لم يؤكد التحويل في التطبيق بعد. لو المبلغ وصل بالفعل، وافق عليه من «العميل لم يؤكد التحويل بعد» تحت.')}
          </p>
          {focusInfo !== 'none' && focusInfo.amountMinor != null && <p className="mt-1 text-xs text-gray-600">{t('Amount', 'المبلغ')}: {money(focusInfo.amountMinor)}{focusInfo.customerName ? <> · <bdi>{focusInfo.customerName}</bdi></> : null}</p>}
          {focusInfo !== 'none' && <Link href={`/order-management?order=${focusInfo.orderId}`} className="mt-2 inline-block text-sm font-medium text-hatly-orangeDark hover:underline">{t('Open the order →', 'افتح الطلب ←')}</Link>}
        </div>
      )}

      {!embedded && focusInfo && focusInfo !== 'none' && focusInfo.status === 'PAID' && <Link href={`/refund-requests?order=${encodeURIComponent(focusOrder ?? '')}`} className="mb-3 inline-block font-medium text-hatly-orangeDark hover:underline">{t('Open refund requests in Order Outcomes', 'افتح طلبات الاسترداد في نتائج الطلبات')}</Link>}
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-gray-200 bg-white px-3 py-2">
        <p className="text-sm text-gray-600" data-testid="transfer-count"><b data-testid="transfer-count-value" className={payments?.length ? 'text-red-700' : 'text-gray-900'}>{payments ? payments.length : '—'}</b> {t('awaiting review', 'بانتظار المراجعة')}</p>
        {!embedded && waiting.length > 0 && <p className="text-sm text-gray-600" data-testid="transfer-waiting-count">· <b className="text-gray-900">{waiting.length}</b> {t('not confirmed by the customer', 'لم يؤكدها العميل')}</p>}
        {!embedded && <input aria-label={t('Search', 'بحث')} className="ms-auto min-h-[40px] min-w-0 w-full rounded-lg border border-gray-300 px-3 text-sm sm:max-w-sm" placeholder={t('Order number, wallet or customer phone', 'رقم الطلب أو المحفظة أو هاتف العميل')} value={q} onChange={(e) => setQ(e.target.value)} data-testid="transfer-search" />}
      </div>

      {error && !payments ? (
        <ErrorState message={error} onRetry={refresh} />
      ) : !payments ? (
        <div className="space-y-3" aria-busy="true">{[0, 1].map((i) => <Skeleton key={i} className="h-16" />)}</div>
      ) : payments.filter(matches).length === 0 ? (
        <Card><EmptyState compact title={q ? t('No transfer matches.', 'لا يوجد تحويل مطابق.') : t('No transfers awaiting review.', 'لا توجد تحويلات بانتظار المراجعة.')} hint={t('Claims from customers appear here.', 'تظهر هنا مطالبات العملاء.')} /></Card>
      ) : (
        <ul className="space-y-2">
          {payments.filter(matches).map((p) => (
            <li key={p.id} className={`rounded-lg border bg-white p-3 ${focusOrder && p.orderNumber === focusOrder ? 'border-hatly-orange ring-2 ring-hatly-orange/40' : 'border-gray-200'}`} data-testid={`transfer-${p.orderNumber ?? p.orderId}`}>
              <div className={embedded || (contentWidth != null && contentWidth < 750) ? "space-y-2" : "grid items-start gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_auto]"}>
              <div className="min-w-0">
              <p className="text-xs font-semibold uppercase tracking-wide text-hatly-orangeDark" data-testid="transfer-wallet-header">
                {t('Wallet Transfer', 'تحويل محفظة')}{p.electronicPaymentMethod ? ` - ${walletWords(p.electronicPaymentMethod, t)}` : ''}
              </p>
              <div className="mt-1 flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-xl font-semibold tabular-nums text-gray-900">{p.amountMinor != null ? money(expectedOf(p)!) : t('Amount not yet available', 'المبلغ غير متاح بعد')}</p>
                  {(p.receivedMinor ?? 0) > 0 && <p className="mt-0.5 text-xs font-medium text-amber-800" data-testid="transfer-rest">{t(`The rest of the order: ${money(p.receivedMinor!)} already arrived earlier.`, `باقي الطلب: ${money(p.receivedMinor!)} وصلوا قبل كده.`)}</p>}
                  {p.claimedAt && <p className="mt-0.5 text-xs text-gray-500">{t('Customer says sent', 'يقول العميل إنه أرسل')} {ago(p.claimedAt, locale)} · {dateTime(p.claimedAt)}</p>}
                </div>
                <StatusPill status={p.status} label={p.status === 'UNDER_REVIEW' ? t('Under review', 'قيد المراجعة') : undefined} />
              </div>
              </div>
              <dl className="grid grid-cols-[auto,minmax(0,1fr)] gap-x-2 gap-y-1 text-sm">
                <dt className="text-gray-500">{t('Order', 'الطلب')}</dt>
                <dd><Link href={`/order-management?order=${p.orderId}`} className="font-mono text-xs font-semibold text-hatly-orangeDark hover:underline" dir="ltr">{p.orderNumber ?? `#${p.orderId.slice(0, 8)}`}</Link></dd>
                {p.customerName !== undefined && <><dt className="text-gray-500">{t('Customer', 'العميل')}</dt><dd className="min-w-0 break-words"><bdi>{p.customerName ?? '—'}</bdi>{p.customerPhone && <> · <a href={`tel:${p.customerPhone}`} dir="ltr" className="text-hatly-orangeDark hover:underline">{p.customerPhone}</a></>}</dd></>}
                <dt className="text-gray-500">{t('Method', 'الطريقة')}</dt>
                <dd>{p.electronicPaymentMethod ? walletWords(p.electronicPaymentMethod, t) : methodWords(p.method, t)}</dd>
                {p.hatlyNumber && <><dt className="text-gray-500">{t('Sent to Hatly number', 'إلى رقم هاتلي')}</dt><dd dir="ltr" className="text-start font-mono text-xs">{p.hatlyNumber}</dd></>}
                {p.orderTotalMinor != null && <><dt className="text-gray-500">{t('Order total', 'إجمالي الطلب')}</dt><dd className="tabular-nums">{money(p.orderTotalMinor)}</dd></>}
              </dl>
              <div className="flex flex-wrap gap-2">
                <Button variant="primary" className="min-h-[44px] flex-1 sm:flex-none" onClick={() => { setActionError(null); setAction({ kind: 'approve', payment: p }); }}>{t('Approve', 'موافقة')}</Button>
                <Button className="min-h-[44px] flex-1 sm:flex-none" onClick={() => { setActionError(null); setAction({ kind: 'reject', payment: p }); }}>{t('Reject', 'رفض')}</Button>
              </div>
              </div>
            </li>
          ))}
        </ul>
      )}


      {waiting.filter(matches).length > 0 && (
        <section className="space-y-2 pt-3" data-testid="transfer-not-confirmed">
          <h2 className="text-sm font-semibold text-gray-900">{t('Customer has not confirmed the transfer yet', 'العميل لم يؤكد التحويل بعد')} <span className="font-normal text-gray-500">({waiting.filter(matches).length})</span></h2>
          <p className="text-xs text-gray-500">{t('If the money is already in Hatly\'s wallet, approve it here — the customer does not need to tap "I sent the transfer".', 'لو المبلغ وصل محفظة هاتلي بالفعل، وافق عليه من هنا — مش لازم العميل يضغط «حوّلت المبلغ».')}</p>
          <ul className="space-y-2">
            {waiting.filter(matches).map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-gray-200 bg-white p-3 text-sm" data-testid={`transfer-waiting-${p.orderNumber ?? p.orderId}`}>
                <span className="text-lg font-semibold tabular-nums text-gray-900">{p.amountMinor != null ? money(expectedOf(p)!) : '—'}</span>
                <Link href={`/order-management?order=${p.orderId}`} className="font-mono text-xs font-semibold text-hatly-orangeDark hover:underline" dir="ltr">{p.orderNumber ?? `#${p.orderId.slice(0, 8)}`}</Link>
                <span className="min-w-0 break-words text-gray-700"><bdi>{p.customerName ?? '—'}</bdi>{p.customerPhone && <> · <a href={`tel:${p.customerPhone}`} dir="ltr" className="text-hatly-orangeDark hover:underline">{p.customerPhone}</a></>}</span>
                <span className="text-gray-600">{p.electronicPaymentMethod ? walletWords(p.electronicPaymentMethod, t) : methodWords(p.method, t)}{p.hatlyNumber ? <> → <bdi dir="ltr" className="font-mono text-xs">{p.hatlyNumber}</bdi></> : null}</span>
                {p.createdAt && <span className="text-xs text-gray-500">{t('ordered', 'اتطلب')} {ago(p.createdAt, locale)}</span>}
                {p.orderStatus === 'CANCELLED' && <span className="rounded-full bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700" data-testid={`transfer-waiting-cancelled-${p.orderNumber ?? p.orderId}`}>{t('Order cancelled — approving records a refund to send back', 'الطلب اتلغى — الموافقة بتسجّل مبلغ مسترد لازم يرجع للعميل')}</span>}
                <Button variant="primary" className="ms-auto min-h-[44px]" disabled={p.amountMinor == null} title={p.amountMinor == null ? t('The order amount is not known yet.', 'مبلغ الطلب غير معروف بعد.') : undefined} onClick={() => { setActionError(null); setAction({ kind: 'approve', payment: p }); }} data-testid={`transfer-waiting-approve-${p.orderNumber ?? p.orderId}`}>{p.orderStatus === 'CANCELLED' ? t('Money received — record refund', 'المبلغ وصل — سجّل الاسترداد') : t('Money received — approve', 'المبلغ وصل — موافقة')}</Button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <RejectTransferDialog
        open={action?.kind === 'reject'}
        expectedMinor={action ? expectedOf(action.payment) : null}
        orderNumber={action?.payment.orderNumber}
        busy={busy}
        error={actionError}
        onConfirm={(r) => void decide(r)}
        onClose={() => setAction(null)}
      />
      <ConfirmDialog
        open={action?.kind === 'approve'}
        title={action?.kind === 'approve' ? t('Approve this transfer as paid?', 'الموافقة على التحويل كمدفوع؟') : t('Reject this transfer claim?', 'رفض مطالبة التحويل؟')}
        message={action?.kind === 'approve' ? t(`Confirm Hatly received ${action.payment.amountMinor != null ? money(expectedOf(action.payment)!) : 'the money'}${action.payment.customerName ? ` from ${action.payment.customerName}` : ''} for ${action.payment.orderNumber ?? 'this order'}. ${action.payment.orderStatus === 'CANCELLED' ? 'The order is cancelled, so the money is recorded as a refund to send back (Refund Requests).' : 'The order is released to the store.'} This cannot be undone.`, `تأكيد أن هاتلي استلمت ${action.payment.amountMinor != null ? money(expectedOf(action.payment)!) : 'المبلغ'}${action.payment.customerName ? ` من ${action.payment.customerName}` : ''} للطلب ${action.payment.orderNumber ?? ''}. ${action.payment.orderStatus === 'CANCELLED' ? 'الطلب ملغي، فيتسجّل المبلغ كاسترداد لازم يرجع للعميل (طلبات الاسترداد).' : 'يُرسل الطلب إلى المتجر.'} لا يمكن التراجع.`) : ''}
        confirmLabel={action?.kind === 'approve' ? t('Approve', 'موافقة') : t('Reject', 'رفض')}
        danger={action?.kind === 'reject'}
        busy={busy}
        error={actionError}
        onConfirm={() => void decide()}
        onClose={() => setAction(null)}
      />
    </div>
  );
}
