'use client';

import { Badge, ErrorState } from '../../components/ui';
import { useApi } from '../../lib/ui/api';
import { useLang } from '../../lib/ui/lang';

interface BoardRow {
  id: string; name: string; nameAr: string | null; kind: 'CODE' | 'AUTOMATIC' | 'VOUCHER'; target: 'ITEMS' | 'DELIVERY_FEE'; isActive: boolean;
  startsAt: string; endsAt: string; autoIssue: string | null; benefit?: 'DISCOUNT' | 'CREDIT'; usesCount: number; totalUsesLimit: number | null; discountGivenMinor: number;
  budgetCapMinor: number | null; ordersKept: number; ordersCancelled: number; ordersDelivered: number; customers: number; avgOrderMinor: number | null;
  itemsSalesMinor: number; codesTotal: number; codesGiven: number; codesUsed: number;
}

/** A bar for "used so far out of the limit" (amber from 80%, red when full). */
function Meter({ value, max }: { value: number; max: number | null }) {
  if (max == null || max <= 0) return null;
  const pct = Math.min(100, Math.round((value / max) * 100));
  return (
    <div className="mt-1 h-1.5 w-full rounded bg-gray-100" aria-hidden>
      <div className={`h-1.5 rounded ${pct >= 100 ? 'bg-red-500' : pct >= 80 ? 'bg-amber-500' : 'bg-emerald-500'}`} style={{ width: `${pct}%` }} />
    </div>
  );
}

/**
 * Campaign board (owner decisions 2026-12-04, PD-020): for every promotion, what it cost (discount given vs budget), what it brought
 * (orders kept, delivered, customers, items sales, average order) and what went wrong (orders cancelled after using it); for voucher
 * promotions, the codes made, given to customers and used.
 */
export function CampaignBoard() {
  const { t, locale, money, date } = useLang();
  const board = useApi<BoardRow[]>('/admin/promotions/board', undefined, { refreshInterval: 120_000 });

  return (
    <div className="max-w-6xl space-y-4" data-testid="campaign-board">
      <div>
        <h2 className="text-lg font-semibold text-gray-900">{t('Results by code, deal and voucher', 'النتائج لكل كود وخصم وقسيمة')}</h2>
        <p className="text-sm text-gray-600">{t('What each promotion cost and what it brought. Figures count orders that were not cancelled; cancelled orders give their discount back.', 'تكلفة كل عرض وما حققه. الأرقام تحسب الطلبات غير الملغاة؛ خصم الطلبات الملغاة لا يُحسب.')}</p>
      </div>
      {board.error && <ErrorState message={board.error} status={board.status} onRetry={board.reload} />}
      {board.data && board.data.length === 0 && <p className="rounded-xl bg-gray-50 px-4 py-8 text-center text-sm text-gray-500">{t('No promotions yet.', 'لا توجد عروض بعد.')}</p>}
      <div className="grid gap-3 md:grid-cols-2">
        {(board.data ?? []).map((r) => (
          <section key={r.id} data-testid={`board-${r.id}`} className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-semibold text-gray-900"><bdi>{locale === 'ar' && r.nameAr ? r.nameAr : r.name}</bdi></h2>
              <Badge tone={r.isActive && new Date(r.endsAt) > new Date() ? 'green' : 'gray'}>{r.isActive && new Date(r.endsAt) > new Date() ? t('Running', 'يعمل') : t('Stopped', 'متوقف')}</Badge>
              {r.benefit === 'CREDIT' && <Badge tone="blue">{t('Hatly credit', 'رصيد هاتلي')}</Badge>}
              {r.autoIssue && <Badge tone="blue">{t('Welcome voucher', 'قسيمة ترحيب')}</Badge>}
              <span className="text-xs text-gray-500">{date(r.startsAt)} – {date(r.endsAt)}</span>
            </div>
            <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-3">
              <div>
                <dt className="text-xs text-gray-500">{r.benefit === 'CREDIT' ? t('Credit spent', 'الرصيد المصروف') : t('Discount given', 'الخصم المُقدَّم')}</dt>
                <dd className="font-semibold">{money(r.discountGivenMinor)}{r.budgetCapMinor != null && <span className="font-normal text-gray-500"> / {money(r.budgetCapMinor)}</span>}</dd>
                <Meter value={r.discountGivenMinor} max={r.budgetCapMinor} />
              </div>
              <div>
                <dt className="text-xs text-gray-500">{t('Uses', 'الاستخدامات')}</dt>
                <dd className="font-semibold">{r.usesCount}{r.totalUsesLimit != null && <span className="font-normal text-gray-500"> / {r.totalUsesLimit}</span>}</dd>
                <Meter value={r.usesCount} max={r.totalUsesLimit} />
              </div>
              <div>
                <dt className="text-xs text-gray-500">{t('Customers', 'العملاء')}</dt>
                <dd className="font-semibold">{r.customers}</dd>
              </div>
              <div>
                <dt className="text-xs text-gray-500">{t('Orders not cancelled / delivered', 'طلبات غير ملغاة / مُسلَّمة')}</dt>
                <dd className="font-semibold">{r.ordersKept} / {r.ordersDelivered}</dd>
              </div>
              <div>
                <dt className="text-xs text-gray-500">{t('Orders cancelled after using it', 'طلبات أُلغيت بعد استخدامه')}</dt>
                <dd className={`font-semibold ${r.ordersCancelled > 0 && r.ordersCancelled >= r.ordersKept ? 'text-red-600' : ''}`}>{r.ordersCancelled}</dd>
              </div>
              <div>
                <dt className="text-xs text-gray-500">{t('Average order', 'متوسط الطلب')}</dt>
                <dd className="font-semibold">{r.avgOrderMinor == null ? '—' : money(r.avgOrderMinor)}</dd>
              </div>
              <div>
                <dt className="text-xs text-gray-500">{t('Items sales on these orders', 'مبيعات المنتجات في هذه الطلبات')}</dt>
                <dd className="font-semibold">{money(r.itemsSalesMinor)}</dd>
              </div>
              {r.kind === 'VOUCHER' && (
                <div className="col-span-2">
                  <dt className="text-xs text-gray-500">{t('Codes: made · given · used', 'الأكواد: أُنشئت · مُنحت · استُخدمت')}</dt>
                  <dd className="font-semibold">{r.codesTotal} · {r.codesGiven} · {r.codesUsed}</dd>
                  <Meter value={r.codesGiven} max={r.codesTotal} />
                </div>
              )}
            </dl>
          </section>
        ))}
      </div>
    </div>
  );
}
