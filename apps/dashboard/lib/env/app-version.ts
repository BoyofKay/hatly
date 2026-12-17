/**
 * The admin panel's version, shown small under the logo and on the sign-in page (owner request 2026-12-08).
 * The deploy stamps it at build time: NEXT_PUBLIC_APP_RELEASE = the release id (`<UTC timestamp>-<code>`, e.g.
 * `20261207T170026Z-ba37d531b7eb`), passed by docker-compose.production.yml / docker-compose.staging.yml. Nothing to edit by hand.
 * Owner 2026-12-17: shown as a readable date and Cairo time ("16 Dec 2026, 9:18 PM"); the short code stays in the tooltip.
 */
const RELEASE_ID = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z-([0-9a-f]{7})[0-9a-f]*$/;

/** When the release was built, or null for a local or unknown build. */
export function releaseDate(release: string | null | undefined): Date | null {
  const m = RELEASE_ID.exec(String(release ?? '').trim());
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])) : null;
}

/** The release's short code ("ba37d53"), for the tooltip and for support; null for a local build. */
export function releaseCode(release: string | null | undefined): string | null {
  const m = RELEASE_ID.exec(String(release ?? '').trim());
  return m ? m[7] : null;
}

/** "7 Dec 2026, 7:00 PM" / "٧ ديسمبر ٢٠٢٦، ٧:٠٠ م" in Cairo time; "dev" for a local or unknown build. */
export function versionText(release: string | null | undefined, locale: 'en' | 'ar' = 'en'): string {
  const d = releaseDate(release);
  if (!d) return 'dev';
  return new Intl.DateTimeFormat(locale === 'ar' ? 'ar-EG' : 'en-GB', {
    day: 'numeric', month: locale === 'ar' ? 'long' : 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Africa/Cairo',
  }).format(d);
}

export const APP_RELEASE = process.env.NEXT_PUBLIC_APP_RELEASE ?? null;
