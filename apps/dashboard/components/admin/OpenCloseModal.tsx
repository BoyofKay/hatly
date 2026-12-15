'use client';

import { useEffect, useMemo, useState } from 'react';
import { Modal } from '../ui';
import { closeVendorBranch, getBranchesOpenSummary, openVendorBranch, setStoresPaused, type StoresOpenSummary } from '../../lib/api/admin-vendors';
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

function Switch({ on, disabled, onClick, testId, label, danger }: { on: boolean; disabled?: boolean; onClick: () => void; testId: string; label: string; danger?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={onClick} data-testid={testId}
      className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${on ? (danger ? 'bg-red-600' : 'bg-green-600') : 'bg-gray-300'}`}>
      <span className={`inline-block h-5 w-5 rounded-full bg-white shadow transition-transform ${on ? 'translate-x-6 rtl:-translate-x-6' : 'translate-x-1 rtl:-translate-x-1'}`} />
    </button>
  );
}

/**
 * Owner 2026-12-15 (PD-049): one place to open / close everything customers can order.
 * - "Pause all stores" is a separate global switch: it never changes a store's own open / closed switch, so resuming brings every
 *   store back exactly as it was (a store closed on purpose stays closed).
 * - The store list below has each store's own switch (the same one as on the store page); changes made while paused take effect
 *   when the pause ends.
 * - The Hatly, Wasaly and store custom-request services (moved here from Settings; unset = on).
 * Each switch saves at once.
 */
export function OpenCloseModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t, locale } = useLang();
  const { can } = usePermissions();
  const canStores = can('OPEN_CLOSE_VENDOR_BRANCHES');
  const canServices = can('MANAGE_BUSINESS_CONFIG');
  const [stores, setStores] = useState<StoresOpenSummary | null>(null);
  const [listOpen, setListOpen] = useState(false);
  const [q, setQ] = useState('');
  const [services, setServices] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setQ('');
    if (canStores) getBranchesOpenSummary().then(setStores).catch((e) => setError(apiErrorMessage(e, t('Could not load.', 'تعذّر التحميل.'))));
    if (canServices) {
      Promise.all(SERVICES.map(async (s) => [s.key, (await getBusinessConfigValue<boolean>(s.key)) !== false] as const))
        .then((pairs) => setServices(Object.fromEntries(pairs)))
        .catch((e) => setError(apiErrorMessage(e, t('Could not load.', 'تعذّر التحميل.'))));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, canStores, canServices]);

  const storeName = (b: StoresOpenSummary['branches'][number]) => {
    const vendor = locale === 'ar' && b.vendorNameAr ? b.vendorNameAr : b.vendorName;
    return b.branchName && b.branchName !== b.vendorName ? `${vendor} — ${b.branchName}` : vendor;
  };
  const shown = useMemo(() => {
    const list = stores?.branches ?? [];
    const needle = q.trim().toLowerCase();
    if (!needle) return list;
    return list.filter((b) => `${b.vendorName} ${b.vendorNameAr ?? ''} ${b.branchName}`.toLowerCase().includes(needle));
  }, [stores, q]);

  async function togglePause() {
    if (!stores || busy) return;
    const next = !stores.paused;
    const question = next
      ? t('Pause all stores now? Customers will see every store closed. Each store keeps its own open / closed switch, so resuming brings them back exactly as they are now. Orders already placed carry on.',
          'إيقاف كل المتاجر مؤقتًا الآن؟ سيرى العملاء كل المتاجر مغلقة. ويحتفظ كل متجر بحالته (مفتوح / مغلق)، فعند الاستئناف يعود كما هو الآن. والطلبات القائمة تستمر.')
      : t(`Resume all stores? The ${stores.open} store(s) switched open will open to customers again; the others stay closed.`,
          `استئناف كل المتاجر؟ ستُفتح للعملاء المتاجر المفتوحة (${stores.open})؛ وتبقى الأخرى مغلقة.`);
    if (!window.confirm(question)) return;
    setBusy('pause'); setError(null);
    try {
      setStores(await setStoresPaused(next));
    } catch (e) {
      setError(apiErrorMessage(e, t('Could not update the stores.', 'تعذّر تحديث المتاجر.')));
    } finally { setBusy(null); }
  }

  async function toggleStore(id: string, isOpen: boolean) {
    if (busy) return;
    setBusy(id); setError(null);
    try {
      const updated = isOpen ? await closeVendorBranch(id) : await openVendorBranch(id);
      setStores((s) => {
        if (!s) return s;
        const branches = s.branches.map((b) => (b.id === id ? { ...b, isOpen: updated.isOpen } : b));
        return { ...s, branches, open: branches.filter((b) => b.isOpen).length };
      });
    } catch (e) {
      setError(apiErrorMessage(e, t('Could not update the store.', 'تعذّر تحديث المتجر.')));
    } finally { setBusy(null); }
  }

  async function toggleService(key: string) {
    if (busy || services[key] === undefined) return;
    const next = !services[key];
    setBusy(key); setError(null);
    try {
      await setBusinessConfigValue(key, next);
      setServices((s) => ({ ...s, [key]: next }));
    } catch (e) {
      setError(apiErrorMessage(e, t('Could not save.', 'تعذّر الحفظ.')));
    } finally { setBusy(null); }
  }

  return (
    <Modal open={open} title={t('Open / close', 'فتح / إغلاق')} onClose={onClose}>
      <div data-testid="open-close-modal">
        {canStores && (
          <>
            <div className="flex items-center gap-3 py-3">
              <div className="min-w-0 flex-1">
                <p className="font-medium">{t('Pause all stores', 'إيقاف كل المتاجر مؤقتًا')}</p>
                <p className="text-xs text-gray-500">{t('Closes every store for customers without changing each store’s own switch. Turn it off to bring every store back as it was.', 'يغلق كل المتاجر أمام العملاء دون تغيير حالة كل متجر. وعند إيقافه تعود كل المتاجر كما كانت.')}</p>
              </div>
              <Switch on={!!stores?.paused} danger disabled={!stores || busy !== null} onClick={() => void togglePause()} testId="open-close-pause" label={t('Pause all stores', 'إيقاف كل المتاجر مؤقتًا')} />
            </div>
            {stores?.paused && (
              <p role="status" className="mb-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm font-medium text-red-800" data-testid="open-close-paused-banner">
                {t('All stores are paused: customers cannot order from any store. Store switches below take effect when you resume.', 'كل المتاجر متوقفة مؤقتًا: لا يمكن للعملاء الطلب من أي متجر. وتُطبَّق تغييرات المتاجر أدناه عند الاستئناف.')}
              </p>
            )}
            <div className="border-t border-gray-100">
              <button type="button" onClick={() => setListOpen((v) => !v)} aria-expanded={listOpen} data-testid="open-close-stores-toggle"
                className="flex w-full items-center gap-2 py-3 text-start font-medium">
                <span aria-hidden className={`inline-block transition-transform ${listOpen ? 'rotate-90' : 'rtl:rotate-180'}`}>›</span>
                <span className="flex-1" data-testid="open-close-stores-count">
                  {stores ? t(`Stores (${stores.open} of ${stores.active} open)`, `المتاجر (${stores.open} من ${stores.active} مفتوح)`) : t('Stores', 'المتاجر')}
                </span>
              </button>
              {listOpen && stores && (
                <div className="pb-2">
                  {stores.branches.length > 6 && (
                    <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('Search stores', 'ابحث عن متجر')} aria-label={t('Search stores', 'ابحث عن متجر')}
                      data-testid="open-close-stores-search" className="mb-2 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm" />
                  )}
                  <ul className="max-h-72 divide-y divide-gray-100 overflow-y-auto rounded-lg border border-gray-100">
                    {shown.map((b) => (
                      <li key={b.id} className="flex items-center gap-3 px-3 py-2" data-testid={`open-close-store-${b.id}`}>
                        <span className="min-w-0 flex-1 truncate text-sm">{storeName(b)}</span>
                        <span className={`text-xs ${b.isOpen ? 'text-green-700' : 'text-gray-500'}`}>{b.isOpen ? t('Open', 'مفتوح') : t('Closed', 'مغلق')}</span>
                        <Switch on={b.isOpen} disabled={busy !== null} onClick={() => void toggleStore(b.id, b.isOpen)} testId={`open-close-store-switch-${b.id}`} label={storeName(b)} />
                      </li>
                    ))}
                    {shown.length === 0 && <li className="px-3 py-3 text-sm text-gray-500">{t('No stores found.', 'لا توجد متاجر.')}</li>}
                  </ul>
                </div>
              )}
            </div>
          </>
        )}
        {canServices && (
          <ul className={`divide-y divide-gray-100 ${canStores ? 'border-t border-gray-200' : ''}`}>
            {SERVICES.map((s) => (
              <li key={s.key} className="flex items-center gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{t(s.en, s.ar)}</p>
                  <p className="text-xs text-gray-500">{t(s.helpEn, s.helpAr)} {t('Orders already placed carry on.', 'الطلبات القائمة تستمر.')}</p>
                </div>
                <Switch on={services[s.key] === true} disabled={services[s.key] === undefined || busy !== null} onClick={() => void toggleService(s.key)} testId={`open-close-${s.key}`} label={t(s.en, s.ar)} />
              </li>
            ))}
          </ul>
        )}
        {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
      </div>
    </Modal>
  );
}
