'use client';
import { useLang } from '../../lib/ui/lang';
import { APP_RELEASE, releaseCode, versionText } from '../../lib/env/app-version';

/**
 * Small version line (owner request 2026-12-08). The version is stamped by the deploy, never typed by hand.
 * Owner 2026-12-17: shown as the date and Cairo time of the update; the short code is in the tooltip for support.
 */
export function AppVersion({ className = '' }: { className?: string }) {
  const { t, locale } = useLang();
  const code = releaseCode(APP_RELEASE);
  return (
    <p data-testid="app-version" title={code ?? undefined} className={`text-center text-[11px] text-gray-400 ${className}`}>
      {t('Updated', 'آخر تحديث')} <bdi>{versionText(APP_RELEASE, locale === 'ar' ? 'ar' : 'en')}</bdi>
    </p>
  );
}
