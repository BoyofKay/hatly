import { BadRequestException, Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { WASALY_CONSENT, WASALY_CONSENT_CODES, WASALY_CONSENT_SHA256, WasalyConsentText } from './wasaly-consent';

/** What the customer app sends with a Wasaly order (validated by WasalyConsentDto). */
export interface WasalyConsentInput {
  version: string;
  acceptedGroups: string[];
  appVersion?: string;
  platform?: string;
  locale?: string;
}

/** Taken by the server from the request itself, never from the body. */
export interface ConsentRequestMeta {
  ip?: string | null;
  userAgent?: string | null;
  /** PD-050: the x-hatly-app header (customer-android/68); recorded on the order, not on the consent. */
  clientApp?: string | null;
}

const clip = (v: unknown, max: number): string | null => {
  if (typeof v !== 'string') return null;
  // Drop control characters (code points below 32, and 127) from client-supplied text.
  const s = Array.from(v).filter((ch) => { const c = ch.charCodeAt(0); return c >= 32 && c !== 127; }).join('').trim();
  return s ? s.slice(0, max) : null;
};

/**
 * F-17 (owner 2026-12-10): a Wasaly request is placed only with the customer's consent to the forbidden-items groups and the
 * responsibility statement. The consent is checked before the order is priced and recorded in the order's own transaction, so an order
 * and its consent cannot exist without each other. The record is append-only (database trigger).
 */
@Injectable()
export class WasalyConsentService {
  current(): WasalyConsentText & { sha256: string } {
    return { ...WASALY_CONSENT, sha256: WASALY_CONSENT_SHA256 };
  }

  isComplete(consent: WasalyConsentInput | undefined | null): boolean {
    try {
      this.assertValid(consent);
      return true;
    } catch {
      return false;
    }
  }

  /** Throws unless the consent is the current version with every group ticked. */
  assertValid(consent: WasalyConsentInput | undefined | null): void {
    if (!consent) {
      throw new BadRequestException({
        message: 'To place a Wasaly request, please update the Hatly app and accept the conditions, or remove the Wasaly request from your cart.',
        details: { code: 'WASALY_CONSENT_REQUIRED', version: WASALY_CONSENT.version },
      });
    }
    if (consent.version !== WASALY_CONSENT.version) {
      throw new BadRequestException({
        message: 'The Wasaly conditions were updated. Please review and accept them again.',
        details: { code: 'WASALY_CONSENT_OUTDATED', version: WASALY_CONSENT.version },
      });
    }
    const accepted = new Set(consent.acceptedGroups ?? []);
    const missing = WASALY_CONSENT_CODES.filter((c) => !accepted.has(c));
    const unknown = [...accepted].filter((c) => !WASALY_CONSENT_CODES.includes(c));
    if (missing.length > 0 || unknown.length > 0) {
      throw new BadRequestException({
        message: 'Every Wasaly condition must be accepted.',
        details: { code: 'WASALY_CONSENT_INCOMPLETE', missing, version: WASALY_CONSENT.version },
      });
    }
  }

  /** Writes the consent record for a just-created order, inside the order's transaction. */
  async record(
    manager: EntityManager,
    params: { orderId: string; customerId: string; consent: WasalyConsentInput; meta?: ConsentRequestMeta },
  ): Promise<void> {
    const [user] = await manager.query(`SELECT full_name, phone FROM users WHERE id = $1`, [params.customerId]);
    await manager.query(
      `INSERT INTO wasaly_consents
         (order_id, customer_id, consent_version, text_sha256, text_snapshot, accepted_group_codes,
          ip_address, user_agent, app_version, platform, locale, customer_name_snapshot, customer_phone_snapshot)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6::text[], $7, $8, $9, $10, $11, $12, $13)`,
      [
        params.orderId,
        params.customerId,
        WASALY_CONSENT.version,
        WASALY_CONSENT_SHA256,
        JSON.stringify(WASALY_CONSENT),
        WASALY_CONSENT_CODES,
        clip(params.meta?.ip, 64),
        clip(params.meta?.userAgent, 300),
        clip(params.consent.appVersion, 20),
        clip(params.consent.platform, 20),
        clip(params.consent.locale, 10),
        clip(user?.full_name, 200),
        clip(user?.phone, 30),
      ],
    );
  }
}
