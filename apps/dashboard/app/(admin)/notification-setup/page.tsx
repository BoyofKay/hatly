'use client';

import { PageHeader } from '../../../components/ui';
import { useLang } from '../../../lib/ui/lang';
import { NotificationSetupPanel } from '../../../components/alerts/NotificationSetupPanel';

/** Kept for bookmarks and old links; the screen itself opens as a popup from Notifications and the alerts bar (owner 2026-12-24). */
export default function NotificationSetupPage() {
  const { t } = useLang();
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader compact title={t('Notification setup', 'إعداد الإشعارات')} />
      <NotificationSetupPanel />
    </div>
  );
}
