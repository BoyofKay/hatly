'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Badge, Button, ErrorState, Pagination, PageHeader, usePaging, useToast } from '../../../../components/ui';
import { send, useApi } from '../../../../lib/ui/api';
import { apiErrorMessage } from '../../../../lib/api/errors';
import { useLang } from '../../../../lib/ui/lang';

interface Row {
  id: string; fullName: string; phone: string; createdAt: string; isActive: boolean; orders: number;
  promoVerifiedAt: string | null; promoVerificationMethod: string | null; deviceCheckWaived: boolean; accountsOnSameDevice: number;
  /** V6 (PD-034): how the customer was verified. */
  verifiedBy?: 'SMS' | 'OPS_CALL' | 'FIELD_SALES' | 'HISTORY' | null;
  /** V6: "Remove verification" is offered only where it works (not for an SMS code). */
  canRemoveVerification?: boolean;
}

interface BulkResult { verified: number; vouchersGiven: number; skipped: Array<{ id: string; reason: string }> }

/** At most 100 at once (V7); one page is at most 50 here. */
const BULK_MAX = 100;

/**
 * PD-034 (owner decisions 2026-12-11): customers are verified by SMS code (Google Firebase, when the switch is on) or by our team.
 *  V4 "Verified (called)" also marks the phone verified; "met in person" gives deals only.
 *  V6 each row says how the customer was verified; "Remove verification" is shown only where it works (not for an SMS code).
 *  V7 tick boxes and "Select all on this page" (up to 100); rows that share a phone with other accounts are never selected by
 *     "select all". Each customer is handled on its own, every verification is audited, and a summary is shown afterwards.
 *
 * Owner decision 2026-12-04 (PD-020): SMS verification is off, so operations call each new sign-up and press "Verified". Only verified
 * customers get deals meant for new accounts (welcome deals, first-orders deals, sign-up vouchers). "Other accounts on this phone" flags
 * one phone used for several accounts; a phone that really changed hands can be cleared with "Allow this phone".
 */
