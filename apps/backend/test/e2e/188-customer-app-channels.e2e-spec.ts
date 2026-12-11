/**
 * Owner 2026-12-11 (iOS published through a provider, IOS_RELEASE_TRACK.md §C), over real HTTP against real PostgreSQL: each
 * customer app channel (Android, iPhone) can be put under maintenance, given a minimum build, moved to a replacement app or revoked
 * from Admin → Settings. The app's status call always answers (no customer data); every other request from a blocked channel is
 * refused on the server — signed-in sessions included — while the other channel, the admin panel and requests without the app
 * header keep working. Only an administrator with the settings permission can change it, and every change is audited.
 */
import { bootWorld, World } from './support/world';
import { Scenario, expectData } from './support/actors';
import { Permission } from '../../src/modules/permissions/permission.enum';

describe('E2E — customer app channels (maintenance / update / move / revoke)', () => {
  let world: World;
  let s: Scenario;
  const IOS = { 'x-hatly-app': 'customer-ios/52' };
  const ANDROID = { 'x-hatly-app': 'customer-android/52' };
  const me = (token: string, headers: Record<string, string> = {}) => world.api('get', '/auth/customer/me', { token, headers });
  const status = async (platform: string, build: number, headers: Record<string, string> = {}) =>
    expectData<any>(await world.api('get', '/app-updates/customer', { query: { platform, build }, headers }));
  const code = (res: any) => res.body?.error?.details?.code ?? res.body?.details?.code;
  const clear = async (key: string) => {
    const sa = await s.superAdmin();
    await world.api('delete', `/admin/business-config/${key}`, { token: sa.accessToken });
  };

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
    await s.setConfig('CUSTOMER_IOS_REPLACEMENT_URL', 'https://apps.apple.com/app/id1234567890');
    await s.setConfig('CUSTOMER_APP_NOTICE_EN', 'Please install the new Hatly app.');
    await s.setConfig('CUSTOMER_APP_NOTICE_AR', 'يرجى تثبيت تطبيق هاتلي الجديد.');
    await s.setConfig('CUSTOMER_IOS_APP_STATUS', 'REVOKED');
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
    await s.setConfig('CUSTOMER_IOS_APP_STATUS', 'MAINTENANCE');
    try {
      const res = await me(c.accessToken, IOS);
      expect(res.status).toBe(503);
      expect(code(res)).toBe('APP_MAINTENANCE');
      expect((await me(c.accessToken, ANDROID)).status).toBe(200);
      await s.setConfig('CUSTOMER_IOS_APP_STATUS', 'MIGRATION_RECOMMENDED');
      expect((await me(c.accessToken, IOS)).status).toBe(200);
      expect((await status('ios', 52)).status).toBe('MIGRATION_RECOMMENDED');
      await s.setConfig('CUSTOMER_IOS_APP_STATUS', 'MIGRATION_REQUIRED');
      const moved = await me(c.accessToken, IOS);
      expect(moved.status).toBe(426);
      expect(code(moved)).toBe('APP_MIGRATION_REQUIRED');
    } finally {
      await clear('CUSTOMER_IOS_APP_STATUS');
    }
  });

  it('a minimum build refuses only older builds of that platform, also before sign-in', async () => {
    const c = await s.customer();
    await s.setConfig('CUSTOMER_ANDROID_MIN_BUILD', 60);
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

  it('settings are validated; only an administrator with the settings permission can change them; changes are audited', async () => {
    const sa = await s.superAdmin();
    const put = (token: string, key: string, value: unknown) => world.api('put', `/admin/business-config/${key}`, { token, body: { value } });
    expect((await put(sa.accessToken, 'CUSTOMER_IOS_REPLACEMENT_URL', 'https://evil.example/hatly.ipa')).status).toBe(400);
    expect((await put(sa.accessToken, 'CUSTOMER_IOS_REPLACEMENT_URL', 'http://apps.apple.com/app/id1')).status).toBe(400);
    expect((await put(sa.accessToken, 'CUSTOMER_IOS_APP_STATUS', 'OFF')).status).toBe(400);
    expect((await put(sa.accessToken, 'CUSTOMER_IOS_MIN_BUILD', '52')).status).toBe(400);
    const noPermission = await s.admin([Permission.VIEW_ORDERS], 'E2E Ops Without Settings');
    expect((await put(noPermission.accessToken, 'CUSTOMER_IOS_APP_STATUS', 'REVOKED')).status).toBe(403);
    const customer = await s.customer();
    expect([401, 403]).toContain((await put(customer.accessToken, 'CUSTOMER_IOS_APP_STATUS', 'REVOKED')).status);
    expect((await status('ios', 52)).status).toBe('ACTIVE');
    expectData(await put(sa.accessToken, 'CUSTOMER_IOS_MIN_BUILD', 52));
    await clear('CUSTOMER_IOS_MIN_BUILD');
    const audit = await world.ds.query(
      "SELECT action FROM admin_audit_logs WHERE target_type = 'business_config' AND target_id = 'CUSTOMER_IOS_MIN_BUILD' AND actor_user_id = $1", [sa.id]);
    expect(audit.length).toBeGreaterThanOrEqual(2);
  });
});
