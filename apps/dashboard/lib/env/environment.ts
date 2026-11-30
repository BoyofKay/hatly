/**
 * Which Hatly environment this dashboard is running in, decided from the address in the browser (the same image serves Production and
 * QA, so the address is the reliable signal). Owner request 2026-11-30: the QA admin panel must be impossible to mistake for the real one.
 */
export type HatlyEnvironment = 'production' | 'qa' | 'local';

const QA_HOSTS = new Set(['sales.hatly.dev']);
const PRODUCTION_HOSTS = new Set(['admin.hatly.dev', 'hatly.dev', 'www.hatly.dev']);

export function environmentForHost(host: string | null | undefined): HatlyEnvironment {
  const h = String(host ?? '').trim().toLowerCase().replace(/:\d+$/, '');
  if (QA_HOSTS.has(h)) return 'qa';
  if (PRODUCTION_HOSTS.has(h)) return 'production';
  return 'local';
}

export const QA_TITLE_PREFIX = '[QA] ';

/** The tab title with the QA marker exactly once (titles are set by many pages; never stack "[QA] [QA] …"). */
export function qaTitle(title: string): string {
  return title.startsWith(QA_TITLE_PREFIX) ? title : QA_TITLE_PREFIX + title;
}
