'use client';
import { Card } from '../ui';
import { useApi } from '../../lib/ui/api';
import { useLang } from '../../lib/ui/lang';
import { releaseCode, versionText } from '../../lib/env/app-version';

/**
 * Owner 2026-12-17: the newest version of each app, Production and QA, at the end of Reports. Read live from each environment
 * (the admin panel's own release; the newest app build that phones reported in the last 60 days), never typed by hand.
 */
type Seen = { build: number; lastSeenAt: string } | null;
type Snapshot = { environment: string | null; adminRelease: string | null; customerAndroid: Seen; customerIos: Seen; driverAndroid: Seen };

export function AppVersionsSection() {
  const { t, locale } = useLang();
  const v = useApi<{ own: Snapshot; peer: Snapshot | null }>('/admin/app-versions');
  const own = v.data?.own ?? null;
  const peer = v.data?.peer ?? null;
  const prod = own?.environment === 'production' ? own : peer?.environment === 'production' ? peer : null;
  const qa = own?.environment === 'qa' ? own : peer?.environment === 'qa' ? peer : null;
  const day = (iso: string) => new Intl.DateTimeFormat(locale === 'ar' ? 'ar-EG' : 'en-GB', { day: 'numeric', month: 'short', timeZone: 'Africa/Cairo' }).format(new Date(iso));
  const build = (s: Seen) =>
    s ? (
      <><span className="font-medium text-gray-900">{t(`Build ${s.build}`, `الإصدار ${s.build}`)}</span><span className="text-xs text-gray-400"> · {t(`last seen ${day(s.lastSeenAt)}`, `آخر ظهور ${day(s.lastSeenAt)}`)}</span></>
    ) : <span className="text-gray-400">{t('Not reported yet', 'لم يُبلَّغ بعد')}</span>;
  const admin = (release: string | null) =>
    release ? <span className="font-medium text-gray-900" title={releaseCode(release) ?? undefined}>{versionText(release, locale === 'ar' ? 'ar' : 'en')}</span> : <span className="text-gray-400">—</span>;

  const column = (title: [string, string], s: Snapshot | null, rows: Array<[[string, string], (s: Snapshot) => JSX.Element]>) => (
    <Card>
      <h3 className="mb-2 text-sm font-semibold text-gray-900">{t(...title)}</h3>
      {s ? (
        <dl className="divide-y divide-gray-100 text-sm">
          {rows.map(([label, cell]) => (
            <div key={label[0]} className="flex items-baseline justify-between gap-3 py-2"><dt className="text-gray-600">{t(...label)}</dt><dd className="text-end"><bdi>{cell(s)}</bdi></dd></div>
          ))}
        </dl>
      ) : <p className="text-sm text-gray-400">{v.loading ? t('Loading…', 'جارٍ التحميل…') : t('Could not reach this environment right now.', 'تعذّر الوصول إلى هذه البيئة الآن.')}</p>}
    </Card>
  );

  return (
    <section data-testid="app-versions" className="mt-8">
      <h2 className="mb-1 text-sm font-semibold text-gray-700">{t('App versions', 'إصدارات التطبيقات')}</h2>
      <p className="mb-3 text-xs text-gray-500">{t('The newest version in use: the admin panel’s last update, and the newest app build that phones reported in the last 60 days.', 'أحدث إصدار مستخدم: آخر تحديث للوحة الإدارة، وأحدث إصدار تطبيق أبلغت عنه الهواتف خلال آخر 60 يومًا.')}</p>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {column(['Production', 'الإنتاج'], prod, [
          [['Admin panel', 'لوحة الإدارة'], (s) => admin(s.adminRelease)],
          [['Customer app · Android', 'تطبيق العميل · أندرويد'], (s) => build(s.customerAndroid)],
          [['Customer app · iPhone', 'تطبيق العميل · آيفون'], (s) => build(s.customerIos)],
          [['Driver app', 'تطبيق المندوب'], (s) => build(s.driverAndroid)],
        ])}
        {column(['QA', 'بيئة الاختبار'], qa, [
          [['Admin panel', 'لوحة الإدارة'], (s) => admin(s.adminRelease)],
          [['Customer app · Android', 'تطبيق العميل · أندرويد'], (s) => build(s.customerAndroid)],
          [['Driver app', 'تطبيق المندوب'], (s) => build(s.driverAndroid)],
        ])}
      </div>
    </section>
  );
}
