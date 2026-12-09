'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Badge, Button, Card, DateRange, ErrorState, PageHeader, cairoDate, inputCls } from '../ui';
import { useApi } from '../../lib/ui/api';
import { useLang } from '../../lib/ui/lang';

/**
 * PD-028 B, C, D (owner decisions 2026-12-09) — Team performance. Who is online and on shift now; each person's hours on the panel
 * against their shift schedule, response to alerts and actions; drivers' response and delivery times; who did what, when and on which
 * order. Targets (green / amber limits) are suggestions the owner edits. The server decides who may be seen: yourself with "My
 * performance", plus lower levels and drivers with "Team performance".
 */

type Rating = 'GREEN' | 'AMBER' | 'RED' | null;
const LEVEL: Record<string, [string, string]> = {
  SUPER_ADMIN: ['Super admin', 'مدير عام'], ADMIN: ['Admin', 'مدير'], OPS_SUPERVISOR: ['Ops supervisor', 'مشرف تشغيل'], OPS_TEAM: ['Ops team', 'فريق التشغيل'],
};

function RatingBadge({ rating, children }: { rating: Rating; children: React.ReactNode }) {
  const { t } = useLang();
  if (rating === null) return <span className="text-gray-400">{children}</span>;
  const tone = rating === 'GREEN' ? 'green' : rating === 'AMBER' ? 'amber' : 'red';
  const word = rating === 'GREEN' ? t('on target', 'ضمن الهدف') : rating === 'AMBER' ? t('watch', 'انتبه') : t('below target', 'أقل من الهدف');
  return <Badge tone={tone} title={word}>{children}</Badge>;
}

function hm(min: number | null | undefined, t: (en: string, ar: string) => string): string {
  if (min === null || min === undefined) return '—';
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h ? t(`${h}h ${m}m`, `${h} س ${m} د`) : t(`${m}m`, `${m} د`);
}

function time(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleTimeString('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit' });
}

export type TeamView = 'now' | 'staff' | 'drivers' | 'activity';

const SUBTITLE: Record<TeamView, [string, string]> = {
  now: ['Who is online and who is on shift right now.', 'من متصل ومن في ورديته الآن.'],
  staff: ['Hours on the panel against the schedule, punctuality, response to alerts and actions.', 'الساعات على اللوحة مقارنة بالجدول، والالتزام بالمواعيد، والاستجابة للتنبيهات، والإجراءات.'],
  drivers: ['Drivers\' response, time to accept and delivery times.', 'استجابة السائقين ووقت القبول وأوقات التوصيل.'],
  activity: ['Who did what, when and on which order.', 'من فعل ماذا ومتى وعلى أي طلب.'],
};
const TITLE: Record<TeamView, [string, string]> = {
  now: ['Team now', 'الفريق الآن'], staff: ['Staff performance', 'أداء الموظفين'], drivers: ['Driver performance', 'أداء السائقين'], activity: ['Who did what', 'من فعل ماذا'],
};

/** PD-028 D — the stand-alone "Team performance" module: one page per view, reached from its own sidebar group. */
export function TeamPerformance({ view }: { view: TeamView }) {
  const { t } = useLang();
  const router = useRouter();
  const params = useSearchParams();
  const [from, setFrom] = useState(cairoDate(-6));
  const [to, setTo] = useState(cairoDate());
  const [person, setPerson] = useState<string | null>(params?.get('person') ?? null);
  const now = useApi<any>('/admin/team/now', undefined, { refreshInterval: 60_000 });
  const team = !!now.data?.team;
  const openPerson = (id: string) => router.push(`/team-performance/activity?person=${encodeURIComponent(id)}`);

  if (now.status === 403) return <ErrorState message={now.error ?? ''} status={403} />;
  const showRange = view !== 'now';
  return (
    <div className="max-w-7xl space-y-4" data-testid="team-page">
      <PageHeader title={t(...TITLE[view])}
        subtitle={`${t(...SUBTITLE[view])} ${team
          ? t('You see yourself, the staff below your level and drivers.', 'ترى نفسك والموظفين الأقل منك مستوى والسائقين.')
          : t('You see only yourself.', 'ترى نفسك فقط.')}`} />
      {showRange && (
        <div className="flex flex-wrap items-end gap-3">
          <DateRange from={from} to={to} onChange={(f, tt) => { setFrom(f); setTo(tt); }} />
          <p className="pb-2 text-xs text-gray-500">{t('Up to 31 days.', 'حتى ٣١ يومًا.')}</p>
        </div>
      )}
      {view === 'now' && <NowTab state={now} onPerson={openPerson} />}
      {view === 'staff' && <StaffTab from={from} to={to} onPerson={openPerson} />}
      {view === 'drivers' && (team ? <DriversTab from={from} to={to} onPerson={openPerson} /> : now.data ? <ErrorState message={t('Driver performance needs the "Team performance" permission.', 'أداء السائقين يتطلب صلاحية "أداء الفريق".')} status={403} /> : null)}
      {view === 'activity' && <ActivityTab from={from} to={to} person={person} setPerson={setPerson} staff={now.data?.staff ?? []} drivers={now.data?.drivers ?? []} />}
    </div>
  );
}

