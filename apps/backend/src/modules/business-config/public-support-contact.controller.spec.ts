import { PublicSupportContactController } from './public-support-contact.controller';

describe('PublicSupportContactController (hatly.dev/support)', () => {
  const build = (number: string | null) =>
    new PublicSupportContactController({ getCustomerSupportWhatsappNumber: jest.fn(async () => number) } as any);

  it('returns exactly the support WhatsApp number and nothing else', async () => {
    await expect(build('+201000000000').getPublicContact()).resolves.toEqual({ data: { whatsappNumber: '+201000000000' } });
  });

  it('returns null when no support number is configured', async () => {
    await expect(build(null).getPublicContact()).resolves.toEqual({ data: { whatsappNumber: null } });
  });
});
