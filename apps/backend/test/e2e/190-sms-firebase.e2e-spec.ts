/**
 * PD-034 (owner decisions 2026-12-11): SMS codes sent by Google Firebase. The client gets Google's signed proof (a Firebase ID token);
 * Hatly checks it (project, ≤ 5 minutes, phone sign-in, number, once only, one purpose) and acts. Google is replaced here by a fake
 * verifier that reads "fake.<phone>.<ageSeconds>.<provider>.<nonce>" — everything Hatly itself decides runs for real (database, Redis).
 *
 * Covered: every switch OFF by default and the request form as the fallback; customer / driver / store staff / Ops (+ authenticator)
 * reset; Admins refused; 5 resets a day; the reset pass (once, 10 minutes, this account); sign-out everywhere; wrong-password block
 * cleared; audit + "password changed" push; same answer before the code; bot trap; sign-up and "verify your phone" by proof with the
 * welcome voucher (V1/V2); V4 called = phone verified; V5 phone change clears the marks; V6 remove only where it works; V7 bulk;
 * admin reset clears Hatly's blocks; numbers stored as "010…" still match.
 */
import { randomUUID } from 'crypto';
import { bootWorld, World } from './support/world';
import { Scenario, expectData, nextPhone } from './support/actors';
import { Permission } from '../../src/modules/permissions/permission.enum';
import { FIREBASE_ID_TOKEN_VERIFIER, DecodedPhoneToken } from '../../src/modules/auth/sms/phone-proof.service';
import { hotp, base32Decode, timeStep } from '../../src/modules/auth/mfa/totp';

const fakeVerifier = {
  async verify(token: string): Promise<DecodedPhoneToken> {
    const [tag, phone, age, provider] = token.split('.');
    if (tag !== 'fake') throw new Error('not signed for this project');
    const now = Math.floor(Date.now() / 1000);
    return { uid: `fb-${phone}`, phoneNumber: phone, signInProvider: provider, authTime: now - Number(age), issuedAt: now - Number(age) };
  },
};
const proof = (phone: string, opts: { age?: number; provider?: string } = {}) =>
  `fake.${phone.startsWith('0') ? '+2' + phone : phone}.${opts.age ?? 10}.${opts.provider ?? 'phone'}.${randomUUID()}`;

