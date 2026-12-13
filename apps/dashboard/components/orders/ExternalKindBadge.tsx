'use client';

import { useLang } from '../../lib/ui/lang';

/** PD-039 (owner 2026-12-13): the label of an order created by Operations — External order (a store needs a driver) or Direct order. */
export function externalKindWords(kind: string | null | undefined): [string, string] | null {
  if (kind === 'EXTERNAL') return ['External order', 'طلب خارجي'];
  if (kind === 'DIRECT') return ['Direct order', 'طلب مباشر'];
  return null;
}

export function ExternalKindBadge({ kind }: { kind?: string | null }) {
  const { t } = useLang();
  const words = externalKindWords(kind);
  if (!words) return null;
  return (
    <span
      data-testid="external-kind-badge"
      data-kind={kind}
      className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset ${kind === 'EXTERNAL' ? 'bg-purple-50 text-purple-800 ring-purple-200' : 'bg-teal-50 text-teal-800 ring-teal-200'}`}
    >
      {t(...words)}
    </span>
  );
}
