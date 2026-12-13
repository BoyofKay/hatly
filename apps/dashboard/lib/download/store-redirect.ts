/**
 * Device-aware destination for the public customer-app download QR.
 *
 * Apple mobile devices go to the App Store. A macOS-style browser is also
 * treated as Apple because iPadOS Safari can request a desktop Mac user agent.
 * Everything else (Android, Windows/Linux desktop and unknown user agents)
 * goes to Google Play, so the QR never needs an intermediate selection page.
 */
export const HATLY_APP_STORE_URL = 'https://apps.apple.com/us/app/hatly-order-delivery/id6846506963';
export const HATLY_GOOGLE_PLAY_URL = 'https://play.google.com/store/apps/details?id=dev.hatly.customer&pcampaignid=web_share';

export function storeUrlForDevice(
  userAgent: string | null | undefined,
  platformHint: string | null | undefined,
): string {
  const ua = userAgent ?? '';
  const platform = (platformHint ?? '').replace(/^["']|["']$/g, '');

  // The UA covers normal iPhone/iPad/iPod browsers and iPadOS desktop mode.
  // The platform hint covers browsers exposing iOS/iPadOS/macOS via Client Hints.
  const isAppleDevice = /iPhone|iPad|iPod|Macintosh/i.test(ua) || /^(iOS|iPadOS|macOS)$/i.test(platform);

  return isAppleDevice ? HATLY_APP_STORE_URL : HATLY_GOOGLE_PLAY_URL;
}
