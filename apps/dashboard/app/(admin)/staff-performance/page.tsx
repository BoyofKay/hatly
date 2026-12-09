'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Badge, Button, Card, DateRange, ErrorState, PageHeader, Tabs, cairoDate, inputCls, useToast } from '../../../components/ui';
import { send, useApi } from '../../../lib/ui/api';
import { apiErrorMessage } from '../../../lib/api/errors';
import { useLang } from '../../../lib/ui/lang';
import { usePermissions } from '../../../lib/ui/permissions';
import { getCurrentUser } from '../../../lib/auth/session';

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
const DAYS: Array<[string, string]> = [['Sunday', 'الأحد'], ['Monday', 'الاثنين'], ['Tuesday', 'الثلاثاء'], ['Wednesday', 'الأربعاء'], ['Thursday', 'الخميس'], ['Friday', 'الجمعة'], ['Saturday', 'السبت']];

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

export default function TeamPage() {
  const { t } = useLang();
  const { can } = usePermissions();
  const [tab, setTab] = useState('now');
  const [from, setFrom] = useState(cairoDate(-6));
  const [to, setTo] = useState(cairoDate());
  const [person, setPerson] = useState<string | null>(null);
  const now = useApi<any>('/admin/team/now', undefined, { refreshInterval: 60_000 });
  const team = !!now.data?.team;
  const tabs = [
    { id: 'now', label: t('Now', 'الآن') },
    { id: 'staff', label: t('Staff', 'الموظفون') },
    ...(team ? [{ id: 'drivers', label: t('Drivers', 'السائقون') }] : []),
    { id: 'activity', label: t('Who did what', 'من فعل ماذا') },
    ...(can('MANAGE_STAFF_SCHEDULES') ? [{ id: 'schedules', label: t('Schedules', 'الورديات') }] : []),
    { id: 'targets', label: t('Targets', 'الأهداف') },
  ];

  if (now.status === 403) return <ErrorState message={now.error ?? ''} status={403} />;
  const showRange = tab === 'staff' || tab === 'drivers' || tab === 'activity';
  return (
    <div className="max-w-7xl space-y-4" data-testid="team-page">
      <PageHeader title={t('Team performance', 'أداء الفريق')}
        subtitle={team
          ? t('Who is online and on shift, hours against the schedule, response and actions — for you and the staff below your level, and drivers.', 'من متصل ومن في ورديته، والساعات مقارنة بالجدول، والاستجابة والإجراءات — لك وللموظفين الأقل منك مستوى، وللسائقين.')
          : t('Your hours against your schedule, your response to alerts and your actions.', 'ساعاتك مقارنة بجدولك، واستجابتك للتنبيهات، وإجراءاتك.')} />
      <Tabs tabs={tabs} value={tab} onChange={setTab} />
      {showRange && (
        <div className="flex flex-wrap items-end gap-3">
          <DateRange from={from} to={to} onChange={(f, tt) => { setFrom(f); setTo(tt); }} />
          <p className="pb-2 text-xs text-gray-500">{t('Up to 31 days.', 'حتى ٣١ يومًا.')}</p>
        </div>
      )}
      {tab === 'now' && <NowTab state={now} onPerson={(id) => { setPerson(id); setTab('activity'); }} />}
      {tab === 'staff' && <StaffTab from={from} to={to} onPerson={(id) => { setPerson(id); setTab('activity'); }} />}
      {tab === 'drivers' && <DriversTab from={from} to={to} onPerson={(id) => { setPerson(id); setTab('activity'); }} />}
      {tab === 'activity' && <ActivityTab from={from} to={to} person={person} setPerson={setPerson} staff={now.data?.staff ?? []} drivers={now.data?.drivers ?? []} />}
      {tab === 'schedules' && <SchedulesTab staff={(now.data?.staff ?? []).filter((s: any) => s.id !== getCurrentUser()?.sub || getCurrentUser()?.role === 'SUPER_ADMIN')} />}
      {tab === 'targets' && <TargetsTab editable={can('MANAGE_STAFF_SCHEDULES')} />}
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

// ------------------------------------------------------------------ schedules

function SchedulesTab({ staff }: { staff: any[] }) {
  const { t } = useLang();
  const toast = useToast();
  const [userId, setUserId] = useState<string>((staff.find((x) => x.id !== getCurrentUser()?.sub) ?? staff[0])?.id ?? '');
  const s = useApi<Array<{ weekday: number; start: string; end: string }>>(userId ? `/admin/team/schedules/${userId}` : null);
  const [slots, setSlots] = useState<Array<{ weekday: number; start: string; end: string }>>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (s.data) setSlots(s.data); }, [s.data]);
  if (staff.length === 0) return <p className="py-6 text-sm text-gray-500">{t('There is nobody below your level to schedule.', 'لا يوجد موظفون أقل منك مستوى لجدولتهم.')}</p>;
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await send('put', `/admin/team/schedules/${userId}`, { slots });
      toast.push('success', t('Schedule saved.', 'تم حفظ الجدول.'));
      s.reload();
    } catch (e) {
      setError(apiErrorMessage(e, t('Could not save.', 'تعذّر الحفظ.')));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title={t('Weekly shift schedule (Cairo time)', 'جدول الورديات الأسبوعي (بتوقيت القاهرة)')} testId="team-schedules">
      <div className="space-y-3">
        <select className={inputCls} value={userId} onChange={(e) => setUserId(e.target.value)} data-testid="schedule-person">
          {staff.map((p) => <option key={p.id} value={p.id}>{p.name} — {t(...(LEVEL[p.level] ?? [p.level, p.level]))}</option>)}
        </select>
        <ul className="space-y-2">
          {slots.map((x, i) => (
            <li key={i} className="flex flex-wrap items-center gap-2">
              <select className={inputCls + ' w-36'} value={x.weekday} onChange={(e) => setSlots(slots.map((y, j) => (j === i ? { ...y, weekday: Number(e.target.value) } : y)))} aria-label={t('Day', 'اليوم')}>
                {DAYS.map((d, n) => <option key={n} value={n}>{t(d[0], d[1])}</option>)}
              </select>
              <input type="time" className={inputCls + ' w-32'} value={x.start} onChange={(e) => setSlots(slots.map((y, j) => (j === i ? { ...y, start: e.target.value } : y)))} aria-label={t('Start', 'البداية')} />
              <span className="text-gray-500">→</span>
              <input type="time" className={inputCls + ' w-32'} value={x.end} onChange={(e) => setSlots(slots.map((y, j) => (j === i ? { ...y, end: e.target.value } : y)))} aria-label={t('End', 'النهاية')} />
              {x.end && x.start && x.end <= x.start && <span className="text-xs text-gray-500">{t('ends the next day', 'تنتهي في اليوم التالي')}</span>}
              <Button variant="secondary" onClick={() => setSlots(slots.filter((_, j) => j !== i))}>{t('Remove', 'إزالة')}</Button>
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => setSlots([...slots, { weekday: 0, start: '09:00', end: '17:00' }])} disabled={slots.length >= 28}>{t('Add shift', 'إضافة وردية')}</Button>
          <Button variant="secondary" onClick={() => { const f = slots[0]; if (f) setSlots(DAYS.map((_, n) => ({ ...f, weekday: n }))); }} disabled={!slots.length}>{t('Copy first shift to every day', 'نسخ أول وردية لكل الأيام')}</Button>
          <Button variant="primary" onClick={save} disabled={busy} data-testid="schedule-save">{busy ? t('Saving…', 'جارٍ الحفظ…') : t('Save schedule', 'حفظ الجدول')}</Button>
        </div>
        {error && <p className="text-sm text-red-700">{error}</p>}
      </div>
    </Card>
  );
}

// ------------------------------------------------------------------ targets

const TARGETS: Array<{ key: string; en: string; ar: string; unit: [string, string]; higher: boolean }> = [
  { key: 'staffAttendancePct', en: 'Staff attendance', ar: 'التزام الموظفين', unit: ['%', '%'], higher: true },
  { key: 'staffLateShifts', en: 'Late or missed shifts in the period', ar: 'ورديات متأخرة أو فائتة في الفترة', unit: ['shifts', 'ورديات'], higher: false },
  { key: 'staffAlertAckMinutes', en: 'Typical time to answer an alert', ar: 'الوقت المعتاد للرد على تنبيه', unit: ['min', 'د'], higher: false },
  { key: 'staffAlertsOnTimePct', en: 'Alerts answered on time', ar: 'تنبيهات رُد عليها في الوقت', unit: ['%', '%'], higher: true },
  { key: 'driverResponseRatePct', en: 'Driver response rate', ar: 'نسبة استجابة السائق', unit: ['%', '%'], higher: true },
  { key: 'driverAckSeconds', en: 'Driver typical time to accept', ar: 'وقت قبول السائق المعتاد', unit: ['s', 'ث'], higher: false },
  { key: 'driverDeliveryMinutes', en: 'Pick-up to door', ar: 'من الاستلام للتسليم', unit: ['min', 'د'], higher: false },
];

function TargetsTab({ editable }: { editable: boolean }) {
  const { t } = useLang();
  const toast = useToast();
  const g = useApi<any>('/admin/team/targets');
  const [v, setV] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (g.data) setV(g.data); }, [g.data]);
  if (g.error) return <ErrorState message={g.error} status={g.status} onRetry={g.reload} />;
  if (!v) return <p className="py-10 text-center text-sm text-gray-500">{t('Loading…', 'جارٍ التحميل…')}</p>;
  const num = (s: string) => (s === '' ? NaN : Number(s));
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await send('put', '/admin/team/targets', v);
      toast.push('success', t('Targets saved.', 'تم حفظ الأهداف.'));
      g.reload();
    } catch (e) {
      setError(apiErrorMessage(e, t('Could not save.', 'تعذّر الحفظ.')));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title={t('Targets', 'الأهداف')} testId="team-targets">
      <p className="mb-3 text-sm text-gray-600">{t('Suggested starting values — there is no history yet. Green = on target, amber = watch, beyond amber = below target.', 'قيم مقترحة للبداية — لا يوجد تاريخ بعد. الأخضر = ضمن الهدف، الأصفر = انتبه، بعد الأصفر = أقل من الهدف.')}</p>
      <table className="min-w-full text-sm">
        <thead className="text-xs text-gray-600"><tr><th className="py-1 text-start font-medium">{t('Measure', 'المقياس')}</th><th className="py-1 text-start font-medium">{t('Green', 'أخضر')}</th><th className="py-1 text-start font-medium">{t('Amber', 'أصفر')}</th></tr></thead>
        <tbody className="divide-y divide-gray-100">
          {TARGETS.map((x) => (
            <tr key={x.key}>
              <td className="py-2 pe-3">{t(x.en, x.ar)} <span className="text-xs text-gray-500">({x.higher ? t('at least', 'على الأقل') : t('at most', 'على الأكثر')}, {t(...x.unit)})</span></td>
              {(['green', 'amber'] as const).map((side) => (
                <td key={side} className="py-2 pe-3">
                  <input type="number" min={0} className={inputCls + ' w-24'} disabled={!editable} value={Number.isFinite(v[x.key][side]) ? v[x.key][side] : ''}
                    onChange={(e) => setV({ ...v, [x.key]: { ...v[x.key], [side]: num(e.target.value) } })} aria-label={`${t(x.en, x.ar)} ${side}`} />
                </td>
              ))}
            </tr>
          ))}
          <tr>
            <td className="py-2 pe-3">{t('An alert counts as answered on time within', 'يُعد التنبيه مُجابًا في الوقت خلال')} <span className="text-xs text-gray-500">({t('min', 'د')})</span></td>
            <td className="py-2" colSpan={2}><input type="number" min={0} max={240} className={inputCls + ' w-24'} disabled={!editable} value={Number.isFinite(v.alertOnTimeMinutes) ? v.alertOnTimeMinutes : ''} onChange={(e) => setV({ ...v, alertOnTimeMinutes: num(e.target.value) })} /></td>
          </tr>
          <tr>
            <td className="py-2 pe-3">{t('Starting a shift is "late" after', 'بدء الوردية يُعد "متأخرًا" بعد')} <span className="text-xs text-gray-500">({t('min', 'د')})</span></td>
            <td className="py-2" colSpan={2}><input type="number" min={0} max={240} className={inputCls + ' w-24'} disabled={!editable} value={Number.isFinite(v.lateGraceMinutes) ? v.lateGraceMinutes : ''} onChange={(e) => setV({ ...v, lateGraceMinutes: num(e.target.value) })} /></td>
          </tr>
        </tbody>
      </table>
      {editable && <div className="mt-3"><Button variant="primary" onClick={save} disabled={busy} data-testid="targets-save">{busy ? t('Saving…', 'جارٍ الحفظ…') : t('Save targets', 'حفظ الأهداف')}</Button></div>}
      {error && <p className="mt-2 text-sm text-red-700">{error}</p>}
    </Card>
  );
}
