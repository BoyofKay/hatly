'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Badge, Button, ErrorState, FilterChips, useToast } from '../../components/ui';
import { send, useApi } from '../../lib/ui/api';
import { apiErrorMessage } from '../../lib/api/errors';
import { useLang } from '../../lib/ui/lang';
import { hatlyLabel } from '../../lib/staff/hatly-label';

interface Alert {
  id: string; kind: 'SHARED_DEVICE' | 'CODE_GUESSING' | 'BUDGET_BURN' | 'USE_THEN_CANCEL'; customerId: string | null; customerName: string | null;
  promotionId: string | null; promotionName: string | null; promotionKind?: string | null; details: Record<string, any>; occurrences: number; firstSeenAt: string; lastSeenAt: string;
  status: 'OPEN' | 'DISMISSED' | 'ACTIONED'; resolvedByName: string | null; resolvedAt: string | null; note: string | null;
}

/**
 * Promo alerts (owner decision 2026-12-04, "important to have"): signs of promotion abuse for staff to look at — one phone with several
 * accounts, someone trying many codes, a campaign close to its budget or limit, a customer who keeps cancelling orders that used a deal.
 * Alerts never block anyone by themselves; staff decide (verify / remove verification / block / pause the promotion) and close the alert.
 */
export function PromoAlerts() {
  const { locale, t, dateTime, money } = useLang();
  const toast = useToast();
  const [status, setStatus] = useState<'OPEN' | 'DISMISSED' | 'ACTIONED'>('OPEN');
  const list = useApi<Alert[]>('/admin/promotions/alerts', { status }, { refreshInterval: 60_000 });
  const openList = useApi<Alert[]>('/admin/promotions/alerts', { status: 'OPEN' }, { refreshInterval: 60_000 });
  const [busy, setBusy] = useState<string | null>(null);

  const what = (a: Alert): [string, string, string, string] => {
    const d = a.details ?? {};
    switch (a.kind) {
      case 'SHARED_DEVICE':
        return ['One phone, several accounts', 'هاتف واحد بعدة حسابات', `Accounts on the same phone: ${d.accountsOnThisPhone ?? '3 or more'}. Check them before verifying (new-customer deals go to one account per phone).`, `عدد الحسابات على نفس الهاتف: ${d.accountsOnThisPhone ?? '3 أو أكثر'}. راجعها قبل التحقق (عروض العملاء الجدد لحساب واحد لكل هاتف).`];
      case 'CODE_GUESSING':
        return ['Many wrong codes', 'أكواد خاطئة كثيرة', `Wrong codes in one hour: ${d.wrongCodesInHour ?? 10}, from the same ${d.by === 'NETWORK' ? 'network' : d.by === 'PHONE' ? 'phone' : 'customer'}. Code entry is blocked for an hour automatically.`, `أكواد خاطئة خلال ساعة: ${d.wrongCodesInHour ?? 10} من ${d.by === 'NETWORK' ? 'نفس الشبكة' : d.by === 'PHONE' ? 'نفس الهاتف' : 'نفس العميل'}. يُمنع إدخال الأكواد من هذا المصدر لمدة ساعة تلقائيًا.`];
      case 'BUDGET_BURN':
        return ['Campaign at 80% of its limit', 'الحملة وصلت إلى 80% من حدها', `Discount given ${money(d.discountGivenMinor)}${d.budgetCapMinor != null ? ` of ${money(d.budgetCapMinor)}` : ''}; uses ${d.usesCount}${d.totalUsesLimit != null ? ` of ${d.totalUsesLimit}` : ''}. Raise the limit or let it end.`, `الخصم المُقدَّم ${money(d.discountGivenMinor)}${d.budgetCapMinor != null ? ` من ${money(d.budgetCapMinor)}` : ''}؛ الاستخدامات ${d.usesCount}${d.totalUsesLimit != null ? ` من ${d.totalUsesLimit}` : ''}. ارفع الحد أو اتركها تنتهي.`];
      case 'USE_THEN_CANCEL':
        return ['Deals used, orders cancelled', 'عروض مستخدمة وطلبات ملغاة', `Orders that used a deal and were then cancelled in the last 30 days: ${d.cancelledWithDealIn30Days ?? 3}. Check who cancelled them — a store rejection or our team's cancellation is not the customer's fault.`, `طلبات استُخدم فيها عرض ثم أُلغيت خلال آخر 30 يومًا: ${d.cancelledWithDealIn30Days ?? 3}. راجع من ألغاها — رفض المتجر أو إلغاء فريقنا ليس خطأ العميل.`];
    }
  };

  const resolve = async (a: Alert, to: 'DISMISSED' | 'ACTIONED') => {
    const note = window.prompt(t('Note (what you checked or did):', 'ملاحظة (ما الذي راجعته أو فعلته):'));
    if (note === null) return; // cancelled: the alert stays open
    setBusy(a.id);
    try { await send('post', `/admin/promotions/alerts/${a.id}/resolve`, { status: to, note }); toast.push('success', t('Alert closed.', 'تم إغلاق التنبيه.')); list.reload(); }
    catch (e) { toast.push('error', apiErrorMessage(e, t('Could not close the alert.', 'تعذّر إغلاق التنبيه.'))); }
    finally { setBusy(null); }
  };

  return (
    <div className="max-w-5xl space-y-4" data-testid="promo-alerts">
      <div>
        <h2 className="text-lg font-semibold text-gray-900">{t('Alerts', 'التنبيهات')}</h2>
        <p className="text-sm text-gray-600">{t('Signs of promotion abuse. Alerts block nobody: look, decide, then close the alert with a note.', 'مؤشرات إساءة استخدام العروض. التنبيهات لا تمنع أحدًا: راجع وقرّر ثم أغلق التنبيه بملاحظة.')}</p>
      </div>
      <FilterChips
        testId="alert-status"
        value={status}
        onChange={(s) => setStatus(s as typeof status)}
        options={[
          { id: 'OPEN', label: t('Open', 'مفتوحة'), count: openList.data?.length ?? null },
          { id: 'ACTIONED', label: t('Acted on', 'تم التصرف') },
          { id: 'DISMISSED', label: t('Dismissed', 'تم التجاهل') },
        ]}
      />
      {list.error && <ErrorState message={list.error} status={list.status} onRetry={list.reload} />}
      {list.data && list.data.length === 0 && <p className="rounded-xl bg-gray-50 px-4 py-8 text-center text-sm text-gray-500">{t('No alerts.', 'لا توجد تنبيهات.')}</p>}
      <ul className="space-y-2">
        {(list.data ?? []).map((a) => {
          const [en, ar, den, dar] = what(a);
          return (
            <li key={a.id} data-testid={`alert-${a.id}`} className="rounded-xl border border-gray-200 bg-white p-3">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <Badge tone={a.kind === 'BUDGET_BURN' ? 'orange' : 'red'}>{t(en, ar)}</Badge>
                {a.occurrences > 1 && <span className="text-xs text-gray-500">{t(`times seen: ${a.occurrences}`, `عدد مرات التكرار: ${a.occurrences}`)}</span>}
                <span className="text-xs text-gray-500">{dateTime(a.lastSeenAt)}</span>
                {a.customerId && <Link href={`/customers/${a.customerId}`} className="text-sm font-medium text-hatly-orangeDark hover:underline"><bdi>{a.customerName ?? t('Customer', 'العميل')}</bdi></Link>}
                {a.promotionId && <Link href={a.promotionKind === 'VOUCHER' ? '/vouchers' : '/promotions'} className="text-sm font-medium text-hatly-orangeDark hover:underline"><bdi>{a.promotionName}</bdi></Link>}
              </div>
              <p className="mt-1 text-sm text-gray-700">{t(den, dar)}</p>
              {a.status !== 'OPEN' && <p className="mt-1 text-xs text-gray-500">{hatlyLabel(a.resolvedByName, locale)} · {dateTime(a.resolvedAt)}{a.note ? ` — ${a.note}` : ''}</p>}
              {a.status === 'OPEN' && (
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button size="sm" variant="primary" disabled={busy === a.id} onClick={() => resolve(a, 'ACTIONED')}>{t('Done — I acted on it', 'تم — اتخذت إجراءً')}</Button>
                  <Button size="sm" disabled={busy === a.id} onClick={() => resolve(a, 'DISMISSED')}>{t('Nothing wrong — dismiss', 'لا مشكلة — تجاهل')}</Button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
