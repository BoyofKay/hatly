'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { Badge, Button, Modal, useToast } from '../ui';
import { send, useApi } from '../../lib/ui/api';
import { apiClient } from '../../lib/api/client';
import { apiErrorMessage } from '../../lib/api/errors';
import { useLang } from '../../lib/ui/lang';

interface Shown { id: string; code: string; made: number; maxCodes: number | null }
interface Status { id: string; code: string; claimed: boolean; customerName: string | null; claimedAt: string | null; withdrawn: boolean; timedOut?: boolean }
interface CodeRow { id: string; code: string; customerName: string | null; claimedAt: string | null; usedAt: string | null; expiresAt: string | null; shownAt: string | null; shownBy: string | null; creditSpentMinor?: number | null; creditLeftMinor?: number | null; status: 'USED' | 'CLAIMED' | 'WITHDRAWN' | 'SHOWN' | 'NOT_GIVEN' }

/**
 * Vouchers shown on screen (owner decision 2026-12-04, round 2 — printed QR sheets are not practical). The marketer presses "Show next
 * QR": one new code appears as a QR on this screen; the customer scans it with the Hatly app and it is added to their account. The screen
 * checks every few seconds and shows "Added to <name>'s account", then offers the next one. A QR nobody scanned is switched off when the
 * screen moves on or closes, so a photo of it can't be used later. PD-022 C (2026-12-05): a welcome pool can be shown here too — the
 * code comes from the same pool, and the QR holds the plain code, scanned inside the app.
 */