// ------------------------------------------------------------------ now

function NowTab({ state, onPerson }: { state: ReturnType<typeof useApi<any>>; onPerson: (id: string) => void }) {
  const { t } = useLang();
  if (state.error) return <ErrorState message={state.error} status={state.status} onRetry={state.reload} />;
  if (!state.data) return <p className="py-10 text-center text-sm text-gray-500">{t('Loading…', 'جارٍ التحميل…')}</p>;
  const STATUS: Record<string, { tone: any; en: string; ar: string }> = {
    ON_SHIFT: { tone: 'green', en: 'Online · on shift', ar: 'متصل · في الوردية' },
    ONLINE_OFF_SHIFT: { tone: 'blue', en: 'Online · off shift', ar: 'متصل · خارج الوردية' },
    ABSENT_ON_SHIFT: { tone: 'red', en: 'On shift · not online', ar: 'في الوردية · غير متصل' },
    OFF: { tone: 'gray', en: 'Off', ar: 'غير متصل' },
  };
  const drivers: any[] = state.data.drivers ?? [];
  return (
    <div className="space-y-4">
      <Card title={t('Staff', 'الموظفون')} pad={false} testId="team-now-staff">
        <ul className="divide-y divide-gray-100">
          {state.data.staff.map((s: any) => {
            const st = STATUS[s.status];
            return (
              <li key={s.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
                <button type="button" onClick={() => onPerson(s.id)} className="min-w-[10rem] flex-1 text-start font-medium text-gray-900 hover:underline">{s.name}</button>
                <span className="text-xs text-gray-500">{t(...(LEVEL[s.level] ?? [s.level, s.level]))}</span>
                <Badge tone={st.tone}>{t(st.en, st.ar)}</Badge>
                <span className="text-xs text-gray-600">{t('First sign-in today', 'أول دخول اليوم')}: <b className="tabular-nums">{time(s.firstSignInToday)}</b></span>
                <span className="text-xs text-gray-600">{t('Online since', 'متصل منذ')}: <b className="tabular-nums">{time(s.onlineSince)}</b></span>
                <span className="text-xs text-gray-600">{t('Shift', 'الوردية')}: <b className="tabular-nums">{s.scheduledNow ? `${time(s.scheduledNow.start)}–${time(s.scheduledNow.end)}` : '—'}</b></span>
              </li>
            );
          })}
        </ul>
      </Card>
      <p className="text-xs text-gray-500">{t(`"Online" means the person used the admin panel in the last ${state.data.idleMinutes} minutes. An open tab nobody touches does not count.`, `"متصل" يعني أن الشخص استخدم لوحة الإدارة خلال آخر ${state.data.idleMinutes} دقائق. التبويب المفتوح بدون استخدام لا يُحسب.`)}</p>
      {state.data.team && (
        <Card title={t('Drivers', 'السائقون')} pad={false} testId="team-now-drivers">
          {drivers.length === 0 ? <p className="px-4 py-6 text-sm text-gray-500">{t('No approved drivers.', 'لا يوجد سائقون معتمدون.')}</p> : (
            <ul className="divide-y divide-gray-100">
              {drivers.map((d: any) => (
                <li key={d.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
                  <button type="button" onClick={() => onPerson(d.id)} className="min-w-[10rem] flex-1 text-start font-medium text-gray-900 hover:underline">{d.name}</button>
                  <Badge tone={d.shiftStartedAt ? 'green' : 'gray'}>{d.shiftStartedAt ? t('On shift', 'في الوردية') : t('No shift', 'بدون وردية')}</Badge>
                  <Badge tone={d.online ? 'blue' : 'gray'}>{d.online ? t('Online', 'متصل') : t('Offline', 'غير متصل')}</Badge>
                  {d.online && !d.acceptingOrders && <Badge tone="amber">{t('Not taking new orders', 'لا يستقبل طلبات جديدة')}</Badge>}
                  <span className="text-xs text-gray-600">{t('Shift started', 'بداية الوردية')}: <b className="tabular-nums">{time(d.shiftStartedAt)}</b></span>
                  <span className="text-xs text-gray-600">{t('App last seen', 'آخر ظهور للتطبيق')}: <b className="tabular-nums">{time(d.lastSeenAt)}</b></span>
                  <span className="text-xs text-gray-600">{t('Active deliveries', 'توصيلات جارية')}: <b className="tabular-nums">{d.activeDeliveries}</b></span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ staff KPIs

function StaffTab({ from, to, onPerson }: { from: string; to: string; onPerson: (id: string) => void }) {
  const { t } = useLang();
  const k = useApi<any>('/admin/team/staff-kpis', { from, to });
  if (k.error) return <ErrorState message={k.error} status={k.status} onRetry={k.reload} />;
  if (!k.data) return <p className="py-10 text-center text-sm text-gray-500">{t('Loading…', 'جارٍ التحميل…')}</p>;
  const ta = k.data.teamAlerts;
  const tg = k.data.targets;
  return (
    <div className="space-y-4">
      {ta && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4" data-testid="team-alerts">
          <Stat label={t('Alerts opened', 'تنبيهات فُتحت')} value={ta.opened} />
          <Stat label={t(`Answered within ${tg.alertOnTimeMinutes} min`, `رُد عليها خلال ${tg.alertOnTimeMinutes} د`)} value={<RatingBadge rating={ta.onTimeRating}>{ta.onTimePct ?? '—'}%</RatingBadge>} />
          <Stat label={t('Typical time to answer', 'الوقت المعتاد للرد')} value={<RatingBadge rating={ta.ackRating}>{ta.ackMedianMinutes ?? '—'} {t('min', 'د')}</RatingBadge>} />
          <Stat label={t('Still waiting', 'ما زالت تنتظر')} value={ta.waiting} />
        </div>
      )}
      <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white">
        <table className="min-w-full text-sm" data-testid="team-staff-kpis">
          <thead className="bg-gray-50 text-xs text-gray-600">
            <tr>
              {[t('Person', 'الشخص'), t('Active on panel', 'نشط على اللوحة'), t('Scheduled', 'المجدول'), t('Attendance', 'الالتزام'), t('Late / missed shifts', 'ورديات متأخرة / فائتة'), t('Alerts answered', 'تنبيهات رُد عليها'), t('Typical answer time', 'وقت الرد المعتاد'), t('Answered on time', 'رُد عليها في الوقت'), t('Actions', 'إجراءات'), t('Orders handled', 'طلبات تم التعامل معها')].map((h) => <th key={h} className="px-3 py-2 text-start font-medium">{h}</th>)}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {k.data.staff.map((s: any) => (
              <tr key={s.id}>
                <td className="px-3 py-2"><button type="button" onClick={() => onPerson(s.id)} className="font-medium text-gray-900 hover:underline">{s.name}</button><div className="text-xs text-gray-500">{t(...(LEVEL[s.level] ?? [s.level, s.level]))}</div></td>
                <td className="whitespace-nowrap px-3 py-2 tabular-nums">{hm(s.activeMinutes, t)}</td>
                <td className="whitespace-nowrap px-3 py-2 tabular-nums">{s.scheduledMinutes ? hm(s.scheduledMinutes, t) : <span className="text-gray-400">{t('No schedule', 'بدون جدول')}</span>}</td>
                <td className="px-3 py-2"><RatingBadge rating={s.attendanceRating}>{s.attendancePct ?? '—'}%</RatingBadge></td>
                <td className="px-3 py-2"><RatingBadge rating={s.lateRating}>{s.lateShifts} / {s.missedShifts} {t(`of ${s.shifts}`, `من ${s.shifts}`)}</RatingBadge></td>
                <td className="px-3 py-2 tabular-nums">{s.alertsAcknowledged}</td>
                <td className="px-3 py-2"><RatingBadge rating={s.alertAckRating}>{s.alertAckMedianMinutes ?? '—'} {t('min', 'د')}</RatingBadge></td>
                <td className="px-3 py-2"><RatingBadge rating={s.alertsOnTimeRating}>{s.alertsOnTimePct ?? '—'}%</RatingBadge></td>
                <td className="px-3 py-2 tabular-nums">{s.actions}</td>
                <td className="px-3 py-2 tabular-nums">{s.ordersHandled}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-gray-500">{t('Attendance = minutes active on the panel during scheduled shifts ÷ scheduled minutes. A shift is late when the first activity comes after the grace time, and missed when there was no activity during it.', 'الالتزام = دقائق النشاط على اللوحة أثناء الورديات المجدولة ÷ الدقائق المجدولة. الوردية متأخرة إذا جاء أول نشاط بعد وقت السماح، وفائتة إذا لم يكن هناك أي نشاط خلالها.')}</p>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: React.ReactNode }) {
  return <div className="rounded-xl border border-gray-200 bg-white p-3"><p className="text-xs text-gray-600">{label}</p><div className="mt-1 text-lg font-bold tabular-nums text-gray-900">{value}</div></div>;
}

// ------------------------------------------------------------------ driver KPIs

function DriversTab({ from, to, onPerson }: { from: string; to: string; onPerson: (id: string) => void }) {
  const { t } = useLang();
  const k = useApi<any>('/admin/team/driver-kpis', { from, to });
  if (k.error) return <ErrorState message={k.error} status={k.status} onRetry={k.reload} />;
  if (!k.data) return <p className="py-10 text-center text-sm text-gray-500">{t('Loading…', 'جارٍ التحميل…')}</p>;
  return (
    <div className="space-y-2">
      <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white">
        <table className="min-w-full text-sm" data-testid="team-driver-kpis">
          <thead className="bg-gray-50 text-xs text-gray-600">
            <tr>
              {[t('Driver', 'السائق'), t('On shift', 'في الوردية'), t('Orders offered', 'طلبات عُرضت'), t('Accepted', 'قبلها'), t('Not answered', 'لم يرد'), t('Response rate', 'نسبة الاستجابة'), t('Typical time to accept', 'وقت القبول المعتاد'), t('Handed back', 'أعادها'), t('Delivered', 'سلّمها'), t('Pick-up to door', 'من الاستلام للتسليم')].map((h) => <th key={h} className="px-3 py-2 text-start font-medium">{h}</th>)}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {k.data.drivers.map((d: any) => (
              <tr key={d.id}>
                <td className="px-3 py-2"><button type="button" onClick={() => onPerson(d.id)} className="font-medium text-gray-900 hover:underline">{d.name}</button></td>
                <td className="whitespace-nowrap px-3 py-2 tabular-nums">{hm(d.shiftMinutes, t)}</td>
                <td className="px-3 py-2 tabular-nums">{d.offers}</td>
                <td className="px-3 py-2 tabular-nums">{d.answered}</td>
                <td className="px-3 py-2 tabular-nums">{d.missed}</td>
                <td className="px-3 py-2"><RatingBadge rating={d.responseRating}>{d.responseRatePct ?? '—'}%</RatingBadge></td>
                <td className="px-3 py-2"><RatingBadge rating={d.ackRating}>{d.ackMedianSeconds ?? '—'} {t('s', 'ث')}</RatingBadge></td>
                <td className="px-3 py-2 tabular-nums">{d.released}</td>
                <td className="px-3 py-2 tabular-nums">{d.delivered}</td>
                <td className="px-3 py-2"><RatingBadge rating={d.deliveryRating}>{d.deliveryMinutes ?? '—'} {t('min', 'د')}</RatingBadge></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-gray-500">{t('Response rate = orders the driver accepted ÷ orders offered to them (accepted + left without an answer).', 'نسبة الاستجابة = الطلبات التي قبلها السائق ÷ الطلبات المعروضة عليه (المقبولة + التي تُركت بدون رد).')}</p>
    </div>
  );
}

// ------------------------------------------------------------------ activity

const STATUS_WORD: Record<string, [string, string]> = {
  CONFIRMED: ['Confirmed', 'تم التأكيد'], PREPARING: ['Preparing', 'قيد التحضير'], READY_FOR_PICKUP: ['Ready for pick-up', 'جاهز للاستلام'],
  ASSIGNED_TO_DRIVER: ['Assigned to driver', 'أُسند لسائق'], PICKED_UP: ['Picked up', 'تم الاستلام'], ON_THE_WAY: ['On the way', 'في الطريق'],
  DELIVERED: ['Delivered', 'تم التسليم'], CANCELLED: ['Cancelled', 'أُلغي'], FAILED_DELIVERY: ['Delivery failed', 'فشل التوصيل'], COLLECTED: ['Collected', 'تم الاستلام من المتجر'],
};

/** "PATCH /admin/vendors/:id/branches/:branchId" → "Changed: vendors › branches" — the audit log keeps the exact route. */
function plainAction(action: string, t: (en: string, ar: string) => string): string {
  const m = /^(POST|PUT|PATCH|DELETE) (\S+)$/.exec(action ?? '');
  if (!m) return action;
  const verb = { POST: t('Did', 'نفّذ'), PUT: t('Changed', 'عدّل'), PATCH: t('Changed', 'عدّل'), DELETE: t('Deleted', 'حذف') }[m[1] as 'POST'];
  const words = m[2].split('/').filter((x) => x && x !== 'admin' && x !== 'api' && x !== 'v1' && !x.startsWith(':')).map((x) => x.replace(/-/g, ' '));
  return `${verb}: ${words.join(' › ')}`;
}

function ActivityTab({ from, to, person, setPerson, staff, drivers }: { from: string; to: string; person: string | null; setPerson: (id: string | null) => void; staff: any[]; drivers: any[] }) {
  const { t, dateTime } = useLang();
  const [orderId, setOrderId] = useState('');
  const [pages, setPages] = useState<any[]>([]);
  const [before, setBefore] = useState<string | null>(null);
  const validOrder = orderId.trim().length >= 4 ? orderId.trim() : undefined;
  const a = useApi<any>('/admin/team/activity', { userId: person ?? undefined, orderNumber: validOrder, from, to, before: before ?? undefined });
  useEffect(() => { setPages([]); setBefore(null); }, [person, validOrder, from, to]);
  useEffect(() => {
    if (!a.data) return;
    setPages((p) => (before ? [...p.filter((x) => x.before !== before), { before, items: a.data.items }] : [{ before: null, items: a.data.items }]));
  }, [a.data, before]);
  const items = useMemo(() => pages.flatMap((p) => p.items), [pages]);
  const people = [...staff, ...drivers];
  const describe = (i: any) => {
    if (i.kind === 'ORDER_STATUS') return t(`Order → ${(STATUS_WORD[i.action] ?? [i.action])[0]}`, `الطلب ← ${(STATUS_WORD[i.action] ?? [i.action, i.action])[1]}`);
    if (i.kind === 'ALERT_ACKNOWLEDGED') return t(`Answered alert (${i.action}) after ${Math.round(Number(i.detail) / 60)} min`, `ردّ على تنبيه (${i.action}) بعد ${Math.round(Number(i.detail) / 60)} د`);
    return `${plainAction(i.action, t)}${i.detail === 'FAILURE' ? t(' — refused', ' — مرفوض') : ''}`;
  };
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-sm">
          <span className="mb-1 block text-xs text-gray-600">{t('Person', 'الشخص')}</span>
          <select className={inputCls} value={person ?? ''} onChange={(e) => setPerson(e.target.value || null)} data-testid="activity-person">
            <option value="">{t('Everyone I can see', 'كل من يمكنني رؤيتهم')}</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <label className="text-sm">
          <span className="mb-1 block text-xs text-gray-600">{t('Order number (optional)', 'رقم الطلب (اختياري)')}</span>
          <input className={inputCls} value={orderId} onChange={(e) => setOrderId(e.target.value)} placeholder="HT-100234" dir="ltr" />
        </label>
      </div>
      {a.error && <ErrorState message={a.error} status={a.status} onRetry={a.reload} />}
      <ul className="divide-y divide-gray-100 rounded-xl border border-gray-200 bg-white" data-testid="activity-list">
        {items.length === 0 && !a.loading && <li className="px-4 py-6 text-center text-sm text-gray-500">{t('Nothing in this period.', 'لا يوجد شيء في هذه الفترة.')}</li>}
        {items.map((i, n) => (
          <li key={`${i.at}-${n}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2 text-sm">
            <span className="w-40 shrink-0 tabular-nums text-xs text-gray-500">{dateTime(i.at)}</span>
            <span className="min-w-[8rem] font-medium text-gray-900">{i.actorName ?? '—'}</span>
            <span className="flex-1 text-gray-700" dir="auto">{describe(i)}</span>
            {i.orderId && <Link href={`/order-management?order=${i.orderId}`} className="text-xs font-medium text-hatly-orangeDark hover:underline">{i.orderNumber ?? t('Order', 'طلب')}</Link>}
          </li>
        ))}
      </ul>
      {a.data?.nextBefore && <Button variant="secondary" onClick={() => setBefore(a.data.nextBefore)}>{t('Show older', 'عرض الأقدم')}</Button>}
    </div>
  );
}
