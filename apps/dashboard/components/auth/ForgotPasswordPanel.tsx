'use client';

import { useEffect, useRef, useState } from 'react';
import { PasswordVisibilityInput } from './PasswordVisibilityInput';
import { egyptPhoneForAuth } from '../../lib/auth/egypt-phone';
import { apiClient } from '../../lib/api/client';
import { apiErrorCode, apiErrorMessage } from '../../lib/api/errors';
import { useLang } from '../../lib/ui/lang';
import { FirebaseWebConfig, SentCode, SmsCodeFailure, resendWaitSeconds, sendPanelSmsCode } from '../../lib/auth/firebase-phone';

type Step = 'loading' | 'sms-phone' | 'sms-code' | 'sms-mfa' | 'sms-new' | 'ask' | 'enter' | 'done';

/**
 * "Forgot password?" on the panel sign-in page.
 *
 * PD-034 (owner decisions 2026-12-11): while a Settings switch is on, store staff (switch "Store staff reset by SMS code") and Ops
 * team / Ops supervisors (switch "Ops reset by SMS code", plus their authenticator code) get a code by SMS from Google Firebase (with
 * Google's reCAPTCHA), then set a new password with a 10-minute, one-use reset pass. Admins and the Super Admin always use the request
 * form. The request form stays for everyone: it opens by itself when SMS is off or fails, after 5 resets in a day, and from "No access to
 * this phone?".
 *
 * Request form (owner decision 2026-11-23):
 *  1. Send a request (your phone). Someone above you calls you and gives you a temporary password (valid 60 minutes, 5 tries).
 *  2. On this same panel type it with your new password. Or Cancel and sign in with your old password — it keeps working until then.
 */
