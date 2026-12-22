'use client';

import { useMemo, useState } from 'react';
import { Badge, Button, ErrorState, LabeledInput, LabeledSelect, LabeledTextarea, Modal, PageHeader, useToast } from '../../components/ui';
import { send, useApi } from '../../lib/ui/api';
import { apiErrorMessage } from '../../lib/api/errors';
import { useLang } from '../../lib/ui/lang';
import { parseEgpToMinor, parseEgpToMinorAllowZero } from '../../lib/money';
import { VoucherCodes } from '../../components/marketing/VoucherCodes';
import { ZoneRef, ZoneScopePicker } from '../../components/marketing/ZoneScopePicker';
import { ANNOUNCE_KEYS, draftAnnouncement } from '../../lib/marketing/voucher-announcement';

type Promo = {
  id: string; name: string; nameAr: string | null; kind: 'CODE' | 'AUTOMATIC' | 'VOUCHER'; code: string | null; target: 'ITEMS' | 'DELIVERY_FEE';
  discountType: 'PERCENTAGE' | 'FIXED' | 'FIXED_FEE'; discountValue: number; maxDiscountMinor: number | null; minSubtotalMinor: number | null;
  scopeType: 'ALL' | 'SECTORS' | 'BRANCHES' | 'NONE'; scopeIds: string[]; appliesHatlyService?: boolean; appliesWasallyService?: boolean; startsAt: string; endsAt: string; isActive: boolean; perCustomerLimit: number | null;
  totalUsesLimit: number | null; budgetCapMinor: number | null; newCustomersOnly: boolean; stackable: boolean; feeBearer: 'HATLY' | 'DRIVER'; maxDeliveredOrders?: number | null;
  autoIssue?: 'ON_VERIFICATION' | 'ALL_CUSTOMERS' | null; voucherValidDays?: number | null; maxOrderSharePercent?: number | null; maxCodes?: number | null;
  benefit?: 'DISCOUNT' | 'CREDIT'; creditSpentMinor?: number | null; zoneIds?: string[]; zones?: ZoneRef[];
  /** PD-027: stores paying a share (%) of the discount on their own items. */
  storeShares?: Array<{ vendorBranchId: string; sharePercent: number }>;
  /** Owner 2026-12-22: announce the voucher to each customer who gets it (popup in the app + push). */
  announce?: boolean; announceTitleEn?: string | null; announceTitleAr?: string | null; announceBodyEn?: string | null; announceBodyAr?: string | null;
  usesCount: number; discountGivenMinor: number; budgetLeftMinor: number | null; state: 'RUNNING' | 'SCHEDULED' | 'ENDED' | 'PAUSED';
};

const toLocal = (iso: string) => { const d = new Date(iso); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };
const egp = (minor: number | null | undefined) => (minor == null ? '' : (minor / 100).toFixed(2));
const blank = () => ({
  name: '', nameAr: '', kind: 'CODE', code: '', target: 'ITEMS', discountType: 'PERCENTAGE', discountValue: '10', maxDiscount: '', minSubtotal: '',
  scopeType: 'ALL', scopeIds: [] as string[], appliesHatlyService: true, appliesWasallyService: true, scopeFilter: '', startsAt: toLocal(new Date().toISOString()), endsAt: toLocal(new Date(Date.now() + 7 * 86_400_000).toISOString()),
  perCustomerLimit: '1', totalUsesLimit: '', budgetCap: '', newCustomersOnly: false, stackable: false, feeBearer: 'HATLY', maxDeliveredOrders: '',
  autoIssue: '' as '' | 'ON_VERIFICATION' | 'ALL_CUSTOMERS', voucherValidDays: '', maxOrderSharePercent: '', maxCodes: '',
  benefit: 'DISCOUNT', zoneIds: [] as string[], zones: [] as ZoneRef[],
  storeShares: [] as Array<{ vendorBranchId: string; sharePercent: string }>,
  announce: false, announceTitleEn: '', announceTitleAr: '', announceBodyEn: '', announceBodyAr: '',
});

type Form = ReturnType<typeof blank>;


export type PromotionsMode = 'deals' | 'vouchers';

/**
 * PD-022 (owner 2026-12-05): one component, two pages. "Codes & deals" (/promotions) holds the promo codes and automatic deals; "Vouchers"
 * (/vouchers) holds the voucher pools — N codes with their rules, given automatically (welcome on verification) and/or shown one at a
 * time on screen ("Show next code"), all from the same pool. A discount for chosen stores is a Store offer now (existing ones keep working).
 *
 * Promotions (owner decision 2026-11-27): Hatly-wide or per-store promo CODES and automatic CAMPAIGNS, on the order's items or on its
 * delivery fee — with dates, % / amount off / set fee, minimum spend, maximum discount, per-customer, total and budget limits, new
 * customers only, whether it combines with other promotions and store offers, and who pays a delivery-fee discount. Monitoring: uses,
 * discount given, budget left, and every order that used it. The server enforces every rule; store coupons stay under Offers.
 */
