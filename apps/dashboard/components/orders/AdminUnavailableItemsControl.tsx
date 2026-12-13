'use client';

import { useState } from 'react';
import { send } from '../../lib/ui/api';
import { apiErrorMessage } from '../../lib/api/errors';
import { useLang } from '../../lib/ui/lang';
import { itemName } from '../../lib/orders/item-name';

/** The order statuses in which an item can still be taken off (the backend's ITEM_REMOVAL_ORDER_STATUSES; it re-checks). */
const EDITABLE_ORDER_STATUSES = ['PENDING', 'CONFIRMED', 'PREPARING', 'READY_FOR_PICKUP', 'ASSIGNED_TO_DRIVER'];

/**
 * F-16 (owner 2026-12-10): Operations report "an item is not available" for the store (the store called, or uses WhatsApp). Same case as the
 * store's own button (`POST admin/orders/segments/:id/unavailable-items`, recorded "on behalf of the vendor"): the customer is asked to
 * continue without the items or cancel. No replacement, no price change here — the server decides everything.
 */
export function AdminUnavailableItemsControl({ segmentId, segmentStatus, orderStatus, items, onDone }: {
  segmentId: string;
  segmentStatus: string;
  orderStatus: string;
  items: Array<{ id: string; productId: string | null; productNameSnapshot: string | null; productNameArSnapshot?: string | null; quantity: number }>;
  onDone: () => void;
}) {
  const { t, locale } = useLang();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const products = items.filter((i) => i.productId !== null);
  if (segmentStatus === 'CANCELLED' || !EDITABLE_ORDER_STATUSES.includes(orderStatus) || products.length === 0) {
    return sent ? <SentNote /> : null;
  }

  function SentNote() {
    return <p role="status" className="mt-2 rounded border border-green-200 bg-green-50 p-2 text-xs text-green-900">{t('Sent. The customer is asked to continue without these items or cancel the order. Follow the case in Exceptions.', 'تم الإرسال. سيُسأل العميل هل يكمل بدون هذه المنتجات أم يلغي الطلب. تابع الحالة من «الاستثناءات».')}</p>;
  }

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await send('post', `/admin/orders/segments/${segmentId}/unavailable-items`, { itemIds: selected, ...(note.trim() ? { note: note.trim() } : {}) });
      setSent(true);
      setOpen(false);
      setSelected([]);
      setNote('');
      onDone();
    } catch (e) {
      setError(apiErrorMessage(e, t('Could not send this. Please try again.', 'تعذّر الإرسال. حاول مرة أخرى.')));
      // The page may be out of date (the customer already answered, or the item was already reported): reload the order so the list
      // shows only the items that can still be reported.
      setSelected([]);
      onDone();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-2" data-testid={`admin-unavailable-${segmentId}`}>
      {sent && <SentNote />}
      {!open && (
        <button type="button" onClick={() => { setSent(false); setError(null); setOpen(true); onDone(); }} className="text-xs font-medium text-amber-800 underline" data-testid={`admin-open-unavailable-${segmentId}`}>
          {t('An item is not available (for the store)…', 'منتج غير متاح (نيابة عن المتجر)…')}
        </button>
      )}
      {open && (
        <div className="space-y-2 rounded border border-amber-300 bg-amber-50 p-3 text-sm">
          <p className="font-medium text-amber-900">{t('Which items did the store say it cannot provide?', 'ما المنتجات اللي المتجر قال إنها مش متاحة؟')}</p>
          <ul>
            {products.map((i) => (
              <li key={i.id}>
                <label className="flex min-h-[36px] items-center gap-2">
                  <input type="checkbox" checked={selected.includes(i.id)} onChange={() => setSelected((s) => (s.includes(i.id) ? s.filter((x) => x !== i.id) : [...s, i.id]))} />
                  <bdi>{itemName(i, locale) ?? t('Item', 'منتج')}</bdi> × {i.quantity}
                </label>
              </li>
            ))}
          </ul>
          <label className="block">
            <span className="text-xs text-amber-900">{t('Note (how the store told you — optional)', 'ملاحظة (المتجر بلّغك إزاي — اختياري)')}</span>
            <input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-2 py-1 text-sm shadow-sm focus:border-hatly-orange focus:outline-none focus:ring-2 focus:ring-hatly-orange/30" />
          </label>
          <p className="text-xs text-amber-900">{t('This is recorded as done on behalf of the store. The customer chooses: continue without these items, or cancel the whole order. No replacement.', 'هيتسجّل إنه نيابة عن المتجر. العميل هيختار: يكمل بدون المنتجات دي أو يلغي الطلب كله. مفيش بديل.')}</p>
          {error && <p role="alert" className="text-red-700">{error}</p>}
          <div className="flex gap-2">
            <button type="button" disabled={busy || selected.length === 0} onClick={submit} className="rounded bg-amber-700 px-3 py-1.5 text-white disabled:opacity-50" data-testid={`admin-send-unavailable-${segmentId}`}>{busy ? t('Sending…', 'جارٍ الإرسال…') : t('Send to the customer', 'إرسال للعميل')}</button>
            <button type="button" disabled={busy} onClick={() => setOpen(false)} className="underline">{t('Close', 'إغلاق')}</button>
          </div>
        </div>
      )}
    </div>
  );
}