export default function VerifySignupsPage() {
  const { t, dateTime } = useLang();
  const toast = useToast();
  const [status, setStatus] = useState<'PENDING' | 'VERIFIED'>('PENDING');
  const { page, setPage, limit } = usePaging(status, 50);
  const list = useApi<Row[]>('/admin/customers/promo-verification', { status, page, limit }, { refreshInterval: 60_000 });
  const [busy, setBusy] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [summary, setSummary] = useState<string | null>(null);
  const rows = list.data ?? [];
  const selectable = rows.filter((r) => !r.promoVerifiedAt && r.verifiedBy == null);
  // "Select all on this page" never picks a row whose phone is shared with other accounts (unless that phone was allowed).
  const selectAllIds = selectable.filter((r) => !(r.accountsOnSameDevice > 0 && !r.deviceCheckWaived)).map((r) => r.id).slice(0, BULK_MAX);
  const toggle = (id: string) => setSelected((cur) => { const n = new Set(cur); if (n.has(id)) n.delete(id); else if (n.size < BULK_MAX) n.add(id); return n; });

  const skipText = (reason: string) =>
    reason === 'ALREADY_VERIFIED' ? t('already verified', 'تم التحقق منه سابقًا')
      : reason === 'NOT_FOUND' ? t('not found', 'غير موجود')
        : t('could not be verified', 'تعذّر التحقق');

  const bulk = async (method: 'OPS_CALL' | 'FIELD_SALES') => {
    const ids = [...selected];
    if (ids.length === 0) return;
    setBusy('bulk'); setSummary(null);
    try {
      const res = await send<BulkResult>('post', '/admin/customers/promo-verification/bulk', { ids, method });
      const reasons = Object.entries((res?.skipped ?? []).reduce<Record<string, number>>((m, x) => ({ ...m, [x.reason]: (m[x.reason] ?? 0) + 1 }), {}))
        .map(([r, n]) => `${n} ${skipText(r)}`).join(t(', ', '، '));
      const skippedN = res?.skipped?.length ?? 0;
      setSummary(t(
        `${res?.verified ?? 0} verified, ${res?.vouchersGiven ?? 0} welcome vouchers given, ${skippedN} skipped${skippedN ? ` (${reasons})` : ''}.`,
        `تم التحقق من ${res?.verified ?? 0}، ومُنحت ${res?.vouchersGiven ?? 0} قسيمة ترحيب، وتم تخطي ${skippedN}${skippedN ? ` (${reasons})` : ''}.`,
      ));
      setSelected(new Set());
      list.reload();
    } catch (e) { toast.push('error', apiErrorMessage(e, t('The change was refused.', 'لم يتم قبول التغيير.'))); }
    finally { setBusy(null); }
  };

  const verifiedByText = (r: Row) => {
    switch (r.verifiedBy ?? (r.promoVerificationMethod === 'FIELD_SALES' ? 'FIELD_SALES' : r.promoVerifiedAt ? 'OPS_CALL' : null)) {
      case 'SMS': return t('by SMS code', 'بكود SMS');
      case 'OPS_CALL': return t('by call', 'باتصال هاتفي');
      case 'FIELD_SALES': return t('in person (deals only)', 'مقابلة شخصية (العروض فقط)');
      case 'HISTORY': return t('from order history', 'من سجل الطلبات');
      default: return '';
    }
  };

  const act = async (id: string, path: string, body: unknown, ok: [string, string]) => {
    setBusy(id);
    try {
      const res = await send<{ welcomeVouchers?: string[] }>('post', `/admin/customers/${id}/${path}`, body);
      const given = res?.welcomeVouchers?.length ?? 0;
      toast.push('success', given > 0 ? t(`${ok[0]} A welcome voucher was given (it shows in the customer's app).`, `${ok[1]} تم منح قسيمة ترحيب (تظهر في تطبيق العميل).`) : t(ok[0], ok[1]));
      list.reload();
    }
    catch (e) { toast.push('error', apiErrorMessage(e, t('The change was refused.', 'لم يتم قبول التغيير.'))); }
    finally { setBusy(null); }
  };

  return (
    <div className="max-w-5xl space-y-4" data-testid="verify-signups">
      <PageHeader
        title={t('New sign-ups to verify', 'تسجيلات جديدة للتحقق')}
        subtitle={t('Customers are verified by SMS code or by our team. Call the customer on the number shown; when they answer and confirm their name, press Verified: they can then get deals for new customers. Accounts that share a phone with other accounts are marked — check before verifying.',
          'يتم التحقق من العملاء برمز SMS أو عن طريق فريقنا. اتصل بالعميل على الرقم الظاهر؛ عندما يرد ويؤكد اسمه اضغط «تم التحقق»: يمكنه بعدها الحصول على عروض العملاء الجدد. الحسابات التي تشترك في نفس الهاتف مع حسابات أخرى مُعلَّمة — تأكد قبل التحقق.')}
      />
      <div className="flex gap-2">
        {(['PENDING', 'VERIFIED'] as const).map((s) => (
          <Button key={s} size="sm" variant={status === s ? 'primary' : 'secondary'} onClick={() => { setStatus(s); setPage(1); setSelected(new Set()); setSummary(null); }}>
            {s === 'PENDING' ? t('To verify', 'بانتظار التحقق') : t('Verified', 'تم التحقق')}
          </Button>
        ))}
      </div>
      {status === 'PENDING' && selectable.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-gray-200 bg-gray-50 px-3 py-2" data-testid="verify-bulk-bar">
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" data-testid="verify-select-all"
              checked={selectAllIds.length > 0 && selectAllIds.every((id) => selected.has(id))}
              onChange={(e) => setSelected(e.target.checked ? new Set(selectAllIds) : new Set())} />
            {t('Select all on this page', 'تحديد الكل في هذه الصفحة')}
          </label>
          <span className="text-xs text-gray-500">{t(`${selected.size} selected · accounts sharing a phone are not included in "select all"`, `${selected.size} محدد · الحسابات التي تشترك في هاتف لا تُحدَّد مع «تحديد الكل»`)}</span>
          <Button size="sm" variant="primary" disabled={selected.size === 0 || busy === 'bulk'} onClick={() => bulk('OPS_CALL')} data-testid="verify-bulk-call">{t('Verified (called)', 'تم التحقق (اتصال)')}</Button>
          <Button size="sm" disabled={selected.size === 0 || busy === 'bulk'} onClick={() => bulk('FIELD_SALES')}>{t('Verified (met in person)', 'تم التحقق (مقابلة شخصية)')}</Button>
        </div>
      )}
      {summary && <p role="status" className="rounded-xl bg-green-50 px-3 py-2 text-sm text-green-800" data-testid="verify-bulk-summary">{summary}</p>}
      {list.error && <ErrorState message={list.error} status={list.status} onRetry={list.reload} />}
      {list.data && list.data.length === 0 && <p className="rounded-xl bg-gray-50 px-4 py-8 text-center text-sm text-gray-500">{status === 'PENDING' ? t('Nobody is waiting.', 'لا أحد بانتظار التحقق.') : t('No verified customers yet.', 'لا يوجد عملاء تم التحقق منهم بعد.')}</p>}
      <ul className="space-y-2">
        {rows.map((r) => (
          <li key={r.id} data-testid={`verify-${r.id}`} className={`rounded-xl border p-3 ${r.accountsOnSameDevice > 0 && !r.deviceCheckWaived ? 'border-red-200 bg-red-50' : 'border-gray-200 bg-white'}`}>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              {status === 'PENDING' && !r.promoVerifiedAt && r.verifiedBy == null && (
                <input type="checkbox" aria-label={t(`Select ${r.fullName}`, `تحديد ${r.fullName}`)} data-testid={`verify-select-${r.id}`}
                  checked={selected.has(r.id)} onChange={() => toggle(r.id)} />
              )}
              <Link href={`/customers/${r.id}`} className="font-semibold text-gray-900 hover:underline"><bdi>{r.fullName}</bdi></Link>
              <a href={`tel:${r.phone}`} dir="ltr" className="text-sm text-hatly-orangeDark">{r.phone}</a>
              <span className="text-xs text-gray-500">{t('signed up', 'سجّل')} {dateTime(r.createdAt)} · {t(`orders: ${r.orders}`, `الطلبات: ${r.orders}`)}</span>
              {!r.isActive && <Badge tone="gray">{t('Blocked', 'محظور')}</Badge>}
              {r.accountsOnSameDevice > 0 && (
                <Badge tone={r.deviceCheckWaived ? 'gray' : 'red'}>
                  {t(`Other accounts on this phone: ${r.accountsOnSameDevice}`, `حسابات أخرى على هذا الهاتف: ${r.accountsOnSameDevice}`)}{r.deviceCheckWaived ? t(' · allowed', ' · مسموح') : ''}
                </Badge>
              )}
              {(r.promoVerifiedAt || r.verifiedBy) && <Badge tone="green">{t('Verified', 'تم التحقق')}{verifiedByText(r) ? ` · ${verifiedByText(r)}` : ''}</Badge>}
            </div>
            <div className="mt-2 flex flex-wrap gap-2">
              {!r.promoVerifiedAt && r.verifiedBy == null ? (
                <>
                  <Button size="sm" variant="primary" disabled={busy === r.id} onClick={() => act(r.id, 'promo-verification', { verified: true, method: 'OPS_CALL' }, ['Verified.', 'تم التحقق.'])}>{t('Verified (called)', 'تم التحقق (اتصال)')}</Button>
                  <Button size="sm" disabled={busy === r.id} onClick={() => act(r.id, 'promo-verification', { verified: true, method: 'FIELD_SALES' }, ['Verified.', 'تم التحقق.'])}>{t('Verified (met in person)', 'تم التحقق (مقابلة شخصية)')}</Button>
                </>
              ) : r.canRemoveVerification !== false ? (
                <Button size="sm" disabled={busy === r.id} onClick={() => act(r.id, 'promo-verification', { verified: false }, ['Verification removed.', 'تم إلغاء التحقق.'])}>{t('Remove verification', 'إلغاء التحقق')}</Button>
              ) : (
                <span className="text-xs text-gray-500">{t('Verified by SMS code: it cannot be removed here.', 'تم التحقق بكود SMS: لا يمكن إلغاؤه من هنا.')}</span>
              )}
              {r.accountsOnSameDevice > 0 && (
                <Button size="sm" disabled={busy === r.id} onClick={() => act(r.id, 'promo-device-waiver', { waived: !r.deviceCheckWaived }, r.deviceCheckWaived ? ['Phone check restored.', 'تمت إعادة تفعيل فحص الهاتف.'] : ['Phone allowed.', 'تم السماح بالهاتف.'])}>
                  {r.deviceCheckWaived ? t('Restore phone check', 'إعادة تفعيل فحص الهاتف') : t('Allow this phone (it changed hands)', 'السماح بهذا الهاتف (تغيّر مالكه)')}
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>
      <Pagination page={page} limit={limit} total={(list.meta as any)?.total ?? 0} onPage={setPage} />
    </div>
  );
}
