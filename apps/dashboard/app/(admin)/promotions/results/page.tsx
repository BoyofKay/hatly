'use client';

import { Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Button, PageHeader } from '../../../../components/ui';
import { useLang } from '../../../../lib/ui/lang';
import { CampaignBoard } from '../../../../components/marketing/CampaignBoard';
import { PromoAlerts } from '../../../../components/marketing/PromoAlerts';

/** Results & alerts («النتائج والتنبيهات», PD-022 D): the former Campaign board and Promo alerts on one page. */
function ResultsAndAlerts() {
  const { t } = useLang();
  const router = useRouter();
  const tab = useSearchParams().get('tab') === 'alerts' ? 'alerts' : 'results';
  return (
    <div className="max-w-6xl space-y-4" data-testid="promo-results-page">
      <PageHeader
        title={t('Results & alerts', 'النتائج والتنبيهات')}
        subtitle={t('What each code, deal and voucher cost and brought, and signs of abuse to look at.', 'تكلفة كل كود وخصم وقسيمة وما حققه، ومؤشرات إساءة الاستخدام للمراجعة.')}
      />
      <div className="flex gap-2" role="tablist">
        <Button size="sm" variant={tab === 'results' ? 'primary' : 'secondary'} onClick={() => router.replace('/promotions/results')} data-testid="tab-results">{t('Results', 'النتائج')}</Button>
        <Button size="sm" variant={tab === 'alerts' ? 'primary' : 'secondary'} onClick={() => router.replace('/promotions/results?tab=alerts')} data-testid="tab-alerts">{t('Alerts', 'التنبيهات')}</Button>
      </div>
      {tab === 'results' ? <CampaignBoard /> : <PromoAlerts />}
    </div>
  );
}

export default function ResultsAndAlertsPage() {
  return <Suspense fallback={null}><ResultsAndAlerts /></Suspense>;
}
