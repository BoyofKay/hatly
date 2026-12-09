'use client';

import { PageHeader } from '../../../components/ui';
import { TeamTargets } from '../../../components/team/TeamTargets';
import { useLang } from '../../../lib/ui/lang';
import { usePermissions } from '../../../lib/ui/permissions';

export default function StaffTargetsPage() {
  const { t } = useLang();
  const { can } = usePermissions();
  return (
    <div className="max-w-4xl space-y-4">
      <PageHeader title={t('Performance targets', 'أهداف الأداء')} subtitle={t('The limits that colour the Team performance measures green, amber or red.', 'الحدود التي تلوّن مقاييس أداء الفريق بالأخضر أو الأصفر أو الأحمر.')} />
      <TeamTargets editable={can('MANAGE_STAFF_SCHEDULES')} />
    </div>
  );
}
