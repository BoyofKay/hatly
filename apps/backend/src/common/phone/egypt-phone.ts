/**
 * One form for Egyptian mobile numbers (owner decision 2026-12-11, SMS readiness §2): Firebase gives "+2010…", while accounts may hold
 * "010…", "2010…" or "002010…" (older records and staff-typed numbers). Every SMS flow converts both sides to E.164 (+20…) before it
 * compares them, and looks an account up by every stored form of the same number.
 */
const ARABIC_DIGITS = /[٠-٩۰-۹]/g;

function asciiDigits(value: string): string {
  return value.replace(ARABIC_DIGITS, (d) => String(d.charCodeAt(0) >= 0x06f0 ? d.charCodeAt(0) - 0x06f0 : d.charCodeAt(0) - 0x0660));
}

/** "+201012345678" for any common way of writing an Egyptian mobile number; null when it is not one. */
export function toEgyptE164(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let s = asciiDigits(raw).trim().replace(/[\s\-().]/g, '');
  if (s.startsWith('00')) s = '+' + s.slice(2);
  let national: string;
  if (s.startsWith('+20')) national = s.slice(3);
  else if (s.startsWith('+')) return null; // another country
  else if (s.startsWith('20') && s.length === 12) national = s.slice(2);
  else national = s;
  national = national.replace(/^0/, '');
  return /^1[0125]\d{8}$/.test(national) ? `+20${national}` : null;
}

/** Every form an account may have stored this number in (E.164 first). Empty when the number is not an Egyptian mobile. */
export function egyptPhoneVariants(raw: unknown): string[] {
  const e164 = toEgyptE164(raw);
  if (!e164) return [];
  const national = e164.slice(3);
  return [e164, `0${national}`, `20${national}`, `0020${national}`, national];
}

/** True when both are the same Egyptian mobile number, whatever form each is written in. */
export function sameEgyptPhone(a: unknown, b: unknown): boolean {
  const x = toEgyptE164(a);
  return x !== null && x === toEgyptE164(b);
}