export function VoucherCodes({ promotion, onClose }: { promotion: { id: string; name: string; nameAr: string | null; autoIssue?: string | null; maxCodes?: number | null }; onClose: () => void }) {
  const { t, dateTime, num, money } = useLang();
  const toast = useToast();
  const codes = useApi<CodeRow[]>(`/admin/promotions/${promotion.id}/codes`);
  const [shown, setShown] = useState<Shown | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const live = useRef<Shown | null>(null);
  const reloadCodes = useRef(codes.reload);
  reloadCodes.current = codes.reload;
  const claimed = Boolean(status?.claimed && status.id === shown?.id);
  // Switched off elsewhere, or not scanned within the time a shown QR works: stop checking and offer the next one.
  const dead = Boolean(status?.withdrawn && status.id === shown?.id);
  const welcome = Boolean(promotion.autoIssue);

  const next = async () => {
    setBusy(true); setError(null);
    try {
      const skip = live.current && !claimed && !dead ? live.current.id : null;
      const res = await send<Shown>('post', `/admin/promotions/${promotion.id}/next-qr`, { skipCodeId: skip });
      if (!res) return;
      live.current = res; setShown(res); setStatus(null);
      // PD-022 C: the QR holds the code itself; the customer scans it inside the Hatly app (My vouchers → Scan), no link or website.
      setQr(await QRCode.toDataURL(res.code, { margin: 1, width: 560, errorCorrectionLevel: 'M' }));
      codes.reload();
    } catch (e) { setError(apiErrorMessage(e, t('Could not show a new code.', 'تعذّر عرض كود جديد.'))); }
    finally { setBusy(false); }
  };

  // While a QR is on screen and not scanned yet, check every 3 seconds.
  useEffect(() => {
    if (!shown || claimed || dead) return;
    const id = shown.id;
    const timer = setInterval(async () => {
      try {
        const res = await apiClient.get(`/admin/promotions/codes/${id}`);
        const s = res.data.data as Status;
        if (s.claimed || s.withdrawn) { setStatus(s); reloadCodes.current(); }
      } catch { /* a missed check is retried in 3 s */ }
    }, 3000);
    return () => clearInterval(timer);
  }, [shown, claimed, dead]);

  // Closing the window (or leaving the page) with an unscanned QR on it switches that code off.
  const withdrawLive = useCallback(() => {
    const cur = live.current;
    live.current = null;
    if (cur) void send('post', `/admin/promotions/${promotion.id}/codes/${cur.id}/withdraw`, {}).catch(() => undefined);
  }, [promotion.id]);
  useEffect(() => {
    if (claimed || dead) live.current = null;
  }, [claimed, dead]);
  useEffect(() => () => withdrawLive(), [withdrawLive]);

  const close = () => { withdrawLive(); onClose(); };

  const downloadCsv = () => {
    const rows = codes.data ?? [];
    const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const csv = ['code,status,customer,claimed_at,used_at,expires_at,shown_at,shown_by,credit_spent_egp,credit_left_egp', ...rows.map((r) => [r.code, r.status, r.customerName, r.claimedAt, r.usedAt, r.expiresAt, r.shownAt, r.shownBy, r.creditSpentMinor == null ? '' : String(r.creditSpentMinor / 100), r.creditLeftMinor == null ? '' : String(r.creditLeftMinor / 100)].map(esc).join(','))].join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
    a.download = `vouchers-${promotion.name.replace(/[^A-Za-z0-9]+/g, '-')}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const label: Record<CodeRow['status'], [string, string, 'green' | 'blue' | 'gray' | 'orange']> = {
    USED: ['Used', 'استُخدمت', 'green'],
    CLAIMED: ['In the customer\'s account', 'في حساب العميل', 'blue'],
    SHOWN: ['On screen, not scanned yet', 'معروض ولم يُمسح بعد', 'orange'],
    WITHDRAWN: ['Not scanned (switched off)', 'لم يُمسح (أُوقف)', 'gray'],
    NOT_GIVEN: ['Not given yet', 'لم يُمنح بعد', 'gray'],
  };
  const given = (codes.data ?? []).filter((c) => c.status === 'CLAIMED' || c.status === 'USED').length;
  const limit = shown?.maxCodes ?? promotion.maxCodes ?? null;

  return (
    <Modal open wide title={t(`Vouchers — ${promotion.name}`, `القسائم — ${promotion.nameAr || promotion.name}`)} onClose={close}>
      <div className="space-y-4">
        <p className="text-sm text-gray-700" data-testid="voucher-given-count">
          {limit != null
            ? t(`Given to customers: ${num(given)} of ${num(limit)}`, `مُنحت لعملاء: ${num(given)} من ${num(limit)}`)
            : t(`Given to customers: ${num(given)} (no limit)`, `مُنحت لعملاء: ${num(given)} (بلا حد)`)}
        </p>

        {welcome && <p className="text-xs text-gray-600">{t('New customers get these automatically once verified by SMS code or by our team. You can also show the next code of the same pool here (it counts against the same number).', 'يحصل العملاء الجدد عليها تلقائيًا بعد التحقق برمز SMS أو عن طريق فريقنا. ويمكنك أيضًا عرض الكود التالي من نفس المجموعة هنا (يُحسب من نفس العدد).')}</p>}
        {(
          <div className="flex flex-col items-center gap-3 rounded-xl border border-gray-200 bg-white p-4 text-center">
            {!shown && (
              <p className="max-w-md text-sm text-gray-600">{t('Ask the customer to install the Hatly app and sign up. Then press "Show next code": they open My vouchers in the app, tap Scan and scan the QR (or type the code under it). The voucher appears in My vouchers.', 'اطلب من العميل تثبيت تطبيق هاتلي والتسجيل. ثم اضغط «عرض الكود التالي»: يفتح «قسائمي» في التطبيق ويضغط «مسح» ويمسح الرمز (أو يكتب الكود المكتوب تحته). تظهر القسيمة في «قسائمي».')}</p>
            )}
            {shown && qr && (
              <>
                <div className={`relative rounded-xl p-2 ${claimed ? 'bg-green-50' : 'bg-white'}`}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={qr} alt={shown.code} className={`h-64 w-64 sm:h-80 sm:w-80 ${claimed || dead ? 'opacity-20' : ''}`} data-testid="voucher-qr" />
                  {claimed && <span className="absolute inset-0 flex items-center justify-center text-6xl text-green-600" aria-hidden>✓</span>}
                </div>
                <p dir="ltr" className="font-mono text-xl font-bold tracking-wider">{shown.code}</p>
                {dead && !claimed
                  ? <p role="status" className="rounded-lg bg-amber-50 px-3 py-2 text-sm font-medium text-amber-800" data-testid="voucher-dead">
                      {status?.timedOut
                        ? t('This code was not used in time and no longer works. Show the next one.', 'لم يُستخدم هذا الكود في الوقت المحدد ولم يعد يعمل. اعرض التالي.')
                        : t('This code was switched off. Show the next one.', 'تم إيقاف هذا الكود. اعرض التالي.')}
                    </p>
                  : claimed
                  ? <p role="status" className="rounded-lg bg-green-50 px-3 py-2 text-sm font-medium text-green-800" data-testid="voucher-claimed">{t(`Added to ${status?.customerName ?? 'the customer'}'s account.`, `تمت إضافتها إلى حساب ${status?.customerName ?? 'العميل'}.`)}</p>
                  : <p role="status" className="text-sm text-gray-600">{t('Waiting for the customer to scan it in the Hatly app (My vouchers → Scan)…', 'بانتظار أن يمسحه العميل من تطبيق هاتلي («قسائمي» ← «مسح»)…')}</p>}
              </>
            )}
            <Button variant="primary" loading={busy} onClick={() => void next()} data-testid="voucher-next-qr">
              {!shown ? t('Show next code', 'عرض الكود التالي') : claimed || dead ? t('Next code', 'الكود التالي') : t('Skip — show another code', 'تخطٍّ — عرض كود آخر')}
            </Button>
          </div>
        )}
        {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}

        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-gray-800">{t('Codes', 'الأكواد')}</h3>
          <Button size="sm" onClick={downloadCsv} disabled={(codes.data ?? []).length === 0}>{t('Download list', 'تنزيل القائمة')}</Button>
        </div>
        <ul className="max-h-72 divide-y overflow-y-auto rounded-lg border border-gray-200">
          {(codes.data ?? []).length === 0 && <li className="px-3 py-4 text-center text-sm text-gray-500">{t('No vouchers given yet.', 'لم تُمنح قسائم بعد.')}</li>}
          {(codes.data ?? []).map((c) => {
            const [en, ar, tone] = label[c.status];
            return (
              <li key={c.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
                <span dir="ltr" className="font-mono">{c.code}</span>
                <Badge tone={tone}>{c.status === 'USED' && c.creditLeftMinor === 0 ? t('Used up', 'استُخدم بالكامل') : t(en, ar)}</Badge>
                {c.customerName && <span className="text-gray-700">{c.customerName}</span>}
                {c.creditSpentMinor != null && c.creditSpentMinor > 0 && (
                  <span className="text-xs text-gray-600" data-testid={`voucher-credit-${c.id}`}>
                    {t(`Spent ${money(c.creditSpentMinor)} · ${money(c.creditLeftMinor ?? 0)} left`, `صُرف ${money(c.creditSpentMinor)} · متبقٍ ${money(c.creditLeftMinor ?? 0)}`)}
                  </span>
                )}
                <span className="ms-auto text-xs text-gray-500">{dateTime(c.claimedAt ?? c.shownAt ?? '')}</span>
              </li>
            );
          })}
        </ul>
      </div>
    </Modal>
  );
}
