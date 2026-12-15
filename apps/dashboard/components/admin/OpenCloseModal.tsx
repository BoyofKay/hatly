'use client';

import { useEffect, useState } from 'react';
import { Modal } from '../ui';
import { getBranchesOpenSummary, setAllBranchesOpen } from '../../lib/api/admin-vendors';
import { getBusinessConfigValue, setBusinessConfigValue } from '../../lib/api/admin-business-config';
import { apiErrorMessage } from '../../lib/api/errors';
import { useLang } from '../../lib/ui/lang';
import { usePermissions } from '../../lib/ui/permissions';

/** The three customer services that used to be switched in Settings (owner 2026-12-15: moved here; unset = open). */
const SERVICES = [
  { key: 'HATLY_SERVICE_ENABLED', en: 'Hatly (Buy from a place)', ar: 'هاتلي من مكان', helpEn: 'Off: customers see it greyed out and cannot order it.', helpAr: 'عند الإيقاف تظهر للعملاء باللون الرمادي ولا يمكن طلبها.' },
  { key: 'WASALY_SERVICE_ENABLED', en: 'Wasaly (Deliver to a place)', ar: 'وصّلي لمكان', helpEn: 'Off: customers see it greyed out and cannot order it.', helpAr: 'عند الإيقاف تظهر للعملاء باللون الرمادي ولا يمكن طلبها.' },
  { key: 'STORE_CUSTOM_REQUESTS_ENABLED', en: 'Store custom requests (the Hatly bubble in stores)', ar: 'الطلبات المخصصة من المتاجر (فقاعة هاتلي)', helpEn: 'Off: customers cannot add a custom item to a store; store menus are not affected.', helpAr: 'عند الإيقاف لا يمكن إضافة طلب مخصص لمتجر؛ ولا تتأثر قوائم المتاجر.' },
] as const;

function Switch({ on, disabled, onClick, testId, label }: { on: boolean; disabled?: boolean; onClick: () => void; testId: string; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={onClick} data-testid={testId}
      className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${on ? 'bg-green-600' : 'bg-gray-300'}`}>
      <span className={`inline-block h-5 w-5 rounded-full bg-white shadow transition-transform ${on ? 'translate-x-6 rtl:-translate-x-6' : 'translate-x-1 rtl:-translate-x-1'}`} />
    </button>
  );
}

/**
 * Owner 2026-12-15: one place to open / close everything customers can order — every store at once, and the Hatly, Wasaly and store
 * custom-request services. Each switch saves at once. A single store is still opened / closed on its own page.
 */
export function OpenCloseModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useLang();
  const { can } = usePermissions();
  const canStores = can('OPEN_CLOSE_VENDOR_BRANCHES');
  const canServices = can('MANAGE_BUSINESS_CONFIG');
  const [stores, setStores] = useState<{ active: number; open: number } | null>(null);
  const [services, setServices] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setNotice(null);
    if (canStores) getBranchesOpenSummary().then(setStores).catch((e) => setError(apiErrorMessage(e, t('Could not load.', 'تعذّر التحميل.'))));
    if (canServices) {
      Promise.all(SERVICES.map(async (s) => [s.key, (await getBusinessConfigValue<boolean>(s.key)) !== false] as const))
        .then((pairs) => setServices(Object.fromEntries(pairs)))
        .catch((e) => setError(apiErrorMessage(e, t('Could not load.', 'تعذّر التحميل.'))));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, canStores, canServices]);

  const allOpen = !!stores && stores.active > 0 && stores.open === stores.active;

  async function toggleStores() {
    if (!stores || busy) return;
    const next = !allOpen;
    const question = next
      ? t(`Open all ${stores.active} active stores now?`, `فتح كل المتاجر المفعّلة (${stores.active}) الآن؟`)
      : t(`Close all ${stores.active} active stores now? Customers will see them greyed out; orders already placed carry on.`, `إغلاق كل المتاجر المفعّلة (${stores.active}) الآن؟ سيراها العملاء باللون الرمادي؛ والطلبات القائمة تستمر.`);
    if (!window.confirm(question)) return;
    setBusy('stores'); setError(null); setNotice(null);
    try {
      const r = await setAllBranchesOpen(next);
      setStores({ active: r.active, open: r.open });
      setNotice(next ? t(`Opened ${r.changed} store branch(es).`, `تم فتح ${r.changed} فرع.`) : t(`Closed ${r.changed} store branch(es).`, `تم إغلاق ${r.changed} فرع.`));
    } catch (e) {
      setError(apiErrorMessage(e, t('Could not update the stores.', 'تعذّر تحديث المتاجر.')));
    } finally { setBusy(null); }
  }

  async function toggleService(key: string) {
    if (busy || services[key] === undefined) return;
    const next = !services[key];
    setBusy(key); setError(null); setNotice(null);
    try {
      await setBusinessConfigValue(key, next);
      setServices((s) => ({ ...s, [key]: next }));
    } catch (e) {
      setError(apiErrorMessage(e, t('Could not save.', 'تعذّر الحفظ.')));
    } finally { setBusy(null); }
  }

  return (
    <Modal open={open} title={t('Open / close', 'فتح / إغلاق')} onClose={onClose}>
      <ul className="divide-y divide-gray-100" data-testid="open-close-modal">
        {canStores && (
          <li className="flex items-center gap-3 py-3">
            <div className="min-w-0 flex-1">
              <p className="font-medium">{t('All stores', 'كل المتاجر')}</p>
              <p className="text-xs text-gray-500" data-testid="open-close-stores-count">
                {stores ? t(`${stores.open} of ${stores.active} active stores open. Each store can still be opened or closed on its own page.`, `${stores.open} من ${stores.active} متجرًا مفعّلًا مفتوح. ويمكن فتح أو إغلاق كل متجر من صفحته.`) : '…'}
              </p>
            </div>
            <Switch on={allOpen} disabled={!stores || stores.active === 0 || busy !== null} onClick={() => void toggleStores()} testId="open-close-stores" label={t('All stores', 'كل المتاجر')} />
          </li>
        )}
        {canServices && SERVICES.map((s) => (
          <li key={s.key} className="flex items-center gap-3 py-3">
            <div className="min-w-0 flex-1">
              <p className="font-medium">{t(s.en, s.ar)}</p>
              <p className="text-xs text-gray-500">{t(s.helpEn, s.helpAr)} {t('Orders already placed carry on.', 'الطلبات القائمة تستمر.')}</p>
            </div>
            <Switch on={services[s.key] === true} disabled={services[s.key] === undefined || busy !== null} onClick={() => void toggleService(s.key)} testId={`open-close-${s.key}`} label={t(s.en, s.ar)} />
          </li>
        ))}
      </ul>
      {notice && <p role="status" className="mt-2 text-sm text-green-700">{notice}</p>}
      {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
    </Modal>
  );
}
