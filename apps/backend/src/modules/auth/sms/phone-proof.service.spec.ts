import { ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { PhoneProofService } from './phone-proof.service';

describe('PhoneProofService (PD-034)', () => {
  const now = Date.parse('2026-12-11T10:00:00Z');
  const sec = Math.floor(now / 1000);
  const verifier = (over: Partial<{ phoneNumber: string; signInProvider: string; authTime: number }> = {}) => ({
    verify: jest.fn(async () => ({ uid: 'u', phoneNumber: '+201012345678', signInProvider: 'phone', authTime: sec - 30, issuedAt: sec - 30, ...over })),
  });
  const redis = (spent: string | null = null) => ({ get: jest.fn(async () => spent), set: jest.fn(async () => 'OK') });
  const token = 'x'.repeat(40);

  it('accepts a fresh phone proof and returns the +20 number', async () => {
    const svc = new PhoneProofService(verifier() as any, redis() as any);
    await expect(svc.check(token, now)).resolves.toEqual({ phone: '+201012345678', uid: 'u' });
  });

  it.each([
    ['older than 5 minutes', { authTime: sec - 301 }, 'TOO_OLD'],
    ['from the future', { authTime: sec + 120 }, 'TOO_OLD'],
    ['not phone sign-in', { signInProvider: 'google.com' }, 'NOT_PHONE_SIGN_IN'],
    ['a foreign number', { phoneNumber: '+447700900123' }, 'NOT_EGYPTIAN_NUMBER'],
  ])('refuses a proof %s', async (_label, over, reason) => {
    const svc = new PhoneProofService(verifier(over) as any, redis() as any);
    await expect(svc.check(token, now)).rejects.toMatchObject({ response: { details: { reason } } });
  });

  it('refuses a token Google did not sign for us, and a malformed one', async () => {
    const bad = { verify: jest.fn(async () => { throw new Error('bad signature'); }) };
    await expect(new PhoneProofService(bad as any, redis() as any).check(token, now)).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(new PhoneProofService(verifier() as any, redis() as any).check('short', now)).rejects.toMatchObject({ response: { details: { reason: 'MALFORMED' } } });
  });

  it('a spent proof is refused; spending is atomic (SET NX)', async () => {
    await expect(new PhoneProofService(verifier() as any, redis('RESET') as any).check(token, now)).rejects.toMatchObject({ response: { details: { reason: 'ALREADY_USED' } } });
    const r = { get: jest.fn(async () => null), set: jest.fn(async () => null) };
    await expect(new PhoneProofService(verifier() as any, r as any).spend(token, 'SIGNUP')).rejects.toMatchObject({ response: { details: { reason: 'ALREADY_USED' } } });
    expect(r.set).toHaveBeenCalledWith(expect.stringMatching(/^sms-proof:[0-9a-f]{64}$/), 'SIGNUP', 'EX', expect.any(Number), 'NX');
  });

  it('fails CLOSED when Redis is down (cannot promise "once only")', async () => {
    const r = { get: jest.fn(async () => { throw new Error('down'); }), set: jest.fn() };
    await expect(new PhoneProofService(verifier() as any, r as any).check(token, now)).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('consume refuses a proof for another number (any stored form compares equal)', async () => {
    const fresh = () => verifier({ authTime: Math.floor(Date.now() / 1000) - 5 });
    const svc = new PhoneProofService(fresh() as any, redis() as any);
    await expect(svc.consume(token, 'PHONE_CHECK', '01012345678')).resolves.toMatchObject({ phone: '+201012345678' });
    await expect(new PhoneProofService(fresh() as any, redis() as any).consume(token, 'PHONE_CHECK', '01099999999')).rejects.toMatchObject({ response: { details: { reason: 'OTHER_NUMBER' } } });
  });
});
