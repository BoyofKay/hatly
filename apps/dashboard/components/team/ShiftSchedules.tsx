'use client';

import { useState } from 'react';
import { Button, Card, ConfirmDialog, EmptyState, ErrorState, Field, Modal, inputCls, useToast } from '../ui';
import { send, useApi } from '../../lib/ui/api';
import { apiErrorMessage } from '../../lib/api/errors';
import { useLang } from '../../lib/ui/lang';

/**
 * Staff shift schedules (owner feedback 2026-12-09). Shifts are defined once by name ("Morning 09:00–17:00"); the weekly schedule
 * is shown read-only, and "Assign shifts" opens one simple choice per day (a shift or Off). Settings › Users › Shift schedules.
 */

interface ShiftType { id: string; name: string; nameAr: string; start: string; end: string; people: number }
interface Person { id: string; name: string; level: string; active: boolean; week: Array<{ weekday: number; shiftTypeId: string | null; start: string; end: string }> }

const DAYS: Array<[string, string, string, string]> = [
  ['Sun', 'الأحد', 'Sunday', 'الأحد'], ['Mon', 'الاثنين', 'Monday', 'الاثنين'], ['Tue', 'الثلاثاء', 'Tuesday', 'الثلاثاء'], ['Wed', 'الأربعاء', 'Wednesday', 'الأربعاء'],
  ['Thu', 'الخميس', 'Thursday', 'الخميس'], ['Fri', 'الجمعة', 'Friday', 'الجمعة'], ['Sat', 'السبت', 'Saturday', 'السبت'],
];
const LEVEL: Record<string, [string, string]> = {
  SUPER_ADMIN: ['Super admin', 'مدير عام'], ADMIN: ['Admin', 'مدير'], OPS_SUPERVISOR: ['Ops supervisor', 'مشرف تشغيل'], OPS_TEAM: ['Ops team', 'فريق التشغيل'],
};
const CHIP = ['bg-sky-50 text-sky-800 ring-sky-200', 'bg-violet-50 text-violet-800 ring-violet-200', 'bg-emerald-50 text-emerald-800 ring-emerald-200', 'bg-amber-50 text-amber-900 ring-amber-200', 'bg-rose-50 text-rose-800 ring-rose-200', 'bg-teal-50 text-teal-800 ring-teal-200'];

const overnight = (s: { start: string; end: string }) => s.end <= s.start;

