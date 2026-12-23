'use client';
import { parseKgToGrams } from '../../../lib/money';
import { DeleteRecordButton } from '../../../components/admin/DeleteRecordButton';

import { useEffect, useState } from 'react';
import { VendorBranch, listVendorBranches } from '../../../lib/api/admin-vendors';
import { Product, ProductCategory, listProducts, listCategories } from '../../../lib/api/admin-catalog';
import {
  type OfferFundedBy,
  CreateOfferInput,
  DiscountType,
  Offer,
  OfferMechanism,
  activateOffer,
  createOffer,
  deactivateOffer,
  listOffers,
} from '../../../lib/api/admin-offers';
import { apiErrorMessage } from '../../../lib/api/errors';
import { OfferTools } from '../../../components/marketing/OfferTools';
import { OfferProductPrices, type PriceRows, allPriced, pricesFromRows } from '../../../components/marketing/OfferProductPrices';
import { useLang } from '../../../lib/ui/lang';
import { usePermissions } from '../../../lib/ui/permissions';

/**
 * Admin Offers Management UI. Reuses the existing Admin catalog/branch
 * APIs for all real data — no fixtures, no hardcoded ids. The backend
 * has no general field-level update endpoint for an existing Offer
 * (confirmed by inspection — deliberate, to avoid retroactively
 * changing the meaning of historical consumption snapshots), so this
 * page only supports Create + Activate/Deactivate, never editing an
 * existing offer's fields — that limitation is real, not an oversight.
 */
