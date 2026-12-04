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
}

/**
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
        subtitle={t('Call the customer on the number shown. When they answer and confirm their name, press Verified: they can then get deals for new customers. Accounts that share a phone with other accounts are marked — check before verifying.',
          'اتصل بالعميل على الرقم الظاهر. عندما يرد ويؤكد اسمه اضغط «تم التحقق»: يمكنه بعدها الحصول على عروض العملاء الجدد. الحسابات التي تشترك في نفس الهاتف مع حسابات أخرى مُعلَّمة — تأكد قبل التحقق.')}
      />
      <div className="flex gap-2">
        {(['PENDING', 'VERIFIED'] as const).map((s) => (
          <Button key={s} size="sm" variant={status === s ? 'primary' : 'secondary'} onClick={() => { setStatus(s); setPage(1); }}>
            {s === 'PENDING' ? t('To verify', 'بانتظار التحقق') : t('Verified', 'تم التحقق')}
          </Button>
        ))}
      </div>
      {list.error && <ErrorState message={list.error} status={list.status} onRetry={list.reload} />}
      {list.data && list.data.length === 0 && <p className="rounded-xl bg-gray-50 px-4 py-8 text-center text-sm text-gray-500">{status === 'PENDING' ? t('Nobody is waiting.', 'لا أحد بانتظار التحقق.') : t('No verified customers yet.', 'لا يوجد عملاء تم التحقق منهم بعد.')}</p>}
      <ul className="space-y-2">
        {(list.data ?? []).map((r) => (
          <li key={r.id} data-testid={`verify-${r.id}`} className={`rounded-xl border p-3 ${r.accountsOnSameDevice > 0 && !r.deviceCheckWaived ? 'border-red-200 bg-red-50' : 'border-gray-200 bg-white'}`}>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <Link href={`/customers/${r.id}`} className="font-semibold text-gray-900 hover:underline"><bdi>{r.fullName}</bdi></Link>
              <a href={`tel:${r.phone}`} dir="ltr" className="text-sm text-hatly-orangeDark">{r.phone}</a>
              <span className="text-xs text-gray-500">{t('signed up', 'سجّل')} {dateTime(r.createdAt)} · {t(`orders: ${r.orders}`, `الطلبات: ${r.orders}`)}</span>
              {!r.isActive && <Badge tone="gray">{t('Blocked', 'محظور')}</Badge>}
              {r.accountsOnSameDevice > 0 && (
                <Badge tone={r.deviceCheckWaived ? 'gray' : 'red'}>
                  {t(`Other accounts on this phone: ${r.accountsOnSameDevice}`, `حسابات أخرى على هذا الهاتف: ${r.accountsOnSameDevice}`)}{r.deviceCheckWaived ? t(' · allowed', ' · مسموح') : ''}
                </Badge>
              )}
              {r.promoVerifiedAt && <Badge tone="green">{t('Verified', 'تم التحقق')}{r.promoVerificationMethod === 'FIELD_SALES' ? ` · ${t('in person', 'مقابلة شخصية')}` : r.promoVerificationMethod === 'OPS_CALL' ? ` · ${t('by call', 'باتصال')}` : ''}</Badge>}
            </div>
            <div className="mt-2 flex flex-wrap gap-2">
              {!r.promoVerifiedAt ? (
                <>
                  <Button size="sm" variant="primary" disabled={busy === r.id} onClick={() => act(r.id, 'promo-verification', { verified: true, method: 'OPS_CALL' }, ['Verified.', 'تم التحقق.'])}>{t('Verified (called)', 'تم التحقق (اتصال)')}</Button>
                  <Button size="sm" disabled={busy === r.id} onClick={() => act(r.id, 'promo-verification', { verified: true, method: 'FIELD_SALES' }, ['Verified.', 'تم التحقق.'])}>{t('Verified (met in person)', 'تم التحقق (مقابلة شخصية)')}</Button>
                </>
              ) : (
                <Button size="sm" disabled={busy === r.id} onClick={() => act(r.id, 'promo-verification', { verified: false }, ['Verification removed.', 'تم إلغاء التحقق.'])}>{t('Remove verification', 'إلغاء التحقق')}</Button>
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
