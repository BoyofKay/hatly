'use client';

import { OperationsBoard } from '../../../components/operations/OperationsBoard';
import { PageHeader } from '../../../components/ui';
import { useLang } from '../../../lib/ui/lang';

/** The Operations board on its own page (first tab of the Orders section). */
export default function OperationsPage() {
  const { t } = useLang();
  return (
    <div>
      <PageHeader title={t('Operations Workspace', 'مساحة عمل العمليات')} compact />
      <OperationsBoard />
    </div>
  );
}
