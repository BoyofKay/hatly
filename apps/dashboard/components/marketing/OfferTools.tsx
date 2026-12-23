'use client';
import { gramsToKg, minorToEgpInput, parseEgpToMinor, parseKgToGrams } from '../../lib/money';

import { useState } from 'react';
import Link from 'next/link';
import { Async, Button, ConfirmDialog, DataTable, LabeledInput, Modal, Pagination, usePaging, useToast } from '../ui';
import { send, useApi } from '../../lib/ui/api';
import { apiErrorMessage } from '../../lib/api/errors';
import { useLang } from '../../lib/ui/lang';
import { usePermissions } from '../../lib/ui/permissions';
import type { OfferProductPrice } from '../../lib/api/admin-offers';
import { OfferProductPrices, type PriceRows, allPriced, pricesFromRows, rowsFromPrices } from './OfferProductPrices';

type EditableOffer = {
  id: string; name: string; nameAr?: string | null; endAt: string; startAt?: string; budgetCapMinor: number | null; totalAllocationLimit: number | null;
  mechanism?: 'SUBTOTAL_DISCOUNT' | 'FLASH_SALE' | 'BUY_X_GET_Y'; fundedBy?: 'STORE' | 'HATLY' | 'SHARED'; storeSharePercent?: number | null;
  buyQuantity?: number | null; getQuantity?: number | null; getDiscountPercent?: number | null; discountType?: 'PERCENTAGE' | 'FIXED' | null; discountValue?: number | null;
  minimumEligibleSubtotalMinor?: number | null; maximumDiscountMinor?: number | null; specialPriceMinor?: number | null; couponCode?: string | null;
  consumedUnitsCount?: number;
  productIds?: string[]; categoryIds?: string[]; productPrices?: OfferProductPrice[];
};
type Pick = { id: string; name: string; nameAr?: string | null; priceMinor?: number | null };

/**
 * Performance, clone and edit actions on each offer. Owner decision 2026-12-02: the offer itself is editable — discount, minimum order,
 * maximum discount, special price, coupon, Arabic name, dates and limits (once used: the start stays, limits can only rise; the kind of
 * offer and percent-vs-fixed stay — clone for those). Changes apply to future orders only.
 */