describe('E2E — SMS codes by Firebase (PD-034)', () => {
  let world: World;
  let s: Scenario;
  const api = (method: 'get' | 'post' | 'patch', path: string, body?: unknown, token?: string) => world.api(method, path, { token, body });
  const code = (r: any) => r.body?.error?.details?.code;
  const reason = (r: any) => r.body?.error?.details?.reason;
  const allOn = async () => {
    for (const k of ['SMS_CUSTOMER_RESET_ENABLED', 'SMS_DRIVER_RESET_ENABLED', 'SMS_STORE_STAFF_RESET_ENABLED', 'SMS_OPS_STAFF_RESET_ENABLED']) await s.setConfig(k, true);
  };
  const allOff = async () => {
    await world.ds.query(`DELETE FROM business_config WHERE key LIKE 'SMS_%_ENABLED'`);
    await world.redis.flushdb();
  };

  beforeAll(async () => {
    world = await bootWorld({ overrides: [{ provide: FIREBASE_ID_TOKEN_VERIFIER, useValue: fakeVerifier }] });
    s = new Scenario(world);
  });
  afterAll(async () => {
    try {
      expect(world.unhandledServerErrors()).toEqual([]);
    } finally {
      await world.close();
    }
  });
  afterEach(allOff);

  it('every switch is OFF by default: options say so, and a reset by code points to the request form', async () => {
    expect(expectData<any>(await api('get', '/auth/sms/options'))).toEqual({ customerSignup: false, customerReset: false, driverReset: false, storeStaffReset: false, opsStaffReset: false, web: null });
    const c = await s.customer('Switch Off');
    const r = await api('post', '/auth/password-reset/sms/start', { accountType: 'CUSTOMER', firebaseIdToken: proof(c.phone) });
    expect(r.status).toBe(403);
    expect([code(r), reason(r)]).toEqual(['USE_REQUEST_FORM', 'SMS_RESET_OFF']);
    // the request form still works (the fallback)
    expect((await api('post', '/auth/password-reset/request', { phone: c.phone, accountType: 'CUSTOMER' })).status).toBe(202);
  });

  it('customer reset: proof -> pass -> new password; signed out everywhere, block cleared, audited, push queued; pass and proof work once', async () => {
    await allOn();
    const c = await s.customer('Reset Me');
    // a wrong-password block first
    for (let i = 0; i < 10; i++) await api('post', '/auth/customer/password/login', { phone: c.phone, password: 'wrong-password' });
    expect((await api('post', '/auth/customer/password/login', { phone: c.phone, password: c.password })).status).toBe(429);

    const token = proof(c.phone);
    const started = expectData<any>(await api('post', '/auth/password-reset/sms/start', { accountType: 'CUSTOMER', firebaseIdToken: token }));
    expect(started).toMatchObject({ expiresInSeconds: 600, passwordRule: 'BASIC' });
    // the same proof again: spent
    const again = await api('post', '/auth/password-reset/sms/start', { accountType: 'CUSTOMER', firebaseIdToken: token });
    expect([again.status, code(again), reason(again)]).toEqual([401, 'SMS_PROOF_INVALID', 'ALREADY_USED']);

    expect(code(await api('post', '/auth/password-reset/sms/complete', { resetToken: started.resetToken, newPassword: 'short' }))).toBe('WEAK_PASSWORD');
    // a refused password spends the pass too (one use): start again
    const second = expectData<any>(await api('post', '/auth/password-reset/sms/start', { accountType: 'CUSTOMER', firebaseIdToken: proof(c.phone) }));
    expect((await api('post', '/auth/password-reset/sms/complete', { resetToken: second.resetToken, newPassword: 'Brand-New-1' })).status).toBe(200);
    expect(code(await api('post', '/auth/password-reset/sms/complete', { resetToken: second.resetToken, newPassword: 'Brand-New-2' }))).toBe('RESET_PASS_INVALID');

    expect((await api('post', '/auth/refresh', { refreshToken: c.refreshToken })).status).toBe(401); // signed out everywhere
    expect((await api('get', '/auth/customer/me', undefined, c.accessToken)).status).toBe(401);
    expect((await api('post', '/auth/customer/password/login', { phone: c.phone, password: 'Brand-New-1' })).status).toBe(200); // block cleared
    const [audit] = await world.ds.query(`SELECT action, actor_user_id FROM admin_audit_logs WHERE action = 'user.password_reset_by_sms' AND target_id = $1`, [c.id]);
    expect(audit.actor_user_id).toBe(c.id);
    const [push] = await world.ds.query(`SELECT category, data FROM notification_outbox WHERE recipient_user_id = $1 AND category = 'ACCOUNT_SECURITY'`, [c.id]);
    expect(push.data).toMatchObject({ type: 'PASSWORD_CHANGED' });
  });

  it('Google-side checks: too old, not phone sign-in, foreign number, not signed for us — all refused', async () => {
    await allOn();
    const c = await s.customer('Old Proof');
    const r1 = await api('post', '/auth/password-reset/sms/start', { accountType: 'CUSTOMER', firebaseIdToken: proof(c.phone, { age: 301 }) });
    expect(reason(r1)).toBe('TOO_OLD');
    const r2 = await api('post', '/auth/password-reset/sms/start', { accountType: 'CUSTOMER', firebaseIdToken: proof(c.phone, { provider: 'password' }) });
    expect(reason(r2)).toBe('NOT_PHONE_SIGN_IN');
    const r3 = await api('post', '/auth/password-reset/sms/start', { accountType: 'CUSTOMER', firebaseIdToken: `fake.+447700900123.10.phone.${randomUUID()}` });
    expect(reason(r3)).toBe('NOT_EGYPTIAN_NUMBER');
    const r4 = await api('post', '/auth/password-reset/sms/start', { accountType: 'CUSTOMER', firebaseIdToken: `other.${c.phone}.10.phone.${randomUUID()}` });
    expect(reason(r4)).toBe('NOT_SIGNED_FOR_PROJECT');
  });

  it('after the code we may say "no account"; 5 resets a day per number, then the request form', async () => {
    await allOn();
    const none = await api('post', '/auth/password-reset/sms/start', { accountType: 'CUSTOMER', firebaseIdToken: proof(nextPhone()) });
    expect([none.status, code(none)]).toEqual([404, 'NO_ACCOUNT']);
    const c = await s.customer('Daily Limit');
    for (let i = 0; i < 5; i++) expect((await api('post', '/auth/password-reset/sms/start', { accountType: 'CUSTOMER', firebaseIdToken: proof(c.phone) })).status).toBe(200);
    const sixth = await api('post', '/auth/password-reset/sms/start', { accountType: 'CUSTOMER', firebaseIdToken: proof(c.phone) });
    expect([sixth.status, code(sixth), reason(sixth)]).toEqual([429, 'USE_REQUEST_FORM', 'DAILY_LIMIT']);

    // admin "Reset password" clears Hatly's own blocks, including today's count
    const sa = await s.superAdmin();
    expect((await api('post', `/admin/customers/${c.id}/reset-password`, { newPassword: 'Temp-Pass-123' }, sa.accessToken)).status).toBeLessThan(300);
    expect((await api('post', '/auth/password-reset/sms/start', { accountType: 'CUSTOMER', firebaseIdToken: proof(c.phone) })).status).toBe(200);
  });

  it('driver stored as "010…" is found from Google\'s "+2010…"; each kind needs its own switch', async () => {
    const d = await s.driver({ lat: 30.42, lng: 31.56, fullName: 'Old Format Driver' });
    const [{ phone }] = await world.ds.query(`SELECT phone FROM users WHERE id = $1`, [d.id]);
    const national = '0' + phone.slice(3);
    await world.ds.query(`UPDATE users SET phone = $2 WHERE id = $1`, [d.id, national]);
    await s.setConfig('SMS_CUSTOMER_RESET_ENABLED', true);
    expect(reason(await api('post', '/auth/password-reset/sms/start', { accountType: 'DRIVER', firebaseIdToken: proof(phone) }))).toBe('SMS_RESET_OFF');
    await s.setConfig('SMS_DRIVER_RESET_ENABLED', true);
    const started = expectData<any>(await api('post', '/auth/password-reset/sms/start', { accountType: 'DRIVER', firebaseIdToken: proof(phone) }));
    expect((await api('post', '/auth/password-reset/sms/complete', { resetToken: started.resetToken, newPassword: 'Driver-New-1' })).status).toBe(200);
    expect((await api('post', '/auth/driver/login', { phone, password: 'Driver-New-1' })).status).toBe(200); // either form signs in
  });

  it('panel: store staff by code; Admins / Super Admin use the request form; Ops staff need their authenticator', async () => {
    await allOn();
    const area = await s.serviceArea();
    const vendor = await s.vendor({ serviceAreaId: area.id, lat: area.lat, lng: area.lng });
    const st = expectData<any>(await api('post', '/auth/password-reset/sms/start', { accountType: 'DASHBOARD', firebaseIdToken: proof(vendor.manager.phone) }));
    expect(st.passwordRule).toBe('STAFF');
    expect(code(await api('post', '/auth/password-reset/sms/complete', { resetToken: st.resetToken, newPassword: 'short1' }))).toBeDefined();

    const admin = await s.admin([Permission.VIEW_ORDERS], 'Plain Admin');
    expect(reason(await api('post', '/auth/password-reset/sms/start', { accountType: 'DASHBOARD', firebaseIdToken: proof(admin.phone) }))).toBe('ADMINS_USE_REQUEST_FORM');
    const sa = await s.superAdmin();
    expect(reason(await api('post', '/auth/password-reset/sms/start', { accountType: 'DASHBOARD', firebaseIdToken: proof(sa.phone) }))).toBe('ADMINS_USE_REQUEST_FORM');

    const ops = await s.admin([Permission.VIEW_ORDERS], 'Ops Team Member');
    await world.ds.query(`UPDATE users SET staff_level = 'OPS_TEAM' WHERE id = $1`, [ops.id]);
    expect(reason(await api('post', '/auth/password-reset/sms/start', { accountType: 'DASHBOARD', firebaseIdToken: proof(ops.phone) }))).toBe('NO_AUTHENTICATOR');
    const setup = expectData<any>(await api('post', '/auth/mfa/setup', undefined, ops.accessToken));
    const totp = (offset = 0) => hotp(base32Decode(setup.secret), timeStep(Date.now()) + offset);
    expectData<any>(await api('post', '/auth/mfa/enable', { code: totp() }, ops.accessToken));
    const token = proof(ops.phone);
    const ask = await api('post', '/auth/password-reset/sms/start', { accountType: 'DASHBOARD', firebaseIdToken: token });
    expect([ask.status, code(ask)]).toEqual([401, 'MFA_REQUIRED']);
    // the same proof, now with the authenticator code (the proof was not spent by the question)
    const ok = expectData<any>(await api('post', '/auth/password-reset/sms/start', { accountType: 'DASHBOARD', firebaseIdToken: token, mfaCode: totp(1) }));
    expect((await api('post', '/auth/password-reset/sms/complete', { resetToken: ok.resetToken, newPassword: 'Ops-Strong-Pass-1' })).status).toBe(200);
  });

  it('bot trap: a filled hidden field gets "done" and nothing happens', async () => {
    await allOn();
    const c = await s.customer('Bot Trap');
    const r = await api('post', '/auth/password-reset/request', { phone: c.phone, accountType: 'CUSTOMER', website: 'http://spam' });
    expect(r.status).toBe(202);
    expect((await world.ds.query(`SELECT 1 FROM password_reset_requests WHERE user_id = $1`, [c.id])).length).toBe(0);
    const phone = nextPhone();
    const reg = await api('post', '/auth/customer/password/register', { phone, fullName: 'Bot', password: 'password123', website: 'x', firebaseIdToken: proof(phone) });
    expect(expectData<any>(reg)).toEqual({ status: 'done' });
    expect((await world.ds.query(`SELECT 1 FROM users WHERE phone = $1`, [phone])).length).toBe(0);
  });

  it('sign-up by proof: phone verified by SMS, device recorded first, welcome voucher given; without a proof refused', async () => {
    await s.setConfig('CUSTOMER_OTP_ENABLED', false);
    await s.setConfig('SMS_CUSTOMER_SIGNUP_ENABLED', true);
    const sa = await s.superAdmin();
    const day = 86_400_000;
    const promo = expectData<any>(await api('post', '/admin/promotions', {
      name: 'Welcome SMS', nameAr: 'ترحيب', kind: 'VOUCHER', target: 'ITEMS', discountType: 'FIXED', discountValue: 2000, scopeType: 'ALL', stackable: true,
      autoIssue: 'ON_VERIFICATION', maxCodes: 5, startsAt: new Date(Date.now() - day).toISOString(), endsAt: new Date(Date.now() + 30 * day).toISOString(),
    }, sa.accessToken), 201);
    const phone = nextPhone();
    const missing = await api('post', '/auth/customer/password/register', { phone, fullName: 'No Proof', password: 'password123' });
    expect(code(missing)).toBe('PHONE_VERIFICATION_REQUIRED');
    const reg = await world.api('post', '/auth/customer/password/register', { body: { phone, fullName: 'With Proof', password: 'password123', firebaseIdToken: proof(phone) }, headers: { 'x-hatly-device': 'device-abcdef123456' } } as any);
    expect(reg.status).toBe(200);
    const [u] = await world.ds.query(`SELECT id, is_phone_verified, phone_verified_via FROM users WHERE phone = $1`, [phone]);
    expect(u).toMatchObject({ is_phone_verified: true, phone_verified_via: 'SMS' });
    {
      const codes = await world.ds.query(`SELECT issued_device_hash FROM promotion_codes WHERE assigned_customer_id = $1`, [u.id]);
      expect(codes.length).toBe(1);
      expect(codes[0].issued_device_hash).toBeTruthy(); // V2: the device was known when the voucher was given
    }
    await s.setConfig('CUSTOMER_OTP_ENABLED', true);
  });

  it('verify your phone by proof: own number only', async () => {
    const c = await s.unverifiedCustomer('Verify Later');
    await s.setConfig('SMS_CUSTOMER_SIGNUP_ENABLED', true);
    const me = expectData<any>(await api('get', '/auth/customer/me', undefined, c.accessToken));
    expect(me).toMatchObject({ isPhoneVerified: false, smsVerificationAvailable: true, phone: expect.stringMatching(/^\+20/) });
    const other = await api('post', '/auth/customer/verify-phone/firebase', { firebaseIdToken: proof(nextPhone()) }, c.accessToken);
    expect(reason(other)).toBe('OTHER_NUMBER');
    const ok = expectData<any>(await api('post', '/auth/customer/verify-phone/firebase', { firebaseIdToken: proof(c.phone) }, c.accessToken));
    expect(ok.isPhoneVerified).toBe(true);
    expect(expectData<any>(await api('get', '/auth/customer/me', undefined, c.accessToken)).isPhoneVerified).toBe(true);
  });

  it('Verify sign-ups: called = phone verified, in person = deals only, SMS cannot be removed, bulk summary, phone change clears marks', async () => {
    const desk = await s.admin([Permission.MANAGE_CUSTOMERS], 'Verify Desk');
    const called = await s.unverifiedCustomer('Called');
    const met = await s.unverifiedCustomer('Met');
    expectData<any>(await api('post', `/admin/customers/${called.id}/promo-verification`, { method: 'OPS_CALL' }, desk.accessToken), 201);
    expectData<any>(await api('post', `/admin/customers/${met.id}/promo-verification`, { method: 'FIELD_SALES' }, desk.accessToken), 201);
    const rows = await world.ds.query(`SELECT id, is_phone_verified, phone_verified_via FROM users WHERE id = ANY($1)`, [[called.id, met.id]]);
    expect(rows.find((r: any) => r.id === called.id)).toMatchObject({ is_phone_verified: true, phone_verified_via: 'OPS_CALL' });
    expect(rows.find((r: any) => r.id === met.id)).toMatchObject({ is_phone_verified: false });

    const verifiedList = expectData<any[]>(await api('get', '/admin/customers/promo-verification?status=VERIFIED&limit=100', undefined, desk.accessToken));
    expect(verifiedList.find((r) => r.id === called.id)).toMatchObject({ verifiedBy: 'OPS_CALL', canRemoveVerification: true });

    // removing the call also removes the phone mark it set
    expectData<any>(await api('post', `/admin/customers/${called.id}/promo-verification`, { verified: false }, desk.accessToken), 201);
    expect((await world.ds.query(`SELECT is_phone_verified FROM users WHERE id = $1`, [called.id]))[0].is_phone_verified).toBe(false);

    // an SMS-verified customer cannot be "removed"
    const sms = await s.unverifiedCustomer('By Sms');
    await world.ds.query(`UPDATE users SET is_phone_verified = true, phone_verified_via = 'SMS' WHERE id = $1`, [sms.id]);
    const refused = await api('post', `/admin/customers/${sms.id}/promo-verification`, { verified: false }, desk.accessToken);
    expect([refused.status, code(refused)]).toEqual([409, 'VERIFIED_BY_SMS']);

    // V7 bulk: each on its own; already verified is skipped with a reason
    const a = await s.unverifiedCustomer('Bulk A');
    const b = await s.unverifiedCustomer('Bulk B');
    const bulk = expectData<any>(await api('post', '/admin/customers/promo-verification/bulk', { ids: [a.id, b.id, sms.id, randomUUID()], method: 'OPS_CALL' }, desk.accessToken), 201);
    expect(bulk.verified).toBe(2);
    expect(bulk.skipped.map((x: any) => x.reason).sort()).toEqual(['ALREADY_VERIFIED', 'NOT_FOUND']);
    const audits = await world.ds.query(`SELECT target_id, actor_user_id FROM admin_audit_logs WHERE action = 'customer.signup_verified' AND target_id = ANY($1)`, [[a.id, b.id]]);
    expect(audits.length).toBe(2);
    expect(audits.every((x: any) => x.actor_user_id === desk.id)).toBe(true);
    expect((await api('post', '/admin/customers/promo-verification/bulk', { ids: Array.from({ length: 101 }, () => randomUUID()) }, desk.accessToken)).status).toBe(400);

    // V5: a new sign-in number clears both marks
    const sa = await s.superAdmin();
    const r = await api('patch', `/admin/customers/${a.id}/profile`, { phone: nextPhone() }, sa.accessToken);
    expect(r.status).toBeLessThan(300);
    const [after] = await world.ds.query(`SELECT is_phone_verified, phone_verified_via, promo_verified_at FROM users WHERE id = $1`, [a.id]);
    expect(after).toEqual({ is_phone_verified: false, phone_verified_via: null, promo_verified_at: null });
  });
});
