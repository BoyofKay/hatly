'use client';
import { useToast } from '../ui';
import { useLang } from '../../lib/ui/lang';

/**
 * Owner 2026-12-17: copies the in-app link of a store or item ("vendor/<id>", "product/<id>") to paste into a broadcast's
 * "Opens" box, so tapping the message opens that page in the customer app.
 */
export function CopyAppLinkButton({ kind, id }: { kind: 'product' | 'vendor'; id: string }) {
  const { t } = useLang();
  const toast = useToast();
  const link = `${kind}/${id}`;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      toast.push('success', t('App link copied. Paste it in a broadcast\u2019s \u201cOpens\u201d box.', 'تم نسخ رابط التطبيق. الصقه في خانة «يفتح» في الرسالة.'));
    } catch {
      window.prompt(t('Copy this app link:', 'انسخ رابط التطبيق:'), link);
    }
  };
  return (
    <button type="button" onClick={copy} data-testid={`copy-app-link-${kind}`} title={link} className="text-xs text-gray-500 underline whitespace-nowrap">
      {t('Copy app link', 'نسخ رابط التطبيق')}
    </button>
  );
}
