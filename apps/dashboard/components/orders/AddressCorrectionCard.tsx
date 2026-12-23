'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Field, Modal } from '../ui';
import { SearchableSelect } from '../ui/SearchableSelect';
import { useLang } from '../../lib/ui/lang';
import { useAdminPermission } from '../../lib/auth/use-admin-permission';
import { apiErrorCode, apiErrorMessage } from '../../lib/api/errors';
import {
  ADDRESS_CORRECTABLE_STATUSES, AddressCorrectionInput, AddressCorrectionRecord, AddressCorrectionResult, CORRECT_ORDER_ADDRESS, CorrectionZone,
  correctOrderAddress, listAddressCorrections, listCorrectionZones, previewAddressCorrection,
} from '../../lib/api/order-address-correction';
import type { AdminOrderDetail } from '../../lib/api/admin-failed-deliveries';

type Tl = (en: string, ar: string) => string;
type ZoneRef = { name: string | null; nameAr: string | null };

/** Arabic and English text for the refusals of PD-051 (the server explains in English only). */
function refusalText(code: string | null, tl: Tl): string | null {
  switch (code) {
    case 'ADDRESS_CORRECTION_TOO_LATE': return tl('The order was already picked up (or is finished): its address can no longer be corrected.', 'تم استلام الطلب بالفعل (أو انتهى): لم يعد ممكنًا تصحيح عنوانه.');
    case 'ADDRESS_CORRECTION_PICKUP': return tl('A pickup order has no delivery address.', 'طلب الاستلام من المتجر ليس له عنوان توصيل.');
    case 'ADDRESS_CORRECTION_EXTERNAL': return tl('External and direct orders are edited from their own page.', 'الطلبات الخارجية والمباشرة تُعدّل من صفحتها.');
    case 'ADDRESS_CORRECTION_NO_ADDRESS': return tl('This order has no delivery address to correct.', 'هذا الطلب ليس له عنوان توصيل لتصحيحه.');
    case 'ADDRESS_CORRECTION_NO_ROUTE': return tl('This request has no customer address in its route.', 'هذا الطلب ليس في مساره عنوان للعميل.');
    case 'ADDRESS_CORRECTION_NO_POINT': return tl('The new neighborhood has no centre point, so the fee cannot be worked out. Fix the neighborhood first.', 'المنطقة الجديدة ليس لها نقطة مركز، فلا يمكن حساب الرسوم. أصلح المنطقة أولًا.');
    case 'ADDRESS_CORRECTION_NO_STORE': return tl('The store branch of this order was not found.', 'لم يتم العثور على فرع المتجر لهذا الطلب.');
    case 'ADDRESS_CORRECTION_PREPAID_INCREASE': return tl('The order was paid in advance (wallet, transfer or online) and the new fee is higher. Call the customer: cancel the order or keep the address.', 'الطلب مدفوع مقدمًا (محفظة أو تحويل أو دفع إلكتروني) والرسوم الجديدة أعلى. اتصل بالعميل: ألغِ الطلب أو اترك العنوان كما هو.');
    case 'ADDRESS_CORRECTION_UNCHANGED': return tl('Nothing changes: choose another neighborhood, write a new address, or untick the map pin.', 'لا يوجد تغيير: اختر منطقة أخرى، أو اكتب عنوانًا جديدًا، أو أزل علامة دبوس الخريطة.');
    case 'ADDRESS_CORRECTION_CHANGED': return tl('The fee or total changed since the preview (a deal, a payment or another correction). Preview again.', 'تغيّرت الرسوم أو الإجمالي منذ المعاينة (عرض أو دفع أو تصحيح آخر). اعرض المعاينة مرة أخرى.');
    case 'ADDRESS_CORRECTION_PRICE_ANSWER_PENDING': return tl('The customer has not answered the price yet. Correct the address after they accept or decline (or accept / decline for them first).', 'لم يرد العميل على السعر بعد. صحّح العنوان بعد أن يوافق أو يرفض (أو وافق / ارفض بالنيابة عنه أولًا).');
    case 'ADDRESS_CORRECTION_REASON_REQUIRED': return tl('Write why the address is corrected (at least 3 letters).', 'اكتب سبب تصحيح العنوان (3 أحرف على الأقل).');
    default: return null;
  }
}

