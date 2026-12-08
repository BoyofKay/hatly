/**
 * The admin panel's version, shown small under the logo and on the sign-in page (owner request 2026-12-08).
 * The deploy stamps it at build time: NEXT_PUBLIC_APP_RELEASE = the release id (`<UTC timestamp>-<commit>`, e.g.
 * `20261207T170026Z-ba37d531b7eb`), passed by docker-compose.production.yml / docker-compose.staging.yml. Nothing to edit by hand.
 */
const RELEASE_ID = /^(\d{4})(\d{2})(\d{2})T\d{6}Z-([0-9a-f]{7})[0-9a-f]*$/;

/** "2026.12.07 · ba37d53" for a release id, "dev" for a local or unknown build. */
export function versionText(release: string | null | undefined): string {
  const m = RELEASE_ID.exec(String(release ?? '').trim());
  return m ? `${m[1]}.${m[2]}.${m[3]} · ${m[4]}` : 'dev';
}

export const APP_VERSION_TEXT = versionText(process.env.NEXT_PUBLIC_APP_RELEASE);
