/**
 * Owner 2026-12-16: an audience of Android customers still on an old app, so Marketing can send them a reminder to update.
 * Over real HTTP and a real database: the customer app's push-token registration keeps the app build it reports (x-hatly-app,
 * sent from build 52; none = an older app), and the audience rule `androidAppBelowBuild` selects Android customers with no
 * Android token at or above that build. iPhone-only customers and up-to-date Android customers are left out.
 */
import { randomUUID } from 'crypto';
import { bootWorld, World } from './support/world';
import { Actor, Scenario, expectData } from './support/actors';
import { compileAudience } from '../../src/modules/admin-platform/marketing/marketing.service';

describe('E2E — old Android app audience (owner 2026-12-16)', () => {
  let world: World;
  let s: Scenario;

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

  const register = async (c: Actor, platform: 'android' | 'ios', app?: string) =>
    expectData(await world.api('post', '/customer/device-token', {
      token: c.accessToken,
      body: { token: `tok-${randomUUID()}`, platform },
      headers: app ? { 'x-hatly-app': app } : {},
    }), 201);

  it('keeps the app build on the token and selects only Android customers below the build', async () => {
    const noHeader = await s.customer('Old Android');
    const build60 = await s.customer('Android 60');
    const build68 = await s.customer('Android 68');
    const both = await s.customer('Old phone and new phone');
    const iphone = await s.customer('iPhone only');
    const junk = await s.customer('Odd header');
    await register(noHeader, 'android');
    await register(build60, 'android', 'customer-android/60');
    await register(build68, 'android', 'customer-android/68');
    await register(both, 'android');
    await register(both, 'android', 'customer-android/68');
    await register(iphone, 'ios', 'customer-ios/60');
    await register(junk, 'android', 'something-else/99');

    const [row] = await world.ds.query(`SELECT client_app, last_seen_at FROM device_tokens WHERE user_id = $1`, [build60.id]);
    expect(row.client_app).toBe('customer-android/60');
    expect(row.last_seen_at).not.toBeNull();
    const [none] = await world.ds.query(`SELECT client_app FROM device_tokens WHERE user_id = $1`, [junk.id]);
    expect(none.client_app).toBeNull();

    const { sql, values } = compileAudience({ androidAppBelowBuild: 64 });
    const ids = new Set((await world.ds.query(sql, values)).map((r: any) => r.id));
    expect(ids.has(noHeader.id)).toBe(true);
    expect(ids.has(build60.id)).toBe(true);
    expect(ids.has(junk.id)).toBe(true);
    expect(ids.has(build68.id)).toBe(false);
    expect(ids.has(both.id)).toBe(false); // already updated on one Android phone
    expect(ids.has(iphone.id)).toBe(false);
  });

  it('rejects a build that is not a whole number', () => {
    expect(() => compileAudience({ androidAppBelowBuild: 0 })).toThrow();
    expect(() => compileAudience({ androidAppBelowBuild: 'x' as any })).toThrow();
  });

  it('reports the newest app build per channel, publicly and on the admin versions call (owner 2026-12-17)', async () => {
    const c = await s.customer('Newest build');
    await register(c, 'android', 'customer-android/999000');
    const pub = expectData<any>(await world.api('get', '/app-updates/versions', {}), 200);
    expect(pub.customerAndroid.build).toBe(999000);
    expect(JSON.stringify(pub)).not.toContain(c.id);
    const admin = await s.superAdmin();
    const both = expectData<any>(await world.api('get', '/admin/app-versions', { token: admin.accessToken }), 200);
    expect(both.own.customerAndroid.build).toBe(999000);
    expect(both.peer).toBeNull(); // no other environment locally
    expect((await world.api('get', '/admin/app-versions', { token: c.accessToken })).status).toBe(403);
  });
});

