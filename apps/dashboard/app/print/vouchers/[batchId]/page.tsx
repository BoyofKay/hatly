'use client';

import { useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'next/navigation';
import QRCode from 'qrcode';
import { apiClient } from '../../../../lib/api/client';

/**
 * Printable QR sheet for a voucher batch (owner decision 2026-12-04): 3 × 4 cards per A4 page. Each QR opens hatly's voucher link on the
 * admin panel's own address (QA codes → the QA app, Production codes → the real app); the code is printed under it for typing.
 */
export default function PrintVoucherSheet() {
  const { batchId } = useParams<{ batchId: string }>();
  const name = useSearchParams().get('name') ?? 'Hatly';
  const [cards, setCards] = useState<Array<{ code: string; qr: string }> | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const res = await apiClient.get(`/admin/promotions/batches/${batchId}/codes`);
        const codes = (res.data.data as Array<{ code: string; redeemedAt: string | null; disabledAt: string | null; customerId: string | null }>)
          .filter((c) => !c.redeemedAt && !c.disabledAt && !c.customerId);
        const out = [];
        for (const c of codes) out.push({ code: c.code, qr: await QRCode.toDataURL(`${window.location.origin}/v/${c.code}`, { margin: 1, width: 360, errorCorrectionLevel: 'M' }) });
        setCards(out);
      } catch {
        setError('Could not load the codes. Sign in to the admin panel and try again. / تعذّر تحميل الأكواد. سجّل الدخول وحاول مرة أخرى.');
      }
    })();
  }, [batchId]);

  if (error) return <p className="p-8 text-red-700">{error}</p>;
  if (!cards) return <p className="p-8 text-gray-600">Preparing the QR sheet… / جارٍ تجهيز الورقة…</p>;
  return (
    <div className="bg-white p-6 text-gray-900 print:p-0">
      <div className="mb-4 flex items-center justify-between print:hidden">
        <p className="text-sm text-gray-600">Unused codes: {cards.length} · <span dir="rtl">أكواد غير مستخدمة: {cards.length}</span></p>
        <button onClick={() => window.print()} className="rounded-lg bg-hatly-orange px-4 py-2 text-sm font-medium text-white">Print / طباعة</button>
      </div>
      <div className="grid grid-cols-3 gap-3 print:gap-2" style={{ breakInside: 'avoid' }}>
        {cards.map((c) => (
          <div key={c.code} className="flex flex-col items-center rounded-xl border-2 border-dashed border-gray-300 p-3 text-center" style={{ breakInside: 'avoid' }}>
            <p className="text-sm font-bold text-hatly-orange">{name}</p>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={c.qr} alt={c.code} className="my-2 h-36 w-36" />
            <p dir="ltr" className="font-mono text-base font-bold tracking-wider">{c.code}</p>
            <p className="mt-1 text-[10px] leading-tight text-gray-600" dir="rtl">سجّل في تطبيق هاتلي ثم امسح رمز QR لتُضاف القسيمة إلى حسابك</p>
            <p className="text-[10px] leading-tight text-gray-600">Sign up in the Hatly app, then scan the QR to add the voucher to your account</p>
          </div>
        ))}
      </div>
    </div>
  );
}
