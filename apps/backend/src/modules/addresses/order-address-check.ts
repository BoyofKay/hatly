/**
 * PD-050 (owner 2026-12-16, order HT-100217): flags an order whose delivery address may not match the neighborhood / village it was
 * priced on, so Operations check it before the order goes out. A FLAG ONLY: nothing is refused, re-priced or changed. Pure: no I/O.
 *
 * Flags (strong ones put the order on the Operations board as "check the address"):
 *  - TEXT_NAMES_OTHER_PLACE (strong): the typed address names another Hatly place of a different area — a village named on a town
 *    address, a town neighborhood named on a village address, or another village. Two town neighborhoods are not compared (street
 *    names such as "السلام" repeat across the town and the fees are close).
 *  - PIN_FAR (strong): the address's map pin is clearly nearer another neighborhood (the PD-035 check), even if the customer kept it.
 *  - PIN_NOT_CHECKED: a hand-typed address carries a pin that never passed the PD-035 check (saved by an app older than the check) —
 *    the order was priced from the neighborhood centre, and the pin may be wherever the map opened.
 *  - OLD_APP: the order came from a customer app older than the PD-035 address check, or one that does not say its build.
 */
import { distanceMeters, evaluatePin, PinCheckZone } from './address-pin-check.service';
import type { AddressCheckThresholds } from '../business-config/business-config.service';

/** First customer app build with the PD-035 address pin check (1.17.0+59). */
export const ADDRESS_PIN_CHECK_BUILD = 59;

export type OrderAddressFlag = 'TEXT_NAMES_OTHER_PLACE' | 'PIN_FAR' | 'PIN_NOT_CHECKED' | 'OLD_APP';
export const STRONG_ADDRESS_FLAGS: ReadonlySet<OrderAddressFlag> = new Set(['TEXT_NAMES_OTHER_PLACE', 'PIN_FAR']);

export interface AddressCheckZone {
  id: string;
  name: string;
  nameAr: string;
  zoneName: string | null;
  zoneNameAr: string | null;
  areaType: 'TOWN' | 'VILLAGE';
  deliveryFeeMinor: number;
  latitude: number | null;
  longitude: number | null;
}

export interface OrderAddressPlace {
  id: string;
  nameAr: string;
  name: string;
  zoneNameAr: string | null;
  areaType: 'TOWN' | 'VILLAGE';
  deliveryFeeMinor: number;
  /** Metres from the address's pin to this place's centre, when both exist. */
  pinDistanceMeters?: number | null;
}

export interface OrderAddressCheck {
  flags: OrderAddressFlag[];
  /** True when a strong flag is set: Operations should check the address before the order goes out. */
  review: boolean;
  chosen: OrderAddressPlace | null;
  /** Other places named in the typed address (TEXT_NAMES_OTHER_PLACE). */
  placesNamed: OrderAddressPlace[];
  /** The place the pin is clearly nearer (PIN_FAR). */
  pinNearer: OrderAddressPlace | null;
  pinDistanceMeters: number | null;
  /** The x-hatly-app the order came from (e.g. "customer-android/68"), or null when the app did not say. */
  clientApp: string | null;
  checkedAt: string;
}

