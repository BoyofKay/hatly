'use client';

/**
 * Owner 2026-12-07: Operations send each store its part of the order on WhatsApp (there is no store app yet). The button opens the
 * order message in Egyptian Arabic with the store's numbers: copy it, or open WhatsApp on a number with the message already typed.
 */
import { useState } from 'react';
import { useLang } from '../../lib/ui/lang';
import { buildStoreMessage, storeNameAr, whatsappLink, type MessageSegment } from '../../lib/orders/store-message';

export interface StoreMessageSegment extends MessageSegment {
  id: string;
  storeContact?: { vendorNameAr: string | null; branchNameAr: string | null; phones: Array<{ number: string; whatsapp: boolean; label: string | null }> } | null;
}

export function StoreMessageButton({ orderNumber, segment }: { orderNumber: string; segment: StoreMessageSegment }) {
  const { t } = useLang();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const text = buildStoreMessage(orderNumber, segment);
  const phones = segment.storeContact?.phones ?? [];

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex items-center gap-1 rounded-full border border-green-600 px-2.5 py-0.5 text-xs font-medium text-green-700 hover:bg-green-50"
        data-testid={`store-message-${segment.id}`}
      >
        <span aria-hidden>💬</span> {t('Send to the store on WhatsApp', 'إرسال للمتجر على واتساب')}
      </button>
      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true" onClick={() => setOpen(false)}>
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl bg-white p-4 shadow-xl" onClick={(e) => e.stopPropagation()} data-testid="store-message-dialog">
            <div className="flex items-start justify-between gap-3">
              <h3 className="text-base font-semibold">{t('Order message for', 'رسالة الطلب لـ')} {storeNameAr(segment)}</h3>
              <button type="button" onClick={() => setOpen(false)} className="text-gray-400 hover:text-gray-600" aria-label={t('Close', 'إغلاق')}>✕</button>
            </div>
            <textarea readOnly dir="rtl" value={text} rows={Math.min(18, text.split('\n').length + 1)} className="mt-3 w-full rounded-lg border border-gray-300 bg-gray-50 p-3 font-sans text-sm leading-6" data-testid="store-message-text" />
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button type="button" onClick={copy} className="rounded-lg bg-hatly-orange px-3 py-1.5 text-sm font-medium text-white hover:opacity-90" data-testid="store-message-copy">
                {copied ? t('Copied ✓', 'تم النسخ ✓') : t('Copy message', 'نسخ الرسالة')}
              </button>
              {phones.filter((p) => p.whatsapp).map((p) => (
                <a key={p.number} href={whatsappLink(p.number, text)} target="_blank" rel="noopener noreferrer" className="rounded-lg border border-green-600 px-3 py-1.5 text-sm font-medium text-green-700 hover:bg-green-50">
                  {t('Open WhatsApp', 'فتح واتساب')} <span dir="ltr">{p.number}</span>{p.label ? <> (<bdi>{p.label}</bdi>)</> : ''}
                </a>
              ))}
            </div>
            {phones.length > 0 ? (
              <ul className="mt-3 space-y-1 text-xs text-gray-600" data-testid="store-phones">
                {phones.map((p) => (
                  <li key={p.number}>
                    📞 <a href={`tel:${p.number}`} dir="ltr" className="font-medium hover:underline">{p.number}</a>
                    {p.label ? <> — <bdi>{p.label}</bdi></> : ''}
                    {p.whatsapp ? ` · ${t('WhatsApp', 'واتساب')}` : ''}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-3 text-xs text-amber-700">
                {t('This store has no phone number yet — add one in Stores → branch.', 'لا يوجد رقم تليفون لهذا المتجر بعد — أضفه من المتاجر ← الفرع.')}
              </p>
            )}
          </div>
        </div>
      )}
    </>
  );
}
