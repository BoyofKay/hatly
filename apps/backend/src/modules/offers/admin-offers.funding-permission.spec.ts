import { ForbiddenException } from '@nestjs/common';
import { AdminOffersController } from './admin-offers.controller';
import { OfferFundedBy } from './offer-mechanism.enum';

/** PD-028 E: an offer Hatly pays for (fully or shared) needs MANAGE_HATLY_FUNDED_DISCOUNTS on top of MANAGE_OFFERS. */
describe('offers: Hatly-paid discounts permission', () => {
  const user = { id: 'u1', role: 'ADMIN' };
  const build = (holds: boolean, current = OfferFundedBy.STORE) => {
    const service = {
      create: jest.fn(async () => ({ id: 'o1' })),
      getOne: jest.fn(async () => ({ id: 'o1', fundedBy: current })),
      updateRules: jest.fn(async () => ({ id: 'o1' })),
      activate: jest.fn(async () => ({ id: 'o1' })),
    };
    const permissions = { actorHolds: jest.fn(async () => holds) };
    return { c: new AdminOffersController(service as any, permissions as any), service };
  };

  it('a store-paid offer needs only the offers permission', async () => {
    const { c, service } = build(false);
    await c.create(user, { fundedBy: OfferFundedBy.STORE } as any);
    await c.create(user, {} as any);
    await c.activate(user, 'o1');
    expect(service.create).toHaveBeenCalledTimes(2);
    expect(service.activate).toHaveBeenCalled();
  });

  it('creating, editing into, or switching on a Hatly-paid or shared offer is refused without it', async () => {
    const { c, service } = build(false);
    await expect(c.create(user, { fundedBy: OfferFundedBy.HATLY } as any)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(c.create(user, { fundedBy: OfferFundedBy.SHARED } as any)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(c.updateRules(user, 'o1', { fundedBy: OfferFundedBy.HATLY } as any)).rejects.toBeInstanceOf(ForbiddenException);
    expect(service.create).not.toHaveBeenCalled();
    expect(service.updateRules).not.toHaveBeenCalled();
    const shared = build(false, OfferFundedBy.SHARED);
    await expect(shared.c.activate(user, 'o1')).rejects.toBeInstanceOf(ForbiddenException);
    // moving a Hatly-paid offer back to the store is also a Hatly-money decision
    await expect(shared.c.updateRules(user, 'o1', { fundedBy: OfferFundedBy.STORE } as any)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('with the permission, Hatly-paid offers go through', async () => {
    const { c, service } = build(true, OfferFundedBy.HATLY);
    await c.create(user, { fundedBy: OfferFundedBy.HATLY } as any);
    await c.activate(user, 'o1');
    expect(service.create).toHaveBeenCalled();
    expect(service.activate).toHaveBeenCalled();
  });
});
