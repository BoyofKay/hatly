import { AppUpdateController } from './app-update.controller';
import { BusinessConfigService, CUSTOMER_APP_PLAY_URL } from './business-config.service';
import { BusinessConfigKey } from './business-config-key.enum';

/** Owner decision 2026-12-06: customer app update prompt. */
describe('AppUpdateController / getCustomerAppUpdateInfo', () => {
  const serviceWith = (values: Record<string, unknown>) => {
    const service = Object.create(BusinessConfigService.prototype) as BusinessConfigService;
    (service as any).get = jest.fn(async (key: string, d: unknown) => (key in values ? values[key] : d));
    return service;
  };

  it('returns the latest build and the configured link', async () => {
    const c = new AppUpdateController(serviceWith({
      [BusinessConfigKey.CUSTOMER_APP_LATEST_BUILD]: 42,
      [BusinessConfigKey.CUSTOMER_APP_UPDATE_URL]: ' https://example.com/hatly.apk ',
    }), {} as any);
    await expect(c.customer()).resolves.toEqual({ data: { latestBuild: 42, updateUrl: 'https://example.com/hatly.apk' } });
  });

  it('unset = no prompt and the Google Play page; bad values never leak', async () => {
    await expect(new AppUpdateController(serviceWith({}), {} as any).customer())
      .resolves.toEqual({ data: { latestBuild: null, updateUrl: CUSTOMER_APP_PLAY_URL } });
    await expect(new AppUpdateController(serviceWith({
      [BusinessConfigKey.CUSTOMER_APP_LATEST_BUILD]: '42',
      [BusinessConfigKey.CUSTOMER_APP_UPDATE_URL]: 'javascript:alert(1)',
    }), {} as any).customer()).resolves.toEqual({ data: { latestBuild: null, updateUrl: CUSTOMER_APP_PLAY_URL } });
  });
});
