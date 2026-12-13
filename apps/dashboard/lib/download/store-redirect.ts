/**
 * Device-aware destination for the public customer-app download QR.
 *
 * iOS devices go to the App Store. Everything else (Android, desktop and
 * unknown user agents) goes to Google Play, so the QR never needs an
 * intermediate selection page.
 */
export const HATLY_APP_STORE_URL = 'https://apps.apple.com/us/app/hatly-order-delivery/id6846506963';
export const HATLY_GOOGLE_PLAY_URL = 'https://play.google.com/store/apps/details?id=dev.hatly.customer&pcampaignid=web_share';

export function storeUrlForDevice(
  userAgent: string | null | undefined,
  platformHint: string | null | undefined,
): string {
  const ua = userAgent ?? '';
  const platform = (platformHint ?? '').replace(/^["']|["']$/g, '');

  // The UA covers normal iPhone/iPad/iPod browsers. The platform hint also
  // covers browsers that expose iOS/iPadOS through User-Agent Client Hints.
  const isAppleMobile = /iPhone|iPad|iPod/i.test(ua) || /^(iOS|iPadOS)$/i.test(platform);

  return isAppleMobile ? HATLY_APP_STORE_URL : HATLY_GOOGLE_PLAY_URL;
}
