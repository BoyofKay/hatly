'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';
import type { AdminOrderDetail } from '../../lib/api/admin-failed-deliveries';
import type { OrderDetailSection } from './OrderDetailView';
import { orderLineAmounts, orderWorkFacts } from '../../lib/orders/order-workflow';
import { itemName } from '../../lib/orders/item-name';
import { deliveryAddressText, deliveryAreaLabel } from '../../lib/delivery-address';
import { ORDER_STATUS, PAYMENT_METHOD, PAYMENT_STATUS, label } from '../../lib/admin/labels';
import { useLang } from '../../lib/ui/lang';
import { Badge, StatusPill } from '../ui';
import { useAdminPermission } from '../../lib/auth/use-admin-permission';

type Order = AdminOrderDetail;
type Segment = Order['segments'][number];
type Jump = (section: OrderDetailSection) => void;
const chevron = <svg className="h-4 w-4 shrink-0 rtl:rotate-180" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden><path d="m9 18 6-6-6-6"/></svg>;
export function storeTitle(s: Segment, ar: boolean) {
  return (ar ? s.storeContact?.vendorNameAr || s.vendorName : s.vendorName || s.storeContact?.vendorNameAr) || s.hatlyService?.placeName || (ar ? 'خدمة هاتلي' : 'Hatly Service');
}
export function OrderJourney({ detail }: { detail: Order }) {
  const { t, dateTime } = useLang();
  const f = orderWorkFacts(detail);
  const titles = { received: t('Received','تم الاستلام'), validation: t('Price & payment','السعر والدفع'), stores: t('Store fulfilment','تنفيذ المتاجر'), dispatch: f.pickup ? t('Customer collection','استلام العميل') : t('Dispatch & delivery','الإسناد والتوصيل'), outcome: t('Outcome','النتيجة') };
  const summaries = {
    received: dateTime(detail.createdAt),
    validation: f.pricing ? t('Price pending','السعر معلق') : f.awaitingPrice ? t('Customer decision pending','بانتظار قرار العميل') : f.transfer ? t('Transfer not verified','التحويل غير مؤكد') : label(PAYMENT_METHOD,detail.paymentMethod,t),
    stores: !f.vendor.length ? t('Not applicable','لا ينطبق') : f.storePending ? t(`${f.storePending} waiting to accept`,`${f.storePending} بانتظار القبول`) : f.storePreparing ? t(`${f.storePreparing} preparing / accepted`,`${f.storePreparing} قيد التحضير / مقبول`) : f.storeReady ? t('Ready / picked up','جاهز / تم الاستلام') : t('See store status','راجع حالة المتاجر'),
    dispatch: f.pickup ? (detail.status === 'COLLECTED' ? t('Collected','تم الاستلام') : detail.status === 'READY_FOR_PICKUP' ? t('Ready for customer','جاهز للعميل') : t('Waiting for readiness','بانتظار الجاهزية')) : f.pickedUp ? label(ORDER_STATUS,detail.status,t) : f.assigned ? detail.delivery?.acknowledgedAt ? t('Driver acknowledged','أكد المندوب') : t('Driver assigned','تم الإسناد') : t('Not assigned','غير مسند'),
    outcome: f.terminal ? label(ORDER_STATUS,detail.status,t) : t('Not finished','لم ينته بعد')
  };
  const appearance = { done:'bg-emerald-600 border-emerald-600 text-white', active:'bg-hatly-orange border-hatly-orange text-white', waiting:'bg-white border-gray-300 text-gray-500', blocked:'bg-amber-50 border-amber-500 text-amber-800', failed:'bg-red-50 border-red-500 text-red-700', skipped:'bg-gray-100 border-gray-200 text-gray-500' };
  return <section className="rounded-xl border border-gray-200 bg-white px-4 py-4" data-testid="order-journey">
    <div className="mb-4 flex flex-wrap items-center justify-between gap-2"><h2 className="text-sm font-semibold">{t('Order workflow','مسار الطلب')}</h2><StatusPill status={detail.status} label={label(ORDER_STATUS,detail.status,t)}/></div>
    <ol className="grid grid-cols-1 gap-y-3 sm:grid-cols-5 sm:gap-0">
      {f.steps.map((s,i)=><li key={s.id} data-step={s.id} data-state={s.state} className="relative flex items-start gap-3 sm:block sm:text-center">
        {i < f.steps.length-1 && <span className="absolute start-[15px] top-8 h-full w-px bg-gray-200 sm:start-1/2 sm:top-4 sm:h-0.5 sm:w-full" aria-hidden/>}
        <span className={`relative z-10 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-2 text-xs font-semibold sm:mx-auto ${appearance[s.state]}`}>{s.state==='done'?<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden><path d="m5 12 4 4L19 6"/></svg>:s.state==='blocked'?'!':s.state==='failed'?'×':s.state==='skipped'?'–':i+1}</span>
        <div className="min-w-0 sm:mt-2 sm:px-1"><p className="text-xs font-semibold text-gray-900">{titles[s.id]}</p><p className="mt-0.5 break-words text-xs text-gray-600">{summaries[s.id]}</p></div>
      </li>)}
    </ol>
    {(f.pricing || f.awaitingPrice) && f.assigned && !f.terminal && <p className="mt-3 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">{t('Pricing and dispatch can progress in parallel. Pickup still follows the existing eligibility rules.','يمكن أن يتقدم التسعير والإسناد بالتوازي. يظل الاستلام خاضعًا لقواعد الأهلية الحالية.')}</p>}
  </section>;
}
export function OrderSummary({ detail, jump, specials, address }: { detail: Order; jump: Jump; specials: (item: Segment['items'][number])=>ReactNode; address: ReactNode }) {
  const { t, locale, money } = useLang();
  const f = orderWorkFacts(detail);
  const fmt = (minor: number | null | undefined) => minor == null ? '—' : money(minor);
  return <section data-testid="order-current-summary" className="space-y-4">
    <div className="rounded-xl border border-gray-200 bg-white overflow-hidden">
      <div className="flex justify-between gap-3 border-b border-gray-200 px-4 py-3"><h2 className="font-semibold">{t('Order contents','محتويات الطلب')}</h2><button type="button" className="inline-flex items-center gap-1 text-sm font-semibold text-hatly-orangeDark" onClick={()=>jump('items')}>{t('Items & actions','الأصناف والإجراءات')} {chevron}</button></div>
      {detail.segments.map(s=><div key={s.id} className="border-b border-gray-100 last:border-0">
        <div className="flex flex-wrap justify-between gap-2 bg-gray-50 px-4 py-2"><div className="min-w-0 text-sm font-semibold"><bdi>{storeTitle(s,locale==='ar')}</bdi></div><StatusPill status={s.status} label={label(ORDER_STATUS,s.status,t)}/></div>
        <ul className="divide-y divide-gray-100 px-4">
          {s.items.map(i=>{const p=orderLineAmounts(i);return <li key={i.id} className={`py-3 ${s.status==='CANCELLED'?'opacity-60':''}`} data-testid={`summary-item-${i.id}`}>
            <div className="flex items-start justify-between gap-3"><div className="min-w-0"><p className="font-medium text-sm text-gray-900"><bdi>{itemName(i,locale) || i.freeTextDescription || t('Custom request','طلب مخصص')}</bdi> <span className="text-gray-500">× {i.quantity}</span></p>
            {specials(i)}
            {i.voiceNoteUrl || i.imageUrls?.length ? <button type="button" onClick={()=>jump('items')} className="mt-1 text-xs font-medium text-hatly-orangeDark underline">{t('View request attachments','عرض مرفقات الطلب')}</button>:null}</div>
            <div className="text-end text-sm tabular-nums shrink-0">{i.priceStatus==='PENDING'?<Badge tone="amber">{t('Price pending','السعر معلق')}</Badge>:<><p className="font-semibold" data-testid={`summary-price-${i.id}`}>{fmt(p.net)}</p>{(p.discount??0)>0 && <><p className="text-xs line-through text-gray-500">{fmt(p.gross)}</p><p className="text-xs text-emerald-800">{t('Item offer','عرض الصنف')} −{fmt(p.discount)}</p></>}{i.priceStatus==='CONFIRMED' && <p className="text-xs text-emerald-800">{t('Entered price','السعر المدخل')}</p>}</>}</div></div>
            {i.requestedWeightGrams!=null && <p className="mt-1 text-xs text-gray-600">{t('Requested','المطلوب')}: {i.requestedWeightGrams/1000} {t('kg','كجم')}{i.actualWeightGrams!=null && <> · {t('Actual','الفعلي')}: {i.actualWeightGrams/1000} {t('kg','كجم')}</>}</p>}
            {i.zeroPriceReason && <p className="text-xs text-gray-600">{t('Zero price reason','سبب السعر صفر')}: <bdi>{i.zeroPriceReason}</bdi></p>}
          </li>})}
          {(s.removedItems??[]).map(i=><li key={i.id} data-testid={`summary-removed-${i.id}`} className="flex justify-between gap-3 py-3 text-sm text-red-800"><div><span className="font-medium line-through"><bdi>{itemName(i,locale)||i.freeTextDescriptionSnapshot||t('Item','صنف')}</bdi> × {i.quantity}</span><p className="text-xs">{t('Removed / not charged','محذوف / غير محتسب')}</p></div><span className="line-through tabular-nums">{fmt(i.removedAmountMinor)}</span></li>)}
        </ul>{s.status==='CANCELLED' && <p className="px-4 pb-3 text-xs text-red-800">{t('Store part cancelled — not charged','جزء المتجر ملغى — غير محتسب')}{s.rejectionReason?': '+s.rejectionReason:''}</p>}
      </div>)}
      {!detail.segments.length&&<p className="p-4 text-sm text-gray-600">{t('No item records','لا توجد أصناف مسجلة')}</p>}
    </div>
    {address}
    {f.removed.length>0&&<p className="text-xs text-gray-500">{t('Removed items are shown for operational awareness and are not charged.','تظهر الأصناف المحذوفة للمتابعة ولا تُحتسب.')}</p>}
  </section>;
}
export function OrderActionPanel({ detail,jump,reviewTransfer,exceptions, totals }: { detail:Order; jump:Jump; reviewTransfer:()=>void; exceptions:ReactNode; totals:ReactNode }) {
  const {t,locale}=useLang();
  const f=orderWorkFacts(detail);
  const canVerify=useAdminPermission('VERIFY_MANUAL_PAYMENTS')===true;
  const tasks: {label:string;onClick:()=>void; urgent?:boolean}[]=[];
  if (!f.terminal) {
    if(f.pricing) tasks.push({label:t('Enter missing prices','إدخال الأسعار الناقصة'),onClick:()=>jump('items'),urgent:true});
    if(f.awaitingPrice) tasks.push({label:t('Record customer price decision','تسجيل قرار العميل بشأن السعر'),onClick:()=>jump('items'),urgent:true});
    if(f.transfer) tasks.push({label:canVerify?t('Review transfer','مراجعة التحويل'):t('View payment status','عرض حالة الدفع'),onClick:canVerify?reviewTransfer:()=>jump('payments'),urgent:true});
    if(detail.addressCheck?.review) tasks.push({label:t('Check / correct address','مراجعة / تصحيح العنوان'),onClick:()=>jump('delivery'),urgent:true});
    if(f.storePending) tasks.push({label:t('Review store acceptance','مراجعة قبول المتجر'),onClick:()=>jump('items'),urgent:true});
    if(f.storePreparing) tasks.push({label:t('Manage preparation / readiness','إدارة التحضير والجاهزية'),onClick:()=>jump('items')});
    if(!f.pickup && (!f.assigned || f.dispatchAlerts.length)) tasks.push({label:t('Review dispatch','مراجعة الإسناد'),onClick:()=>jump('delivery'),urgent:!!f.dispatchAlerts.length});
    if(f.pickup && detail.status==='READY_FOR_PICKUP') tasks.push({label:t('Manage customer collection','إدارة استلام العميل'),onClick:()=>jump('delivery'),urgent:true});
    if(!f.pickup && f.assigned) tasks.push({label:t('Delivery status','حالة التوصيل'),onClick:()=>jump('delivery')});
  }
  const contact=(name:string|undefined|null,phone:string|undefined|null,role:string)=> <div className="flex items-center justify-between gap-2 py-2"><div className="min-w-0"><p className="text-xs text-gray-600">{role}</p><p className="break-words text-sm font-semibold"><bdi>{name||'—'}</bdi></p></div>{phone&&<a href={`tel:${phone}`} className="rounded-md border border-gray-300 px-2 py-1.5 text-xs font-semibold text-hatly-orangeDark shrink-0"><bdi>{phone}</bdi></a>}</div>;
  return <aside className="min-w-0 space-y-3" data-testid="order-action-panel">
    <section className="rounded-xl border border-gray-200 bg-white p-3"><h2 className="font-semibold">{t('Action panel','لوحة الإجراءات')}</h2>
      <div className="mt-3 space-y-2">
        {f.terminal ? <><StatusPill status={detail.status} label={label(ORDER_STATUS,detail.status,t)}/>{detail.status==='FAILED_DELIVERY'&&<Link className="block rounded-lg bg-hatly-orange px-3 py-2 text-center text-sm font-semibold text-white" href={`/failed-deliveries/${detail.id}`}>{t('Resolve failed delivery','معالجة فشل التوصيل')}</Link>}{detail.refundSummary && detail.refundSummary.pendingRefundMinor>0&&<button type="button" onClick={()=>jump('payments')} className="w-full rounded-lg bg-hatly-orange px-3 py-2 text-sm font-semibold text-white">{t('Review refund','مراجعة الاسترداد')}</button>}</> : tasks.length ? tasks.map((a,i)=><button key={a.label} type="button" onClick={a.onClick} className={`flex min-h-10 w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-start text-sm font-medium ${i===0?'bg-hatly-orange text-white hover:bg-hatly-orangeDark':a.urgent?'border border-amber-200 bg-amber-50 text-amber-900':'border border-gray-200 bg-white text-gray-800 hover:bg-gray-50'}`}>{a.label}{chevron}</button>) : <p className="text-sm text-gray-600">{t('No immediate action identified.','لا يوجد إجراء فوري محدد.')}</p>}
        {exceptions}
        {!f.terminal&&<button type="button" className="w-full rounded-md px-2 py-2 text-start text-sm font-medium text-gray-800 hover:bg-gray-100" onClick={()=>jump('issues')}>{t('Other order actions','إجراءات الطلب الأخرى')}</button>}
      </div>
    </section>
    <section className="rounded-xl border border-gray-200 bg-white p-3"><h2 className="font-semibold">{t('Contacts','جهات الاتصال')}</h2><div className="mt-1 divide-y divide-gray-100">
      {contact(detail.customer?.fullName,detail.customer?.phone,t('Customer','العميل'))}
      {contact(detail.driver?.fullName,detail.driver?.phone,t('Driver','المندوب'))}
      {detail.segments.filter(s=>s.groupType!=='AD_HOC_SERVICE').map(s=><div key={s.id}>{contact(storeTitle(s,locale==='ar'),s.storeContact?.phones?.[0]?.number,t('Store','المتجر'))}{(s.storeContact?.phones??[]).slice(1).map(p=><a key={p.number} className="block pb-1 text-xs text-hatly-orangeDark" href={`tel:${p.number}`}><bdi>{p.number}</bdi></a>)}</div>)}
    </div></section>
    {totals}
  </aside>;
}