export function OfferTools({ offer, onChanged, weightLimits = false, products = [], categories = [] }: { offer: EditableOffer; onChanged: () => void; products?: Pick[]; categories?: Pick[]; /** The offer covers only items sold by weight: its limit is shown and typed in kg (stored in grams). */ weightLimits?: boolean }) {
  const { t } = useLang();
  const { can } = usePermissions();
  const toast = useToast();
  const [view, setView] = useState<null | 'perf' | 'edit' | 'clone'>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState(offer.name);
  const [endAt, setEndAt] = useState(offer.endAt.slice(0, 16));
  const [budget, setBudget] = useState(minorToEgpInput(offer.budgetCapMinor));
  const allocShown = (v: number | null) => (v === null ? '' : weightLimits ? gramsToKg(v) : String(v));
  const [alloc, setAlloc] = useState(allocShown(offer.totalAllocationLimit));
  const egp = (v: number | null | undefined) => (v === null || v === undefined ? '' : minorToEgpInput(v));
  const [nameAr, setNameAr] = useState(offer.nameAr ?? '');
  const [startAt, setStartAt] = useState((offer.startAt ?? '').slice(0, 16));
  const [discount, setDiscount] = useState(offer.discountValue === null || offer.discountValue === undefined ? '' : String(offer.discountValue / 100));
  const [minOrder, setMinOrder] = useState(egp(offer.minimumEligibleSubtotalMinor));
  const [maxDiscount, setMaxDiscount] = useState(egp(offer.maximumDiscountMinor));
  const [specialPrice, setSpecialPrice] = useState(egp(offer.specialPriceMinor));
  const [coupon, setCoupon] = useState(offer.couponCode ?? '');
  const isBxgy = offer.mechanism === 'BUY_X_GET_Y';
  const isSubtotal = offer.mechanism !== 'FLASH_SALE' && !isBxgy;
  // PD-027: who pays (applies to orders placed from now on) and the Buy X get Y numbers
  const [fundedBy, setFundedBy] = useState(offer.fundedBy ?? 'HATLY');
  const [share, setShare] = useState(offer.storeSharePercent == null ? '' : String(offer.storeSharePercent));
  const [buyQ, setBuyQ] = useState(String(offer.buyQuantity ?? ''));
  const [getQ, setGetQ] = useState(String(offer.getQuantity ?? ''));
  const [getPct, setGetPct] = useState(String(offer.getDiscountPercent ?? ''));
  const used = (offer.consumedUnitsCount ?? 0) > 0;
  const [pickedProducts, setPickedProducts] = useState<string[]>(offer.productIds ?? []);
  const [pickedCategories, setPickedCategories] = useState<string[]>(offer.categoryIds ?? []);
  const [priceRows, setPriceRows] = useState<PriceRows>(rowsFromPrices(offer.productPrices)); // PD-056
  const isFlash = offer.mechanism === 'FLASH_SALE';
  const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
  const toggle = (list: string[], set: (v: string[]) => void, id: string) => set(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  const [cloneName, setCloneName] = useState(`${offer.name} (copy)`);
  const [cloneCode, setCloneCode] = useState('');
  const manage = can('MANAGE_OFFERS');

  const save = async () => {
    setBusy(true); setError(null);
    try {
      const body: Record<string, unknown> = {};
      if (name !== offer.name) body.name = name;
      if (endAt && endAt !== offer.endAt.slice(0, 16)) body.endAt = new Date(endAt).toISOString();
      if (budget !== minorToEgpInput(offer.budgetCapMinor) && budget !== '') {
        const b = parseEgpToMinor(budget);
        if (!b.ok) { setError(t('Enter the budget in EGP, e.g. 500 or 750.50.', 'أدخل الميزانية بالجنيه، مثل 500 أو 750.50.')); return; }
        body.budgetCapMinor = b.minor;
      }
      if (alloc !== allocShown(offer.totalAllocationLimit) && alloc !== '') {
        const v = weightLimits ? parseKgToGrams(alloc.trim()) : Number.isInteger(Number(alloc)) ? Number(alloc) : null;
        if (v === null) { setError(weightLimits ? t('Enter the limit in kg, e.g. 0.5 or 3.5.', 'أدخل الحد بالكيلو، مثل 0.5 أو 3.5.') : t('Enter a whole number of pieces.', 'أدخل عددًا صحيحًا من القطع.')); return; }
        body.totalAllocationLimit = v;
      }
      if (nameAr !== (offer.nameAr ?? '')) body.nameAr = nameAr.trim();
      if (startAt && startAt !== (offer.startAt ?? '').slice(0, 16)) body.startAt = new Date(startAt).toISOString();
      const money = (raw: string, label: [string, string]): number | null | undefined => {
        if (raw.trim() === '') return null;
        const m = parseEgpToMinor(raw);
        if (!m.ok) { setError(t(`Enter ${label[0]} in EGP, e.g. 25 or 12.50.`, `أدخل ${label[1]} بالجنيه، مثل 25 أو 12.50.`)); return undefined; }
        return m.minor;
      };
      if (fundedBy !== (offer.fundedBy ?? 'HATLY') || (fundedBy === 'SHARED' && share !== String(offer.storeSharePercent ?? ''))) {
        body.fundedBy = fundedBy;
        if (fundedBy === 'SHARED') {
          const n = Number(share);
          if (!Number.isInteger(n) || n < 1 || n > 99) { setError(t("Enter the store's share as a whole % from 1 to 99.", 'أدخل نصيب المتجر كنسبة صحيحة من 1 إلى 99.')); return; }
          body.storeSharePercent = n;
        }
      }
      if (isBxgy) {
        if (buyQ !== String(offer.buyQuantity ?? '')) body.buyQuantity = Number(buyQ);
        if (getQ !== String(offer.getQuantity ?? '')) body.getQuantity = Number(getQ);
        if (getPct !== String(offer.getDiscountPercent ?? '')) body.getDiscountPercent = Number(getPct);
      } else if (isSubtotal) {
        if (discount !== (offer.discountValue == null ? '' : String(offer.discountValue / 100))) {
          const n = Number(discount);
          if (!Number.isFinite(n) || n <= 0) { setError(t('Enter the discount above 0.', 'أدخل خصمًا أكبر من صفر.')); return; }
          body.discountValue = Math.round(n * 100);
        }
        if (minOrder !== egp(offer.minimumEligibleSubtotalMinor)) { const v = money(minOrder, ['the minimum order', 'الحد الأدنى للطلب']); if (v === undefined) return; body.minimumEligibleSubtotalMinor = v ?? 0; }
        if (maxDiscount !== egp(offer.maximumDiscountMinor)) { const v = money(maxDiscount, ['the maximum discount', 'أقصى خصم']); if (v === undefined) return; if (v !== null) body.maximumDiscountMinor = v; }
        if (coupon !== (offer.couponCode ?? '')) body.couponCode = coupon || null;
      } else {
        // PD-056: each product's own price / % off; the offer price may be left empty when every product has its own
        const own = pricesFromRows(priceRows, pickedProducts, products);
        if (!own.ok) { setError(t(own.error[0], own.error[1])); return; }
        const everyPriced = pickedCategories.length === 0 && allPriced(priceRows, pickedProducts);
        const key = (ps: OfferProductPrice[]) => JSON.stringify([...ps].sort((a, b) => a.productId.localeCompare(b.productId)));
        if (key(own.prices) !== key(offer.productPrices ?? [])) body.productPrices = own.prices;
        if (specialPrice !== egp(offer.specialPriceMinor)) {
          const v = money(specialPrice, ['the offer price', 'سعر العرض']); if (v === undefined) return;
          if (v === null && !everyPriced) { setError(t('Enter the offer price, or give every product its own price.', 'أدخل سعر العرض، أو حدّد لكل منتج سعره.')); return; }
          body.specialPriceMinor = v;
        }
      }
      if (!sameSet(pickedProducts, offer.productIds ?? [])) body.productIds = pickedProducts;
      if (!sameSet(pickedCategories, offer.categoryIds ?? [])) body.categoryIds = pickedCategories;
      if (Object.keys(body).length === 0) { setError(t('Nothing to change.', 'لا شيء لتغييره.')); return; }
      await send('put', `/admin/offers/${offer.id}/rules`, body);
      toast.push('success', t('Offer updated.', 'تم تحديث العرض.')); setView(null); onChanged();
    } catch (e) { setError(apiErrorMessage(e, t('Could not update the offer.', 'تعذّر تحديث العرض.'))); } finally { setBusy(false); }
  };
  const clone = async () => {
    setBusy(true); setError(null);
    try {
      await send('post', `/admin/offers/${offer.id}/clone`, { name: cloneName, couponCode: cloneCode || null });
      toast.push('success', t('Cloned as an inactive copy. Review it, then activate.', 'تم النسخ كنسخة غير مفعّلة. راجعها ثم فعّلها.')); setView(null); onChanged();
    } catch (e) { setError(apiErrorMessage(e, t('Could not clone the offer.', 'تعذّر نسخ العرض.'))); } finally { setBusy(false); }
  };

  return (
    <span className="inline-flex flex-wrap gap-2">
      <button className="text-xs text-hatly-orangeDark underline" onClick={() => { setError(null); setView('perf'); }}>{t('Performance', 'الأداء')}</button>
      {manage && <button className="text-xs text-hatly-orangeDark underline" onClick={() => { setError(null); setView('edit'); }}>{t('Edit', 'تعديل')}</button>}
      {manage && <button className="text-xs text-hatly-orangeDark underline" onClick={() => { setError(null); setView('clone'); }}>{t('Clone', 'نسخ')}</button>}

      <Modal open={view === 'perf'} wide title={t(`Performance — ${offer.name}`, `الأداء — ${offer.name}`)} onClose={() => setView(null)}>{view === 'perf' && <Perf id={offer.id} />}</Modal>

      <Modal open={view === 'edit'} title={t('Edit offer', 'تعديل العرض')} onClose={() => !busy && setView(null)} footer={<><Button onClick={() => setView(null)} disabled={busy}>{t('Cancel', 'إلغاء')}</Button><Button variant="primary" loading={busy} onClick={save}>{t('Save', 'حفظ')}</Button></>}>
        <div className="space-y-3">
          <LabeledInput label={t('Name (English)', 'الاسم (إنجليزي)')} value={name} onChange={(e) => setName(e.target.value)} />
          <LabeledInput label={t('Name (Arabic)', 'الاسم (عربي)')} dir="rtl" value={nameAr} onChange={(e) => setNameAr(e.target.value)} />
          <label className="block text-sm">
            {t('Who pays the discount? (orders from now on)', 'من يتحمّل الخصم؟ (للطلبات الجديدة)')}
            <select data-testid="offer-edit-funded-by" value={fundedBy} onChange={(e) => setFundedBy(e.target.value as typeof fundedBy)} className="mt-1 w-full min-h-[40px] rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm">
              <option value="STORE">{t('The store (driver pays it less)', 'المتجر (المندوب يدفع له أقل)')}</option>
              <option value="HATLY">{t('Hatly (store paid in full)', 'هاتلي (المتجر يأخذ المبلغ كاملًا)')}</option>
              <option value="SHARED">{t('Shared (store pays its % at settlement)', 'مشترك (المتجر يدفع نسبته في التسوية)')}</option>
            </select>
          </label>
          {fundedBy === 'SHARED' && <LabeledInput label={t("Store's share (%)", 'نصيب المتجر (%)')} inputMode="numeric" dir="ltr" value={share} onChange={(e) => setShare(e.target.value.replace(/\D/g, ''))} />}
          {isBxgy ? (
            <div className="grid grid-cols-3 gap-2">
              <LabeledInput label={t('Buy', 'اشترِ')} inputMode="numeric" dir="ltr" value={buyQ} onChange={(e) => setBuyQ(e.target.value.replace(/\D/g, ''))} />
              <LabeledInput label={t('Get', 'واحصل على')} inputMode="numeric" dir="ltr" value={getQ} onChange={(e) => setGetQ(e.target.value.replace(/\D/g, ''))} />
              <LabeledInput label={t('Off (%)', 'خصم (%)')} inputMode="numeric" dir="ltr" value={getPct} onChange={(e) => setGetPct(e.target.value.replace(/\D/g, ''))} />
            </div>
          ) : isSubtotal ? (
            <>
              <LabeledInput data-testid="offer-edit-discount" label={offer.discountType === 'PERCENTAGE' ? t('Discount (%)', 'الخصم (%)') : t('Discount (EGP)', 'الخصم (جنيه)')} inputMode="decimal" dir="ltr" value={discount} onChange={(e) => setDiscount(e.target.value)} />
              <LabeledInput label={t('Minimum order (EGP)', 'الحد الأدنى للطلب (جنيه)')} inputMode="decimal" dir="ltr" value={minOrder} onChange={(e) => setMinOrder(e.target.value)} />
              {offer.discountType === 'PERCENTAGE' && <LabeledInput label={t('Maximum discount (EGP)', 'أقصى خصم (جنيه)')} inputMode="decimal" dir="ltr" value={maxDiscount} onChange={(e) => setMaxDiscount(e.target.value)} />}
              <LabeledInput label={t('Coupon code (empty = none; 4–20 letters/digits)', 'رمز القسيمة (فارغ = بدون؛ 4–20 حرفًا/رقمًا)')} dir="ltr" value={coupon} disabled={used} onChange={(e) => setCoupon(e.target.value.replace(/[^A-Za-z0-9]/g, '').toUpperCase())} />
              {used && <p className="text-xs text-gray-500">{t('The coupon stays fixed once used (customers already hold it) — clone the offer for a new code.', 'يبقى رمز القسيمة ثابتًا بعد الاستخدام (لدى العملاء) — انسخ العرض لرمز جديد.')}</p>}
            </>
          ) : (
            <LabeledInput data-testid="offer-edit-special-price" label={pickedProducts.length > 0 ? t('Offer price (EGP) — for products without their own price', 'سعر العرض (جنيه) — للمنتجات التي ليس لها سعر خاص') : t('Special price (EGP)', 'السعر الخاص (جنيه)')} inputMode="decimal" dir="ltr" value={specialPrice} onChange={(e) => setSpecialPrice(e.target.value)} />
          )}
          <LabeledInput label={used ? t('Starts at (fixed: the offer has been used)', 'يبدأ في (ثابت: تم استخدام العرض)') : t('Starts at', 'يبدأ في')} type="datetime-local" value={startAt} disabled={used} onChange={(e) => setStartAt(e.target.value)} />
          <LabeledInput label={t('Ends at', 'ينتهي في')} type="datetime-local" value={endAt} onChange={(e) => setEndAt(e.target.value)} />
          <LabeledInput label={t('Budget cap (EGP, can only be raised after use)', 'سقف الميزانية (بالجنيه، يمكن رفعه فقط بعد الاستخدام)')} inputMode="decimal" dir="ltr" value={budget} onChange={(e) => setBudget(e.target.value)} />
          <LabeledInput label={weightLimits ? t('Total quantity in kg (can only be raised after use)', 'إجمالي الكمية بالكيلو (يمكن رفعه فقط بعد الاستخدام)') : t('Total uses (can only be raised after use)', 'إجمالي الاستخدامات (يمكن رفعه فقط بعد الاستخدام)')} inputMode={weightLimits ? 'decimal' : 'numeric'} dir="ltr" value={alloc} onChange={(e) => setAlloc(weightLimits ? e.target.value : e.target.value.replace(/\D/g, ''))} />
          {(categories.length > 0 || products.length > 0) && (
            <fieldset className="rounded-lg border border-gray-200 p-2">
              <legend className="px-1 text-xs font-semibold text-gray-700">{t('Applies to (nothing ticked = the whole store)', 'يسري على (بدون اختيار = المتجر كله)')}</legend>
              <div className="max-h-48 space-y-2 overflow-y-auto text-xs">
                {categories.length > 0 && <p className="font-medium text-gray-500">{t('Categories', 'الأقسام')}</p>}
                {categories.map((c) => (
                  <label key={c.id} className="flex items-center gap-2"><input type="checkbox" checked={pickedCategories.includes(c.id)} onChange={() => toggle(pickedCategories, setPickedCategories, c.id)} />{c.name}{c.nameAr ? <bdi dir="rtl" className="text-gray-500"> · {c.nameAr}</bdi> : null}</label>
                ))}
                {products.length > 0 && <p className="font-medium text-gray-500">{t('Products', 'المنتجات')}</p>}
                {products.map((p) => (
                  <label key={p.id} className="flex items-center gap-2"><input type="checkbox" checked={pickedProducts.includes(p.id)} onChange={() => toggle(pickedProducts, setPickedProducts, p.id)} />{p.name}{p.nameAr ? <bdi dir="rtl" className="text-gray-500"> · {p.nameAr}</bdi> : null}</label>
                ))}
              </div>
            </fieldset>
          )}
          {isFlash && <OfferProductPrices productIds={pickedProducts} products={products} rows={priceRows} onChange={setPriceRows} />}
          <p className="text-xs text-gray-500">{t('Changes apply to new orders; past orders keep the discount they got. The kind of offer (discount or flash sale), percent-vs-fixed and the store stay — clone the offer for those.', 'التغييرات تسري على الطلبات الجديدة؛ الطلبات السابقة تحتفظ بخصمها. نوع العرض (خصم أو تخفيض سريع) ونسبة/مبلغ ثابت والمتجر تبقى كما هي — انسخ العرض لتغييرها.')}</p>
          {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
        </div>
      </Modal>

      <Modal open={view === 'clone'} title={t('Clone offer', 'نسخ العرض')} onClose={() => !busy && setView(null)} footer={<><Button onClick={() => setView(null)} disabled={busy}>{t('Cancel', 'إلغاء')}</Button><Button variant="primary" loading={busy} onClick={clone}>{t('Clone', 'نسخ')}</Button></>}>
        <div className="space-y-3">
          <LabeledInput label={t('New name', 'الاسم الجديد')} value={cloneName} onChange={(e) => setCloneName(e.target.value)} />
          <LabeledInput label={t('Coupon code (optional, 4–20 letters/digits)', 'رمز القسيمة (اختياري، 4–20 حرفًا/رقمًا)')} value={cloneCode} onChange={(e) => setCloneCode(e.target.value.replace(/[^A-Za-z0-9]/g, '').toUpperCase())} />
          <p className="text-xs text-gray-500">{t('The copy has the same rules and targeting, zero usage, and starts inactive.', 'للنسخة القواعد والاستهداف نفسهما، وبلا استخدام، وتبدأ غير مفعّلة.')}</p>
          {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
        </div>
      </Modal>
    </span>
  );
}

function Perf({ id }: { id: string }) {
  const { t, money, num, dateTime } = useLang();
  const perf = useApi<any>(`/admin/offers/${id}/performance`);
  const { page, setPage, limit } = usePaging(id, 10);
  const uses = useApi<any[]>(`/admin/offers/${id}/consumptions`, { page, limit });
  const d = perf.data;
  return (
    <div className="space-y-3">
      <Async state={perf} rows={3}>
        {d && (
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
            <dt className="text-gray-500">{t('Uses (net of reversed)', 'الاستخدامات (بعد استبعاد المعكوسة)')}</dt><dd className="text-end tabular-nums">{num(d.netConsumptions)} <span className="text-xs text-gray-500">/ {num(d.consumptions)} {t('recorded', 'مسجلة')}</span></dd>
            <dt className="text-gray-500">{t('Reversed', 'المعكوسة')}</dt><dd className="text-end tabular-nums">{num(d.reversed)}</dd>
            <dt className="text-gray-500">{t('Customers', 'العملاء')}</dt><dd className="text-end tabular-nums">{num(d.customers)}</dd>
            <dt className="text-gray-500">{t('Net discount given', 'صافي الخصم الممنوح')}</dt><dd className="text-end tabular-nums">{money(d.netDiscountMinor)}</dd>
            <dt className="text-gray-500">{t('Orders using it', 'الطلبات المستخدمة')}</dt><dd className="text-end tabular-nums">{num(d.ordersUsing)} · {money(d.ordersTotalMinor)}</dd>
            {d.budgetRemainingMinor !== null && <><dt className="text-gray-500">{t('Budget remaining', 'الميزانية المتبقية')}</dt><dd className="text-end tabular-nums">{money(d.budgetRemainingMinor)}</dd></>}
          </dl>
        )}
      </Async>
      <p className="text-xs text-gray-500">{t('Figures come straight from the recorded consumption rows. No return-on-investment is estimated.', 'الأرقام من سجلات الاستخدام مباشرة. لا تُقدَّر عوائد الاستثمار.')}</p>
      <DataTable rows={uses.data} rowKey={(r: any) => r.id} loading={uses.loading} error={uses.error} status={uses.status} onRetry={uses.reload} emptyTitle={t('Not used yet', 'لم يُستخدم بعد')} columns={[
        { key: 'at', header: t('When', 'متى'), cell: (r: any) => dateTime(r.createdAt) },
        { key: 'o', header: t('Order', 'الطلب'), cell: (r: any) => (r.orderNumber ? <Link className="text-hatly-orangeDark hover:underline" href={`/order-management?q=${encodeURIComponent(r.orderNumber)}`}>{r.orderNumber}</Link> : '—') },
        { key: 'd', header: t('Discount', 'الخصم'), align: 'end', cell: (r: any) => money(r.discountMinor) },
        { key: 'r', header: t('State', 'الحالة'), cell: (r: any) => (r.reversed ? t('Reversed', 'معكوس') : t('Applied', 'مطبّق')) },
      ]} />
      {uses.meta && <Pagination page={page} limit={limit} total={uses.meta.total} onPage={setPage} />}
    </div>
  );
}
