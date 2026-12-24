'use client';
import { useMemo, useState } from 'react';
import { LabeledInput, LabeledSelect } from '../ui';
import { useApi } from '../../lib/ui/api';
import { useLang } from '../../lib/ui/lang';

/**
 * Owner 2026-12-23: choose where a message opens from lists instead of pasting ids. Writes the same closed link the server and the customer
 * app understand: home, vouchers, offers, hatly, wasaly, addresses, vendor/<branch>, category/<branch>/<category>, product/<item>,
 * sector/<sector>. An older value (order/…, offer/…) is kept as it is unless another choice is made.
 */
type Kind = '' | 'home' | 'store' | 'category' | 'product' | 'sector' | 'hatly' | 'wasaly' | 'vouchers' | 'addresses' | 'offers' | 'cart' | 'other';
type Row = { id: string; name?: string; nameAr?: string | null; storeName?: string; storeNameAr?: string | null; branchName?: string; branchNameAr?: string | null; active?: boolean; priceMinor?: number };

function parse(link: string): { kind: Kind; branchId: string; targetId: string } {
  const v = link.trim();
  const fixed: Record<string, Kind> = { '': '', home: 'home', hatly: 'hatly', wasaly: 'wasaly', vouchers: 'vouchers', addresses: 'addresses', offers: 'offers', cart: 'cart' };
  if (v in fixed) return { kind: fixed[v], branchId: '', targetId: '' };
  const [k, a = '', b = ''] = v.split('/');
  if (k === 'vendor') return { kind: 'store', branchId: a, targetId: '' };
  if (k === 'category') return { kind: 'category', branchId: a, targetId: b };
  if (k === 'sector') return { kind: 'sector', branchId: '', targetId: a };
  if (k === 'product') return { kind: 'product', branchId: '', targetId: a }; // the item's store is found from the label below
  return { kind: 'other', branchId: '', targetId: '' };
}

