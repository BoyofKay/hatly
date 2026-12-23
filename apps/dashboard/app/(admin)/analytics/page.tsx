'use client';

import { useState } from 'react';
import { Async, Card, DateRange, FilterBar, KpiCard, PageHeader, cairoDate } from '../../../components/ui';
import { useApi } from '../../../lib/ui/api';
import { useLang } from '../../../lib/ui/lang';

/**
 * Insights (owner 2026-12-23, analytics plan phase 1): dashboards from data Hatly already records — no app events, no new cost.
 * Ordering funnel per service, weekly cohort retention, orders vs drivers on shift by weekday × hour, neighborhoods, customer segments
 * and abandoned carts. Figures are computed on the server; money shows only with financial access.
 */
const SERVICES: Record<string, [string, string]> = { ALL: ['All orders', 'كل الطلبات'], STORE: ['Store orders', 'طلبات المتاجر'], HATLY: ['Hatly (هاتلي من مكان)', 'هاتلي من مكان'], WASALY: ['Wasaly (وصّلي لمكان)', 'وصّلي لمكان'] };
const SEGMENTS: Record<string, [string, string, string, string]> = {
  NEW: ['New', 'جدد', 'First order in the last 21 days', 'أول طلب خلال آخر 21 يومًا'],
  LOYAL: ['Loyal', 'أوفياء', '4+ orders in 90 days, ordered in the last 21 days', '4 طلبات أو أكثر خلال 90 يومًا، وطلبوا خلال آخر 21 يومًا'],
  ACTIVE: ['Active', 'نشطون', 'Repeat customers who ordered in the last 21 days', 'عملاء متكررون طلبوا خلال آخر 21 يومًا'],
  AT_RISK: ['At risk', 'معرّضون للفقد', 'Last order 21 to 60 days ago', 'آخر طلب منذ 21 إلى 60 يومًا'],
  LOST: ['Lost', 'مفقودون', 'No order for over 60 days', 'لا طلبات منذ أكثر من 60 يومًا'],
  NEVER_ORDERED: ['Never ordered', 'لم يطلبوا بعد', 'Signed up, no order yet', 'سجّلوا ولم يطلبوا بعد'],
};
const DAYS: Array<[string, string]> = [['Mon', 'الإثنين'], ['Tue', 'الثلاثاء'], ['Wed', 'الأربعاء'], ['Thu', 'الخميس'], ['Fri', 'الجمعة'], ['Sat', 'السبت'], ['Sun', 'الأحد']];

