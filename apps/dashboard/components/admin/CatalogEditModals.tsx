'use client';

import { useRef, useState } from 'react';
import { createCategory, createProduct, Product, ProductCategory, removeCategoryImage, updateCategory, updateProduct, uploadCategoryImage } from '../../lib/api/admin-catalog';
import { checkImageFile } from '../../lib/banners/banner-form';
import { resolveMediaUrl } from '../../lib/media-url';
import { apiErrorMessage } from '../../lib/api/errors';
import { useLang } from '../../lib/ui/lang';
import { Button, LabeledInput, LabeledSelect, LabeledTextarea, Modal, useToast } from '../ui';
import { ProductImages } from './ProductImages';
import { gramsToKg, minorToEgpInput, parseEgpToMinor, parseKgToGrams } from '../../lib/money';

/**
 * The ONE product form for admins, for adding and for editing (PD-028 forms review): names, descriptions, category, unit, price,
 * stock and photos. Adding (`product` null, `branchId` set) creates the product and then stays open on it, so photos can be added
 * at once — a photo needs the product to exist.
 */
export function ProductEditModal({ product: initial, branchId, categories, onClose, onSaved, onPhotosChanged }: { product: Product | null; branchId?: string; categories: ProductCategory[]; onClose: () => void; onSaved: () => void | Promise<void>; onPhotosChanged?: () => void }) {
  const { t } = useLang();
  const toast = useToast();
  const [product, setProduct] = useState<Product | null>(initial);
  const [name, setName] = useState(initial?.name ?? '');
  const [nameAr, setNameAr] = useState(initial?.nameAr ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [descriptionAr, setDescriptionAr] = useState(initial?.descriptionAr ?? '');
  const [categoryId, setCategoryId] = useState(initial?.categoryId ?? categories[0]?.id ?? '');
  const [price, setPrice] = useState(initial ? minorToEgpInput(initial.priceMinor) : '');
  const [inventoryMode, setInventoryMode] = useState<'OPEN' | 'TRACKED'>(initial?.inventoryMode ?? 'OPEN');
  // Owner decision 2026-12-02: the unit (piece / per kg) can be changed here; the price and the counted stock are then re-entered.
  const [pricingUnit, setPricingUnit] = useState<'PIECE' | 'WEIGHT'>(initial?.pricingUnit ?? 'PIECE');
  const unitChanged = !!product && pricingUnit !== product.pricingUnit;
  const isWeight = pricingUnit === 'WEIGHT';
  // Weighed products are counted in kg on screen (1.5 kg) and stored in grams; pieces stay whole numbers.
  const [quantity, setQuantity] = useState(initial?.quantity == null ? '' : isWeight ? gramsToKg(initial.quantity) : String(initial.quantity));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const parsedPrice = parseEgpToMinor(price);
  const priceMinor = parsedPrice.ok ? parsedPrice.minor : 0;
  const priceOk = parsedPrice.ok;
  const quantityValue = isWeight ? parseKgToGrams(quantity) : /^\d+$/.test(quantity) ? Number(quantity) : null;
  const qtyOk = inventoryMode === 'OPEN' || quantityValue !== null;
  const ok = name.trim().length > 0 && priceOk && qtyOk && (product !== null || (nameAr.trim().length > 0 && !!categoryId));

  async function save() {
    setBusy(true);
    setError(null);
    try {
      if (!product) {
        if (!branchId) throw new Error('branchId is required to add a product');
        const created = await createProduct({
          vendorBranchId: branchId,
          categoryId,
          name: name.trim(),
          nameAr: nameAr.trim(),
          description: description.trim() || undefined,
          descriptionAr: descriptionAr.trim() || undefined,
          priceMinor,
          pricingUnit,
          inventoryMode,
          ...(inventoryMode === 'TRACKED' && quantityValue !== null ? { quantity: quantityValue } : {}),
        });
        toast.push('success', t('Product added. You can add its photos now.', 'تمت إضافة المنتج. يمكنك إضافة صوره الآن.'));
        setProduct(created);
        await onSaved();
        return;
      }
      await updateProduct(product.id, {
        name: name.trim(),
        nameAr: nameAr.trim(),
        description: description.trim(),
        descriptionAr: descriptionAr.trim(),
        categoryId,
        priceMinor,
        ...(unitChanged ? { pricingUnit } : {}),
        inventoryMode,
        ...(inventoryMode === 'TRACKED' && quantityValue !== null ? { quantity: quantityValue } : {}),
      } as any);
      toast.push('success', t('Product saved.', 'تم حفظ المنتج.'));
      await onSaved();
      onClose();
    } catch (err) {
      setError(apiErrorMessage(err, product ? t('Could not save the product.', 'تعذّر حفظ المنتج.') : t('Could not add the product.', 'تعذّرت إضافة المنتج.')));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal wide open title={product ? t('Edit product', 'تعديل المنتج') : t('Add product', 'إضافة منتج')} onClose={() => !busy && onClose()} footer={<>
      <Button onClick={onClose} disabled={busy}>{product && !initial ? t('Done', 'تم') : t('Cancel', 'إلغاء')}</Button>
      <Button variant="primary" loading={busy} disabled={!ok} onClick={() => void save()} data-testid="product-form-save">{product ? t('Save', 'حفظ') : t('Add product', 'إضافة المنتج')}</Button>
    </>}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <LabeledInput label={t('Name (English)', 'الاسم (إنجليزي)')} required value={name} onChange={(e) => setName(e.target.value)} data-testid="product-form-name" />
        <LabeledInput label={t('Name (Arabic)', 'الاسم (عربي)')} required={!product} dir="rtl" value={nameAr} onChange={(e) => setNameAr(e.target.value)} data-testid="product-form-name-ar" />
        <LabeledTextarea label={t('Description (English)', 'الوصف (إنجليزي)')} rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
        <LabeledTextarea label={t('Description (Arabic)', 'الوصف (عربي)')} dir="rtl" rows={2} value={descriptionAr} onChange={(e) => setDescriptionAr(e.target.value)} />
        <LabeledSelect label={t('Category', 'القسم')} value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
          {categories.map((c) => <option key={c.id} value={c.id}>{c.nameAr ? `${c.name} — ${c.nameAr}` : c.name}</option>)}
        </LabeledSelect>
        <LabeledSelect
          label={t('Sold by', 'طريقة البيع')}
          data-testid="product-pricing-unit"
          value={pricingUnit}
          onChange={(e) => {
            setPricingUnit(e.target.value as 'PIECE' | 'WEIGHT');
            setQuantity(''); // stock is counted in pieces or kg: enter it again in the new unit
          }}
        >
          <option value="PIECE">{t('Piece', 'بالقطعة')}</option>
          <option value="WEIGHT">{t('Weight (per kg)', 'بالوزن (لكل كجم)')}</option>
        </LabeledSelect>
        <LabeledInput
          label={isWeight ? t('Price per kg (EGP)', 'السعر لكل كجم (جنيه)') : t('Price (EGP)', 'السعر (جنيه)')}
          inputMode="decimal" dir="ltr" value={price} onChange={(e) => setPrice(e.target.value)}
          error={priceOk ? null : t('Enter a price above 0.', 'أدخل سعرًا أكبر من صفر.')}
        />
        <LabeledSelect label={t('Stock', 'المخزون')} value={inventoryMode} onChange={(e) => setInventoryMode(e.target.value as 'OPEN' | 'TRACKED')}>
          <option value="OPEN">{t('Not counted (always available)', 'غير محسوب (متاح دائمًا)')}</option>
          <option value="TRACKED">{t('Counted', 'محسوب بالكمية')}</option>
        </LabeledSelect>
        {inventoryMode === 'TRACKED' && (
          <LabeledInput
            label={isWeight ? t('Quantity in stock (kg)', 'الكمية بالمخزون (كجم)') : t('Quantity in stock (pieces)', 'الكمية بالمخزون (قطعة)')}
            inputMode={isWeight ? 'decimal' : 'numeric'} dir="ltr" value={quantity} onChange={(e) => setQuantity(e.target.value)}
            placeholder={isWeight ? '12.5' : '20'}
            error={qtyOk ? null : isWeight ? t('Kilograms, e.g. 12.5 (up to 3 decimals).', 'بالكيلو، مثل 12.5 (حتى 3 أرقام عشرية).') : t('A whole number, 0 or more.', 'عدد صحيح 0 أو أكثر.')}
          />
        )}
      </div>
      {!product && categories.length === 0 && <p role="alert" className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">{t('Create a category first.', 'أنشئ قسمًا أولًا.')}</p>}
      {unitChanged && (
        <p data-testid="product-unit-change-note" className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
          {t(
            `Changing to ${isWeight ? 'per kg' : 'per piece'}: check the price above is the price ${isWeight ? 'per kg' : 'per piece'}${inventoryMode === 'TRACKED' ? ' and enter the stock again' : ''}. Customers who have this item in their cart will need to add it again. Past orders keep their unit. Not possible while an order with it is unfinished or while it is linked to the shared catalog. If an offer covers it, check the offer: items sold per kg are not discounted by offers.`,
            `التحويل إلى ${isWeight ? 'البيع بالكيلو' : 'البيع بالقطعة'}: تأكد أن السعر أعلاه هو سعر ${isWeight ? 'الكيلو' : 'القطعة'}${inventoryMode === 'TRACKED' ? ' وأدخل الكمية من جديد' : ''}. العملاء الذين أضافوا هذا المنتج لسلتهم سيحتاجون لإضافته مرة أخرى. الطلبات السابقة تبقى كما هي. غير ممكن أثناء وجود طلب غير مكتمل به أو إذا كان مرتبطًا بالكتالوج المشترك. إذا كان ضمن عرض فراجع العرض: المنتجات بالكيلو لا تشملها العروض.`,
          )}
        </p>
      )}
      <div className="mt-4 border-t border-gray-100 pt-4">
        <h3 className="mb-2 text-sm font-semibold text-gray-800">{t('Photos', 'الصور')}</h3>
        {/* Photos save immediately (they do not wait for the Save button above). */}
        {product ? <ProductImages productId={product.id} onChanged={() => onPhotosChanged?.()} /> : <p className="text-xs text-gray-500">{t('Add the product first; its photos can be added right after, in this window.', 'أضف المنتج أولًا؛ يمكن إضافة صوره بعدها مباشرة في هذه النافذة.')}</p>}
      </div>
      {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
    </Modal>
  );
}

/**
 * One form for adding and editing a menu category (PD-028 forms review): English name, Arabic name, order in the menu. Add POSTs
 * `admin/product-categories` for `branchId` (a new category starts after the existing ones unless another order is typed); Edit PATCHes it.
 */
const CATEGORY_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const CATEGORY_IMAGE_MAX_BYTES = 5 * 1024 * 1024;

/** PD-036 (owner 2026-12-12): the picture on the category's large tile in the customer app. Saved immediately, like a store logo. */
function CategoryPicture({ category, onChanged }: { category: ProductCategory; onChanged?: () => void | Promise<void> }) {
  const { t } = useLang();
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [imageUrl, setImageUrl] = useState(category.imageUrl ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(action: () => Promise<ProductCategory>, done: string, failed: string) {
    setBusy(true);
    setError(null);
    try {
      setImageUrl((await action()).imageUrl ?? null);
      toast.push('success', done);
      await onChanged?.();
    } catch (err) {
      setError(apiErrorMessage(err, failed));
    } finally {
      setBusy(false);
    }
  }

  async function chosen(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || busy) return;
    const problem = checkImageFile(file, CATEGORY_IMAGE_TYPES, CATEGORY_IMAGE_MAX_BYTES);
    if (problem) return setError(problem);
    await run(() => uploadCategoryImage(category.id, file), t('Picture saved.', 'تم حفظ الصورة.'), t('Failed to upload the picture.', 'تعذّر رفع الصورة.'));
  }

  return (
    <div data-testid="category-picture">
      <span className="mb-1 block text-xs font-medium text-gray-700">{t('Picture (large tiles in the app)', 'الصورة (المربعات الكبيرة في التطبيق)')}</span>
      {imageUrl && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={resolveMediaUrl(imageUrl)} alt="" className="mb-2 aspect-square w-28 rounded-lg border object-cover" />
      )}
      <input ref={input} data-testid="category-picture-file" type="file" accept={CATEGORY_IMAGE_TYPES.join(',')} onChange={chosen} className="hidden" />
      <div className="flex flex-wrap gap-2">
        <Button type="button" onClick={() => input.current?.click()} loading={busy}>{imageUrl ? t('Change picture', 'تغيير الصورة') : t('Upload picture', 'رفع صورة')}</Button>
        {imageUrl && (
          <Button type="button" variant="ghost" disabled={busy} data-testid="category-picture-remove"
            onClick={() => void run(() => removeCategoryImage(category.id), t('Picture removed.', 'تمت إزالة الصورة.'), t('Failed to remove the picture.', 'تعذّر حذف الصورة.'))}>
            {t('Remove', 'إزالة')}
          </Button>
        )}
      </div>
      <p className="mt-1 text-xs text-gray-500">{t(
        'Square, 600 × 600 px recommended. JPEG, PNG or WebP, up to 5 MB. Saved immediately. Without a picture the tile shows the first product photo of this category.',
        'مربعة، والمقاس المقترح 600 × 600 بكسل. JPEG أو PNG أو WebP حتى 5 ميجابايت. تُحفظ فورًا. إن لم توجد صورة يعرض المربع صورة أول منتج في القسم.',
      )}</p>
      {error && <p role="alert" className="mt-1 text-sm text-red-600">{error}</p>}
    </div>
  );
}

export function CategoryFormModal({ category, branchId, nextOrder = 0, onClose, onSaved, onImageChanged }: {
  category?: ProductCategory;
  /** PD-036: called after the picture was uploaded or removed (it is saved immediately, apart from the form). */
  onImageChanged?: () => void | Promise<void>;
  /** Required when adding. */
  branchId?: string;
  /** Suggested order for a new category (after the last one). */
  nextOrder?: number;
  onClose: () => void;
  onSaved: () => void | Promise<void>;
}) {
  const { t } = useLang();
  const toast = useToast();
  const editing = !!category;
  const [name, setName] = useState(category?.name ?? '');
  const [nameAr, setNameAr] = useState(category?.nameAr ?? '');
  const [sortOrder, setSortOrder] = useState(String(category ? category.sortOrder ?? 0 : nextOrder));
  const [isOffers, setIsOffers] = useState(category?.isOffers ?? false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ok = name.trim().length > 0 && nameAr.trim().length > 0 && /^\d+$/.test(sortOrder.trim());

  async function save(e?: React.FormEvent) {
    e?.preventDefault();
    if (busy || !ok) return;
    setBusy(true);
    setError(null);
    try {
      const fields = { name: name.trim(), nameAr: nameAr.trim(), sortOrder: Number(sortOrder.trim()), isOffers };
      if (category) await updateCategory(category.id, fields);
      else if (branchId) await createCategory({ vendorBranchId: branchId, ...fields });
      else throw new Error('branchId is required to add a category');
      toast.push('success', editing ? t('Category saved.', 'تم حفظ القسم.') : t('Category created.', 'تم إنشاء القسم.'));
      await onSaved();
    } catch (err) {
      setError(apiErrorMessage(err, editing ? t('Could not save the category.', 'تعذّر حفظ القسم.') : t('Failed to create category.', 'تعذّر إنشاء القسم.')));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open title={editing ? t('Edit category', 'تعديل القسم') : t('New category', 'قسم جديد')} onClose={() => !busy && onClose()} footer={<>
      <Button onClick={onClose} disabled={busy}>{t('Cancel', 'إلغاء')}</Button>
      <Button variant="primary" type="submit" form="category-form" loading={busy} disabled={!ok}>{editing ? t('Save', 'حفظ') : t('Create category', 'إنشاء القسم')}</Button>
    </>}>
      <form id="category-form" onSubmit={save} className="space-y-3">
        <LabeledInput label={t('Name (English)', 'الاسم (إنجليزي)')} required dir="ltr" value={name} onChange={(e) => setName(e.target.value)} />
        <LabeledInput label={t('Name (Arabic)', 'الاسم (عربي)')} required dir="rtl" value={nameAr} onChange={(e) => setNameAr(e.target.value)} />
        <LabeledInput label={t('Order in the menu (0 = first)', 'الترتيب في المنيو (0 = الأول)')} inputMode="numeric" dir="ltr" value={sortOrder} onChange={(e) => setSortOrder(e.target.value)} hint={t('You can also drag categories in the list to reorder them.', 'يمكنك أيضًا سحب الأقسام في القائمة لتغيير ترتيبها.')} />
        <label className="flex items-start gap-2 rounded-lg border border-orange-200 bg-orange-50/60 px-3 py-2 text-sm" data-testid="category-is-offers">
          <input type="checkbox" className="mt-0.5 h-4 w-4 accent-hatly-orange" checked={isOffers} onChange={(e) => setIsOffers(e.target.checked)} />
          <span>
            <span className="font-medium text-gray-900">{t('Offers section', 'قسم عروض')}</span>
            <span className="block text-xs text-gray-600">{t('Shown first in this store\'s menu, and its items appear on the Offers page, Home and Explore. They sell at the price you set on each item — no discount is applied or shared.', 'يظهر أولًا في منيو هذا المتجر، وتظهر منتجاته في صفحة العروض والرئيسية واستكشف. تُباع بالسعر المحدد لكل منتج — دون خصم يُطبق أو يُقسّم.')}</span>
          </span>
        </label>
        {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      </form>
      {category && <div className="mt-4 border-t pt-3"><CategoryPicture category={category} onChanged={onImageChanged} /></div>}
    </Modal>
  );
}
