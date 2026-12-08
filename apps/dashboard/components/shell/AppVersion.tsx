'use client';
import { useLang } from '../../lib/ui/lang';
import { APP_VERSION_TEXT } from '../../lib/env/app-version';

/** Small version line (owner request 2026-12-08). The version is stamped by the deploy, never typed by hand. */
export function AppVersion({ className = '' }: { className?: string }) {
  const { t } = useLang();
  return (
    <p data-testid="app-version" className={`text-center text-[11px] text-gray-400 ${className}`}>
      {t('Version', 'الإصدار')} <bdi dir="ltr">{APP_VERSION_TEXT}</bdi>
    </p>
  );
}
