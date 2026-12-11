import { egyptPhoneVariants, sameEgyptPhone, toEgyptE164 } from './egypt-phone';

describe('egypt phone normalisation', () => {
  it.each([
    ['01012345678', '+201012345678'],
    ['1012345678', '+201012345678'],
    ['+201012345678', '+201012345678'],
    ['00201012345678', '+201012345678'],
    ['201012345678', '+201012345678'],
    ['010 1234 5678', '+201012345678'],
    ['٠١٠١٢٣٤٥٦٧٨', '+201012345678'],
    ['01512345678', '+201512345678'],
  ])('%s -> %s', (input, expected) => {
    expect(toEgyptE164(input)).toBe(expected);
  });

  it.each(['', '0123', '+441234567890', '01312345678', 'abc', null, 42])('rejects %p', (input) => {
    expect(toEgyptE164(input as unknown)).toBeNull();
  });

  it('lists every stored form, E.164 first', () => {
    expect(egyptPhoneVariants('01012345678')).toEqual(['+201012345678', '01012345678', '201012345678', '00201012345678', '1012345678']);
    expect(egyptPhoneVariants('nope')).toEqual([]);
  });

  it('compares across forms', () => {
    expect(sameEgyptPhone('+201012345678', '01012345678')).toBe(true);
    expect(sameEgyptPhone('+201012345678', '01012345679')).toBe(false);
    expect(sameEgyptPhone('x', 'x')).toBe(false);
  });
});