export default function AdminOffersPage() {
  const { t: tl, money } = useLang();
  // PD-028 E: Hatly-paid and shared offers need their own permission.
  const canFundByHatly = usePermissions().can('MANAGE_HATLY_FUNDED_DISCOUNTS');
  const [offerFilter, setOfferFilter] = useState<'ALL' | 'LIVE' | 'SCHEDULED' | 'ENDED' | 'INACTIVE'>('ALL');
  const [branches, setBranches] = useState<VendorBranch[] | null>(null);
  const [selectedBranchId, setSelectedBranchId] = useState('');
  const [offers, setOffers] = useState<Offer[] | null>(null);
  const [products, setProducts] = useState<Product[] | null>(null);
  const [categories, setCategories] = useState<ProductCategory[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);

  const [showCreateForm, setShowCreateForm] = useState(false);
  const [mechanism, setMechanism] = useState<OfferMechanism>('SUBTOTAL_DISCOUNT');
  const [name, setName] = useState('');
  const [nameAr, setNameAr] = useState('');
  const [discountType, setDiscountType] = useState<DiscountType>('PERCENTAGE');
  const [discountValue, setDiscountValue] = useState('');
  const [minimumEligibleSubtotal, setMinimumEligibleSubtotal] = useState('');
  const [maximumDiscount, setMaximumDiscount] = useState('');
  const [specialPrice, setSpecialPrice] = useState('');
  // PD-027: who pays, and Buy X get Y
  const [fundedBy, setFundedBy] = useState<OfferFundedBy>('STORE');
  const [storeSharePercent, setStoreSharePercent] = useState('');
  const [buyQuantity, setBuyQuantity] = useState('1');
  const [getQuantity, setGetQuantity] = useState('1');
  const [getDiscountPercent, setGetDiscountPercent] = useState('100');
  const [startAt, setStartAt] = useState('');
  const [endAt, setEndAt] = useState('');
  const [targetingMode, setTargetingMode] = useState<'BRANCH_WIDE' | 'PRODUCT' | 'CATEGORY'>('BRANCH_WIDE');
  const [targetProductIds, setTargetProductIds] = useState<string[]>([]);
  const [priceRows, setPriceRows] = useState<PriceRows>({}); // PD-056: each product's own sale price / % off
  const [targetCategoryId, setTargetCategoryId] = useState('');
  const [perCustomerLifetimeLimit, setPerCustomerLifetimeLimit] = useState('');
  const [totalAllocationLimit, setTotalAllocationLimit] = useState('');
  const [budgetCapMinor, setBudgetCapMinor] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [actionErrorById, setActionErrorById] = useState<Record<string, string>>({});

  useEffect(() => {
    listVendorBranches()
      .then(setBranches)
      .catch((err) => setListError(apiErrorMessage(err, tl("Failed to load branches.", "تعذّر تحميل الفروع."))));
  }, []);

  useEffect(() => {
    if (!selectedBranchId) return;
    refresh(selectedBranchId);
  }, [selectedBranchId]);

  async function refresh(branchId: string) {
    setListError(null);
    try {
      const [offersData, productsData, categoriesData] = await Promise.all([
        listOffers(branchId),
        listProducts(branchId),
        listCategories(branchId),
      ]);
      setOffers(offersData);
      setProducts(productsData);
      setCategories(categoriesData);
    } catch (err: any) {
      setListError(apiErrorMessage(err, tl("Failed to load offers.", "تعذّر تحميل العروض.")));
    }
  }

  function resetForm() {
    setName('');
    setNameAr('');
    setDiscountType('PERCENTAGE');
    setDiscountValue('');
    setMinimumEligibleSubtotal('');
    setMaximumDiscount('');
    setSpecialPrice('');
    setFundedBy('STORE');
    setStoreSharePercent('');
    setBuyQuantity('1');
    setGetQuantity('1');
    setGetDiscountPercent('100');
    setStartAt('');
    setEndAt('');
    setTargetingMode('BRANCH_WIDE');
    setTargetProductIds([]);
    setPriceRows({});
    setTargetCategoryId('');
    setPerCustomerLifetimeLimit('');
    setTotalAllocationLimit('');
    setBudgetCapMinor('');
    setCreateError(null);
  }

  // Offer limits count pieces, or GRAMS for products sold by weight. Work out which applies from the targeted products so the admin types
  // pieces or kg (with decimals) — never grams. A mix of both cannot share one limit number.
  const targeted = (products ?? []).filter((p) =>
    targetingMode === 'PRODUCT' ? targetProductIds.includes(p.id) : targetingMode === 'CATEGORY' ? p.categoryId === targetCategoryId : true,
  );
  const limitUnit: 'PIECE' | 'WEIGHT' | 'MIXED' = targeted.length > 0 && targeted.every((p) => p.pricingUnit === 'WEIGHT') ? 'WEIGHT' : targeted.some((p) => p.pricingUnit === 'WEIGHT') ? 'MIXED' : 'PIECE';
  const limitLabel = limitUnit === 'WEIGHT' ? '(kg, e.g. 0.5 or 3.5)' : limitUnit === 'MIXED' ? '(pieces — items sold by weight need their own offer)' : '(pieces)';
  const toLimit = (v: string): number | undefined | null => {
    if (!v.trim()) return undefined;
    if (limitUnit === 'WEIGHT') { const g = parseKgToGrams(v.trim()); return g !== null && g > 0 ? g : null; }
    const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null;
  };

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (isCreating || !selectedBranchId) return;
    if (mechanism !== 'SUBTOTAL_DISCOUNT' && limitUnit === 'MIXED' && (perCustomerLifetimeLimit.trim() || totalAllocationLimit.trim())) {
      setCreateError(tl("These products mix items sold by piece and by weight, so one limit cannot fit both. Create separate offers, or leave the limits empty.", "تجمع هذه المنتجات بين البيع بالقطعة والوزن، لذلك لا يصلح حد واحد لكليهما. أنشئ عروضًا منفصلة أو اترك الحدود فارغة."));
      return;
    }
    if (toLimit(perCustomerLifetimeLimit) === null || toLimit(totalAllocationLimit) === null) {
      setCreateError(limitUnit === 'WEIGHT' ? tl("Enter the limits in kg, e.g. 0.5, 1 or 3.5 (up to 3 decimals).", "أدخل الحدود بالكيلوجرام، مثل 0.5 أو 1 أو 3.5 (حتى 3 منازل عشرية).") : tl("Enter the limits as whole numbers of pieces.", "أدخل الحدود كعدد صحيح من القطع."));
      return;
    }
    if (targetingMode === 'PRODUCT' && targetProductIds.length === 0) {
      setCreateError(tl('Tick at least one product.', 'اختر منتجًا واحدًا على الأقل.'));
      return;
    }
    const pickedForPrices = mechanism === 'FLASH_SALE' && targetingMode === 'PRODUCT' ? targetProductIds : [];
    const own = pricesFromRows(priceRows, pickedForPrices, products ?? []);
    if (!own.ok) { setCreateError(tl(own.error[0], own.error[1])); return; }
    const everyProductPriced = allPriced(priceRows, pickedForPrices);
    setIsCreating(true);
    setCreateError(null);
    try {
      const input: CreateOfferInput = {
        vendorBranchId: selectedBranchId,
        name,
        nameAr: nameAr.trim(),
        mechanism,
        startAt: new Date(startAt).toISOString(),
        endAt: new Date(endAt).toISOString(),
        productIds: targetingMode === 'PRODUCT' && targetProductIds.length > 0 ? targetProductIds : undefined,
        categoryIds: targetingMode === 'CATEGORY' && targetCategoryId ? [targetCategoryId] : undefined,
        perCustomerLifetimeLimit: toLimit(perCustomerLifetimeLimit) ?? undefined,
        totalAllocationLimit: toLimit(totalAllocationLimit) ?? undefined,
        budgetCapMinor: budgetCapMinor ? Math.round(Number(budgetCapMinor) * 100) : undefined,
        fundedBy,
        storeSharePercent: fundedBy === 'SHARED' ? Number(storeSharePercent) : undefined,
      };
      if (mechanism === 'SUBTOTAL_DISCOUNT') {
        input.discountType = discountType;
        input.discountValue = discountType === 'PERCENTAGE' ? Math.round(Number(discountValue) * 100) : Math.round(Number(discountValue) * 100);
        input.minimumEligibleSubtotalMinor = minimumEligibleSubtotal ? Math.round(Number(minimumEligibleSubtotal) * 100) : undefined;
        input.maximumDiscountMinor = maximumDiscount ? Math.round(Number(maximumDiscount) * 100) : undefined;
      } else if (mechanism === 'BUY_X_GET_Y') {
        input.buyQuantity = Number(buyQuantity);
        input.getQuantity = Number(getQuantity);
        input.getDiscountPercent = Number(getDiscountPercent);
      } else {
        // PD-056: the offer price is for the products without their own; not needed when every product has its own
        if (specialPrice.trim()) input.specialPriceMinor = Math.round(Number(specialPrice) * 100);
        else if (!everyProductPriced) { setCreateError(tl('Enter the offer price, or give every product its own price.', 'أدخل سعر العرض، أو حدّد لكل منتج سعره.')); return; }
        if (own.prices.length > 0) input.productPrices = own.prices;
      }

      await createOffer(input);
      setShowCreateForm(false);
      resetForm();
      await refresh(selectedBranchId);
    } catch (err: any) {
      // Mutual-exclusion and other structured backend errors surface
      // their real message directly — never a generic/raw stack trace.
      setCreateError(apiErrorMessage(err, tl("Failed to create offer.", "تعذّر إنشاء العرض.")));
    } finally {
      setIsCreating(false);
    }
  }

  async function handleToggleActive(offer: Offer) {
    setActionErrorById((prev) => ({ ...prev, [offer.id]: '' }));
    try {
      offer.isActive ? await deactivateOffer(offer.id) : await activateOffer(offer.id);
      await refresh(selectedBranchId);
    } catch (err: any) {
      setActionErrorById((prev) => ({ ...prev, [offer.id]: apiErrorMessage(err, tl("Failed to update offer.", "تعذّر تحديث العرض.") )}));
    }
  }

  function formatMinor(minor: number | null): string {
    if (minor == null) return '—';
    return money(minor);
  }

  function targetingSummary(offer: Offer): string {
    if (offer.productIds.length > 0) {
      const names = offer.productIds.map((id) => products?.find((pr) => pr.id === id));
      const en = names.map((p, i) => p?.name ?? offer.productIds[i]).join(', ');
      const ar = names.map((p, i) => p?.nameAr || p?.name || offer.productIds[i]).join('، ');
      return offer.productIds.length === 1 ? tl(`Product: ${en}`, `المنتج: ${ar}`) : tl(`Products: ${en}`, `المنتجات: ${ar}`);
    }
    if (offer.categoryIds.length > 0) {
      const c = categories?.find((cat) => cat.id === offer.categoryIds[0]);
      return tl(`Category: ${c?.name ?? offer.categoryIds[0]}`, `القسم: ${c?.nameAr || c?.name || offer.categoryIds[0]}`);
    }
    return tl("Branch-wide", "الفرع بالكامل");
  }

  function fundingSummary(offer: Offer): string {
    if (offer.fundedBy === 'STORE') return tl('Paid by the store (the driver pays the store less)', 'على حساب المتجر (المندوب يدفع للمتجر أقل)');
    if (offer.fundedBy === 'SHARED') return tl(`Shared: the store pays ${offer.storeSharePercent}% at its settlement`, `مشترك: المتجر يدفع ${offer.storeSharePercent}% في التسوية`);
    return tl('Paid by Hatly (the store is paid in full)', 'على حساب هاتلي (المتجر يأخذ المبلغ كاملًا)');
  }

  function mechanismSummary(offer: Offer): string {
    if (offer.mechanism === 'BUY_X_GET_Y') {
      const pct = offer.getDiscountPercent ?? 100;
      const what = pct >= 100 ? tl('free', 'مجانًا') : tl(`at ${pct}% off`, `بخصم ${pct}%`);
      return tl(`Buy ${offer.buyQuantity}, get ${offer.getQuantity} ${what} (the cheapest pieces)`, `اشترِ ${offer.buyQuantity} واحصل على ${offer.getQuantity} ${what} (الأرخص)`);
    }
    if (offer.mechanism === 'SUBTOTAL_DISCOUNT') {
      const value =
        offer.discountType === 'PERCENTAGE' ? `${((offer.discountValue ?? 0) / 100).toFixed(0)}%` : formatMinor(offer.discountValue);
      return tl(`${value} off eligible products`, `خصم ${value} على المنتجات المؤهلة`);
    }
    const own = offer.productPrices ?? [];
    if (own.length > 0) {
      const shown = own.map((pp) => {
        const p = products?.find((pr) => pr.id === pp.productId);
        const v = pp.specialPriceMinor != null ? formatMinor(pp.specialPriceMinor) : `-${pp.discountPercent}%`;
        return { en: `${p?.name ?? '…'} ${v}`, ar: `${p?.nameAr || p?.name || '…'} ${v}` };
      });
      const rest = offer.specialPriceMinor != null ? tl(`; others ${formatMinor(offer.specialPriceMinor)}`, `؛ الباقي ${formatMinor(offer.specialPriceMinor)}`) : '';
      return tl(`Special prices: ${shown.map((x) => x.en).join(', ')}`, `أسعار خاصة: ${shown.map((x) => x.ar).join('، ')}`) + rest;
    }
    return tl(`Special Price ${formatMinor(offer.specialPriceMinor)}`, `السعر الخاص ${formatMinor(offer.specialPriceMinor)}`);
  }

  /** Derived only from the offer's own fields: inactive, not started yet, running now, or ended. */
  const offerState = (o: { isActive: boolean; startAt: string; endAt: string }): 'LIVE' | 'SCHEDULED' | 'ENDED' | 'INACTIVE' => {
    const now = Date.now();
    return !o.isActive ? 'INACTIVE' : new Date(o.endAt).getTime() <= now ? 'ENDED' : new Date(o.startAt).getTime() > now ? 'SCHEDULED' : 'LIVE';
  };
  const stateTone = { LIVE: 'bg-green-100 text-green-700', SCHEDULED: 'bg-blue-100 text-blue-700', ENDED: 'bg-amber-100 text-amber-800', INACTIVE: 'bg-gray-200 text-gray-600' } as const;
  const stateLabel = { LIVE: tl('Live now', 'يعمل الآن'), SCHEDULED: tl('Scheduled', 'مجدول'), ENDED: tl('Ended', 'منتهٍ'), INACTIVE: tl('Inactive', 'غير نشط') } as const;
  const shownOffers = (offers ?? []).filter((o) => offerFilter === 'ALL' || offerState(o) === offerFilter);

  return (
    <div className="max-w-6xl">
      <div className="mb-2 min-w-0"><h1 className="text-xl font-semibold text-gray-900 sm:text-2xl">{tl('Store offers', 'عروض المتاجر')}</h1><p className="mt-1 max-w-3xl text-sm text-gray-500">{tl("Discounts and flash sales one store offers on its own items, with their dates and targeting. Hatly-wide codes and deals are in Codes & deals.", 'الخصومات والعروض السريعة التي يقدمها متجر على منتجاته، بتواريخها واستهدافها. أكواد وخصومات هاتلي العامة في «أكواد وخصومات».')}</p></div>

      <div className="mt-4">
        <label className="text-sm font-medium">{tl("Vendor Branch", "فرع المتجر")}</label>
        <select
          value={selectedBranchId}
          onChange={(e) => setSelectedBranchId(e.target.value)}
          className="mt-1 block w-full min-h-[44px] rounded-lg sm:ml-2 sm:mt-0 sm:inline-block sm:w-auto rounded-lg border px-3 py-1.5 text-sm border-gray-300 bg-white shadow-sm focus:border-hatly-orange focus:outline-none focus:ring-2 focus:ring-hatly-orange/30 disabled:bg-gray-100"
        >
          <option value="">{tl("Select a branch…", "اختر فرعًا…")}</option>
          {branches?.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
      </div>

      {listError && <p className="mt-2 text-sm text-red-600">{listError}</p>}

      {selectedBranchId && (
        <>
          <div className="mt-4 flex justify-end">
            <button
              onClick={() => setShowCreateForm((v) => !v)}
              className="min-h-[44px] rounded-lg bg-hatly-orange px-4 py-2 text-sm font-medium text-white shadow-sm hover:bg-hatly-orangeDark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-hatly-orange/40"
            >
              {showCreateForm ? tl("Cancel", "إلغاء") : tl("New Offer", "عرض جديد")}
            </button>
          </div>

          {showCreateForm && (
            <form onSubmit={handleCreate} className="mt-3 space-y-3 rounded-xl border bg-white p-4 border-gray-200 shadow-sm">
              <div>
                <label className="block text-sm font-medium">{tl("Mechanism", "آلية العرض")}</label>
                <select
                  value={mechanism}
                  onChange={(e) => setMechanism(e.target.value as OfferMechanism)}
                  className="mt-1 w-full min-h-[40px] rounded-lg border px-3 py-1.5 text-sm border-gray-300 bg-white shadow-sm focus:border-hatly-orange focus:outline-none focus:ring-2 focus:ring-hatly-orange/30 disabled:bg-gray-100"
                >
                  <option value="SUBTOTAL_DISCOUNT">{tl("Subtotal Discount", "خصم الإجمالي")}</option>
                  <option value="FLASH_SALE">{tl("Flash Sale", "عرض سريع")}</option>
                  <option value="BUY_X_GET_Y">{tl("Buy X get Y / 2nd piece discount", "اشترِ X واحصل على Y / خصم القطعة الثانية")}</option>
                  {/* PD-022 B: Hatly drivers deliver, so a store cannot give delivery-fee discounts yet. */}
                  <option value="DELIVERY_FEE" disabled>{tl("Delivery fee discount (stores with their own drivers — not ready yet)", "خصم على رسوم التوصيل (للمتاجر التي لديها مناديب خاصين — غير جاهز بعد)")}</option>
                </select>
                <p className="mt-1 text-xs text-gray-500" data-testid="offer-delivery-fee-hint">
                  {branches?.find((b) => b.id === selectedBranchId)?.hasOwnDrivers
                    ? tl("This store has its own drivers, but delivery-fee offers are not ready yet.", "لدى هذا المتجر مناديب خاصون، لكن عروض رسوم التوصيل غير جاهزة بعد.")
                    : tl("Delivery-fee offers are only for stores with their own drivers. Hatly drivers deliver this store's orders; Hatly-wide delivery deals are in Codes & deals.", "عروض رسوم التوصيل للمتاجر التي لديها مناديب خاصون فقط. مناديب هاتلي يوصّلون طلبات هذا المتجر؛ خصومات التوصيل العامة في «أكواد وخصومات».")}
                </p>
              </div>

              <div data-testid="offer-funded-by">
                <label className="block text-sm font-medium">{tl('Who pays the discount?', 'من يتحمّل الخصم؟')}</label>
                <select value={fundedBy} onChange={(e) => setFundedBy(e.target.value as OfferFundedBy)} className="mt-1 w-full min-h-[40px] rounded-lg border px-3 py-1.5 text-sm border-gray-300 bg-white shadow-sm focus:border-hatly-orange focus:outline-none focus:ring-2 focus:ring-hatly-orange/30">
                  <option value="STORE">{tl('The store — the driver pays the store the reduced amount', 'المتجر — المندوب يدفع للمتجر المبلغ بعد الخصم')}</option>
                  <option value="HATLY" disabled={!canFundByHatly}>{tl('Hatly — the store is paid the full amount', 'هاتلي — المتجر يأخذ المبلغ كاملًا')}</option>
                  <option value="SHARED" disabled={!canFundByHatly}>{tl('Shared — the store is paid in full and pays its share at settlement', 'مشترك — المتجر يأخذ المبلغ كاملًا ويدفع نصيبه في التسوية')}</option>
                </select>
                {!canFundByHatly && <p className="mt-1 text-xs text-gray-500">{tl('Hatly-paid and shared discounts need the "Hatly-paid discounts" permission.', 'الخصومات على حساب هاتلي أو المشتركة تحتاج صلاحية "خصومات على حساب هاتلي".')}</p>}
                {fundedBy === 'SHARED' && (
                  <label className="mt-2 block text-sm">
                    {tl("Store's share of the discount (%)", 'نصيب المتجر من الخصم (%)')}
                    <input type="number" min="1" max="99" step="1" required value={storeSharePercent} onChange={(e) => setStoreSharePercent(e.target.value)} className="mt-1 w-full min-h-[40px] rounded-lg border px-3 py-1.5 text-sm border-gray-300 bg-white shadow-sm" />
                  </label>
                )}
              </div>

              <div>
                <label className="block text-sm font-medium">{tl("Name (English)", "الاسم بالإنجليزية")}</label>
                <input value={name} onChange={(e) => setName(e.target.value)} required className="mt-1 w-full min-h-[40px] rounded-lg border px-3 py-1.5 text-sm border-gray-300 bg-white shadow-sm focus:border-hatly-orange focus:outline-none focus:ring-2 focus:ring-hatly-orange/30 disabled:bg-gray-100" />
              </div>
              <div>
                <label className="block text-sm font-medium">{tl("Name (Arabic) — الاسم بالعربي", "الاسم بالعربية")}</label>
                <input dir="rtl" value={nameAr} onChange={(e) => setNameAr(e.target.value)} required className="mt-1 w-full min-h-[40px] rounded-lg border px-3 py-1.5 text-sm border-gray-300 bg-white shadow-sm focus:border-hatly-orange focus:outline-none focus:ring-2 focus:ring-hatly-orange/30 disabled:bg-gray-100" />
              </div>

              <div>
                <label className="block text-sm font-medium">{tl("Targeting", "نطاق التطبيق")}</label>
                <select
                  value={targetingMode}
                  onChange={(e) => setTargetingMode(e.target.value as any)}
                  className="mt-1 w-full min-h-[40px] rounded-lg border px-3 py-1.5 text-sm border-gray-300 bg-white shadow-sm focus:border-hatly-orange focus:outline-none focus:ring-2 focus:ring-hatly-orange/30 disabled:bg-gray-100"
                >
                  <option value="BRANCH_WIDE">{tl("Branch-wide (applies to every product)", "الفرع بالكامل (يشمل كل المنتجات)")}</option>
                  <option value="PRODUCT">{tl("Specific products", "منتجات محددة")}</option>
                  <option value="CATEGORY">{tl("Specific Category", "قسم محدد")}</option>
                </select>
                {targetingMode === 'PRODUCT' && (
                  <div className="mt-1 max-h-56 space-y-1 overflow-y-auto rounded-lg border border-gray-300 bg-white p-2 text-sm" data-testid="offer-target-products">
                    {(products ?? []).length === 0 && <p className="text-xs text-gray-500">{tl('This branch has no products.', 'لا توجد منتجات في هذا الفرع.')}</p>}
                    {products?.map((p) => (
                      <label key={p.id} className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={targetProductIds.includes(p.id)}
                          onChange={() => setTargetProductIds((ids) => (ids.includes(p.id) ? ids.filter((x) => x !== p.id) : [...ids, p.id]))}
                        />
                        <span className="min-w-0 truncate">{p.name}{p.nameAr ? <span className="text-gray-500"> · <bdi dir="rtl">{p.nameAr}</bdi></span> : null}</span>
                        <bdi dir="ltr" className="ms-auto text-xs text-gray-500">{formatMinor(p.priceMinor)}</bdi>
                      </label>
                    ))}
                  </div>
                )}
                {targetingMode === 'CATEGORY' && (
                  <select
                    value={targetCategoryId}
                    onChange={(e) => setTargetCategoryId(e.target.value)}
                    required
                    className="mt-1 w-full min-h-[40px] rounded-lg border px-3 py-1.5 text-sm border-gray-300 bg-white shadow-sm focus:border-hatly-orange focus:outline-none focus:ring-2 focus:ring-hatly-orange/30 disabled:bg-gray-100"
                  >
                    <option value="">{tl("Select a category…", "اختر قسمًا…")}</option>
                    {categories?.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              {mechanism === 'SUBTOTAL_DISCOUNT' ? (
                <>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="block text-sm font-medium">{tl("Discount Type", "نوع الخصم")}</label>
                      <select
                        value={discountType}
                        onChange={(e) => setDiscountType(e.target.value as DiscountType)}
                        className="mt-1 w-full min-h-[40px] rounded-lg border px-3 py-1.5 text-sm border-gray-300 bg-white shadow-sm focus:border-hatly-orange focus:outline-none focus:ring-2 focus:ring-hatly-orange/30 disabled:bg-gray-100"
                      >
                        <option value="PERCENTAGE">{tl("Percentage", "نسبة مئوية")}</option>
                        <option value="FIXED">{tl("Fixed Amount", "مبلغ ثابت")}</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-sm font-medium">
                        {discountType === 'PERCENTAGE' ? tl("Discount %", "نسبة الخصم %") : tl("Discount Amount (EGP)", "مبلغ الخصم (ج.م)")}
                      </label>
                      <input
                        type="number"
                        value={discountValue}
                        onChange={(e) => setDiscountValue(e.target.value)}
                        required
                        min="0"
                        className="mt-1 w-full min-h-[40px] rounded-lg border px-3 py-1.5 text-sm border-gray-300 bg-white shadow-sm focus:border-hatly-orange focus:outline-none focus:ring-2 focus:ring-hatly-orange/30 disabled:bg-gray-100"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="block text-sm font-medium">{tl("Minimum Eligible Subtotal (EGP)", "الحد الأدنى للإجمالي المؤهل (ج.م)")}</label>
                      <input
                        type="number"
                        value={minimumEligibleSubtotal}
                        onChange={(e) => setMinimumEligibleSubtotal(e.target.value)}
                        min="0"
                        className="mt-1 w-full min-h-[40px] rounded-lg border px-3 py-1.5 text-sm border-gray-300 bg-white shadow-sm focus:border-hatly-orange focus:outline-none focus:ring-2 focus:ring-hatly-orange/30 disabled:bg-gray-100"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium">{tl("Maximum Discount (EGP)", "الحد الأقصى للخصم (ج.م)")}</label>
                      <input
                        type="number"
                        value={maximumDiscount}
                        onChange={(e) => setMaximumDiscount(e.target.value)}
                        min="0"
                        className="mt-1 w-full min-h-[40px] rounded-lg border px-3 py-1.5 text-sm border-gray-300 bg-white shadow-sm focus:border-hatly-orange focus:outline-none focus:ring-2 focus:ring-hatly-orange/30 disabled:bg-gray-100"
                      />
                    </div>
                  </div>
                </>
              ) : (
                <>
                  {mechanism === 'BUY_X_GET_Y' ? (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3" data-testid="offer-bxgy">
                      <label className="block text-sm font-medium">
                        {tl('Buy (pieces)', 'اشترِ (قطع)')}
                        <input type="number" min="1" max="20" step="1" required value={buyQuantity} onChange={(e) => setBuyQuantity(e.target.value)} className="mt-1 w-full min-h-[40px] rounded-lg border px-3 py-1.5 text-sm border-gray-300 bg-white shadow-sm" />
                      </label>
                      <label className="block text-sm font-medium">
                        {tl('Get (pieces)', 'واحصل على (قطع)')}
                        <input type="number" min="1" max="20" step="1" required value={getQuantity} onChange={(e) => setGetQuantity(e.target.value)} className="mt-1 w-full min-h-[40px] rounded-lg border px-3 py-1.5 text-sm border-gray-300 bg-white shadow-sm" />
                      </label>
                      <label className="block text-sm font-medium">
                        {tl('Discount on them (%) — 100 = free', 'خصم عليها (%) — 100 = مجانًا')}
                        <input type="number" min="1" max="100" step="1" required value={getDiscountPercent} onChange={(e) => setGetDiscountPercent(e.target.value)} className="mt-1 w-full min-h-[40px] rounded-lg border px-3 py-1.5 text-sm border-gray-300 bg-white shadow-sm" />
                      </label>
                      <p className="text-xs text-gray-500 sm:col-span-3">
                        {tl('The cheapest pieces get the discount. Examples: buy 1 get 1 free; buy 1 get 1 at 50% (2nd piece half price); buy 2 get 1 free. Limits below count discounted pieces.', 'الخصم على القطع الأرخص. أمثلة: اشترِ 1 واحصل على 1 مجانًا؛ اشترِ 1 والثانية بخصم 50%؛ اشترِ 2 والثالثة مجانًا. الحدود بالأسفل تُحسب بعدد القطع المخصومة.')}
                      </p>
                    </div>
                  ) : (
                  <div className="space-y-3">
                    <div>
                      <label className="block text-sm font-medium">
                        {targetingMode === 'PRODUCT' && targetProductIds.length > 0
                          ? tl('Offer price (EGP) — for products without their own price', 'سعر العرض (ج.م) — للمنتجات التي ليس لها سعر خاص')
                          : tl("Special Price (EGP)", "السعر الخاص (ج.م)")}
                      </label>
                      <input
                        type="number"
                        value={specialPrice}
                        onChange={(e) => setSpecialPrice(e.target.value)}
                        required={!(targetingMode === 'PRODUCT' && allPriced(priceRows, targetProductIds))}
                        min="0"
                        step="0.01"
                        className="mt-1 w-full min-h-[40px] rounded-lg border px-3 py-1.5 text-sm border-gray-300 bg-white shadow-sm focus:border-hatly-orange focus:outline-none focus:ring-2 focus:ring-hatly-orange/30 disabled:bg-gray-100"
                      />
                    </div>
                    {targetingMode === 'PRODUCT' && (
                      <OfferProductPrices productIds={targetProductIds} products={products ?? []} rows={priceRows} onChange={setPriceRows} />
                    )}
                  </div>
                  )}
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="block text-sm font-medium">{tl('Per-Customer Cumulative Limit', 'الحد التراكمي لكل عميل')} {limitLabel}</label>
                      <input
                        inputMode="decimal"
                        dir="ltr"
                        value={perCustomerLifetimeLimit}
                        onChange={(e) => setPerCustomerLifetimeLimit(e.target.value)}
                        min="0"
                        className="mt-1 w-full min-h-[40px] rounded-lg border px-3 py-1.5 text-sm border-gray-300 bg-white shadow-sm focus:border-hatly-orange focus:outline-none focus:ring-2 focus:ring-hatly-orange/30 disabled:bg-gray-100"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium">{tl('Global Total Allocation', 'الحد الإجمالي للكمية المخصصة')} {limitLabel}</label>
                      <input
                        inputMode="decimal"
                        dir="ltr"
                        value={totalAllocationLimit}
                        onChange={(e) => setTotalAllocationLimit(e.target.value)}
                        min="0"
                        className="mt-1 w-full min-h-[40px] rounded-lg border px-3 py-1.5 text-sm border-gray-300 bg-white shadow-sm focus:border-hatly-orange focus:outline-none focus:ring-2 focus:ring-hatly-orange/30 disabled:bg-gray-100"
                      />
                    </div>
                  </div>
                </>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-sm font-medium">{tl("Start", "البداية")}</label>
                  <input
                    type="datetime-local"
                    value={startAt}
                    onChange={(e) => setStartAt(e.target.value)}
                    required
                    className="mt-1 w-full min-h-[40px] rounded-lg border px-3 py-1.5 text-sm border-gray-300 bg-white shadow-sm focus:border-hatly-orange focus:outline-none focus:ring-2 focus:ring-hatly-orange/30 disabled:bg-gray-100"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium">{tl("End", "النهاية")}</label>
                  <input
                    type="datetime-local"
                    value={endAt}
                    onChange={(e) => setEndAt(e.target.value)}
                    required
                    className="mt-1 w-full min-h-[40px] rounded-lg border px-3 py-1.5 text-sm border-gray-300 bg-white shadow-sm focus:border-hatly-orange focus:outline-none focus:ring-2 focus:ring-hatly-orange/30 disabled:bg-gray-100"
                  />
                </div>
              </div>

              {mechanism !== 'FLASH_SALE' && (
                <div>
                  <label className="block text-sm font-medium">{tl("Budget Cap (EGP, optional)", "سقف الميزانية (ج.م، اختياري)")}</label>
                  <input
                    type="number"
                    value={budgetCapMinor}
                    onChange={(e) => setBudgetCapMinor(e.target.value)}
                    min="0"
                    className="mt-1 w-full min-h-[40px] rounded-lg border px-3 py-1.5 text-sm border-gray-300 bg-white shadow-sm focus:border-hatly-orange focus:outline-none focus:ring-2 focus:ring-hatly-orange/30 disabled:bg-gray-100"
                  />
                </div>
              )}

              {createError && <p className="text-sm text-red-600">{createError}</p>}

              <button
                type="submit"
                disabled={isCreating}
                className="min-h-[44px] rounded-lg bg-hatly-orange px-4 py-2 text-sm font-medium text-white disabled:opacity-50 shadow-sm hover:bg-hatly-orangeDark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-hatly-orange/40"
              >
                {isCreating ? tl("Creating…", "جارٍ الإنشاء…") : tl("Create Offer", "إنشاء عرض")}
              </button>
            </form>
          )}

          {offers && offers.length > 0 && (
            <div className="mt-4 flex flex-wrap gap-2" data-testid="offers-filters">
              {(['ALL', 'LIVE', 'SCHEDULED', 'ENDED', 'INACTIVE'] as const).map((f) => {
                const n = f === 'ALL' ? offers.length : offers.filter((o) => offerState(o) === f).length;
                return (
                  <button key={f} onClick={() => setOfferFilter(f)} aria-pressed={offerFilter === f} className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-full border px-3 text-sm font-medium ${offerFilter === f ? 'border-hatly-orange bg-hatly-orange text-white' : 'border-gray-300 bg-white text-gray-700 hover:bg-gray-50'}`}>
                    {f === 'ALL' ? tl('All', 'الكل') : stateLabel[f]} <span className={`rounded-full px-1.5 text-xs ${offerFilter === f ? 'bg-white/25' : 'bg-gray-100 text-gray-600'}`}>{n}</span>
                  </button>
                );
              })}
            </div>
          )}
          <div className="mt-3 space-y-2">
            {shownOffers.map((offer) => (
              <div key={offer.id} className="rounded-xl border bg-white p-3 border-gray-200 shadow-sm">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className={`rounded px-2 py-0.5 text-xs font-semibold ${offer.mechanism === 'FLASH_SALE' ? 'bg-purple-100 text-purple-800' : offer.mechanism === 'BUY_X_GET_Y' ? 'bg-green-100 text-green-800' : 'bg-blue-100 text-blue-800'}`}>
                      {offer.mechanism === 'FLASH_SALE' ? tl("FLASH SALE", "عرض سريع") : offer.mechanism === 'BUY_X_GET_Y' ? tl('BUY X GET Y', 'اشترِ X واحصل على Y') : tl("SUBTOTAL DISCOUNT", "خصم الإجمالي")}
                    </span>
                    <span className="font-semibold">{offer.name}</span>
                    <span className={`rounded px-2 py-0.5 text-xs ${stateTone[offerState(offer)]}`}>{stateLabel[offerState(offer)]}</span>
                  </div>
                  <button onClick={() => handleToggleActive(offer)} className="min-h-[44px] rounded-lg px-3 text-sm font-medium text-hatly-orangeDark hover:bg-gray-50">
                    {offer.isActive ? tl('Deactivate', 'إيقاف') : tl('Activate', 'تفعيل')}
                  </button>
                  <span className="flex gap-2">
                    <DeleteRecordButton path={`/admin/offers/${offer.id}`} name={offer.name} what={['Offer', 'العرض']} consequence={['It stops applying at once. Orders that already used it keep their discount.', 'يتوقف تطبيقه فورًا. تحتفظ الطلبات التي استخدمته بخصمها.']} onDeleted={() => refresh(selectedBranchId)} />
                  </span>
                </div>
                <p className="mt-1 text-sm">{mechanismSummary(offer)}</p>
                <p className="text-xs font-medium text-gray-600" data-testid="offer-funding">{fundingSummary(offer)}</p>
                <p className="text-xs text-gray-500">
                  {targetingSummary(offer)} · {new Date(offer.startAt).toLocaleDateString()} –{' '}
                  {new Date(offer.endAt).toLocaleDateString()}
                </p>
                <div className="mt-1"><OfferTools offer={offer} products={products ?? []} categories={categories ?? []} weightLimits={(() => { const ids = offer.productIds.length ? offer.productIds : (products ?? []).filter((p) => offer.categoryIds.length ? offer.categoryIds.includes(p.categoryId) : true).map((p) => p.id); const ps = (products ?? []).filter((p) => ids.includes(p.id)); return ps.length > 0 && ps.every((p) => p.pricingUnit === 'WEIGHT'); })()} onChanged={() => refresh(selectedBranchId)} /></div>
                {actionErrorById[offer.id] && <p className="text-xs text-red-600">{actionErrorById[offer.id]}</p>}
              </div>
            ))}
            {offers && offers.length > 0 && shownOffers.length === 0 && <p className="text-sm text-gray-500">{tl('No offer in this state.', 'لا يوجد عرض بهذه الحالة.')}</p>}
            {offers?.length === 0 && <p className="text-sm text-gray-500">{tl("No offers for this branch yet.", "لا توجد عروض لهذا الفرع بعد.")}</p>}
          </div>
        </>
      )}
    </div>
  );
}
