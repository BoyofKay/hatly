/**
 * PD-034 (owner decisions 2026-12-11): "Forgot password?" by an SMS code sent by Google Firebase, for store staff and Ops staff.
 *
 * The Firebase web SDK is loaded only when someone asks for a code (never on normal page loads). It shows Google's invisible
 * reCAPTCHA, texts the code, and after the code gives Google's signed proof; the panel sends only that proof to Hatly, which checks it
 * on the server, and signs out of Firebase straight away. The settings come from the server (`GET /auth/sms/options` → `web`); they
 * are public identifiers, not secrets.
 */
export interface FirebaseWebConfig { apiKey: string; appId: string; projectId: string; authDomain: string }

export type SmsCodeError = 'SMS_CODE_WRONG' | 'SMS_CODE_EXPIRED' | 'SMS_TOO_MANY' | 'SMS_UNAVAILABLE';

export class SmsCodeFailure extends Error {
  constructor(readonly code: SmsCodeError) { super(code); }
  /** SMS cannot work right now: show the request form. */
  get useRequestForm() { return this.code === 'SMS_UNAVAILABLE' || this.code === 'SMS_TOO_MANY'; }
}

export function mapFirebaseError(code: unknown): SmsCodeError {
  switch (code) {
    case 'auth/invalid-verification-code': return 'SMS_CODE_WRONG';
    case 'auth/code-expired': return 'SMS_CODE_EXPIRED';
    case 'auth/too-many-requests':
    case 'auth/quota-exceeded': return 'SMS_TOO_MANY';
    default: return 'SMS_UNAVAILABLE';
  }
}

/** Resend waits (owner brief): 60 s, then 120 s, then 300 s. */
export function resendWaitSeconds(codesSentSoFar: number): number {
  return codesSentSoFar <= 1 ? 60 : codesSentSoFar === 2 ? 120 : 300;
}

export interface SentCode { confirm(code: string): Promise<string> }

/** Texts a code to `e164` (+20…). `buttonId` is the element the invisible reCAPTCHA is attached to. */
export async function sendPanelSmsCode(config: FirebaseWebConfig, e164: string, lang: 'ar' | 'en', buttonId: string): Promise<SentCode> {
  try {
    const { initializeApp, getApps } = await import('firebase/app');
    const { getAuth, RecaptchaVerifier, signInWithPhoneNumber, signOut } = await import('firebase/auth');
    const app = getApps().find((a) => a.name === 'hatly-panel') ?? initializeApp(config, 'hatly-panel');
    const auth = getAuth(app);
    auth.languageCode = lang;
    const verifier = new RecaptchaVerifier(auth, buttonId, { size: 'invisible' });
    let result;
    try {
      result = await signInWithPhoneNumber(auth, e164, verifier);
    } finally {
      // A fresh reCAPTCHA for every send (a second send with the same one is refused by Google).
      try { verifier.clear(); } catch { /* already cleared */ }
    }
    return {
      async confirm(code: string) {
        try {
          const cred = await result.confirm(code.trim());
          return await cred.user.getIdToken(true);
        } catch (e) {
          throw new SmsCodeFailure(mapFirebaseError((e as { code?: string })?.code));
        } finally {
          await signOut(auth).catch(() => undefined);
        }
      },
    };
  } catch (e) {
    if (e instanceof SmsCodeFailure) throw e;
    throw new SmsCodeFailure(mapFirebaseError((e as { code?: string })?.code));
  }
}