export function LinkPicker({ value, onChange }: { value: string; onChange: (link: string) => void }) {
  const { t, locale } = useLang();
  const start = useMemo(() => parse(value), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [kind, setKind] = useState<Kind>(start.kind);
  const [branchId, setBranchId] = useState(start.branchId);
  const [storeSearch, setStoreSearch] = useState('');
  const [itemSearch, setItemSearch] = useState('');
  const needsStore = kind === 'store' || kind === 'category' || kind === 'product';
  const stores = useApi<Row[]>(needsStore ? '/admin/broadcasts/link-targets' : null, { kind: 'stores' });
  const sectors = useApi<Row[]>(kind === 'sector' ? '/admin/broadcasts/link-targets' : null, { kind: 'sectors' });
  const categories = useApi<Row[]>(kind === 'category' && branchId ? '/admin/broadcasts/link-targets' : null, { kind: 'categories', branchId });
  const products = useApi<Row[]>(kind === 'product' && branchId ? '/admin/broadcasts/link-targets' : null, { kind: 'products', branchId });
  const label = useApi<{ en: string; ar: string; found: boolean }>('/admin/broadcasts/link-label', { link: value });
  const ar = locale === 'ar';
  const nm = (r: Row) => (ar ? r.nameAr || r.name : r.name) ?? '';
  const storeLabel = (r: Row) => `${ar ? r.storeNameAr || r.storeName : r.storeName} — ${ar ? r.branchNameAr || r.branchName : r.branchName}${r.active === false ? t(' (inactive)', ' (غير نشط)') : ''}`;
  const match = (text: string, q: string) => !q.trim() || text.toLowerCase().includes(q.trim().toLowerCase());

  const choose = (k: Kind) => {
    setKind(k);
    if (k === '' || k === 'home' || k === 'hatly' || k === 'wasaly' || k === 'vouchers' || k === 'addresses' || k === 'offers' || k === 'cart') onChange(k);
    else if (k === 'store' && branchId) onChange(`vendor/${branchId}`);
    else if (k !== 'other') onChange(''); // nothing chosen yet for this kind
  };
  const pickStore = (id: string) => {
    setBranchId(id);
    if (kind === 'store') onChange(id ? `vendor/${id}` : '');
    else onChange(''); // a category / item of this store is chosen next
  };

  return (
    <div className="space-y-2 sm:col-span-2" data-testid="broadcast-link-picker">
      <LabeledSelect label={t('When tapped, the message opens', 'عند الضغط تفتح الرسالة')} value={kind} onChange={(e) => choose(e.target.value as Kind)} data-testid="link-kind">
        <option value="">{t('Nothing (the message only)', 'لا شيء (الرسالة فقط)')}</option>
        <option value="home">{t('Home', 'الرئيسية')}</option>
        <option value="store">{t('A store', 'متجر')}</option>
        <option value="category">{t('A category in a store', 'قسم في متجر')}</option>
        <option value="product">{t('An item', 'صنف')}</option>
        <option value="sector">{t('A sector (e.g. Restaurants)', 'قطاع (مثل المطاعم)')}</option>
        <option value="offers">{t('All offers', 'كل العروض')}</option>
        <option value="hatly">{t('Hatly — buy from a place', 'هاتلي من مكان')}</option>
        <option value="wasaly">{t('Wasaly — deliver to a place', 'وصّلي لمكان')}</option>
        <option value="vouchers">{t('My vouchers', 'قسائمي')}</option>
        <option value="addresses">{t('My addresses', 'عناويني')}</option>
        <option value="cart">{t('My cart (app 1.28+)', 'سلتي (تطبيق 1.28+)')}</option>
        {kind === 'other' && <option value="other">{t('Current link (kept)', 'الرابط الحالي (يبقى)')}</option>}
      </LabeledSelect>

      {needsStore && (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <LabeledInput label={t('Find the store', 'ابحث عن المتجر')} value={storeSearch} onChange={(e) => setStoreSearch(e.target.value)} placeholder={t('Name in English or Arabic', 'الاسم بالعربي أو الإنجليزي')} />
          <LabeledSelect label={t('Store — branch', 'المتجر — الفرع')} value={branchId} onChange={(e) => pickStore(e.target.value)} data-testid="link-store">
            <option value="">{stores.loading ? t('Loading…', 'جارٍ التحميل…') : t('Choose…', 'اختر…')}</option>
            {(stores.data ?? []).filter((r) => r.id === branchId || match(`${r.storeName} ${r.storeNameAr ?? ''} ${r.branchName} ${r.branchNameAr ?? ''}`, storeSearch)).map((r) => (
              <option key={r.id} value={r.id}>{storeLabel(r)}</option>
            ))}
          </LabeledSelect>
        </div>
      )}
      {kind === 'category' && branchId && (
        <LabeledSelect label={t('Category', 'القسم')} value={parse(value).kind === 'category' ? parse(value).targetId : ''} onChange={(e) => onChange(e.target.value ? `category/${branchId}/${e.target.value}` : '')} data-testid="link-category">
          <option value="">{categories.loading ? t('Loading…', 'جارٍ التحميل…') : t('Choose…', 'اختر…')}</option>
          {(categories.data ?? []).map((r) => <option key={r.id} value={r.id}>{nm(r)}{r.active === false ? t(' (hidden)', ' (مخفي)') : ''}</option>)}
        </LabeledSelect>
      )}
      {kind === 'product' && branchId && (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <LabeledInput label={t('Find the item', 'ابحث عن الصنف')} value={itemSearch} onChange={(e) => setItemSearch(e.target.value)} />
          <LabeledSelect label={t('Item', 'الصنف')} value={parse(value).kind === 'product' ? parse(value).targetId : ''} onChange={(e) => onChange(e.target.value ? `product/${e.target.value}` : '')} data-testid="link-product">
            <option value="">{products.loading ? t('Loading…', 'جارٍ التحميل…') : t('Choose…', 'اختر…')}</option>
            {(products.data ?? []).filter((r) => r.id === parse(value).targetId || match(`${r.name} ${r.nameAr ?? ''}`, itemSearch)).map((r) => (
              <option key={r.id} value={r.id}>{nm(r)}{r.active === false ? t(' (unavailable)', ' (غير متاح)') : ''}</option>
            ))}
          </LabeledSelect>
        </div>
      )}
      {kind === 'sector' && (
        <LabeledSelect label={t('Sector', 'القطاع')} value={parse(value).kind === 'sector' ? parse(value).targetId : ''} onChange={(e) => onChange(e.target.value ? `sector/${e.target.value}` : '')} data-testid="link-sector">
          <option value="">{sectors.loading ? t('Loading…', 'جارٍ التحميل…') : t('Choose…', 'اختر…')}</option>
          {(sectors.data ?? []).map((r) => <option key={r.id} value={r.id}>{nm(r)}{r.active === false ? t(' (hidden)', ' (مخفي)') : ''}</option>)}
        </LabeledSelect>
      )}

      <p className="text-xs text-gray-600" data-testid="link-summary">
        {value
          ? <>{t('Opens: ', 'يفتح: ')}<b>{label.data ? (ar ? label.data.ar : label.data.en) : '…'}</b>{label.data && !label.data.found && <span className="text-red-600"> — {t('choose again', 'اختر من جديد')}</span>}</>
          : kind && kind !== 'other'
            ? <span className="text-amber-700">{t('Finish choosing above, or the message will open nothing.', 'أكمل الاختيار بالأعلى، وإلا لن تفتح الرسالة شيئًا.')}</span>
            : t('The message opens nothing; it is only read in the inbox.', 'لا تفتح الرسالة شيئًا؛ تُقرأ فقط في صندوق الرسائل.')}
      </p>
      <p className="text-xs text-gray-500">{t('Customer apps older than 1.26 open only a store, an item, a sector, Home and My vouchers; with the other choices they show the message without a button.', 'تطبيقات العملاء الأقدم من 1.26 تفتح فقط المتجر والصنف والقطاع والرئيسية وقسائمي؛ ومع باقي الاختيارات تظهر فيها الرسالة بدون زر.')}</p>
    </div>
  );
}

/** What a saved message link opens, in words (the broadcast page). */
export function LinkLabel({ link }: { link?: string | null }) {
  const { locale } = useLang();
  const label = useApi<{ en: string; ar: string; found: boolean }>('/admin/broadcasts/link-label', { link: link ?? '' });
  if (!label.data) return <span>{link || '—'}</span>;
  return <span className={label.data.found ? '' : 'text-red-600'}>{locale === 'ar' ? label.data.ar : label.data.en}</span>;
}