export default function InsightsPage() {
  const { t, num } = useLang();
  const [from, setFrom] = useState(cairoDate(-29));
  const [to, setTo] = useState(cairoDate(0));
  const funnel = useApi<any>('/admin/insights/funnel', { from, to });
  const heat = useApi<any>('/admin/insights/heatmap', { from, to });
  const zones = useApi<any>('/admin/insights/zones', { from, to });
  const cohorts = useApi<any[]>('/admin/insights/cohorts', { weeks: 12 });
  const segments = useApi<any>('/admin/insights/segments');
  const carts = useApi<any>('/admin/insights/abandoned-carts');
  const pct = (v: number | null | undefined) => (v == null ? '—' : `${v}%`);
  return (
    <div>
      <PageHeader
        title={t('Insights', 'التحليلات')}
        subtitle={t('How customers order, return and where demand is, from data Hatly already records. Cairo time. External / direct orders are left out.', 'كيف يطلب العملاء ويعودون وأين الطلب، من بيانات تسجّلها هاتلي بالفعل. بتوقيت القاهرة. الطلبات الخارجية / المباشرة غير محسوبة.')}
      />
      <FilterBar><DateRange from={from} to={to} onChange={(f, tt) => { setFrom(f); setTo(tt); }} /></FilterBar>
      <p className="mb-4 text-xs text-gray-500">{t('The date range applies to the funnel, the weekday × hour map and neighborhoods (up to 92 days). Retention, segments and abandoned carts are always current.', 'نطاق التاريخ يخص مسار الطلب وخريطة الأيام × الساعات والأحياء (حتى 92 يومًا). الاحتفاظ والشرائح والسلال المتروكة دائمًا حالية.')}</p>

      <Card title={t('Ordering funnel', 'مسار الطلب')} className="mb-4">
        <Async state={funnel} rows={3}>
          {funnel.data && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <KpiCard label={t('Carts with items', 'سلال بها منتجات')} value={num(funnel.data.carts.withItems)} hint={t('Carts started in the range', 'سلال بدأت خلال الفترة')} />
                <KpiCard label={t('Carts ordered', 'سلال تحولت لطلب')} value={`${num(funnel.data.carts.ordered)} · ${pct(funnel.data.carts.orderedPct)}`} />
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead><tr className="border-b text-start text-xs text-gray-500">
                    <th className="py-2 text-start">{t('Service', 'الخدمة')}</th><th className="text-start">{t('Placed', 'طلبات')}</th><th className="text-start">{t('Accepted', 'تم قبوله')}</th>
                    <th className="text-start">{t('Delivered', 'تم التوصيل')}</th><th className="text-start">{t('Cancelled', 'ملغاة')}</th><th className="text-start">{t('Ordered again in 30 days', 'طلبوا مرة أخرى خلال 30 يومًا')}</th>
                  </tr></thead>
                  <tbody>
                    {funnel.data.services.map((s: any) => (
                      <tr key={s.service} className={`border-b ${s.service === 'ALL' ? 'font-semibold' : ''}`}>
                        <td className="py-2">{t(...(SERVICES[s.service] ?? [s.service, s.service]))}</td>
                        <td>{num(s.placed)}</td>
                        <td>{num(s.accepted)} <span className="text-xs text-gray-500">{pct(s.acceptedPct)}</span></td>
                        <td>{num(s.delivered)} <span className="text-xs text-gray-500">{pct(s.deliveredPct)}</span></td>
                        <td>{num(s.cancelled)}</td>
                        <td>{num(s.reorderedIn30Days)} <span className="text-xs text-gray-500">{pct(s.reorderedPct)}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="text-xs text-gray-500">{t('Steps before the cart (app opened, store and item views, fee shown) need the app events of phase 2.', 'الخطوات قبل السلة (فتح التطبيق، مشاهدة المتاجر والمنتجات، عرض رسوم التوصيل) تحتاج أحداث التطبيق في المرحلة الثانية.')}</p>
            </div>
          )}
        </Async>
      </Card>

      <Card title={t('Orders and drivers on shift, by weekday and hour', 'الطلبات والسائقون في الوردية، حسب اليوم والساعة')} className="mb-4">
        <Async state={heat} rows={4}>{heat.data && <Heatmap cells={heat.data.cells} />}</Async>
      </Card>

      <div className="mb-4 grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Card title={t('Weekly retention by first-order week', 'الاحتفاظ الأسبوعي حسب أسبوع أول طلب')}>
          <Async state={cohorts} empty={cohorts.data && cohorts.data.length === 0} emptyTitle={t('No orders yet', 'لا توجد طلبات بعد')} rows={4}>
            {cohorts.data && (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead><tr className="border-b text-xs text-gray-500">
                    <th className="py-2 text-start">{t('Week starting', 'بداية الأسبوع')}</th><th className="text-start">{t('Customers', 'العملاء')}</th>
                    {['1', '2', '4', '8'].map((w) => <th key={w} className="text-start">{t(`Week ${w}`, `الأسبوع ${w}`)}</th>)}
                  </tr></thead>
                  <tbody>
                    {cohorts.data.map((c: any) => (
                      <tr key={c.weekStarting} className="border-b">
                        <td className="py-2">{String(c.weekStarting).slice(0, 10)}</td><td>{num(c.customers)}</td>
                        {[c.week1Pct, c.week2Pct, c.week4Pct, c.week8Pct].map((v: number | null, i: number) => (
                          <td key={i}><span className="rounded px-1.5 py-0.5" style={{ background: v == null ? 'transparent' : `rgba(249,115,22,${Math.min(0.85, 0.08 + v / 60)})` }}>{pct(v)}</span></td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="mt-2 text-xs text-gray-500">{t('Share of each week\'s new customers who ordered again in that week after their first. “—” = that week is not over yet.', 'نسبة العملاء الجدد في كل أسبوع الذين طلبوا مرة أخرى في ذلك الأسبوع بعد أول طلب. «—» = لم ينتهِ ذلك الأسبوع بعد.')}</p>
              </div>
            )}
          </Async>
        </Card>
        <Card title={t('Customer segments', 'شرائح العملاء')}>
          <Async state={segments} rows={4}>
            {segments.data && (
              <div className="space-y-2">
                {segments.data.segments.map((s: any) => {
                  const [en, ar, hen, har] = SEGMENTS[s.key];
                  const share = segments.data.total > 0 ? (s.customers / segments.data.total) * 100 : 0;
                  return (
                    <div key={s.key}>
                      <div className="flex justify-between text-sm"><span className="font-medium">{t(en, ar)} <span className="text-xs font-normal text-gray-500">· {t(hen, har)}</span></span><span>{num(s.customers)}</span></div>
                      <div className="h-2 rounded bg-gray-100"><div className="h-2 rounded bg-hatly-orange" style={{ width: `${share}%` }} /></div>
                    </div>
                  );
                })}
                <p className="text-xs text-gray-500">{t(`${segments.data.total} active customer accounts. Cancelled orders do not count.`, `${segments.data.total} حساب عميل نشط. الطلبات الملغاة لا تُحسب.`)}</p>
              </div>
            )}
          </Async>
        </Card>
      </div>

      <div className="mb-4 grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Card title={t('Neighborhoods and villages', 'الأحياء والقرى')}>
          <Async state={zones} empty={zones.data && zones.data.zones.length === 0} emptyTitle={t('No delivery orders in this range', 'لا طلبات توصيل في هذه الفترة')} rows={5}>
            {zones.data && <Zones rows={zones.data.zones} />}
          </Async>
        </Card>
        <Card title={t('Abandoned carts (left over a day, last 30 days)', 'السلال المتروكة (أكثر من يوم، آخر 30 يومًا)')}>
          <Async state={carts} rows={4}>
            {carts.data && <Abandoned d={carts.data} />}
          </Async>
        </Card>
      </div>
    </div>
  );
}

function Heatmap({ cells }: { cells: any[] }) {
  const { t, num, locale } = useLang();
  const [show, setShow] = useState<'orders' | 'drivers' | 'gap'>('orders');
  const max = Math.max(1, ...cells.map((c) => (show === 'drivers' ? c.driversOnShift : c.orders)));
  // "Orders per driver": many orders with few drivers on shift = likely short of drivers.
  const gap = (c: any) => (c.orders === 0 ? 0 : c.orders / Math.max(0.5, c.driversOnShift));
  const maxGap = Math.max(1, ...cells.map(gap));
  const val = (c: any) => (show === 'orders' ? c.orders : show === 'drivers' ? c.driversOnShift : Math.round(gap(c) * 10) / 10);
  const shade = (c: any) => (show === 'gap' ? gap(c) / maxGap : val(c) / max);
  return (
    <div>
      <div className="mb-3 flex flex-wrap gap-2 text-sm">
        {([['orders', 'Orders', 'الطلبات'], ['drivers', 'Drivers on shift (average)', 'السائقون في الوردية (متوسط)'], ['gap', 'Orders per driver on shift', 'الطلبات لكل سائق في الوردية']] as const).map(([k, en, ar]) => (
          <button key={k} type="button" onClick={() => setShow(k)} className={`rounded-full border px-3 py-1 ${show === k ? 'border-hatly-orange bg-orange-50 font-medium' : 'border-gray-200'}`}>{t(en, ar)}</button>
        ))}
      </div>
      <div className="overflow-x-auto">
        <table className="text-[11px]" dir="ltr">
          <thead><tr><th />{Array.from({ length: 24 }, (_, h) => <th key={h} className="w-7 font-normal text-gray-500">{h}</th>)}</tr></thead>
          <tbody>
            {DAYS.map(([en, ar], i) => (
              <tr key={en}>
                <td className="pe-2 text-end text-gray-600">{locale === 'ar' ? ar : en}</td>
                {cells.filter((c) => c.weekday === i + 1).map((c) => (
                  <td key={c.hour} title={`${locale === 'ar' ? ar : en} ${c.hour}:00 · ${t('orders', 'طلبات')} ${c.orders} · ${t('drivers', 'سائقون')} ${c.driversOnShift}`}
                      className="h-7 w-7 border border-white text-center" style={{ background: `rgba(249,115,22,${shade(c) === 0 ? 0.04 : 0.12 + shade(c) * 0.78})` }}>
                    {val(c) ? num(val(c)) : ''}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-xs text-gray-500">{t('Hours in Cairo time. Dark cells under "Orders per driver on shift" are when customers order but few drivers are on shift.', 'الساعات بتوقيت القاهرة. الخانات الداكنة في «الطلبات لكل سائق» هي أوقات يطلب فيها العملاء والسائقون في الوردية قليلون.')}</p>
    </div>
  );
}

function Zones({ rows }: { rows: any[] }) {
  const { t, num, money, locale } = useLang();
  const max = Math.max(1, ...rows.map((r) => r.orders));
  const showFee = rows.some((r) => r.avgDeliveryFeeMinor != null);
  return (
    <div className="max-h-[420px] overflow-auto">
      <table className="w-full text-sm">
        <thead><tr className="border-b text-xs text-gray-500">
          <th className="py-2 text-start">{t('Neighborhood', 'الحي')}</th><th className="text-start">{t('Orders', 'الطلبات')}</th><th className="text-start">{t('Customers', 'العملاء')}</th>
          <th className="text-start">{t('Cancelled', 'ملغاة')}</th>{showFee && <th className="text-start">{t('Avg. fee (delivered)', 'متوسط الرسوم (المسلّمة)')}</th>}
        </tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.zoneId ?? 'none'} className="border-b">
              <td className="py-1.5">{r.zoneId ? (locale === 'ar' ? r.nameAr ?? r.name : r.name ?? r.nameAr) : t('No neighborhood on the order', 'بدون حي على الطلب')}
                <span className="block text-[11px] text-gray-500">{locale === 'ar' ? r.cityAr ?? r.city ?? '' : r.city ?? r.cityAr ?? ''}</span></td>
              <td><div className="flex items-center gap-2"><div className="h-2 rounded bg-hatly-orange" style={{ width: `${Math.max(4, (r.orders / max) * 56)}px` }} />{num(r.orders)}</div></td>
              <td>{num(r.customers)}</td><td>{r.cancelledPct == null ? '—' : `${r.cancelledPct}%`}</td>
              {showFee && <td className="whitespace-nowrap">{r.avgDeliveryFeeMinor == null ? '—' : money(r.avgDeliveryFeeMinor)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Abandoned({ d }: { d: any }) {
  const { t, num, money, locale } = useLang();
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3 2xl:grid-cols-3">
        <KpiCard label={t('Carts', 'سلال')} value={num(d.carts)} />
        <KpiCard label={t('Customers', 'عملاء')} value={num(d.customers)} />
        {d.valueMinor != null && <KpiCard label={t('Items value (store products)', 'قيمة المنتجات (منتجات المتاجر)')} value={money(d.valueMinor)} />}
      </div>
      {d.stores.length > 0 && (
        <table className="w-full text-sm">
          <thead><tr className="border-b text-xs text-gray-500"><th className="py-2 text-start">{t('Store', 'المتجر')}</th><th className="text-start">{t('Carts left', 'سلال متروكة')}</th>{d.valueMinor != null && <th className="text-start">{t('Value', 'القيمة')}</th>}</tr></thead>
          <tbody>
            {d.stores.map((s: any) => (
              <tr key={s.branchId ?? 'service'} className="border-b">
                <td className="py-1.5">{s.branchId ? (locale === 'ar' ? s.nameAr ?? s.name : s.name ?? s.nameAr) : t('Hatly / Wasaly requests', 'طلبات هاتلي / وصّلي')}</td>
                <td>{num(s.carts)}</td>{d.valueMinor != null && <td className="whitespace-nowrap">{s.valueMinor == null || !s.branchId ? '—' : money(s.valueMinor)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="text-xs text-gray-500">{t('Customers who added items and did not order. A store with many left carts may have a price, menu or delivery-fee problem.', 'عملاء أضافوا منتجات ولم يطلبوا. المتجر بسلال متروكة كثيرة قد تكون لديه مشكلة في السعر أو القائمة أو رسوم التوصيل.')}</p>
    </div>
  );
}