function stepText(step: AddressCorrectionResult['customerStep'], tl: Tl): string {
  if (step === 'ACCEPT') return tl('The customer must accept the new total in the app. If they decline (or do not answer in time), the whole order is cancelled.', 'يجب أن يوافق العميل على الإجمالي الجديد في التطبيق. إذا رفض (أو لم يرد في الوقت المحدد) يُلغى الطلب بالكامل.');
  if (step === 'NOTICE') return tl('The customer is told the new total in the app (nothing to accept: the total went down, or price acceptance is off for this order).', 'يُبلَّغ العميل بالإجمالي الجديد في التطبيق (لا يحتاج موافقة: الإجمالي قلّ، أو موافقة السعر متوقفة لهذا الطلب).');
  return tl('Nothing changes for the customer to accept (same amount, or the request is not priced yet).', 'لا شيء يحتاج موافقة العميل (نفس المبلغ، أو الطلب لم يُسعّر بعد).');
}

/**
 * PD-051 (owner 2026-12-17): "Correct address" on the order page — only for staff with CORRECT_ORDER_ADDRESS, only before pickup. The
 * system recalculates the delivery fee and its deal for the new neighborhood; Operations see the result before saving.
 */
export function AddressCorrectionCard({ detail, onChanged, mode = 'all' }: { detail: AdminOrderDetail; onChanged: () => Promise<void> | void; mode?: 'all' | 'current' | 'history' }) {
  const { t: tl, money, dateTime, locale } = useLang();
  const canCorrect = useAdminPermission(CORRECT_ORDER_ADDRESS) === true;
  const [history, setHistory] = useState<AddressCorrectionRecord[]>([]);
  const [open, setOpen] = useState(false);

  const loadHistory = useCallback(() => {
    listAddressCorrections(detail.id).then(setHistory).catch(() => setHistory([]));
  }, [detail.id, detail.updatedAt]);
  useEffect(() => { loadHistory(); }, [loadHistory]);

  const eligible = mode !== 'history' && canCorrect && !detail.externalKind && detail.fulfillmentType !== 'PICKUP' && ADDRESS_CORRECTABLE_STATUSES.includes(detail.status) && !!detail.deliveryAddress;
  if (!eligible && history.length === 0) return null;

  const arrow = locale === 'ar' ? '←' : '→';
  const zoneName = (z: ZoneRef) => (locale === 'ar' ? z.nameAr || z.name : z.name || z.nameAr) || '—';
  const fee = (v: number | null) => (v == null ? '—' : money(v));

  return (
    <div className="rounded-xl border border-gray-200 bg-white p-3 text-sm" data-testid="order-address-correction">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium text-gray-900">{mode==='current' ? tl('Current address correction','تصحيح العنوان الحالي') : tl('Delivery address corrections', 'تصحيحات عنوان التوصيل')}</p>
        {eligible && <Button size="sm" onClick={() => setOpen(true)} data-testid="address-correction-open">{tl('Correct address', 'تصحيح العنوان')}</Button>}
      </div>
      {mode==='current' ? (history.length>0 && <p className="mt-2 rounded-md bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800" data-testid="address-corrected-current">{tl('Address corrected — current address and totals are shown above.','تم تصحيح العنوان — العنوان والإجمالي الحاليان موضحان أعلاه.')}</p>) : history.length === 0 ? (
        <p className="mt-1 text-xs text-gray-500">{tl('Not corrected. If the address is in another neighborhood, correct it here before pickup: the fee and its deal are recalculated.', 'لم يُصحَّح. إذا كان العنوان في منطقة أخرى صحّحه هنا قبل الاستلام: تُعاد حساب الرسوم والعرض.')}</p>
      ) : (
        <ul className="mt-2 space-y-2" data-testid="address-correction-history">
          {history.map((h) => (
            <li key={h.id} className="rounded-lg bg-gray-50 p-2 text-xs text-gray-700">
              <p className="font-medium text-gray-900"><bdi>{zoneName(h.oldZone)}</bdi> {arrow} <bdi>{zoneName(h.newZone)}</bdi></p>
              <p>{tl('Delivery fee', 'رسوم التوصيل')}: {fee(h.oldFeeMinor)} {arrow} {fee(h.newFeeMinor)}{h.oldFeeDiscountMinor || h.newFeeDiscountMinor ? ` · ${tl('deal', 'العرض')}: ${money(h.oldFeeDiscountMinor)} ${arrow} ${money(h.newFeeDiscountMinor)}` : ''}</p>
              {(h.oldTotalMinor != null || h.newTotalMinor != null) && <p>{tl('Total', 'الإجمالي')}: {fee(h.oldTotalMinor)} {arrow} {fee(h.newTotalMinor)}</p>}
              {h.refundedMinor > 0 && <p>{tl('Given back', 'تم رد')}: {money(h.refundedMinor)}</p>}
              {h.pinRemoved && <p>{tl('The map pin was removed (the neighborhood centre prices the order).', 'تم حذف دبوس الخريطة (تُحسب الرسوم من مركز المنطقة).')}</p>}
              <p>{tl('Customer', 'العميل')}: {h.customerStep === 'ACCEPT' ? tl('asked to accept', 'طُلبت موافقته') : h.customerStep === 'NOTICE' ? tl('told', 'تم إبلاغه') : tl('nothing to accept', 'لا يحتاج موافقة')}</p>
              <p className="text-gray-500"><bdi>{h.actorName || '—'}</bdi> · {dateTime(h.createdAt)} · <bdi>{h.reason}</bdi></p>
            </li>
          ))}
        </ul>
      )}
      {open && <CorrectionModal detail={detail} onClose={() => setOpen(false)} onDone={async () => { setOpen(false); loadHistory(); await onChanged(); }} />}
    </div>
  );
}