export function ForgotPasswordPanel({ phone: initialPhone, onClose }: { phone: string; onClose: () => void }) {
  const { t, locale } = useLang();
  const [step, setStep] = useState<Step>('loading');
  const [phone, setPhone] = useState(initialPhone);
  const [temp, setTemp] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [website, setWebsite] = useState(''); // hidden bot-trap field: people never see it
  // PD-034 SMS code path.
  const [web, setWeb] = useState<FirebaseWebConfig | null>(null);
  const [code, setCode] = useState('');
  const [mfa, setMfa] = useState('');
  const [wait, setWait] = useState(0);
  const [staffRule, setStaffRule] = useState(true);
  const sentRef = useRef<SentCode | null>(null);
  const proofRef = useRef<string | null>(null);
  const resetRef = useRef<string | null>(null);
  const codesSent = useRef(0);
  const input = 'mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-hatly-orange focus:outline-none';

  useEffect(() => {
    let alive = true;
    apiClient
      .get('/auth/sms/options')
      .then((res) => {
        const o = res.data?.data;
        if (!alive) return;
        if (o?.web && (o.storeStaffReset || o.opsStaffReset)) {
          setWeb(o.web as FirebaseWebConfig);
          setStep('sms-phone');
        } else setStep('ask');
      })
      .catch(() => alive && setStep('ask'));
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (wait <= 0) return;
    const id = setTimeout(() => setWait((w) => Math.max(0, w - 1)), 1000);
    return () => clearTimeout(id);
  }, [wait]);

  const openRequestForm = (why?: string) => {
    sentRef.current = null; proofRef.current = null; resetRef.current = null;
    setBusy(false); setError(why ?? null); setStep('ask');
  };

  const smsText = (c: string) =>
    c === 'SMS_CODE_WRONG' ? t('The code is not correct. Check the SMS and try again.', 'الرمز غير صحيح. راجع الرسالة وحاول مرة أخرى.')
      : c === 'SMS_CODE_EXPIRED' ? t('The code has expired. Send a new code.', 'انتهت صلاحية الرمز. اطلب رمزًا جديدًا.')
        : t('We could not confirm your number. Send a new code and try again.', 'لم نتمكن من تأكيد رقمك. اطلب رمزًا جديدًا وحاول مرة أخرى.');
  const smsFailed = () => t('We could not send the SMS code. Please use the request form below.', 'لم نتمكن من إرسال رمز SMS. من فضلك استخدم نموذج الطلب بالأسفل.');

  const sendCode = async () => {
    const e164 = egyptPhoneForAuth(phone);
    if (!e164 || !e164.startsWith('+20')) { setError(t('Enter your phone number.', 'أدخل رقم هاتفك.')); return; }
    if (!web || busy || wait > 0) return;
    setBusy(true); setError(null);
    try {
      sentRef.current = await sendPanelSmsCode(web, e164, locale === 'ar' ? 'ar' : 'en', 'fp-sms-send');
      codesSent.current += 1;
      setCode(''); setWait(resendWaitSeconds(codesSent.current)); setStep('sms-code');
    } catch (e) {
      if (e instanceof SmsCodeFailure && !e.useRequestForm) setError(smsText(e.code));
      else openRequestForm(smsFailed());
    } finally { setBusy(false); }
  };

  /** Sends Google's proof (and the authenticator code for Ops staff) to Hatly: a reset pass, or why not. */
  const startReset = async (mfaCode?: string) => {
    const proof = proofRef.current;
    if (!proof) return;
    setBusy(true); setError(null);
    try {
      const res = await apiClient.post('/auth/password-reset/sms/start', {
        accountType: 'DASHBOARD', firebaseIdToken: proof, ...(mfaCode ? { mfaCode } : {}), ...(website ? { website } : {}),
      });
      const data = res.data?.data;
      if (!data?.resetToken) { openRequestForm(); return; } // bot trap answered "done"
      resetRef.current = data.resetToken;
      setStaffRule(data.passwordRule !== 'BASIC');
      setStep('sms-new');
    } catch (e) {
      const c = apiErrorCode(e);
      const reason = (e as any)?.response?.data?.error?.details?.reason;
      if (c === 'MFA_REQUIRED') { setStep('sms-mfa'); return; }
      if (c === 'USE_REQUEST_FORM') {
        openRequestForm(reason === 'ADMINS_USE_REQUEST_FORM'
          ? t('Admins reset their password with the request form below.', 'المسؤولون يعيدون تعيين كلمة المرور بنموذج الطلب بالأسفل.')
          : reason === 'NO_AUTHENTICATOR'
            ? t('Your account has no authenticator app set up. Please use the request form below.', 'لا يوجد تطبيق مصادقة مفعّل لحسابك. من فضلك استخدم نموذج الطلب بالأسفل.')
            : t('Please use the request form below. The Hatly team will help you.', 'من فضلك استخدم نموذج الطلب بالأسفل وسيساعدك فريق هاتلي.'));
        return;
      }
      if (c === 'MFA_CODE_INVALID') {
        setError(t('The authenticator code is not correct.', 'رمز تطبيق المصادقة غير صحيح.'));
        return;
      }
      if (c === 'TOO_MANY_REQUESTS' || c === 'TOO_MANY_FAILED_LOGINS') {
        setError(apiErrorMessage(e, t('Too many tries. Please wait a few minutes.', 'محاولات كثيرة. انتظر بضع دقائق.')));
        return;
      }
      proofRef.current = null;
      setStep('sms-phone');
      setError(c === 'NO_ACCOUNT' ? t('There is no panel account with this number.', 'لا يوجد حساب في لوحة التحكم بهذا الرقم.') : smsText(String(c)));
    } finally { setBusy(false); }
  };

  const confirmCode = async (value: string) => {
    const sent = sentRef.current;
    if (!sent || busy) return;
    setBusy(true); setError(null);
    try {
      proofRef.current = await sent.confirm(value);
      setBusy(false);
      await startReset();
    } catch (e) {
      setBusy(false);
      if (e instanceof SmsCodeFailure && !e.useRequestForm) setError(smsText(e.code));
      else openRequestForm(smsFailed());
    }
  };

  const completeSms = async () => {
    if (next !== confirm) { setError(t('The two new passwords do not match.', 'كلمتا المرور الجديدتان غير متطابقتين.')); return; }
    const token = resetRef.current;
    if (!token) { setStep('sms-phone'); return; }
    setBusy(true); setError(null);
    try {
      await apiClient.post('/auth/password-reset/sms/complete', { resetToken: token, newPassword: next });
      resetRef.current = null;
      setStep('done');
    } catch (e) {
      if (apiErrorCode(e) === 'RESET_PASS_INVALID') {
        resetRef.current = null; proofRef.current = null; setStep('sms-phone');
        setError(t('This step has expired (10 minutes). Start again.', 'انتهت مهلة هذه الخطوة (10 دقائق). ابدأ من جديد.'));
      } else setError(apiErrorMessage(e, t('Could not change the password.', 'تعذّر تغيير كلمة المرور.')));
    } finally { setBusy(false); }
  };

  const ask = async () => {
    if (!egyptPhoneForAuth(phone)) { setError(t('Enter your phone number.', 'أدخل رقم هاتفك.')); return; }
    setBusy(true); setError(null);
    try {
      await apiClient.post('/auth/password-reset/request', { phone: egyptPhoneForAuth(phone) ?? phone.trim(), accountType: 'DASHBOARD', ...(website ? { website } : {}) });
      setInfo(t('Request sent. Your manager will call you with a temporary password (valid 60 minutes).', 'تم إرسال الطلب. سيتصل بك مديرك ويعطيك كلمة مرور مؤقتة (صالحة 60 دقيقة).'));
      setStep('enter');
    } catch (e) {
      setError(apiErrorMessage(e, t('Could not send the request.', 'تعذّر إرسال الطلب.')));
    } finally { setBusy(false); }
  };

  const complete = async () => {
    if (next !== confirm) { setError(t('The two new passwords do not match.', 'كلمتا المرور الجديدتان غير متطابقتين.')); return; }
    setBusy(true); setError(null);
    try {
      await apiClient.post('/auth/password-reset/complete', { phone: egyptPhoneForAuth(phone) ?? phone.trim(), tempPassword: temp.trim(), newPassword: next, accountType: 'DASHBOARD' });
      setStep('done');
    } catch (e: any) {
      const code = apiErrorCode(e);
      const left = e?.response?.data?.error?.details?.attemptsLeft;
      setError(
        code === 'TEMP_PASSWORD_INVALID'
          ? t(`The temporary password is not correct (or not given yet).${left ? ` ${left} tries left.` : ''}`, `كلمة المرور المؤقتة غير صحيحة (أو لم تُعطَ بعد).${left ? ` متبقٍ ${left} محاولات.` : ''}`)
          : code === 'TEMP_PASSWORD_EXPIRED'
            ? t('The temporary password has expired. Send a new request.', 'انتهت صلاحية كلمة المرور المؤقتة. أرسل طلبًا جديدًا.')
            : code === 'TEMP_PASSWORD_LOCKED'
              ? t('Too many wrong tries. Send a new request.', 'محاولات خاطئة كثيرة. أرسل طلبًا جديدًا.')
              : apiErrorMessage(e, t('Could not change the password.', 'تعذّر تغيير كلمة المرور.')),
      );
      if (code === 'TEMP_PASSWORD_EXPIRED' || code === 'TEMP_PASSWORD_LOCKED') setStep('ask');
    } finally { setBusy(false); }
  };

  const smsStep = step === 'sms-phone' || step === 'sms-code' || step === 'sms-mfa' || step === 'sms-new';
  const newPasswordFields = (
    <>
      <div>
        <label htmlFor="fp-new" className="block text-xs font-medium text-gray-700">
          {staffRule ? t('New password (10+ characters, a letter and a digit)', 'كلمة المرور الجديدة (10 أحرف أو أكثر بها حرف ورقم)') : t('New password (8+ characters)', 'كلمة المرور الجديدة (8 أحرف أو أكثر)')}
        </label>
        <PasswordVisibilityInput id="fp-new" dir="ltr" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" className={input} />
      </div>
      <div>
        <label htmlFor="fp-confirm" className="block text-xs font-medium text-gray-700">{t('Repeat the new password', 'أعد كتابة كلمة المرور الجديدة')}</label>
        <PasswordVisibilityInput id="fp-confirm" dir="ltr" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" className={input} />
      </div>
    </>
  );

  return (
    <div className="space-y-3 rounded-xl border border-orange-200 bg-orange-50 px-3.5 py-3 text-sm text-gray-800" data-testid="forgot-panel">
      {/* Hidden bot-trap field: off-screen, not focusable, not read out. Only automated form fillers type into it. */}
      <div aria-hidden="true" style={{ position: 'absolute', left: '-10000px', width: 1, height: 1, overflow: 'hidden' }}>
        <label htmlFor="fp-website">Website</label>
        <input id="fp-website" name="website" type="text" tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} />
      </div>
      {step === 'done' ? (
        <>
          <p className="font-medium text-green-800" role="status">{t('Your password was changed. Sign in with it now.', 'تم تغيير كلمة المرور. ادخل بها الآن.')}</p>
          <button type="button" onClick={onClose} className="text-sm font-medium text-hatly-orange hover:underline">{t('Back to sign in', 'العودة لتسجيل الدخول')}</button>
        </>
      ) : step === 'loading' ? (
        <p className="text-xs text-gray-600" role="status">{t('Loading…', 'جارٍ التحميل…')}</p>
      ) : (
        <>
          <p className="font-medium text-gray-900">{t('Forgot your password?', 'نسيت كلمة المرور؟')}</p>
          {step !== 'sms-new' && step !== 'sms-mfa' && (
            <div>
              <label htmlFor="fp-phone" className="block text-xs font-medium text-gray-700">{t('Phone number', 'رقم الهاتف')}</label>
              <input id="fp-phone" dir="ltr" inputMode="tel" value={phone} disabled={step === 'sms-code'} onChange={(e) => setPhone(e.target.value)} className={input} />
            </div>
          )}
          {step === 'sms-phone' && (
            <>
              <p className="text-xs text-gray-600">{t('We will send a code by SMS to this number. Admins use the request form.', 'سنرسل رمزًا برسالة SMS إلى هذا الرقم. المسؤولون يستخدمون نموذج الطلب.')}</p>
              <button id="fp-sms-send" type="button" disabled={busy} onClick={() => void sendCode()} data-testid="fp-sms-send" className="rounded-lg bg-hatly-orange px-3 py-2 text-sm font-medium text-white disabled:opacity-50">{t('Send code', 'إرسال الرمز')}</button>
            </>
          )}
          {step === 'sms-code' && (
            <>
              <div>
                <label htmlFor="fp-code" className="block text-xs font-medium text-gray-700">{t('6-digit code from the SMS', 'الرمز من الرسالة (6 أرقام)')}</label>
                <input id="fp-code" dir="ltr" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code}
                  onChange={(e) => { const v = e.target.value.replace(/\D/g, '').slice(0, 6); setCode(v); if (v.length === 6) void confirmCode(v); }}
                  className={input} data-testid="fp-sms-code" />
              </div>
              {wait > 0
                ? <p className="text-xs text-gray-600">{t(`Resend code in ${wait}s`, `يمكنك إعادة الإرسال بعد ${wait} ثانية`)}</p>
                : <button id="fp-sms-send" type="button" disabled={busy} onClick={() => void sendCode()} className="text-xs font-medium text-hatly-orange hover:underline">{t('Resend code', 'إعادة إرسال الرمز')}</button>}
            </>
          )}
          {step === 'sms-mfa' && (
            <>
              <div>
                <label htmlFor="fp-mfa" className="block text-xs font-medium text-gray-700">{t('Code from your authenticator app (or a recovery code)', 'الرمز من تطبيق المصادقة (أو رمز استرداد)')}</label>
                <input id="fp-mfa" dir="ltr" inputMode="numeric" autoComplete="one-time-code" value={mfa} onChange={(e) => setMfa(e.target.value.trim())} className={input} data-testid="fp-mfa" />
              </div>
              <button type="button" disabled={busy || mfa.length < 6} onClick={() => void startReset(mfa)} className="rounded-lg bg-hatly-orange px-3 py-2 text-sm font-medium text-white disabled:opacity-50">{t('Continue', 'متابعة')}</button>
            </>
          )}
          {step === 'sms-new' && (
            <>
              <p className="text-xs text-gray-700">{t('Your number is confirmed. Choose a new password. You will be signed out on all your devices.', 'تم التأكد من رقمك. اختر كلمة مرور جديدة. سيتم تسجيل خروجك من كل أجهزتك.')}</p>
              {newPasswordFields}
              <button type="button" disabled={busy || !next} onClick={() => void completeSms()} data-testid="fp-sms-complete" className="rounded-lg bg-hatly-orange px-3 py-2 text-sm font-medium text-white disabled:opacity-50">{t('Change password', 'تغيير كلمة المرور')}</button>
            </>
          )}
          {step === 'ask' && (
            <>
              <p className="text-xs text-gray-600">{t('Send a request. Someone above you will call you and give you a temporary password.', 'أرسل طلبًا. سيتصل بك شخص أعلى منك ويعطيك كلمة مرور مؤقتة.')}</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={busy} onClick={() => void ask()} data-testid="fp-send" className="rounded-lg bg-hatly-orange px-3 py-2 text-sm font-medium text-white disabled:opacity-50">{t('Send request', 'إرسال الطلب')}</button>
                <button type="button" onClick={() => { setError(null); setStep('enter'); }} className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm">{t('I already have a temporary password', 'لدي كلمة مرور مؤقتة')}</button>
              </div>
            </>
          )}
          {step === 'enter' && (
            <>
              {info && <p className="text-xs text-gray-700" role="status">{info}</p>}
              <div>
                <label htmlFor="fp-temp" className="block text-xs font-medium text-gray-700">{t('Temporary password', 'كلمة المرور المؤقتة')}</label>
                <PasswordVisibilityInput id="fp-temp" dir="ltr" value={temp} onChange={(e) => setTemp(e.target.value)} autoComplete="current-password" className={input} />
              </div>
              {newPasswordFields}
              <button type="button" disabled={busy || !temp || !next} onClick={() => void complete()} data-testid="fp-complete" className="rounded-lg bg-hatly-orange px-3 py-2 text-sm font-medium text-white disabled:opacity-50">{t('Change password', 'تغيير كلمة المرور')}</button>
            </>
          )}
          {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">{error}</p>}
          {smsStep && step !== 'sms-new' && (
            <button type="button" onClick={() => openRequestForm()} data-testid="fp-no-access" className="block text-xs text-gray-700 hover:underline">{t("Can't get the SMS on this number?", 'لا تصلك الرسالة على هذا الرقم؟')}</button>
          )}
          <button type="button" onClick={onClose} className="block text-xs text-gray-600 hover:underline">{t('Cancel — I remember my password', 'إلغاء — أتذكر كلمة المرور')}</button>
        </>
      )}
    </div>
  );
}
