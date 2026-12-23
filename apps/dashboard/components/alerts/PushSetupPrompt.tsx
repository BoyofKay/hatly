'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useLang } from '../../lib/ui/lang';
import { deviceSupport, enablePush, permissionState } from '../../lib/alerts/push-client';

const LATER_KEY = 'hatly_push_prompt_later_until';

/**
 * Single global alarm strip: until THIS browser is registered for the signed-in admin, say plainly that new orders will not reach this device when Hatly
 * is closed, and offer the one click that fixes it (browser permission → Web Push subscription → registered device). "Later" hides it for
 * 24 hours on this browser only. Nothing is claimed that was not measured: the compact prompt follows the server's own registration check.
 */
export function PushSetupPrompt({ ctx }: { ctx: { enabled: boolean; pushRegistered: boolean | null; refreshDevice: () => Promise<void> } }) {
  const { t } = useLang();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [hidden, setHidden] = useState(true);
  const [blocked, setBlocked] = useState(false);
  const [supported, setSupported] = useState(true);

  useEffect(() => {
    let until = 0;
    try {
      until = Number(window.localStorage.getItem(LATER_KEY) ?? 0) || 0;
    } catch {
      /* storage unavailable */
    }
    setHidden(Date.now() < until);
    const s = deviceSupport();
    setSupported(s.secureContext && s.serviceWorker && s.push && s.notifications);
    setBlocked(permissionState() === 'denied');
  }, []);

  if (!ctx.enabled || ctx.pushRegistered !== false) return null;
  if (hidden) return <Link href="/notification-setup" className="text-xs font-medium text-hatly-orangeDark underline" data-testid="ops-alarm-setup-link">{t('Notification setup','إعداد الإشعارات')}</Link>;

  const enable = async () => {
    setBusy(true);
    setMessage(null);
    const r = await enablePush();
    setBusy(false);
    if (r.ok) {
      await ctx.refreshDevice();
      return;
    }
    if (r.reason === 'denied') setBlocked(true);
    setMessage(
      r.reason === 'denied' ? t('Notifications are blocked for this site — see the steps on the setup page.', 'الإشعارات محظورة لهذا الموقع — راجع الخطوات في صفحة الإعداد.')
      : r.reason === 'dismissed' ? t('You closed the question. Press the button again and choose Allow.', 'أغلقت السؤال. اضغط الزر مرة أخرى واختر «السماح».')
      : r.reason === 'not-configured' ? t('Push is not set up on the server.', 'الإشعارات غير مُعدّة على الخادم.')
      : r.reason === 'unsupported' || r.reason === 'insecure' ? t('This browser cannot receive push notifications.', 'هذا المتصفح لا يستقبل الإشعارات.')
      : t('Could not register this device. Try again from the setup page.', 'تعذّر تسجيل هذا الجهاز. حاول من صفحة الإعداد.'),
    );
  };
  const later = () => {
    try {
      window.localStorage.setItem(LATER_KEY, String(Date.now() + 24 * 3600_000));
    } catch {
      /* not remembered */
    }
    setHidden(true);
  };

  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs" data-testid="push-setup-prompt" aria-label={t('Notifications unavailable when Hatly is closed', 'الإشعارات غير متاحة عند إغلاق هاتلي')}>
      <span className="font-medium text-amber-900">{t('Closed-tab alerts off', 'تنبيهات التبويب المغلق متوقفة')}</span>
      {supported && !blocked && (
        <button type="button" onClick={() => void enable()} disabled={busy} className="font-semibold text-hatly-orangeDark underline disabled:opacity-50" data-testid="push-setup-enable">
          {t('Turn on notifications', 'تفعيل الإشعارات')}
        </button>
      )}
      <Link href="/notification-setup" className="font-medium text-hatly-orangeDark underline" data-testid="ops-alarm-setup-link">{t('Setup and test', 'الإعداد والتجربة')}</Link>
      <button type="button" onClick={later} className="text-gray-600 underline" data-testid="push-setup-later">{t('Later', 'لاحقًا')}</button>
      {message && <p role="status" className="mt-2 text-xs text-gray-800" data-testid="push-setup-message">{message}</p>}
    </div>
  );
}