function CorrectionModal({ detail, onClose, onDone }: { detail: AdminOrderDetail; onClose: () => void; onDone: () => Promise<void> }) {
  const { t: tl, money, locale } = useLang();
  const [zones, setZones] = useState<CorrectionZone[] | null>(null);
  const [zonesError, setZonesError] = useState<string | null>(null);
  const [zoneId, setZoneId] = useState('');
  const [line1, setLine1] = useState('');
  const hasPin = typeof detail.deliveryAddress?.latitude === 'number' && typeof detail.deliveryAddress?.longitude === 'number';
  const [keepPin, setKeepPin] = useState(false);
  const [reason, setReason] = useState('');
  const [preview, setPreview] = useState<AddressCorrectionResult | null>(null);
  const [busy, setBusy] = useState<'preview' | 'save' | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    listCorrectionZones().then(setZones).catch((e) => setZonesError(apiErrorMessage(e, tl('Could not load the neighborhoods.', 'تعذّر تحميل المناطق.'))));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const options = useMemo(() => (zones ?? []).map((z) => {
    const ar = `${z.zoneNameAr && z.zoneNameAr !== z.nameAr ? `${z.zoneNameAr} | ` : ''}${z.nameAr} (${z.cityAr})`;
    const en = `${z.zoneName && z.zoneName !== z.name ? `${z.zoneName} | ` : ''}${z.name} (${z.city})`;
    return { value: z.id, label: `${locale === 'ar' ? ar : en} · ${money(z.deliveryFeeMinor)}`, keywords: locale === 'ar' ? en : ar };
  }), [zones, locale, money]);

  // Any change makes the shown preview stale: Operations preview again before saving.
  useEffect(() => { setPreview(null); setError(null); }, [zoneId, line1, keepPin]);

  const input = (): AddressCorrectionInput => ({ deliveryZoneId: zoneId, line1: line1.trim() || undefined, keepPin: hasPin ? keepPin : false, reason: reason.trim() });
  const fail = (e: unknown) => setError(refusalText(apiErrorCode(e), tl) ?? apiErrorMessage(e, tl('Could not correct the address.', 'تعذّر تصحيح العنوان.')));
  const canSubmit = !!zoneId && reason.trim().length >= 3;

  const runPreview = async () => {
    setBusy('preview'); setError(null);
    try { setPreview(await previewAddressCorrection(detail.id, input())); } catch (e) { fail(e); } finally { setBusy(null); }
  };
  const save = async () => {
    setBusy('save'); setError(null);
    if (!preview) return;
    try {
      await correctOrderAddress(detail.id, { ...input(), expectedNewNetFeeMinor: preview.newNetFeeMinor, expectedNewTotalMinor: preview.newTotalMinor });
      await onDone();
    } catch (e) {
      if (apiErrorCode(e) === 'ADDRESS_CORRECTION_CHANGED') setPreview(null);
      fail(e);
      setBusy(null);
    }
  };

  const arrow = locale === 'ar' ? '←' : '→';
  const zoneName = (z: { name: string | null; nameAr: string | null }) => (locale === 'ar' ? z.nameAr || z.name : z.name || z.nameAr) || '—';
  const fee = (v: number | null) => (v == null ? '—' : money(v));

  return (
    <Modal
      open
      wide
      title={tl(`Correct the address of order ${detail.orderNumber}`, `تصحيح عنوان الطلب ${detail.orderNumber}`)}
      onClose={onClose}
      footer={(
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>{tl('Close', 'إغلاق')}</Button>
          <Button onClick={runPreview} loading={busy === 'preview'} disabled={!canSubmit || busy !== null} data-testid="address-correction-preview">{tl('Preview', 'معاينة')}</Button>
          <Button variant="primary" onClick={save} loading={busy === 'save'} disabled={!canSubmit || !preview || busy !== null} data-testid="address-correction-save">{tl('Correct address', 'تصحيح العنوان')}</Button>
        </div>
      )}
    >
      <div className="space-y-3 text-sm">
        <p className="text-xs text-gray-600">{tl('Call the customer first to confirm where to deliver. The delivery fee and its deal are recalculated for the new neighborhood, as at checkout.', 'اتصل بالعميل أولًا لتأكيد مكان التوصيل. تُعاد حساب رسوم التوصيل والعرض للمنطقة الجديدة كما عند الطلب.')}</p>
        <Field label={tl('New neighborhood / village', 'المنطقة / القرية الجديدة')} error={zonesError}>
          <SearchableSelect value={zoneId} onChange={setZoneId} options={options} placeholder={zones ? tl('Choose…', 'اختر…') : tl('Loading…', 'جارٍ التحميل…')} disabled={!zones} testId="address-correction-zone" ariaLabel={tl('New neighborhood', 'المنطقة الجديدة')} />
        </Field>
        <Field label={tl('Address text (optional)', 'نص العنوان (اختياري)')} hint={tl('Leave empty to keep what the customer wrote.', 'اتركه فارغًا للإبقاء على ما كتبه العميل.')}>
          <input className="w-full rounded-lg border border-gray-300 px-3 py-2" value={line1} maxLength={300} onChange={(e) => setLine1(e.target.value)} data-testid="address-correction-line1" />
        </Field>
        {hasPin && (
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={keepPin} onChange={(e) => setKeepPin(e.target.checked)} data-testid="address-correction-keep-pin" />
            <span>{tl('The map pin is right — keep it (the fee is worked out from the pin). Unticked: the pin is removed and the neighborhood centre is used.', 'دبوس الخريطة صحيح — أبقِه (تُحسب الرسوم من الدبوس). بدون علامة: يُحذف الدبوس ويُستخدم مركز المنطقة.')}</span>
          </label>
        )}
        <Field label={tl('Why (kept on the order)', 'السبب (يُحفظ مع الطلب)')}>
          <input className="w-full rounded-lg border border-gray-300 px-3 py-2" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder={tl('e.g. customer confirmed by phone they live in …', 'مثال: العميل أكد بالهاتف أنه يسكن في …')} data-testid="address-correction-reason" />
        </Field>

        {preview && (
          <div className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-blue-950" data-testid="address-correction-result" data-step={preview.customerStep}>
            <p className="font-medium">{tl('If you correct it', 'عند التصحيح')}</p>
            <dl className="mt-1 grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2">
              <div><dt className="text-xs opacity-70">{tl('Neighborhood', 'المنطقة')}</dt><dd><bdi>{zoneName(preview.oldZone)}</bdi> {arrow} <bdi>{zoneName(preview.newZone)}</bdi></dd></div>
              <div><dt className="text-xs opacity-70">{tl('Delivery fee', 'رسوم التوصيل')}</dt><dd>{fee(preview.oldFeeMinor)} {arrow} {fee(preview.newFeeMinor)}</dd></div>
              <div><dt className="text-xs opacity-70">{tl('Delivery deal', 'عرض التوصيل')}</dt><dd>{money(preview.oldFeeDiscountMinor)} {arrow} {money(preview.newFeeDiscountMinor)}</dd></div>
              <div><dt className="text-xs opacity-70">{tl('Customer pays for delivery', 'يدفع العميل للتوصيل')}</dt><dd>{fee(preview.oldNetFeeMinor)} {arrow} {fee(preview.newNetFeeMinor)}</dd></div>
              <div><dt className="text-xs opacity-70">{tl('Order total', 'إجمالي الطلب')}</dt><dd>{fee(preview.oldTotalMinor)} {arrow} {fee(preview.newTotalMinor)}</dd></div>
              {preview.refundedMinor > 0 && <div><dt className="text-xs opacity-70">{tl('Given back to the customer', 'يُرد للعميل')}</dt><dd>{money(preview.refundedMinor)}</dd></div>}
              {preview.extraCashMinor > 0 && <div><dt className="text-xs opacity-70">{tl('Driver collects more cash', 'يحصّل المندوب نقدًا إضافيًا')}</dt><dd>{money(preview.extraCashMinor)}</dd></div>}
            </dl>
            <p className="mt-2 text-xs">{stepText(preview.customerStep, tl)}</p>
            {!preview.pinKept && hasPin && <p className="mt-1 text-xs">{tl('The map pin will be removed.', 'سيتم حذف دبوس الخريطة.')}</p>}
          </div>
        )}
        {error && <p role="alert" className="rounded-lg bg-red-50 p-2 text-sm text-red-700" data-testid="address-correction-error">{error}</p>}
      </div>
    </Modal>
  );
}
