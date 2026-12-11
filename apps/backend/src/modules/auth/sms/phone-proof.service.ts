import { HttpException, Inject, Injectable, Logger, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'crypto';
import type Redis from 'ioredis';
import { App, getApps, initializeApp } from 'firebase-admin/app';
import { REDIS_CLIENT } from '../../../common/redis/redis.constants';
import { toEgyptE164 } from '../../../common/phone/egypt-phone';

/**
 * Google's signed proof that a person owns a phone number (PD-034, owner decisions 2026-12-11).
 *
 * The app (or the web panel) asks Firebase to text a code; Google sends it, checks it and limits abuse; Firebase then gives the client
 * an ID token. Hatly accepts that token ONLY if:
 *  - Google signed it for our Firebase project (signature, issuer and audience — checked by the Firebase Admin library);
 *  - the SMS sign-in happened at most 5 minutes ago (`auth_time`);
 *  - it came from phone sign-in (`firebase.sign_in_provider === 'phone'`);
 *  - its number is the expected one, after both are converted to +20…;
 *  - it was never used before — once used it is spent, for every purpose (sign-up, phone check or reset).
 * Fails CLOSED: without Redis we cannot promise "once only", so nothing is accepted.
 */
export type PhoneProofPurpose = 'SIGNUP' | 'PHONE_CHECK' | 'RESET';

export const PHONE_PROOF_MAX_AGE_SECONDS = 5 * 60;
/** Clock difference allowed between Google and us. */
const CLOCK_SKEW_SECONDS = 60;
/** A spent proof is remembered longer than it could ever be valid. */
const SPENT_TTL_SECONDS = 24 * 60 * 60;

export interface DecodedPhoneToken {
  uid: string;
  phoneNumber?: string;
  signInProvider?: string;
  authTime: number; // seconds since epoch
  issuedAt: number; // seconds since epoch
}

/** The part that talks to Google. Replaced in tests. */
export const FIREBASE_ID_TOKEN_VERIFIER = Symbol('FIREBASE_ID_TOKEN_VERIFIER');
export interface FirebaseIdTokenVerifier {
  /** Throws when Google did not sign the token for our project (or it expired / is malformed). */
  verify(idToken: string): Promise<DecodedPhoneToken>;
}

@Injectable()
export class FirebaseAdminIdTokenVerifier implements FirebaseIdTokenVerifier {
  private readonly logger = new Logger(FirebaseAdminIdTokenVerifier.name);
  private app: App | null = null;

  constructor(private readonly config: ConfigService) {}

  private firebaseApp(): App {
    if (this.app) return this.app;
    const projectId = this.config.get<string>('firebaseAuth.projectId');
    if (!projectId) {
      this.logger.warn('SMS proof cannot be checked: FIREBASE_AUTH_PROJECT_ID (or FCM_PROJECT_ID) is not set.');
      throw new ServiceUnavailableException({ message: 'SMS verification is not available right now.', details: { code: 'SMS_NOT_CONFIGURED' } });
    }
    // A separate named app that holds no credentials: checking an ID token needs only the project id and Google's public keys.
    const name = 'hatly-phone-proof';
    this.app = getApps().find((a) => a.name === name) ?? initializeApp({ projectId }, name);
    return this.app;
  }

  async verify(idToken: string): Promise<DecodedPhoneToken> {
    // Loaded on first use only: the auth part of the Firebase library is large and is not needed until a proof arrives.
    const { getAuth } = await import('firebase-admin/auth');
    const t = await getAuth(this.firebaseApp()).verifyIdToken(idToken, false);
    return {
      uid: t.uid,
      phoneNumber: t.phone_number,
      signInProvider: t.firebase?.sign_in_provider,
      authTime: Number(t.auth_time),
      issuedAt: Number(t.iat),
    };
  }
}

export function invalidProof(reason: string): UnauthorizedException {
  return new UnauthorizedException({ message: 'The SMS check did not work. Request a new code and try again.', details: { code: 'SMS_PROOF_INVALID', reason } });
}

@Injectable()
export class PhoneProofService {
  private readonly logger = new Logger(PhoneProofService.name);

  constructor(
    @Inject(FIREBASE_ID_TOKEN_VERIFIER) private readonly verifier: FirebaseIdTokenVerifier,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  private static key(idToken: string): string {
    return `sms-proof:${createHash('sha256').update(idToken).digest('hex')}`;
  }

  /**
   * Checks everything but does NOT spend the proof: returns the proven number (+20…). Use `spend` right before acting on it, so a step
   * that still needs another answer (e.g. an authenticator code) can be completed with the same proof within its 5 minutes.
   */
  async check(idToken: unknown, nowMs = Date.now()): Promise<{ phone: string; uid: string }> {
    if (typeof idToken !== 'string' || idToken.length < 20 || idToken.length > 8192) throw invalidProof('MALFORMED');
    let t: DecodedPhoneToken;
    try {
      t = await this.verifier.verify(idToken);
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw invalidProof('NOT_SIGNED_FOR_PROJECT');
    }
    if (t.signInProvider !== 'phone') throw invalidProof('NOT_PHONE_SIGN_IN');
    const now = Math.floor(nowMs / 1000);
    if (!Number.isFinite(t.authTime) || now - t.authTime > PHONE_PROOF_MAX_AGE_SECONDS || t.authTime - now > CLOCK_SKEW_SECONDS) {
      throw invalidProof('TOO_OLD');
    }
    const phone = toEgyptE164(t.phoneNumber);
    if (!phone) throw invalidProof('NOT_EGYPTIAN_NUMBER');
    let spent: string | null;
    try {
      spent = await this.redis.get(PhoneProofService.key(idToken));
    } catch {
      throw new ServiceUnavailableException({ message: 'Please try again in a moment.', details: { code: 'SMS_PROOF_UNAVAILABLE' } });
    }
    if (spent) throw invalidProof('ALREADY_USED');
    return { phone, uid: t.uid };
  }

  /** Marks the proof used (atomic: of two requests with the same proof, exactly one gets through). */
  async spend(idToken: string, purpose: PhoneProofPurpose): Promise<void> {
    let set: string | null;
    try {
      set = await this.redis.set(PhoneProofService.key(idToken), purpose, 'EX', SPENT_TTL_SECONDS, 'NX');
    } catch {
      throw new ServiceUnavailableException({ message: 'Please try again in a moment.', details: { code: 'SMS_PROOF_UNAVAILABLE' } });
    }
    if (set !== 'OK') throw invalidProof('ALREADY_USED');
  }

  /** check + spend in one go, for flows that act right away. The proof must be for `expectedPhone` (any stored form). */
  async consume(idToken: unknown, purpose: PhoneProofPurpose, expectedPhone?: string): Promise<{ phone: string; uid: string }> {
    const proven = await this.check(idToken);
    if (expectedPhone !== undefined && toEgyptE164(expectedPhone) !== proven.phone) throw invalidProof('OTHER_NUMBER');
    await this.spend(idToken as string, purpose);
    return proven;
  }
}


