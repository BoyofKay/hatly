/**
 * 2026-12-07 (owner): a store branch's phone numbers, each marked when it has WhatsApp. Operations handle orders for the stores (there
 * is no store app yet), so they call or message the store from the order screen. Stored as JSON on the branch (at most 5 numbers).
 */
export interface ContactPhone {
  number: string;
  whatsapp: boolean;
  label: string | null;
}

export const MAX_CONTACT_PHONES = 5;

/** Digits with an optional leading +, 7 to 15 digits (Egyptian mobiles and landlines, or international). */
export const CONTACT_PHONE_PATTERN = /^\+?[0-9]{7,15}$/;

/** Removes spaces, dashes and brackets people type in phone numbers. */
export const normalizePhone = (raw: string) => raw.replace(/[\s\-().]/g, '');

/** A tolerant reader for the stored JSON: anything malformed is skipped, never thrown. */
export function readContactPhones(value: unknown): ContactPhone[] {
  if (!Array.isArray(value)) return [];
  const out: ContactPhone[] = [];
  for (const v of value) {
    if (!v || typeof v !== 'object') continue;
    const number = typeof (v as any).number === 'string' ? normalizePhone((v as any).number) : '';
    if (!CONTACT_PHONE_PATTERN.test(number)) continue;
    const label = typeof (v as any).label === 'string' && (v as any).label.trim() ? String((v as any).label).trim().slice(0, 40) : null;
    out.push({ number, whatsapp: (v as any).whatsapp === true, label });
  }
  return out.slice(0, MAX_CONTACT_PHONES);
}

/** The number in WhatsApp's international form (wa.me): an Egyptian 01xxxxxxxxx becomes 201xxxxxxxxx. */
export function whatsappNumber(number: string): string {
  const n = normalizePhone(number).replace(/^\+/, '');
  if (/^01[0-9]{9}$/.test(n)) return `2${n}`;
  if (/^00/.test(n)) return n.slice(2);
  return n;
}
