'use client';

import { useEffect, useState } from 'react';
import { Button, Card, ErrorState, inputCls, useToast } from '../ui';
import { send, useApi } from '../../lib/ui/api';
import { apiErrorMessage } from '../../lib/api/errors';
import { useLang } from '../../lib/ui/lang';

/** PD-028 C — green / amber limits used to colour the team performance measures. Settings › Users › Performance targets. */
const TARGETS: Array<{ key: string; en: string; ar: string; unit: [string, string]; higher: boolean }> = [
  { key: 'staffAttendancePct', en: 'Staff attendance', ar: 'التزام الموظفين', unit: ['%', '%'], higher: true },
  { key: 'staffLateShifts', en: 'Late or missed shifts in the period', ar: 'ورديات متأخرة أو فائتة في الفترة', unit: ['shifts', 'ورديات'], higher: false },
  { key: 'staffAlertAckMinutes', en: 'Typical time to answer an alert', ar: 'الوقت المعتاد للرد على تنبيه', unit: ['min', 'د'], higher: false },
  { key: 'staffAlertsOnTimePct', en: 'Alerts answered on time', ar: 'تنبيهات رُد عليها في الوقت', unit: ['%', '%'], higher: true },
  { key: 'driverResponseRatePct', en: 'Driver response rate', ar: 'نسبة استجابة السائق', unit: ['%', '%'], higher: true },
  { key: 'driverAckSeconds', en: 'Driver typical time to accept', ar: 'وقت قبول السائق المعتاد', unit: ['s', 'ث'], higher: false },
  { key: 'driverDeliveryMinutes', en: 'Pick-up to door', ar: 'من الاستلام للتسليم', unit: ['min', 'د'], higher: false },
];

export function TeamTargets({ editable }: { editable: boolean }) {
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
