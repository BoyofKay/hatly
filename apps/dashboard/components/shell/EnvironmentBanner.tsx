'use client';

import { useEffect, useState } from 'react';
import { environmentForHost, qaTitle, type HatlyEnvironment } from '../../lib/env/environment';

/**
 * Owner request 2026-11-30: on the QA admin panel (sales.hatly.dev) every page — the login page included — shows a purple QA bar at the
 * top, a purple frame around the screen that stays while scrolling, and "[QA]" in the browser tab. Production (admin.hatly.dev) shows
 * nothing. Purple matches the QA app icons.
 */
export function EnvironmentBanner() {
  const [env, setEnv] = useState<HatlyEnvironment>('local');

  useEffect(() => {
    const current = environmentForHost(window.location.host);
    setEnv(current);
    if (current !== 'qa') return;
    const mark = () => {
      if (!document.title.startsWith('[QA] ')) document.title = qaTitle(document.title);
    };
    mark();
    const titleEl = document.querySelector('title');
    const observer = new MutationObserver(mark);
    if (titleEl) observer.observe(titleEl, { childList: true, characterData: true, subtree: true });
    observer.observe(document.head, { childList: true });
    return () => observer.disconnect();
  }, []);

  if (env !== 'qa') return null;

  return (
    <>
      <div
        role="status"
        data-testid="qa-environment-banner"
        className="relative z-[80] flex flex-wrap items-center justify-center gap-x-3 gap-y-0.5 bg-purple-700 px-3 py-1.5 text-center text-sm font-semibold text-white"
      >
        <span className="rounded bg-yellow-300 px-1.5 py-0.5 text-xs font-extrabold tracking-wide text-purple-900">QA</span>
        <span dir="ltr">TEST ENVIRONMENT — not the real system. Nothing here reaches real customers, stores or drivers.</span>
        <span dir="rtl" lang="ar">بيئة الاختبار — ليست النظام الحقيقي. لا شيء هنا يصل للعملاء أو المتاجر أو السائقين.</span>
      </div>
      <div aria-hidden className="pointer-events-none fixed inset-0 z-[90] border-4 border-purple-700" />
    </>
  );
}
