import type { NextFunction, Request, Response } from 'express';
import { toEgyptE164 } from './egypt-phone';

/** Request fields that name the account's own sign-in number. Other phone fields (a store's landline, a Wasaly recipient) are left as typed. */
const ACCOUNT_PHONE_KEYS = new Set(['phone', 'newPhone']);

/**
 * People type their number without the country code ("010…", "10…", Arabic digits, spaces). Before any check runs, an Egyptian mobile
 * number in a sign-in phone field becomes +20…, so sign-in, sign-up, "forgot password" and staff/driver records accept every common way
 * of writing it (owner request 2026-12-11). Anything that is not an Egyptian mobile number is left untouched for the normal checks.
 */
export function normalizeEgyptPhoneBody(req: Request, _res: Response, next: NextFunction): void {
  const body = req.body as Record<string, unknown> | undefined;
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    for (const key of ACCOUNT_PHONE_KEYS) {
      const value = body[key];
      if (typeof value === 'string') {
        const e164 = toEgyptE164(value);
        if (e164) body[key] = e164;
      }
    }
  }
  next();
}