/** Arabic letter forms, diacritics and spacing are ignored (أ/إ/آ/ا, ة/ه, ى/ي), and English case. */
export function normalizePlaceText(t: unknown): string {
  return String(t ?? '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[ً-ْـ]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .toLowerCase();
}

const MIN_NAME_LENGTH = 4;
/** Words that start many place names and say nothing on their own. */
const GENERIC = new Set(['مدينه', 'قريه', 'عزبه', 'كفر', 'منطقه', 'شارع', 'حي', 'نطاق', 'city', 'village', 'street'].map(normalizePlaceText));

/**
 * True when `name` appears in `text` as whole words. A name of three words or more also matches on its first two words when they say
 * something (customers write "كفر أيوب" for "كفر أيوب سليمان").
 */
function mentions(text: string, name: string): boolean {
  if (name.length < MIN_NAME_LENGTH || GENERIC.has(name)) return false;
  const padded = ` ${text} `;
  if (padded.includes(` ${name} `)) return true;
  const words = name.split(' ');
  if (words.length >= 3 && !GENERIC.has(words[1]) && words[1].length >= 3) {
    const short = `${words[0]} ${words[1]}`;
    if (short.length >= 6 && padded.includes(` ${short} `)) return true;
  }
  return false;
}

export function parseClientBuild(clientApp: string | null | undefined): number | null {
  const m = /^customer-(?:android|ios)\/(\d{1,10})$/.exec(String(clientApp ?? '').trim());
  return m ? Number(m[1]) : null;
}

const place = (z: AddressCheckZone, pin?: { latitude: number; longitude: number } | null): OrderAddressPlace => ({
  id: z.id,
  nameAr: z.nameAr,
  name: z.name,
  zoneNameAr: z.zoneNameAr,
  areaType: z.areaType,
  deliveryFeeMinor: Number(z.deliveryFeeMinor),
  pinDistanceMeters: pin && z.latitude != null && z.longitude != null ? Math.round(distanceMeters(pin.latitude, pin.longitude, z.latitude, z.longitude)) : null,
});

export function checkOrderAddress(input: {
  address: {
    mode?: string | null;
    deliveryZoneId?: string | null;
    latitude?: number | null;
    longitude?: number | null;
    pinConfirmed?: boolean | null;
    line1?: string | null;
    street?: string | null;
    landmark?: string | null;
    formattedAddress?: string | null;
    instructions?: string | null;
    label?: string | null;
    city?: string | null;
    buildingNumber?: string | null;
  } | null;
  zones: AddressCheckZone[];
  thresholds: AddressCheckThresholds;
  clientApp: string | null;
  now?: Date;
}): OrderAddressCheck | null {
  const a = input.address;
  if (!a) return null;
  const flags: OrderAddressFlag[] = [];
  const byId = new Map(input.zones.map((z) => [z.id, z]));
  const chosenZone = a.deliveryZoneId ? byId.get(a.deliveryZoneId) ?? null : null;
  const hasPin = a.latitude != null && a.longitude != null && Number.isFinite(Number(a.latitude)) && Number.isFinite(Number(a.longitude));
  const pin = hasPin ? { latitude: Number(a.latitude), longitude: Number(a.longitude) } : null;

  // 1. Other places named in the typed text.
  const placesNamed: OrderAddressPlace[] = [];
  if (chosenZone) {
    const text = normalizePlaceText([a.line1, a.street, a.landmark, a.formattedAddress, a.instructions, a.label, a.city].filter(Boolean).join(' '));
    const ownNames = [chosenZone.nameAr, chosenZone.name, chosenZone.zoneNameAr, chosenZone.zoneName].map(normalizePlaceText).filter(Boolean);
    const seenGroups = new Set<string>();
    for (const z of input.zones) {
      if (z.id === chosenZone.id) continue;
      if (z.areaType === 'TOWN' && chosenZone.areaType === 'TOWN') continue;
      // Same village group (e.g. two parts of one village) is not a different place.
      if (z.zoneNameAr && chosenZone.zoneNameAr && normalizePlaceText(z.zoneNameAr) === normalizePlaceText(chosenZone.zoneNameAr)) continue;
      const names = [z.nameAr, z.name, z.zoneNameAr, z.zoneName].map(normalizePlaceText).filter(Boolean);
      // A name that is part of the chosen place's own names (or contains one) is not evidence of another place.
      const hit = names.find((n) => mentions(text, n) && !ownNames.some((o) => o.includes(n) || n.includes(o)));
      if (!hit) continue;
      const groupKey = normalizePlaceText(z.zoneNameAr ?? z.nameAr);
      if (seenGroups.has(groupKey)) continue;
      seenGroups.add(groupKey);
      placesNamed.push(place(z, pin));
    }
    if (placesNamed.length > 0) flags.push('TEXT_NAMES_OTHER_PLACE');
  }

  // 2. The pin against the chosen place (PD-035 rule), whatever the customer answered.
  let pinNearer: OrderAddressPlace | null = null;
  let pinDistance: number | null = null;
  if (pin && chosenZone) {
    const points: PinCheckZone[] = input.zones
      .filter((z) => z.latitude != null && z.longitude != null)
      .map((z) => ({ id: z.id, areaType: z.areaType, latitude: Number(z.latitude), longitude: Number(z.longitude) }));
    const e = evaluatePin(pin, chosenZone.id, points, input.thresholds);
    pinDistance = e.ownDistanceMeters;
    if (e.status === 'MISMATCH') {
      flags.push('PIN_FAR');
      const s = e.suggestedZoneId ? byId.get(e.suggestedZoneId) : undefined;
      pinNearer = s ? place(s, pin) : null;
    }
  }
  if (pin && a.mode === 'MANUAL' && a.pinConfirmed !== true) flags.push('PIN_NOT_CHECKED');

  const build = parseClientBuild(input.clientApp);
  if (build === null || build < ADDRESS_PIN_CHECK_BUILD) flags.push('OLD_APP');

  return {
    flags,
    review: flags.some((f) => STRONG_ADDRESS_FLAGS.has(f)),
    chosen: chosenZone ? place(chosenZone, pin) : null,
    placesNamed,
    pinNearer,
    pinDistanceMeters: pinDistance,
    clientApp: input.clientApp,
    checkedAt: (input.now ?? new Date()).toISOString(),
  };
}
