'use client';

import { PageHeader } from '../../../components/ui';
import { ShiftSchedules } from '../../../components/team/ShiftSchedules';
import { useLang } from '../../../lib/ui/lang';

export default function StaffSchedulesPage() {
  const { t } = useLang();
  return (
    <div className="max-w-7xl space-y-4">
      <PageHeader title={t('Shift schedules', 'جداول الورديات')} subtitle={t('Define the shifts once, then assign them to staff below your level. Team performance compares each person\'s hours with their shifts.', 'عرّف الورديات مرة واحدة، ثم خصّصها للموظفين الأقل منك مستوى. يقارن أداء الفريق ساعات كل شخص بورديّاته.')} />
      <ShiftSchedules />
    </div>
  );
}
