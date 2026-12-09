'use client';

import type { ContactPhone } from '../../lib/api/admin-vendors';
import { useLang } from '../../lib/ui/lang';

/** Up to 5 phone numbers (server rule MAX_CONTACT_PHONES). */
export const MAX_BRANCH_PHONES = 5;

/** Phone numbers as the server expects them: blanks dropped, text trimmed. */
export function cleanPhones(phones: ContactPhone[]): ContactPhone[] {
  return phones.filter((p) => p.number.trim()).map((p) => ({ number: p.number.trim(), whatsapp: p.whatsapp, label: p.label?.trim() || null }));
}

/**
 * The store's phone numbers and "own drivers" — the SAME fields when adding a branch and when editing it (PD-028 forms review).
 */
export function BranchContactFields({ phones, onPhones, hasOwnDrivers, onHasOwnDrivers }: { phones: ContactPhone[]; onPhones: (next: ContactPhone[]) => void; hasOwnDrivers: boolean; onHasOwnDrivers: (v: boolean) => void }) {
  const { t } = useLang();
  return (
    <>
      <div className="text-sm" data-testid="branch-phones">
        <p className="font-medium">{t('Store phone numbers', 'أرقام تليفون المتجر')}</p>
        <p className="mt-0.5 text-xs text-gray-500">
          {t('Operations see these on every order of this store, to call it or send the order on WhatsApp.', 'يراها فريق العمليات في كل طلب من هذا المتجر للاتصال به أو إرسال الطلب على واتساب.')}
        </p>
        <div className="mt-2 space-y-2">
          {phones.map((p, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2">
              <input dir="ltr" inputMode="tel" placeholder="01xxxxxxxxx" value={p.number} onChange={(e) => onPhones(phones.map((x, j) => (j === i ? { ...x, number: e.target.value } : x)))} className="w-40 rounded-lg border border-gray-300 px-3 py-1.5 text-sm" data-testid={`branch-phone-${i}`} />
              <input placeholder={t('Label (e.g. Manager)', 'وصف (مثلًا المدير)')} value={p.label ?? ''} maxLength={40} onChange={(e) => onPhones(phones.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} className="w-40 rounded-lg border border-gray-300 px-3 py-1.5 text-sm" />
              <label className="flex items-center gap-1.5">
                <input type="checkbox" checked={p.whatsapp} onChange={(e) => onPhones(phones.map((x, j) => (j === i ? { ...x, whatsapp: e.target.checked } : x)))} data-testid={`branch-phone-wa-${i}`} />
                {t('Has WhatsApp', 'عليه واتساب')}
              </label>
              <button type="button" onClick={() => onPhones(phones.filter((_, j) => j !== i))} className="text-xs text-red-600 hover:underline">{t('Remove', 'حذف')}</button>
            </div>
          ))}
          {phones.length < MAX_BRANCH_PHONES && (
            <button type="button" onClick={() => onPhones([...phones, { number: '', whatsapp: true, label: null }])} className="text-xs font-medium text-hatly-orange hover:underline" data-testid="branch-phone-add">
              + {t('Add a phone number', 'إضافة رقم')}
            </button>
          )}
        </div>
      </div>
      <div className="text-sm">
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={hasOwnDrivers} onChange={(e) => onHasOwnDrivers(e.target.checked)} data-testid="branch-own-drivers" />
          {t('This store has its own delivery drivers', 'هذا المتجر لديه مناديب توصيل خاصين به')}
        </label>
        <p className="mt-1 text-xs text-gray-500">
          {t(
            "Not ready yet: nothing changes for now — Hatly drivers still deliver this store's orders. Later it will allow store offers on the delivery fee.",
            'غير جاهزة بعد: لا يتغير شيء الآن — مناديب هاتلي يوصّلون طلبات هذا المتجر. لاحقًا ستسمح بعروض المتجر على رسوم التوصيل.',
          )}
        </p>
      </div>
    </>
  );
}
