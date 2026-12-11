/**
 * Owner 2026-12-11 (iOS published through a provider, IOS_RELEASE_TRACK.md §C), over real HTTP against real PostgreSQL: each
 * customer app channel (Android, iPhone) can be put under maintenance, given a minimum build, moved to a replacement app or revoked.
 * Owner decision 2026-12-11: only the operations command (ACTION=app-status, plain SQL on business_config) changes these — the admin
 * API refuses them. The app's status call always answers (no customer data); a blocked channel can still finish orders already placed
 * (Option A) but nothing new; the other channel, the admin panel and requests without the app header keep working.
 */
import { bootWorld, World } from './support/world';
import { Scenario, expectData } from './support/actors';
import { BusinessConfigService } from '../../src/modules/business-config/business-config.service';

describe('E2E — customer app channels (maintenance / update / move / revoke)', () => {
  let world: World;
  let s: Scenario;
  const IOS = { 'x-hatly-app': 'customer-ios/52' };
  const ANDROID = { 'x-hatly-app': 'customer-android/52' };
  const me = (token: string, headers: Record<string, string> = {}) => world.api('get', '/auth/customer/me', { token, headers });
  const status = async (platform: string, build: number, headers: Record<string, string> = {}) =>
    expectData<any>(await world.api('get', '/app-updates/customer', { query: { platform, build }, headers }));
  const code = (res: any) => res.body?.error?.details?.code ?? res.body?.details?.code;
  /** Exactly what `remote-ops.sh app-status` does: an upsert / delete on business_config. Then forget the 30-second cache. */
  const ops = async (key: string, value: unknown) => {
    if (value === null) await world.ds.query('DELETE FROM business_config WHERE key = $1', [key]);
    else await world.ds.query(
      `INSERT INTO business_config (key, value, description) VALUES ($1, $2::jsonb, 'set by ACTION=app-status')
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by_user_id = NULL, updated_at = now()`, [key, JSON.stringify(value)]);
    world.app.get(BusinessConfigService).clearChannelCache();
  };
  const clear = (key: string) => ops(key, null);

  beforeAll(async () => {
    world = await bootWorld();
    s = new Scenario(world);
  });
  afterAll(async () => {
    try {
      expect(world.unhandledServerErrors()).toEqual([]);
    } finally {
      await world.close();
    }
  });

  it('unset: both channels ACTIVE; the old Android call keeps its old answer', async () => {
    expect(await status('ios', 52)).toEqual({
      platform: 'ios', status: 'ACTIVE', latestBuild: null, minBuild: null, updateUrl: null, replacementUrl: null, message: null, supportWhatsapp: null,
    });
    expect(Object.keys(expectData<any>(await world.api('get', '/app-updates/customer'))).sort()).toEqual(['latestBuild', 'updateUrl']);
    const c = await s.customer();
    expect((await me(c.accessToken, IOS)).status).toBe(200);
  });

  it('iPhone revoked: its signed-in session is refused; Android, the admin panel and the status call still work; undo restores it', async () => {
    const c = await s.customer();
    await ops('CUSTOMER_IOS_REPLACEMENT_URL', 'https://apps.apple.com/app/id1234567890');
    await ops('CUSTOMER_APP_NOTICE_EN', 'Please install the new Hatly app.');
    await ops('CUSTOMER_APP_NOTICE_AR', 'يرجى تثبيت تطبيق هاتلي الجديد.');
    await ops('CUSTOMER_IOS_APP_STATUS', 'REVOKED');
    try {
      const refused = await me(c.accessToken, IOS);
      expect(refused.status).toBe(426);
      expect(code(refused)).toBe('APP_REVOKED');
      expect(JSON.stringify(refused.body)).not.toContain(c.id);
      // Same customer on Android: untouched (AC-13).
      expect((await me(c.accessToken, ANDROID)).status).toBe(200);
      // The admin panel never sends the header.
      const sa = await s.superAdmin();
      expect((await world.api('get', '/admin/business-config', { token: sa.accessToken })).status).toBe(200);
      // The status call answers the revoked app, with only public information (AC-20).
      const st = await status('ios', 52, IOS);
      expect(st).toEqual({
        platform: 'ios', status: 'REVOKED', latestBuild: null, minBuild: null, updateUrl: null,
        replacementUrl: 'https://apps.apple.com/app/id1234567890',
        message: { en: 'Please install the new Hatly app.', ar: 'يرجى تثبيت تطبيق هاتلي الجديد.' }, supportWhatsapp: null,
      });
    } finally {
      await clear('CUSTOMER_IOS_APP_STATUS');
    }
    expect((await me(c.accessToken, IOS)).status).toBe(200);
  });

  it('maintenance affects only the targeted channel (503); move-to-new-app recommended lets the app work, required refuses it', async () => {
    const c = await s.customer();
    await ops('CUSTOMER_IOS_APP_STATUS', 'MAINTENANCE');
    try {
      const res = await me(c.accessToken, IOS);
      expect(res.status).toBe(503);
      expect(code(res)).toBe('APP_MAINTENANCE');
      expect((await me(c.accessToken, ANDROID)).status).toBe(200);
      await ops('CUSTOMER_IOS_APP_STATUS', 'MIGRATION_RECOMMENDED');
      expect((await me(c.accessToken, IOS)).status).toBe(200);
      expect((await status('ios', 52)).status).toBe('MIGRATION_RECOMMENDED');
      await ops('CUSTOMER_IOS_APP_STATUS', 'MIGRATION_REQUIRED');
      const moved = await me(c.accessToken, IOS);
      expect(moved.status).toBe(426);
      expect(code(moved)).toBe('APP_MIGRATION_REQUIRED');
    } finally {
      await clear('CUSTOMER_IOS_APP_STATUS');
    }
  });

  it('a minimum build refuses only older builds of that platform, also before sign-in', async () => {
    const c = await s.customer();
    await ops('CUSTOMER_ANDROID_MIN_BUILD', 60);
    try {
      const old = await me(c.accessToken, ANDROID);
      expect(old.status).toBe(426);
      expect(code(old)).toBe('APP_UPDATE_REQUIRED');
      expect((await world.api('post', '/auth/customer/password/login', { headers: ANDROID, body: { phone: '+201000000000', password: 'x' } })).status).toBe(426);
      expect((await me(c.accessToken, { 'x-hatly-app': 'customer-android/60' })).status).toBe(200);
      expect((await me(c.accessToken, IOS)).status).toBe(200);
      expect((await status('android', 52)).status).toBe('UPDATE_REQUIRED');
      expect((await status('android', 61)).status).toBe('ACTIVE');
    } finally {
      await clear('CUSTOMER_ANDROID_MIN_BUILD');
    }
  });

  it('Option A: a switched-off app can still finish an order already placed, but cannot start anything new', async () => {
    const c = await s.customer();
    await ops('CUSTOMER_IOS_APP_STATUS', 'MAINTENANCE');
    const fakeOrder = '00000000-0000-4000-8000-000000000001';
    try {
      // Finishing calls pass the app switch (the normal rules then answer: here "not found", never 503).
      expect((await world.api('get', '/orders', { token: c.accessToken, headers: IOS })).status).toBe(200);
      expect((await world.api('get', `/orders/${fakeOrder}`, { token: c.accessToken, headers: IOS })).status).toBe(404);
      expect([400, 404]).toContain((await world.api('post', `/orders/${fakeOrder}/price/accept`, { token: c.accessToken, headers: IOS })).status);
      expect((await world.api('get', '/payments/manual-transfer/config', { token: c.accessToken, headers: IOS })).status).not.toBe(503);
      // Anything new stays blocked.
      expect((await world.api('post', '/orders', { token: c.accessToken, headers: IOS, body: {} })).status).toBe(503);
      expect((await world.api('get', '/orders/wasaly-consent', { token: c.accessToken, headers: IOS })).status).toBe(503);
      expect((await world.api('get', '/cart', { token: c.accessToken, headers: IOS })).status).toBe(503);
      expect((await me(c.accessToken, IOS)).status).toBe(503);
    } finally {
      await clear('CUSTOMER_IOS_APP_STATUS');
    }
  });

  it('the admin panel cannot change or clear these settings (owner decision 2026-12-11)', async () => {
    const sa = await s.superAdmin();
    const put = (token: string, key: string, value: unknown) => world.api('put', `/admin/business-config/${key}`, { token, body: { value } });
    for (const key of ['CUSTOMER_IOS_APP_STATUS', 'CUSTOMER_ANDROID_APP_STATUS', 'CUSTOMER_IOS_MIN_BUILD', 'CUSTOMER_ANDROID_MIN_BUILD',
      'CUSTOMER_IOS_REPLACEMENT_URL', 'CUSTOMER_APP_NOTICE_EN', 'CUSTOMER_APP_NOTICE_AR', 'CUSTOMER_APP_LATEST_BUILD', 'CUSTOMER_APP_UPDATE_URL']) {
      const res = await put(sa.accessToken, key, key.endsWith('BUILD') ? 52 : 'REVOKED');
      expect(res.status).toBe(403);
      expect(code(res)).toBe('BUSINESS_CONFIG_OPS_ONLY');
      expect((await world.api('delete', `/admin/business-config/${key}`, { token: sa.accessToken })).status).toBe(403);
    }
    const customer = await s.customer();
    expect([401, 403]).toContain((await put(customer.accessToken, 'CUSTOMER_IOS_APP_STATUS', 'REVOKED')).status);
    expect((await status('ios', 52)).status).toBe('ACTIVE');
    // A bad value written by hand is ignored (counts as unset), never trusted.
    await ops('CUSTOMER_IOS_APP_STATUS', 'OFF');
    await ops('CUSTOMER_IOS_REPLACEMENT_URL', 'https://evil.example/hatly.ipa');
    try {
      const st = await status('ios', 52);
      expect(st.status).toBe('ACTIVE');
      expect(st.replacementUrl).toBeNull();
    } finally {
      await clear('CUSTOMER_IOS_APP_STATUS');
      await clear('CUSTOMER_IOS_REPLACEMENT_URL');
    }
  });
});