export function PromotionsManager({ mode }: { mode: PromotionsMode }) {
  const vouchers = mode === 'vouchers';
  const { t, money, dateTime } = useLang();
  const toast = useToast();
  const list = useApi<Promo[]>('/admin/promotions', undefined, { refreshInterval: 30_000 });
  const sectors = useApi<any[]>('/admin/sectors');
  const branches = useApi<any[]>('/admin/branch-directory', { limit: 100 });
  const [form, setForm] = useState<ReturnType<typeof blank> | null>(null);
  const [editing, setEditing] = useState<Promo | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [usesOf, setUsesOf] = useState<Promo | null>(null);
  const [codesOf, setCodesOf] = useState<Promo | null>(null);
  const [more, setMore] = useState(false);
  const rows = (list.data ?? []).filter((p) => (vouchers ? p.kind === 'VOUCHER' : p.kind !== 'VOUCHER'));
  const uses = useApi<any[]>(usesOf ? `/admin/promotions/${usesOf.id}/redemptions` : null);
  const set = (k: string, v: unknown) => setForm((f) => (f ? { ...f, [k]: v } : f));

  const open = (p?: Promo, kind?: Promo['kind']) => {
    setErr(null);
    setEditing(p ?? null);
    // The short form first; the extra rules open by themselves when an existing one uses them.
    setMore(Boolean(p && (p.perCustomerLimit !== 1 || p.totalUsesLimit || p.budgetCapMinor || p.maxDeliveredOrders || p.maxOrderSharePercent || p.newCustomersOnly || p.stackable || p.maxDiscountMinor || p.minSubtotalMinor)));
    setForm(p ? {
      name: p.name, nameAr: p.nameAr ?? '', kind: p.kind, code: p.code ?? '', target: p.target, discountType: p.discountType,
      discountValue: p.discountType === 'PERCENTAGE' ? String(p.discountValue) : egp(p.discountValue), maxDiscount: egp(p.maxDiscountMinor), minSubtotal: egp(p.minSubtotalMinor),
      scopeType: p.scopeType, scopeIds: p.scopeIds, appliesHatlyService: p.appliesHatlyService ?? p.scopeType === 'ALL', appliesWasallyService: p.appliesWasallyService ?? p.scopeType === 'ALL', scopeFilter: '', startsAt: toLocal(p.startsAt), endsAt: toLocal(p.endsAt), perCustomerLimit: p.perCustomerLimit ? String(p.perCustomerLimit) : '',
      totalUsesLimit: p.totalUsesLimit ? String(p.totalUsesLimit) : '', budgetCap: egp(p.budgetCapMinor), newCustomersOnly: p.newCustomersOnly, stackable: p.stackable, feeBearer: p.feeBearer, maxDeliveredOrders: p.maxDeliveredOrders ? String(p.maxDeliveredOrders) : '',
      autoIssue: (p.autoIssue ?? '') as '' | 'ON_VERIFICATION' | 'ALL_CUSTOMERS', voucherValidDays: p.voucherValidDays ? String(p.voucherValidDays) : '', maxOrderSharePercent: p.maxOrderSharePercent ? String(p.maxOrderSharePercent) : '', maxCodes: p.maxCodes ? String(p.maxCodes) : '',
      benefit: p.benefit ?? 'DISCOUNT', zoneIds: p.zoneIds ?? [], zones: p.zones ?? [],
      storeShares: (p.storeShares ?? []).map((x) => ({ vendorBranchId: x.vendorBranchId, sharePercent: String(x.sharePercent) })),
      announce: !!p.announce, announceTitleEn: p.announceTitleEn ?? '', announceTitleAr: p.announceTitleAr ?? '', announceBodyEn: p.announceBodyEn ?? '', announceBodyAr: p.announceBodyAr ?? '',
    } : { ...blank(), kind: kind ?? (vouchers ? 'VOUCHER' : 'CODE') });
  };

  const save = async () => {
    if (!form) return;
    const minor = (v: string) => { if (!v.trim()) return null; const r = parseEgpToMinor(v); if (!r.ok) throw new Error(t(`"${v}" is not an amount in EGP.`, `«${v}» ليس مبلغًا بالجنيه.`)); return r.minor; };
    // "Set the delivery fee to 0" = free delivery: 0 is a valid fee (owner UAT 2026-12-05); every other amount must be above 0.
    const feeMinor = (v: string) => { const r = parseEgpToMinorAllowZero(v.trim() || '0'); if (!r.ok) throw new Error(t(`"${v}" is not an amount in EGP.`, `«${v}» ليس مبلغًا بالجنيه.`)); return r.minor; };
    setBusy(true); setErr(null);
    try {
      const isVoucher = form.kind === 'VOUCHER';
      const isCredit = isVoucher && form.benefit === 'CREDIT';
      const poolCaps = isVoucher && Boolean(form.maxCodes);
      const announce = isVoucher && form.announce;
      // A ticked box with empty texts: write them from the voucher details.
      const texts = announce && ANNOUNCE_KEYS.some((k) => !form[k].trim()) ? { ...draftAnnouncement(form), ...Object.fromEntries(ANNOUNCE_KEYS.filter((k) => form[k].trim()).map((k) => [k, form[k]])) } : form;
      const body = {
        announce,
        ...Object.fromEntries(ANNOUNCE_KEYS.map((k) => [k, announce ? texts[k].trim() : form[k].trim() || null])),
        name: form.name, nameAr: form.nameAr || null, kind: form.kind, code: form.kind === 'CODE' ? form.code : null, target: form.target,
        discountType: form.discountType, discountValue: form.discountType === 'PERCENTAGE' && !(form.kind === 'VOUCHER' && form.benefit === 'CREDIT') ? Number(form.discountValue) : form.discountType === 'FIXED_FEE' ? feeMinor(form.discountValue) : minor(form.discountValue) ?? 0,
        // Owner 2026-12-05: "Maximum discount" means something only for a percentage discount (and as "max credit per order" for credit).
        maxDiscountMinor: form.discountType === 'PERCENTAGE' || isCredit ? minor(form.maxDiscount) : null, minSubtotalMinor: minor(form.minSubtotal), scopeType: form.scopeType, scopeIds: form.scopeType === 'ALL' || form.scopeType === 'NONE' ? [] : form.scopeIds, appliesHatlyService: form.appliesHatlyService, appliesWasallyService: form.appliesWasallyService,
        startsAt: new Date(form.startsAt).toISOString(), endsAt: new Date(form.endsAt).toISOString(),
        // A voucher: one per customer, one order per code, and the pool size is its limit and its cost — no separate uses or budget.
        // An older voucher with no pool size keeps its uses / budget limits (they are its only cap).
        perCustomerLimit: isVoucher ? 1 : form.perCustomerLimit ? Number(form.perCustomerLimit) : null,
        totalUsesLimit: poolCaps ? null : form.totalUsesLimit ? Number(form.totalUsesLimit) : null,
        budgetCapMinor: poolCaps ? null : minor(form.budgetCap), newCustomersOnly: form.newCustomersOnly, stackable: isCredit ? false : form.stackable, feeBearer: form.feeBearer, maxDeliveredOrders: form.maxDeliveredOrders ? Number(form.maxDeliveredOrders) : null,
        autoIssue: form.kind === 'VOUCHER' && form.autoIssue ? form.autoIssue : null,
        voucherValidDays: form.voucherValidDays ? Number(form.voucherValidDays) : null,
        maxOrderSharePercent: form.maxOrderSharePercent ? Number(form.maxOrderSharePercent) : null,
        maxCodes: form.kind === 'VOUCHER' && form.maxCodes ? Number(form.maxCodes) : null,
        // PD-024: a Hatly credit voucher is an amount (FIXED) the customer spends over several orders.
        benefit: form.kind === 'VOUCHER' ? form.benefit : 'DISCOUNT',
        ...(form.kind === 'VOUCHER' && form.benefit === 'CREDIT' ? { target: form.target === 'DELIVERY_FEE' ? 'DELIVERY_FEE' : 'ITEMS', discountType: 'FIXED' } : {}),
        zoneIds: form.zoneIds, zones: form.zones,
        // PD-027: only an items discount can be shared with stores.
        storeShares: form.target === 'ITEMS' && !(form.kind === 'VOUCHER' && form.benefit === 'CREDIT')
          ? form.storeShares.filter((x) => x.vendorBranchId).map((x) => ({ vendorBranchId: x.vendorBranchId, sharePercent: Number(x.sharePercent) }))
          : [],
      };
      if (editing) await send('put', `/admin/promotions/${editing.id}`, body); else await send('post', '/admin/promotions', body);
      toast.push('success', vouchers ? t('Voucher saved.', 'تم حفظ القسيمة.') : t('Saved.', 'تم الحفظ.'));
      setForm(null); list.reload();
    } catch (e) { setErr(e instanceof Error && !(e as any).response ? e.message : apiErrorMessage(e, t('Could not save.', 'تعذّر الحفظ.'))); }
    finally { setBusy(false); }
  };
  const toggle = async (p: Promo) => {
    try { await send('patch', `/admin/promotions/${p.id}/active`, { active: !p.isActive }); list.reload(); }
    catch (e) { toast.push('error', apiErrorMessage(e, t('Could not change it.', 'تعذّر التغيير.'))); }
  };

  const stateLabel: Record<Promo['state'], [string, string, 'green' | 'gray' | 'orange' | 'red']> = {
    RUNNING: ['Running', 'سارٍ', 'green'], SCHEDULED: ['Scheduled', 'مجدول', 'orange'], ENDED: ['Ended', 'انتهى', 'gray'], PAUSED: ['Paused', 'موقوف', 'red'],
  };
  const value = (p: Promo) => p.benefit === 'CREDIT' ? t(`${money(p.discountValue)} credit`, `رصيد ${money(p.discountValue)}`) : p.discountType === 'PERCENTAGE' ? `${p.discountValue}%` : p.discountType === 'FIXED' ? money(p.discountValue) : t(`fee = ${money(p.discountValue)}`, `الرسوم = ${money(p.discountValue)}`);
  const kindLabel = (k: string) => (k === 'CODE' ? t('Promo code', 'كود خصم') : k === 'AUTOMATIC' ? t('Automatic deal', 'خصم تلقائي') : t('Voucher', 'قسيمة'));
  const scopeOptions = useMemo(() => (form?.scopeType === 'SECTORS' ? (sectors.data ?? []).map((s: any) => ({ id: s.id, label: s.nameAr ? `${s.name} / ${s.nameAr}` : s.name })) : (branches.data ?? []).map((b: any) => ({ id: b.id, label: `${b.vendorName} — ${b.name}` }))), [form?.scopeType, sectors.data, branches.data]);

  return (
    <div className="max-w-6xl space-y-4" data-testid={vouchers ? 'vouchers-page' : 'promotions-page'}>
      {vouchers
        ? <PageHeader title={t('Vouchers', 'القسائم')}
            subtitle={t('A voucher is a pool of codes with its rules (e.g. 200 vouchers, 50% off, valid 14 days). Give them automatically to new customers, or show the next code on your screen for the customer to scan in the app — both from the same pool.', 'القسيمة مجموعة أكواد بقواعدها (مثلًا 200 قسيمة، خصم 50%، صالحة 14 يومًا). امنحها تلقائيًا للعملاء الجدد، أو اعرض الكود التالي على شاشتك ليمسحه العميل من التطبيق — وكلاهما من نفس المجموعة.')}
            actions={<Button variant="primary" onClick={() => open(undefined, 'VOUCHER')} data-testid="promo-new">{t('New voucher', 'قسيمة جديدة')}</Button>} />
        : <PageHeader title={t('Codes & deals', 'أكواد وخصومات')}
            subtitle={t('Hatly promo codes and automatic deals, for all stores or chosen sectors, on items or on the delivery fee. A discount for one store is made in Store offers; unique codes per customer are in Vouchers.', 'أكواد خصم وخصومات تلقائية من هاتلي، لكل المتاجر أو لأقسام محددة، على المنتجات أو رسوم التوصيل. خصم متجر واحد يُعمل من «عروض المتاجر»، والأكواد الفريدة لكل عميل في «القسائم».')}
            actions={<Button variant="primary" onClick={() => open(undefined, 'CODE')} data-testid="promo-new">{t('New', 'جديد')}</Button>} />}
      {list.error && <ErrorState message={list.error} status={list.status} onRetry={list.reload} />}
      <ul className="space-y-2">
        {rows.map((p) => {
          const [en, ar, tone] = stateLabel[p.state];
          return (
            <li key={p.id} className="rounded-xl border border-gray-200 bg-white p-3 shadow-sm" data-testid={`promo-${p.id}`}>
              <div className="flex flex-wrap items-center gap-2">
                <bdi className="font-semibold">{p.name}</bdi>
                {p.code ? <span dir="ltr" className="rounded bg-gray-100 px-2 py-0.5 font-mono text-xs">{p.code}</span> : p.kind === 'VOUCHER' ? <Badge tone="blue">{t('Unique vouchers', 'قسائم فريدة')}</Badge> : <Badge tone="orange">{t('Automatic', 'تلقائي')}</Badge>}
                <Badge tone={tone}>{t(en, ar)}</Badge>
                <span className="text-sm text-gray-700">{value(p)} {p.target === 'ITEMS' ? t('off items', 'على المنتجات') : t('off delivery', 'على التوصيل')}</span>
                {p.target === 'DELIVERY_FEE' && <span className="text-xs text-gray-500">{p.feeBearer === 'HATLY' ? t('Hatly pays', 'هتلي تتحمل') : t('driver bears', 'المندوب يتحمل')}</span>}
                <span className="ms-auto flex gap-2">
                  {p.kind === 'VOUCHER' && <Button size="sm" data-testid={`promo-codes-${p.id}`} onClick={() => setCodesOf(p)}>{t('Show next code', 'عرض الكود التالي')}</Button>}
                  <Button size="sm" onClick={() => setUsesOf(p)}>{t('Uses', 'الاستخدامات')}</Button>
                  <Button size="sm" onClick={() => open(p)}>{t('Edit', 'تعديل')}</Button>
                  <Button size="sm" onClick={() => void toggle(p)}>{p.isActive ? t('Pause', 'إيقاف') : t('Resume', 'تشغيل')}</Button>
                </span>
              </div>
              <p className="mt-1 text-xs text-gray-600">
                {dateTime(p.startsAt)} → {dateTime(p.endsAt)} · {t('used', 'استُخدم')} {p.usesCount}{p.totalUsesLimit ? `/${p.totalUsesLimit}` : ''} · {p.benefit === 'CREDIT' ? <>{t('credit spent', 'الرصيد المصروف')} {money(p.creditSpentMinor ?? 0)}</> : <>{t('discount given', 'الخصم الممنوح')} {money(p.discountGivenMinor)}</>}
                {p.budgetCapMinor != null && <> · {t('budget left', 'المتبقي من الميزانية')} {money(p.budgetLeftMinor)}</>}
                {p.minSubtotalMinor != null && <> · {t('min', 'حد أدنى')} {money(p.minSubtotalMinor)}</>}
                {p.maxDiscountMinor != null && <> · {t('max', 'حد أقصى')} {money(p.maxDiscountMinor)}</>}
                {p.perCustomerLimit != null && <> · {t(`${p.perCustomerLimit} per customer`, `${p.perCustomerLimit} لكل عميل`)}</>}
                {p.newCustomersOnly && <> · {t('new customers', 'عملاء جدد')}</>}
                {p.autoIssue === 'ON_VERIFICATION' && <> · {t('given automatically to new customers verified by SMS code or by our team', 'تُمنح تلقائيًا للعملاء الجدد بعد التحقق برمز SMS أو عن طريق فريقنا')}</>}
                {p.autoIssue === 'ALL_CUSTOMERS' && <> · {t('given automatically to every customer, current and new (one per phone)', 'تُمنح تلقائيًا لكل العملاء الحاليين والجدد (واحدة لكل هاتف)')}</>}
                {p.benefit === 'CREDIT' && p.target === 'DELIVERY_FEE' && <> · {t('pays the delivery fee only', 'تدفع رسوم التوصيل فقط')}</>}
                {p.maxCodes != null && <> · {t(`pool of ${p.maxCodes}`, `مجموعة من ${p.maxCodes}`)}</>}
                {p.voucherValidDays != null && <> · {t(`valid ${p.voucherValidDays} days`, `مدة الصلاحية: ${p.voucherValidDays} يوم`)}</>}
                {p.maxOrderSharePercent != null && <> · {t(`max ${p.maxOrderSharePercent}% of the order`, `بحد أقصى ${p.maxOrderSharePercent}% من الطلب`)}</>}
                {p.maxDeliveredOrders != null && <> · {t(`first ${p.maxDeliveredOrders} delivered orders`, `لأول طلبات مُسلَّمة: ${p.maxDeliveredOrders}`)}</>}
                {' · '}{p.stackable ? t('combines with others', 'يجتمع مع غيره') : t('not combinable', 'لا يجتمع مع غيره')}
                {((p.zoneIds?.length ?? 0) + (p.zones?.length ?? 0)) > 0 && <> · {t(`${(p.zones?.length ?? 0)} zone(s), ${(p.zoneIds?.length ?? 0)} village(s)`, `${(p.zones?.length ?? 0)} منطقة، ${(p.zoneIds?.length ?? 0)} قرية`)}</>}
                {p.scopeType === 'NONE' ? <> · {t('no stores', 'بدون متاجر')}</> : p.scopeType !== 'ALL' && <> · {t(`${p.scopeIds.length} ${p.scopeType === 'SECTORS' ? 'sector(s)' : 'store(s)'}`, `${p.scopeIds.length} ${p.scopeType === 'SECTORS' ? 'قسم' : 'متجر'}`)}</>}
                {(p.appliesHatlyService ?? p.scopeType === 'ALL') && <> · {t('Hatly service', 'خدمة هاتلي')}</>}
                {(p.appliesWasallyService ?? p.scopeType === 'ALL') && <> · {t('Wasaly service', 'خدمة وصّلي')}</>}
              </p>
            </li>
          );
        })}
        {list.data && rows.length === 0 && <li className="rounded-xl bg-gray-50 px-4 py-8 text-center text-sm text-gray-500">{vouchers ? t('No vouchers yet.', 'لا توجد قسائم بعد.') : t('No codes or deals yet.', 'لا توجد أكواد أو خصومات بعد.')}</li>}
      </ul>


      <Modal open={Boolean(form)} wide title={form ? (form.kind === 'VOUCHER' ? `${editing ? t('Edit', 'تعديل') : t('New', 'جديد')} — ${kindLabel(form.kind)}` : editing ? t('Edit code or deal', 'تعديل كود أو خصم') : t('New code or deal', 'كود أو خصم جديد')) : ''} onClose={() => !busy && setForm(null)}
        footer={<><Button onClick={() => setForm(null)} disabled={busy}>{t('Cancel', 'إلغاء')}</Button><Button variant="primary" loading={busy} onClick={() => void save()} data-testid="promo-save">{t('Save', 'حفظ')}</Button></>}>
        {form && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <LabeledInput label={t('Name (EN)', 'الاسم (EN)')} value={form.name} onChange={(e) => set('name', e.target.value)} />
            <LabeledInput label={t('Name (AR)', 'الاسم (AR)')} dir="rtl" value={form.nameAr} onChange={(e) => set('nameAr', e.target.value)} />
            {/* Owner UAT 2026-12-05: the type is one field of the form (no "what do you want to create?" step). */}
            {form.kind !== 'VOUCHER' && (
              <LabeledSelect label={t('Type', 'النوع')} value={form.kind} onChange={(e) => set('kind', e.target.value)} disabled={Boolean(editing && editing.usesCount > 0)} data-testid="promo-kind">
                <option value="CODE">{t('Promo code — customers type it at checkout', 'كود خصم — يكتبه العميل عند الدفع')}</option>
                <option value="AUTOMATIC">{t('Automatic deal — applies by itself, no code', 'خصم تلقائي — يُطبَّق وحده بدون كود')}</option>
              </LabeledSelect>
            )}
            {form.kind === 'CODE' ? <LabeledInput label={t('Code', 'الكود')} dir="ltr" value={form.code} onChange={(e) => set('code', e.target.value.toUpperCase())} placeholder="WELCOME50" disabled={Boolean(editing && editing.usesCount > 0)} /> : null}
            {form.kind === 'VOUCHER' && (
              <LabeledSelect label={t('Voucher type', 'نوع القسيمة')} value={form.benefit} onChange={(e) => { set('benefit', e.target.value); if (e.target.value === 'CREDIT') { set('target', 'ITEMS'); set('discountType', 'FIXED'); } }} disabled={Boolean(editing && editing.usesCount > 0)} data-testid="promo-benefit">
                <option value="DISCOUNT">{t('Discount on one order', 'خصم على طلب واحد')}</option>
                <option value="CREDIT">{t('Hatly credit (used over several orders)', 'رصيد هاتلي (يُستخدم على عدة طلبات)')}</option>
              </LabeledSelect>
            )}
            {form.kind === 'VOUCHER' && form.benefit === 'CREDIT' ? (
              <>
                <LabeledInput label={t('Credit amount (EGP)', 'قيمة الرصيد (ج.م)')} inputMode="decimal" value={form.discountValue} onChange={(e) => set('discountValue', e.target.value)} data-testid="promo-credit-amount" />
                <LabeledSelect label={t('The credit pays', 'الرصيد يدفع')} value={form.target === 'DELIVERY_FEE' ? 'DELIVERY_FEE' : 'ITEMS'} onChange={(e) => set('target', e.target.value)} disabled={Boolean(editing && editing.usesCount > 0)} data-testid="promo-credit-target">
                  <option value="ITEMS">{t('The order total (items and delivery)', 'إجمالي الطلب (المنتجات والتوصيل)')}</option>
                  <option value="DELIVERY_FEE">{t('The delivery fee only', 'رسوم التوصيل فقط')}</option>
                </LabeledSelect>
                <p className="text-xs text-gray-600 sm:col-span-2">{form.target === 'DELIVERY_FEE' ? t('This credit pays only the delivery fee of each order (after any delivery deal), up to "Max credit per order", until it runs out or expires. ', 'هذا الرصيد يدفع رسوم التوصيل فقط في كل طلب (بعد أي عرض على التوصيل)، حتى «أقصى رصيد لكل طلب»، إلى أن ينفد أو تنتهي صلاحيته. ') : t('Hatly credit pays the order total, delivery fee included, until it runs out or expires. ', 'رصيد هاتلي يدفع إجمالي الطلب شاملًا رسوم التوصيل حتى ينفد أو تنتهي صلاحيته. ')}{t('It is not wallet money: it cannot be withdrawn, and a cancelled order returns it to the credit. Not for Hatly / Wasally requests or pickup.', 'ليس رصيد محفظة: لا يمكن سحبه، والطلب الملغي يعيده إلى الرصيد. لا ينطبق على طلبات هاتلي / وصّلي أو الاستلام.')}</p>
              </>
            ) : (<>
            <LabeledSelect label={t('Discount on', 'الخصم على')} value={form.target} onChange={(e) => { set('target', e.target.value); if (e.target.value === 'ITEMS' && form.discountType === 'FIXED_FEE') set('discountType', 'PERCENTAGE'); }} disabled={Boolean(editing && editing.usesCount > 0)}>
              <option value="ITEMS">{t('The order items', 'منتجات الطلب')}</option>
              <option value="DELIVERY_FEE">{t('The delivery fee', 'رسوم التوصيل')}</option>
            </LabeledSelect>
            <LabeledSelect label={t('Discount', 'الخصم')} value={form.discountType} onChange={(e) => set('discountType', e.target.value)}>
              <option value="PERCENTAGE">{t('Percentage %', 'نسبة %')}</option>
              <option value="FIXED">{t('Amount off (EGP)', 'مبلغ ثابت (ج.م)')}</option>
              {form.target === 'DELIVERY_FEE' && <option value="FIXED_FEE">{t('Set the delivery fee to (EGP, 0 = free delivery)', 'اجعل رسوم التوصيل (ج.م، 0 = توصيل مجاني)')}</option>}
            </LabeledSelect>
            <LabeledInput label={form.discountType === 'PERCENTAGE' ? t('Percent (1–100)', 'النسبة (1–100)') : t('Amount (EGP)', 'المبلغ (ج.م)')} inputMode="decimal" value={form.discountValue} onChange={(e) => set('discountValue', e.target.value)} />
            </>)}
            {form.target === 'DELIVERY_FEE' && (
              <LabeledSelect label={t('Who pays the fee discount', 'من يتحمل خصم التوصيل')} value={form.feeBearer} onChange={(e) => set('feeBearer', e.target.value)}>
                <option value="HATLY">{t('Hatly — driver still earns on the full fee', 'هتلي — المندوب يحتسب على الرسوم كاملة')}</option>
                <option value="DRIVER">{t('Driver — earns on the reduced fee', 'المندوب — يحتسب على الرسوم بعد الخصم')}</option>
              </LabeledSelect>
            )}
            <LabeledInput label={t('Starts', 'يبدأ')} type="datetime-local" value={form.startsAt} onChange={(e) => set('startsAt', e.target.value)} />
            <LabeledInput label={t('Ends', 'ينتهي')} type="datetime-local" value={form.endsAt} onChange={(e) => set('endsAt', e.target.value)} />
            <LabeledSelect label={t('Applies to', 'ينطبق على')} value={form.scopeType} onChange={(e) => { set('scopeType', e.target.value); set('scopeIds', []); /* PD-047: services start ticked only with all stores (or services only); never wider by surprise */ const on = e.target.value === 'ALL' || e.target.value === 'NONE'; set('appliesHatlyService', on); set('appliesWasallyService', on); }}>
              <option value="ALL">{t('All stores', 'كل المتاجر')}</option>
              <option value="SECTORS">{t('Chosen sectors', 'أقسام محددة')}</option>
              <option value="BRANCHES">{t('Chosen stores', 'متاجر محددة')}</option>
              <option value="NONE">{t('No stores (services only)', 'بدون متاجر (الخدمات فقط)')}</option>
            </LabeledSelect>
            {/* PD-047 (owner 2026-12-14): the Hatly and Wasaly services are chosen on their own, whatever the stores choice. */}
            <fieldset className="sm:col-span-2 rounded-lg border border-gray-200 p-3" data-testid="promo-services">
              <legend className="px-1 text-sm font-medium text-gray-700">{t('Also applies to', 'ينطبق أيضًا على')}</legend>
              <label className="flex items-center gap-2 py-0.5 text-sm">
                <input type="checkbox" checked={form.appliesHatlyService} onChange={(e) => set('appliesHatlyService', e.target.checked)} data-testid="promo-applies-hatly" />
                {t('Hatly service (Hatly from a place)', 'خدمة هاتلي (هاتلي من مكان)')}
              </label>
              <label className="flex items-center gap-2 py-0.5 text-sm">
                <input type="checkbox" checked={form.appliesWasallyService} onChange={(e) => set('appliesWasallyService', e.target.checked)} data-testid="promo-applies-wasally" />
                {t('Wasaly service (deliver to a place)', 'خدمة وصّلي (وصّلي لمكان)')}
              </label>
              {(form.appliesHatlyService || form.appliesWasallyService) && form.target === 'ITEMS' && (
                <p className="mt-1 text-xs text-amber-800">{t('Hatly and Wasaly requests have no item price at checkout, so only a delivery-fee discount takes effect on them.', 'طلبات هاتلي ووصّلي ليس لها سعر منتجات عند إتمام الطلب، لذلك يُطبَّق عليها خصم رسوم التوصيل فقط.')}</p>
              )}
              {form.scopeType === 'NONE' && !form.appliesHatlyService && !form.appliesWasallyService && (
                <p className="mt-1 text-xs text-red-700" role="alert">{t('Choose stores or at least one service.', 'اختر متاجر أو خدمة واحدة على الأقل.')}</p>
              )}
            </fieldset>
            {(form.scopeType === 'SECTORS' || form.scopeType === 'BRANCHES') && (
              <div className="sm:col-span-2">
                <p className="mb-1 text-sm font-medium text-gray-700">
                  {form.scopeType === 'SECTORS' ? t('Sectors', 'الأقسام') : t('Stores', 'المتاجر')}
                  {form.scopeIds.length > 0 && <span className="ms-2 text-xs text-gray-500">{t(`${form.scopeIds.length} chosen`, `تم اختيار ${form.scopeIds.length}`)}</span>}
                </p>
                {form.scopeType === 'BRANCHES' && (
                  <input
                    type="search"
                    value={form.scopeFilter}
                    onChange={(e) => set('scopeFilter', e.target.value)}
                    placeholder={t('Search stores', 'ابحث عن متجر')}
                    className="mb-2 w-full min-h-[40px] rounded-lg border border-gray-300 bg-white px-2 text-sm"
                    data-testid="promo-store-search"
                  />
                )}
                <div className="max-h-48 overflow-y-auto rounded-lg border border-gray-200 p-2">
                  {scopeOptions.filter((o) => !form.scopeFilter || o.label.toLowerCase().includes(form.scopeFilter.toLowerCase()) || form.scopeIds.includes(o.id)).map((o) => (
                    <label key={o.id} className="flex items-center gap-2 py-0.5 text-sm">
                      <input type="checkbox" checked={form.scopeIds.includes(o.id)} onChange={(e) => set('scopeIds', e.target.checked ? [...form.scopeIds, o.id] : form.scopeIds.filter((x) => x !== o.id))} />
                      <bdi>{o.label}</bdi>
                    </label>
                  ))}
                </div>
              </div>
            )}
            <ZoneScopePicker zones={form.zones} zoneIds={form.zoneIds} onChange={(zones, zoneIds) => { set('zones', zones); set('zoneIds', zoneIds); }} />
            {form.target === 'ITEMS' && !(form.kind === 'VOUCHER' && form.benefit === 'CREDIT') && (
              <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 sm:col-span-2" data-testid="promo-store-shares">
                <p className="text-sm font-medium">{t('Stores that pay a share of this deal', 'متاجر تشارك في تكلفة العرض')}</p>
                <p className="text-xs text-gray-600">{t("The store is paid in full at pickup and owes its share of the discount on its own items at its settlement. Leave empty when Hatly pays all of it.", 'يحصل المتجر على المبلغ كاملًا من المندوب، ويدفع نصيبه من الخصم على أصنافه في التسوية. اتركها فارغة إذا كانت هاتلي تتحمّل الخصم كله.')}</p>
                {form.storeShares.map((row, i) => (
                  <div key={i} className="flex flex-wrap items-end gap-2">
                    <label className="min-w-[200px] flex-1 text-xs">
                      {t('Store', 'المتجر')}
                      <select value={row.vendorBranchId} onChange={(e) => set('storeShares', form.storeShares.map((x, j) => (j === i ? { ...x, vendorBranchId: e.target.value } : x)))} className="mt-1 w-full min-h-[40px] rounded-lg border border-gray-300 bg-white px-2 text-sm">
                        <option value="">{t('Choose a store…', 'اختر متجرًا…')}</option>
                        {(branches.data ?? []).map((b: any) => <option key={b.id} value={b.id}>{`${b.vendorName} — ${b.name}`}</option>)}
                      </select>
                    </label>
                    <label className="w-28 text-xs">
                      {t('Share (%)', 'النسبة (%)')}
                      <input inputMode="numeric" dir="ltr" value={row.sharePercent} onChange={(e) => set('storeShares', form.storeShares.map((x, j) => (j === i ? { ...x, sharePercent: e.target.value.replace(/\D/g, '') } : x)))} className="mt-1 w-full min-h-[40px] rounded-lg border border-gray-300 bg-white px-2 text-sm" />
                    </label>
                    <button type="button" className="min-h-[40px] text-xs text-red-700 underline" onClick={() => set('storeShares', form.storeShares.filter((_, j) => j !== i))}>{t('Remove', 'حذف')}</button>
                  </div>
                ))}
                <button type="button" className="text-xs font-medium text-hatly-orangeDark underline" onClick={() => set('storeShares', [...form.storeShares, { vendorBranchId: '', sharePercent: '50' }])}>{t('+ Add a store', '+ إضافة متجر')}</button>
              </div>
            )}
            {form.kind === 'VOUCHER' && (
              <div className="space-y-2 rounded-lg border border-blue-100 bg-blue-50 p-3 sm:col-span-2">
                <LabeledInput label={t('How many vouchers in the pool', 'عدد القسائم في المجموعة')} inputMode="numeric" value={form.maxCodes} onChange={(e) => set('maxCodes', e.target.value.replace(/\D/g, ''))} data-testid="promo-max-codes" />
                <PoolTotalHint amount={form.discountValue} count={form.maxCodes} show={form.benefit === 'CREDIT' || form.discountType === 'FIXED'} />
                <LabeledInput label={form.benefit === 'CREDIT' && form.autoIssue !== 'ALL_CUSTOMERS' ? t('Days the credit stays valid after it is given (required)', 'مدة صلاحية الرصيد بالأيام من يوم منحه (مطلوب)') : t('Days each code stays valid after it is given (empty = until the voucher ends)', 'مدة صلاحية الكود بالأيام من يوم منحه (فارغ = حتى نهاية القسيمة)')} inputMode="numeric" value={form.voucherValidDays} onChange={(e) => set('voucherValidDays', e.target.value.replace(/\D/g, ''))} data-testid="promo-valid-days" />
                <p className="text-xs text-gray-600">{t('A voucher also stops on the deal\'s end date, whichever comes first.', 'تتوقف القسيمة أيضًا في تاريخ نهاية العرض، أيهما أقرب.')}</p>
                <p className="text-sm font-medium">{t('How customers get them', 'كيف يحصل عليها العملاء')}</p>
                <label className="flex items-center gap-2 text-sm"><input type="radio" name="promo-auto-issue" checked={!form.autoIssue} onChange={() => set('autoIssue', '')} data-testid="promo-auto-issue-none" />{t('Only by "Show next code" / code sheets (below)', 'فقط من «عرض الكود التالي» / أوراق الأكواد (أدناه)')}</label>
                <label className="flex items-center gap-2 text-sm"><input type="radio" name="promo-auto-issue" checked={form.autoIssue === 'ON_VERIFICATION'} onChange={() => { set('autoIssue', 'ON_VERIFICATION'); if (!editing && !form.announce) setForm((f) => (f ? { ...f, announce: true } : f)); }} data-testid="promo-auto-issue" />{t('Automatically: each new customer gets one when our team verifies the sign-up (one per phone)', 'تلقائيًا: يحصل كل عميل جديد على واحدة عندما يتحقق فريقنا من تسجيله (واحدة لكل هاتف)')}</label>
                <label className="flex items-start gap-2 text-sm"><input type="radio" className="mt-1" name="promo-auto-issue" checked={form.autoIssue === 'ALL_CUSTOMERS'} onChange={() => { set('autoIssue', 'ALL_CUSTOMERS'); if (!editing && !form.announce) setForm((f) => (f ? { ...f, announce: true } : f)); }} data-testid="promo-auto-issue-all" /><span>{t('Automatically: every customer, current and new — it appears in My vouchers the next time they open the app, while the pool lasts (one per customer and per phone). Using it needs a verified phone.', 'تلقائيًا: كل العملاء الحاليين والجدد — تظهر في «قسائمي» عند فتح التطبيق، حتى تنفد المجموعة (واحدة لكل عميل ولكل هاتف). استخدامها يحتاج رقمًا موثقًا.')}</span></label>
                <AnnounceFields form={form} setForm={setForm} />
                <p className="text-xs text-blue-800">{t('Always: "Show next code" on this page shows one code at a time on your screen; the customer scans it in the app (My vouchers → Scan) or types it. Both ways take from the same pool, one per customer and per phone.', 'دائمًا: «عرض الكود التالي» في هذه الصفحة يعرض كودًا واحدًا في كل مرة على شاشتك؛ يمسحه العميل من التطبيق («قسائمي» ← «مسح») أو يكتبه. الطريقتان من نفس المجموعة، واحدة لكل عميل ولكل هاتف.')}</p>
              </div>
            )}
            <div className="sm:col-span-2">
              <button type="button" className="text-sm font-medium text-hatly-orangeDark hover:underline" onClick={() => setMore((m) => !m)} data-testid="promo-more">
                {more ? t('Hide extra rules', 'إخفاء القواعد الإضافية') : t('More rules (limits, budget, minimum spend…)', 'قواعد إضافية (حدود، ميزانية، حد أدنى…)')}
              </button>
            </div>
            {more && (() => {
              // Owner review 2026-12-05: only the rules that mean something for this kind of deal (no repeated or contradicting fields).
              const isVoucher = form.kind === 'VOUCHER';
              const isCredit = isVoucher && form.benefit === 'CREDIT';
              return <>
            {(isCredit || form.discountType === 'PERCENTAGE') && (
              <LabeledInput label={isCredit ? t('Max credit per order (EGP, optional)', 'أقصى رصيد لكل طلب (ج.م، اختياري)') : t('Maximum discount (EGP, optional)', 'أقصى خصم (ج.م، اختياري)')} inputMode="decimal" value={form.maxDiscount} onChange={(e) => set('maxDiscount', e.target.value)} data-testid="promo-max-discount" />
            )}
            <LabeledInput label={t('Minimum spend on items (EGP, optional)', 'حد أدنى للمشتريات (ج.م، اختياري)')} inputMode="decimal" value={form.minSubtotal} onChange={(e) => set('minSubtotal', e.target.value)} />
            {!isVoucher && <LabeledInput label={t('Uses per customer (empty = no limit)', 'مرات الاستخدام لكل عميل (فارغ = بلا حد)')} inputMode="numeric" value={form.perCustomerLimit} onChange={(e) => set('perCustomerLimit', e.target.value)} data-testid="promo-per-customer" />}
            {!isVoucher && <LabeledInput label={t('Only the first N orders — all customers together (e.g. the first 30 orders on Friday; a cancelled order frees its place; empty = no limit)', 'أول N طلب فقط — لكل العملاء معًا (مثلًا أول 30 طلب يوم الجمعة؛ الطلب الملغي يفسح مكانه؛ فارغ = بلا حد)')} inputMode="numeric" value={form.totalUsesLimit} onChange={(e) => set('totalUsesLimit', e.target.value)} data-testid="promo-first-orders" />}
            {!isVoucher && <LabeledInput label={t('Budget (EGP, empty = no limit)', 'الميزانية (ج.م، فارغ = بلا حد)')} inputMode="decimal" value={form.budgetCap} onChange={(e) => set('budgetCap', e.target.value)} data-testid="promo-budget" />}
            <LabeledInput label={isCredit ? t('Credit at most this % of the order (empty = no such cap)', 'أقصى نسبة يدفعها الرصيد من الطلب % (فارغ = بلا حد)') : t('Discount at most this % of the order (empty = no such cap)', 'أقصى نسبة للخصم من قيمة الطلب % (فارغ = بلا حد)')} inputMode="numeric" value={form.maxOrderSharePercent} onChange={(e) => set('maxOrderSharePercent', e.target.value.replace(/\D/g, ''))} data-testid="promo-share" />
            {form.maxDeliveredOrders && (
              // Older rule ("each customer's first N delivered orders"), kept visible only on deals that already use it.
              <LabeledInput label={t("Older rule: each customer's first N delivered orders (clear it to remove)", 'قاعدة قديمة: أول N طلب مُسلَّم لكل عميل (امسحها لإزالتها)')} inputMode="numeric" value={form.maxDeliveredOrders} onChange={(e) => set('maxDeliveredOrders', e.target.value.replace(/\D/g, ''))} />
            )}
            <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={form.newCustomersOnly} onChange={(e) => set('newCustomersOnly', e.target.checked)} data-testid="promo-new-customers" />{t('New customers only — accounts created on or after the start date (a welcome on board; they also see it on a welcome card in the app)', 'للعملاء الجدد فقط — الحسابات المُنشأة في تاريخ البداية أو بعده (ترحيب بالانضمام؛ ويظهر لهم في بطاقة ترحيب في التطبيق)')}</label>
            {(form.newCustomersOnly || form.maxDeliveredOrders) && <p className="text-xs text-amber-700 sm:col-span-2">{t('Deals for new accounts apply only to customers verified by SMS code or by our team, and once per phone.', 'عروض الحسابات الجديدة تُطبَّق فقط على العملاء الذين تم التحقق منهم برمز SMS أو عن طريق فريقنا، ومرة واحدة لكل هاتف.')}</p>}
            {!isCredit && <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={form.stackable} onChange={(e) => set('stackable', e.target.checked)} />{t('Can combine with other promotions, store offers and coupons', 'يمكن جمعه مع عروض وكوبونات أخرى')}</label>}
              </>;
            })()}
            {err && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 sm:col-span-2">{err}</p>}
          </div>
        )}
      </Modal>

      {codesOf && <VoucherCodes promotion={codesOf} onClose={() => setCodesOf(null)} />}
      <Modal open={Boolean(usesOf)} wide title={usesOf ? t(`Uses — ${usesOf.name}`, `الاستخدامات — ${usesOf.name}`) : ''} onClose={() => setUsesOf(null)}>
        {uses.error && <ErrorState message={uses.error} onRetry={uses.reload} />}
        <ul className="divide-y divide-gray-100 text-sm">
          {(uses.data ?? []).map((u) => (
            <li key={u.id} className="flex flex-wrap items-center gap-2 py-2">
              <a href={`/order-management?order=${u.orderId}`} className="font-mono text-hatly-orangeDark hover:underline" dir="ltr">{u.orderNumber}</a>
              <bdi>{u.customerName}</bdi>
              <span className="tabular-nums">{money(u.discountMinor)}</span>
              <span className="text-xs text-gray-500">{dateTime(u.createdAt)}</span>
              {u.reversedAt && <Badge tone="gray">{t('Given back (order cancelled)', 'أُعيد (طلب ملغي)')}</Badge>}
            </li>
          ))}
          {uses.data && uses.data.length === 0 && <li className="py-6 text-center text-gray-500">{t('Not used yet.', 'لم يُستخدم بعد.')}</li>}
        </ul>
      </Modal>
    </div>
  );
}

