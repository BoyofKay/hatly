'use client';

import { Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { PageHeader, Tabs } from '../../../../components/ui';
import { useApi } from '../../../../lib/ui/api';
import { useLang } from '../../../../lib/ui/lang';
import { CampaignBoard } from '../../../../components/marketing/CampaignBoard';
import { PromoAlerts } from '../../../../components/marketing/PromoAlerts';

/** Results & alerts («النتائج والتنبيهات», PD-022 D): the former Campaign board and Promo alerts on one page. */
function ResultsAndAlerts() {
  const { t } = useLang();
  const router = useRouter();
  const tab = useSearchParams().get('tab') === 'alerts' ? 'alerts' : 'results';
  // The Alerts tab shows how many alerts are still open (same request as the alerts list, shared by the cache).
  const open = useApi<unknown[]>('/admin/promotions/alerts', { status: 'OPEN' }, { refreshInterval: 60_000 });
  return (
    <div className="max-w-6xl space-y-4" data-testid="promo-results-page">
      <PageHeader
        title={t('Results & alerts', 'النتائج والتنبيهات')}
        subtitle={t('What each code, deal and voucher cost and brought, and signs of abuse to look at.', 'تكلفة كل كود وخصم وقسيمة وما حققه، ومؤشرات إساءة الاستخدام للمراجعة.')}
      />
      <Tabs
        tabs={[
          { id: 'results', label: t('Results', 'النتائج') },
          { id: 'alerts', label: t('Alerts', 'التنبيهات'), count: open.data?.length ?? 0 },
        ]}
        value={tab}
        onChange={(id) => router.replace(id === 'alerts' ? '/promotions/results?tab=alerts' : '/promotions/results')}
      />
      {tab === 'results' ? <CampaignBoard /> : <PromoAlerts />}
    </div>
  );
}

export default function ResultsAndAlertsPage() {
  return <Suspense fallback={null}><ResultsAndAlerts /></Suspense>;
}