export function ShiftSchedules() {
  const { t } = useLang();
  const grid = useApi<{ shiftTypes: ShiftType[]; people: Person[] }>('/admin/team/schedules');
  const [editShift, setEditShift] = useState<ShiftType | 'new' | null>(null);
  const [assign, setAssign] = useState<Person | null>(null);

  if (grid.error) return <ErrorState message={grid.error} status={grid.status} onRetry={grid.reload} />;
  if (!grid.data) return <p className="py-10 text-center text-sm text-gray-500">{t('Loading…', 'جارٍ التحميل…')}</p>;
  const { shiftTypes, people } = grid.data;
  const color = new Map(shiftTypes.map((s, i) => [s.id, CHIP[i % CHIP.length]]));
  const shiftName = (s: ShiftType) => t(s.name, s.nameAr);

  return (
    <div className="space-y-4">
      <Card title={t('Shifts', 'الورديات')} testId="shift-types"
        actions={<Button variant="primary" onClick={() => setEditShift('new')} data-testid="shift-add">{t('Add shift', 'إضافة وردية')}</Button>}>
        {shiftTypes.length === 0
          ? <EmptyState title={t('No shifts yet', 'لا توجد ورديات بعد')} hint={t('Add your shifts once (for example Morning 09:00–17:00), then assign them to people.', 'أضف الورديات مرة واحدة (مثل صباحي ٠٩:٠٠–١٧:٠٠)، ثم خصّصها للأشخاص.')} />
          : (
            <ul className="flex flex-wrap gap-2">
              {shiftTypes.map((s) => (
                <li key={s.id} className={`flex items-center gap-3 rounded-lg px-3 py-2 text-sm ring-1 ${color.get(s.id)}`}>
                  <div>
                    <div className="font-semibold">{shiftName(s)}</div>
                    <div className="text-xs tabular-nums" dir="ltr">{s.start} – {s.end}{overnight(s) ? ` (${t('next day', 'اليوم التالي')})` : ''}</div>
                    <div className="text-xs opacity-80">{s.people === 0 ? t('Not assigned yet', 'غير مخصّصة بعد') : s.people === 1 ? t('1 person', 'شخص واحد') : t(`${s.people} people`, `${s.people} أشخاص`)}</div>
                  </div>
                  <button type="button" className="text-xs font-medium underline" onClick={() => setEditShift(s)}>{t('Edit', 'تعديل')}</button>
                </li>
              ))}
            </ul>
          )}
      </Card>

      <Card title={t('Weekly schedule (Cairo time)', 'الجدول الأسبوعي (بتوقيت القاهرة)')} testId="schedule-grid" pad={false}>
        {people.length === 0
          ? <div className="p-4"><EmptyState title={t('Nobody to schedule', 'لا يوجد من تجدوله')} hint={t('You can schedule only staff below your level.', 'يمكنك جدولة الموظفين الأقل منك مستوى فقط.')} /></div>
          : (
            <div className="overflow-x-auto">
              <table className="min-w-full text-sm">
                <thead className="bg-gray-50 text-xs text-gray-600">
                  <tr>
                    <th className="px-3 py-2 text-start font-medium">{t('Person', 'الشخص')}</th>
                    {DAYS.map((d) => <th key={d[0]} className="px-2 py-2 text-start font-medium">{t(d[0], d[1])}</th>)}
                    <th className="px-3 py-2" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {people.map((p) => (
                    <tr key={p.id} className={p.active ? '' : 'opacity-60'} data-testid={`schedule-row-${p.id}`}>
                      <td className="whitespace-nowrap px-3 py-2">
                        <div className="font-medium text-gray-900">{p.name}</div>
                        <div className="text-xs text-gray-500">{t(...(LEVEL[p.level] ?? [p.level, p.level]))}{p.active ? '' : ` · ${t('inactive', 'غير نشط')}`}</div>
                      </td>
                      {DAYS.map((_, wd) => {
                        const day = p.week.find((w) => w.weekday === wd);
                        const st = day ? shiftTypes.find((s) => s.id === day.shiftTypeId) : undefined;
                        return (
                          <td key={wd} className="px-2 py-2 align-top">
                            {day
                              ? <span className={`inline-block whitespace-nowrap rounded-md px-2 py-1 text-xs ring-1 ${st ? color.get(st.id) : 'bg-gray-50 text-gray-700 ring-gray-200'}`}>
                                  <span className="block font-medium">{st ? shiftName(st) : t('Shift', 'وردية')}</span>
                                  <span className="block tabular-nums" dir="ltr">{day.start}–{day.end}</span>
                                </span>
                              : <span className="text-xs text-gray-400">{t('Off', 'إجازة')}</span>}
                          </td>
                        );
                      })}
                      <td className="whitespace-nowrap px-3 py-2 text-end">
                        <Button variant="secondary" onClick={() => setAssign(p)} disabled={shiftTypes.length === 0} data-testid={`assign-${p.id}`}>{t('Assign shifts', 'تخصيص الورديات')}</Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </Card>

      {editShift && <ShiftModal shift={editShift === 'new' ? null : editShift} onClose={() => setEditShift(null)} onSaved={() => { setEditShift(null); grid.reload(); }} />}
      {assign && <AssignModal person={assign} shiftTypes={shiftTypes} onClose={() => setAssign(null)} onSaved={() => { setAssign(null); grid.reload(); }} />}
    </div>
  );
}

function ShiftModal({ shift, onClose, onSaved }: { shift: ShiftType | null; onClose: () => void; onSaved: () => void }) {
  const { t } = useLang();
  const toast = useToast();
  const [v, setV] = useState({ name: shift?.name ?? '', nameAr: shift?.nameAr ?? '', start: shift?.start ?? '09:00', end: shift?.end ?? '17:00' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      if (shift) await send('patch', `/admin/team/shift-types/${shift.id}`, v);
      else await send('post', '/admin/team/shift-types', v);
      toast.push('success', t('Shift saved.', 'تم حفظ الوردية.'));
      onSaved();
    } catch (e) {
      setError(apiErrorMessage(e, t('Could not save.', 'تعذّر الحفظ.')));
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await send('delete', `/admin/team/shift-types/${shift!.id}`);
      toast.push('success', t('Shift deleted.', 'تم حذف الوردية.'));
      onSaved();
    } catch (e) {
      setConfirmDelete(false);
      setError(apiErrorMessage(e, t('Could not delete.', 'تعذّر الحذف.')));
    } finally {
      setBusy(false);
    }
  };
  const ready = v.name.trim() && v.nameAr.trim() && v.start && v.end && v.start !== v.end;
  return (
    <Modal open title={shift ? t('Edit shift', 'تعديل الوردية') : t('Add shift', 'إضافة وردية')} onClose={onClose}
      footer={(
        <div className="flex w-full flex-wrap items-center gap-2">
          {shift && <Button variant="secondary" onClick={() => setConfirmDelete(true)} disabled={busy || shift.people > 0} title={shift.people > 0 ? t('Assigned to people', 'مخصّصة لأشخاص') : undefined}>{t('Delete', 'حذف')}</Button>}
          <span className="flex-1" />
          <Button variant="secondary" onClick={onClose}>{t('Cancel', 'إلغاء')}</Button>
          <Button variant="primary" onClick={save} disabled={busy || !ready} data-testid="shift-save">{busy ? t('Saving…', 'جارٍ الحفظ…') : t('Save', 'حفظ')}</Button>
        </div>
      )}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('Name (English)', 'الاسم (بالإنجليزية)')}><input className={inputCls} value={v.name} maxLength={60} dir="ltr" placeholder="Morning" onChange={(e) => setV({ ...v, name: e.target.value })} data-testid="shift-name" /></Field>
        <Field label={t('Name (Arabic)', 'الاسم (بالعربية)')}><input className={inputCls} value={v.nameAr} maxLength={60} dir="rtl" placeholder="صباحي" onChange={(e) => setV({ ...v, nameAr: e.target.value })} data-testid="shift-name-ar" /></Field>
        <Field label={t('Starts', 'تبدأ')}><input type="time" className={inputCls} value={v.start} onChange={(e) => setV({ ...v, start: e.target.value })} data-testid="shift-start" /></Field>
        <Field label={t('Ends', 'تنتهي')} hint={v.start && v.end && v.end < v.start ? t('Ends the next day (overnight shift).', 'تنتهي في اليوم التالي (وردية ليلية).') : undefined}>
          <input type="time" className={inputCls} value={v.end} onChange={(e) => setV({ ...v, end: e.target.value })} data-testid="shift-end" />
        </Field>
      </div>
      {shift && shift.people > 0 && <p className="mt-3 text-xs text-gray-600">{t(`New times apply to the ${shift.people} people who have this shift.`, `الأوقات الجديدة تُطبّق على ${shift.people} شخص لديهم هذه الوردية.`)}</p>}
      {error && <p className="mt-3 text-sm text-red-700">{error}</p>}
      <ConfirmDialog open={confirmDelete} title={t('Delete shift?', 'حذف الوردية؟')} message={t('This shift will be removed.', 'سيتم حذف هذه الوردية.')} confirmLabel={t('Delete', 'حذف')} danger busy={busy}
        onConfirm={remove} onClose={() => setConfirmDelete(false)} />
    </Modal>
  );
}

function AssignModal({ person, shiftTypes, onClose, onSaved }: { person: Person; shiftTypes: ShiftType[]; onClose: () => void; onSaved: () => void }) {
  const { t } = useLang();
  const toast = useToast();
  const [days, setDays] = useState<string[]>(DAYS.map((_, wd) => person.week.find((w) => w.weekday === wd)?.shiftTypeId ?? ''));
  const [all, setAll] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await send('put', `/admin/team/schedules/${person.id}`, { days: days.map((id, weekday) => ({ weekday, shiftTypeId: id })).filter((d) => d.shiftTypeId) });
      toast.push('success', t('Schedule saved.', 'تم حفظ الجدول.'));
      onSaved();
    } catch (e) {
      setError(apiErrorMessage(e, t('Could not save.', 'تعذّر الحفظ.')));
    } finally {
      setBusy(false);
    }
  };
  const options = (
    <>
      <option value="">{t('Off', 'إجازة')}</option>
      {shiftTypes.map((s) => <option key={s.id} value={s.id}>{t(s.name, s.nameAr)} ({s.start}–{s.end})</option>)}
    </>
  );
  return (
    <Modal open title={t(`Assign shifts — ${person.name}`, `تخصيص الورديات — ${person.name}`)} onClose={onClose}
      footer={(
        <div className="flex w-full justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>{t('Cancel', 'إلغاء')}</Button>
          <Button variant="primary" onClick={save} disabled={busy} data-testid="assign-save">{busy ? t('Saving…', 'جارٍ الحفظ…') : t('Save', 'حفظ')}</Button>
        </div>
      )}>
      <div className="space-y-3">
        <div className="flex flex-wrap items-end gap-2 rounded-lg bg-gray-50 p-3">
          <Field label={t('Quick fill', 'تعبئة سريعة')}>
            <select className={inputCls} value={all} onChange={(e) => setAll(e.target.value)} data-testid="assign-all">{options}</select>
          </Field>
          <Button variant="secondary" onClick={() => setDays(DAYS.map(() => all))}>{t('Every day', 'كل الأيام')}</Button>
          <Button variant="secondary" onClick={() => setDays(DAYS.map((_, wd) => (wd <= 4 ? all : days[wd])))}>{t('Sun–Thu', 'الأحد–الخميس')}</Button>
        </div>
        <ul className="divide-y divide-gray-100">
          {DAYS.map((d, wd) => (
            <li key={wd} className="flex items-center gap-3 py-2">
              <span className="w-24 shrink-0 text-sm font-medium text-gray-800">{t(d[2], d[3])}</span>
              <select className={inputCls} value={days[wd]} onChange={(e) => setDays(days.map((x, j) => (j === wd ? e.target.value : x)))} aria-label={t(d[2], d[3])} data-testid={`assign-day-${wd}`}>{options}</select>
            </li>
          ))}
        </ul>
        {error && <p className="text-sm text-red-700">{error}</p>}
      </div>
    </Modal>
  );
}