/**
 * Owner decisions 2026-12-05: while choosing how many vouchers to make, show what the pool costs if every voucher is fully used — the
 * pool total is the voucher's budget (no separate budget field). Display only — the server does the money maths.
 */
function PoolTotalHint({ amount, count, show }: { amount: string; count: string; show: boolean }) {
  const { t, money } = useLang();
  const each = parseEgpToMinor(amount);
  const n = Number(count);
  if (!show || !each.ok || !Number.isInteger(n) || n <= 0) return null;
  const total = each.minor * n;
  return (
    <p className="text-xs text-blue-800" data-testid="promo-pool-total">
      {t(`Total if every voucher is fully used: ${money(total)} (${n} × ${money(each.minor)}). This is the most these vouchers can cost.`, `الإجمالي لو استُخدمت كل القسائم بالكامل: ${money(total)} (${n} × ${money(each.minor)}). وهذا أقصى ما يمكن أن تكلّفه هذه القسائم.`)}
    </p>
  );
}

/** Owner 2026-12-22: "Announce to customers": a popup in the app with a "My vouchers" button, and a push notification. */
function AnnounceFields({ form, setForm }: { form: Form; setForm: (fn: (f: Form | null) => Form | null) => void }) {
  const { t } = useLang();
  const put = (patch: Partial<Form>) => setForm((f) => (f ? { ...f, ...patch } : f));
  const rewrite = () => put(draftAnnouncement(form));
  return (
    <div className="space-y-2 rounded-lg border border-orange-200 bg-white p-3" data-testid="promo-announce-box">
      <label className="flex items-start gap-2 text-sm font-medium">
        <input
          type="checkbox" className="mt-1" checked={form.announce} data-testid="promo-announce"
          onChange={(e) => put(e.target.checked && ANNOUNCE_KEYS.every((k) => !form[k].trim()) ? { announce: true, ...draftAnnouncement(form) } : { announce: e.target.checked })}
        />
        <span>
          {t('Announce to customers', 'إعلام العملاء')}
          <span className="block text-xs font-normal text-gray-600">
            {form.autoIssue === 'ALL_CUSTOMERS'
              ? t('Each customer gets a popup in the app with a "My vouchers" button, and a push notification, when the voucher lands in their My vouchers (customers who get none are not told). Pushes are held between 10 pm and 8 am. Not counted in the daily broadcast limit.', 'كل عميل يرى رسالة منبثقة في التطبيق بزر «قسائمي» ويصله إشعار عندما تصل القسيمة إلى «قسائمي» (من لا يحصل عليها لا يُبلَّغ). الإشعارات لا تُرسل بين 10 مساءً و8 صباحًا. لا تُحسب ضمن حد الرسائل اليومي.')
              : t('Each customer who gets one of these vouchers gets a popup in the app with a "My vouchers" button, and a push notification. Pushes are held between 10 pm and 8 am. Not counted in the daily broadcast limit.', 'كل عميل يحصل على قسيمة من هذه يرى رسالة منبثقة في التطبيق بزر «قسائمي»، ويصله إشعار. الإشعارات لا تُرسل بين 10 مساءً و8 صباحًا. لا تُحسب ضمن حد الرسائل اليومي.')}
          </span>
        </span>
      </label>
      {form.announce && (
        <div className="grid gap-2 sm:grid-cols-2">
          <LabeledInput label={t('Title (English, max 60)', 'العنوان (إنجليزي، حتى 60)')} maxLength={60} value={form.announceTitleEn} onChange={(e) => put({ announceTitleEn: e.target.value })} data-testid="promo-announce-title-en" />
          <LabeledInput label={t('Title (Arabic, max 60)', 'العنوان (عربي، حتى 60)')} dir="rtl" maxLength={60} value={form.announceTitleAr} onChange={(e) => put({ announceTitleAr: e.target.value })} data-testid="promo-announce-title-ar" />
          <LabeledTextarea label={t('Message (English, max 240)', 'الرسالة (إنجليزي، حتى 240)')} rows={3} maxLength={240} value={form.announceBodyEn} onChange={(e) => put({ announceBodyEn: e.target.value })} data-testid="promo-announce-body-en" />
          <LabeledTextarea label={t('Message (Arabic, max 240)', 'الرسالة (عربي، حتى 240)')} dir="rtl" rows={3} maxLength={240} value={form.announceBodyAr} onChange={(e) => put({ announceBodyAr: e.target.value })} data-testid="promo-announce-body-ar" />
          <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
            <button type="button" className="text-xs font-medium text-hatly-orangeDark underline" onClick={rewrite} data-testid="promo-announce-rewrite">
              {t('Write it again from the voucher details', 'إعادة كتابتها من تفاصيل القسيمة')}
            </button>
            <span className="text-xs text-gray-600">{t('Changed the amount or dates? Write it again so the message matches.', 'غيّرت المبلغ أو التواريخ؟ أعد كتابتها لتطابق القسيمة.')}</span>
          </div>
        </div>
      )}
    </div>
  );
}
