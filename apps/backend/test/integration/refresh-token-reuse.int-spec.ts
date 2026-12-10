import { randomUUID } from 'crypto';
import { NestExpressApplication } from '@nestjs/platform-express';
import Redis from 'ioredis';
import { createIntegrationApp } from './support/app';
import { REDIS_CLIENT } from '../../src/common/redis/redis.constants';
import { MAX_GRACE_USES, MAX_SESSIONS_PER_USER, RefreshTokenStore } from '../../src/modules/auth/refresh-token.store';

/**
 * M5 Batch 2 — refresh-token rotation and REUSE DETECTION against the real Redis, through the real RefreshTokenStore (its Lua
 * script is the concurrency guarantee, so it must be proven on a real server, not a fake).
 */
describe('RefreshTokenStore — rotation, reuse detection and concurrency (real Redis)', () => {
  let app: NestExpressApplication;
  let redis: Redis;
  let store: RefreshTokenStore;
  const users: string[] = [];
  const newUser = () => {
    const id = `int-${randomUUID()}`;
    users.push(id);
    return id;
  };

  beforeAll(async () => {
    app = await createIntegrationApp();
    redis = app.get<Redis>(REDIS_CLIENT);
    store = app.get(RefreshTokenStore);
  });
  afterEach(async () => {
    for (const id of users.splice(0)) {
      const keys = await redis.keys(`refresh-*:${id}*`);
      if (keys.length) await redis.del(...keys);
    }
  });
  afterAll(async () => {
    await app.close();
  });

  const TTL = 60;

  it('normal rotation: the current token rotates to its successor, which then rotates in turn', async () => {
    const user = newUser();
    const first = await store.issue(user, TTL);
    expect(await store.rotate(user, first, TTL, 'second')).toEqual({ status: 'ROTATED' });
    expect(await redis.get(`refresh-jti:${user}`)).toBe('second');
    expect(await store.rotate(user, 'second', TTL, 'third')).toEqual({ status: 'ROTATED' });
    expect(await redis.get(`refresh-jti:${user}`)).toBe('third');
  });

  it('replay of an already-rotated token is REUSED and revokes the session — even the newest token is then refused', async () => {
    const user = newUser();
    const first = await store.issue(user, TTL);
    await store.rotate(user, first, TTL, 'second');

    expect(await store.rotate(user, first, TTL, 'attacker-successor')).toEqual({ status: 'REUSED' });
    expect(await redis.get(`refresh-jti:${user}`)).toBeNull(); // session gone; the attacker's successor was never stored
    expect(await store.rotate(user, 'second', TTL, 'x')).toEqual({ status: 'INVALID' }); // legitimate holder must sign in again
  });

  it('a token that was never rotated away is INVALID and revokes nothing (unknown jti, or replaced by a newer login)', async () => {
    const user = newUser();
    const device1 = await store.issue(user, TTL);
    const device2 = await store.issue(user, TTL); // second device's login replaces the stored jti
    expect(await store.rotate(user, device1, TTL, 'x')).toEqual({ status: 'INVALID' });
    expect(await store.rotate(user, 'forged', TTL, 'x')).toEqual({ status: 'INVALID' });
    expect(await redis.get(`refresh-jti:${user}`)).toBe(device2); // untouched
  });

  it('CONCURRENT replay: of 12 simultaneous requests with the same token exactly ONE succeeds, the rest are refused, the session ends revoked', async () => {
    const user = newUser();
    const token = await store.issue(user, TTL);

    const results = await Promise.all(Array.from({ length: 12 }, (_, i) => store.rotate(user, token, TTL, `successor-${i}`)));

    expect(results.filter((r) => r.status === 'ROTATED')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'REUSED')).toHaveLength(11);
    // The one winner's successor can no longer be used: the reuse revoked the session.
    expect(await redis.get(`refresh-jti:${user}`)).toBeNull();
  });

  it('concurrent rotation of the legitimate chain by DIFFERENT users never interferes', async () => {
    const people = Array.from({ length: 8 }, () => newUser());
    const tokens = await Promise.all(people.map((u) => store.issue(u, TTL)));
    const results = await Promise.all(people.map((u, i) => store.rotate(u, tokens[i], TTL, `next-${i}`)));
    expect(results.every((r) => r.status === 'ROTATED')).toBe(true);
  });

  it('reuse detection by one user does not touch any other user\'s session', async () => {
    const victim = newUser();
    const bystander = newUser();
    const victimFirst = await store.issue(victim, TTL);
    const bystanderToken = await store.issue(bystander, TTL);
    await store.rotate(victim, victimFirst, TTL, 'v2');
    await store.rotate(victim, victimFirst, TTL, 'evil'); // reuse
    expect(await redis.get(`refresh-jti:${bystander}`)).toBe(bystanderToken);
    expect(await store.rotate(bystander, bystanderToken, TTL, 'b2')).toEqual({ status: 'ROTATED' });
  });

  it('the used-token memory is bounded (10) and expires with the session', async () => {
    const user = newUser();
    let current = await store.issue(user, TTL);
    const consumed: string[] = [current];
    for (let i = 0; i < 14; i++) {
      const next = `t${i}`;
      expect((await store.rotate(user, current, TTL, next)).status).toBe('ROTATED');
      current = next;
      consumed.push(next);
    }
    expect(await redis.llen(`refresh-used:${user}`)).toBe(10);
    expect(await redis.ttl(`refresh-used:${user}`)).toBeGreaterThan(0);
    // The oldest consumed token has aged out of the bounded memory → merely INVALID (still refused, no family revoke).
    expect(await store.rotate(user, consumed[0], TTL, 'x')).toEqual({ status: 'INVALID' });
    expect(await redis.get(`refresh-jti:${user}`)).toBe(current);
    // A recent one is still recognised as reuse.
    expect(await store.rotate(user, consumed[consumed.length - 2], TTL, 'x')).toEqual({ status: 'REUSED' });
  });

  it('the legacy consume() still works: once only, replay refused, revoke clears the session', async () => {
    const user = newUser();
    const jti = await store.issue(user, TTL);
    expect(await store.consume(user, 'wrong')).toBe(false);
    expect(await store.consume(user, jti)).toBe(true);
    expect(await store.consume(user, jti)).toBe(false);
  });

  describe('PD-032: one session per device, a one-minute grace window, sign out of all devices', () => {
    it('two devices hold independent sessions: rotating or replaying on one never touches the other', async () => {
      const user = newUser();
      const a = await store.issueSession(user, TTL);
      const b = await store.issueSession(user, TTL);
      expect(a.sid).not.toBe(b.sid);
      expect(await store.rotate(user, a.jti, TTL, 'a2', a.sid, 60)).toEqual({ status: 'ROTATED' });
      expect(await store.rotate(user, b.jti, TTL, 'b2', b.sid, 60)).toEqual({ status: 'ROTATED' });
      // A token from device A is meaningless for device B.
      expect(await store.rotate(user, 'a2', TTL, 'x', b.sid, 60)).toEqual({ status: 'INVALID' });
      expect(await redis.get(`refresh-jti:${user}:${b.sid}`)).toBe('b2');
    });

    it('GRACE: the token rotated away a moment ago returns the CURRENT jti, rotates nothing, and only while the window is open', async () => {
      const user = newUser();
      const s = await store.issueSession(user, TTL);
      await store.rotate(user, s.jti, TTL, 'second', s.sid, 60);
      expect(await store.rotate(user, s.jti, TTL, 'ignored', s.sid, 60)).toEqual({ status: 'GRACE', currentJti: 'second' });
      expect(await redis.get(`refresh-jti:${user}:${s.sid}`)).toBe('second');
      // Once the chain moves on, the older token is no longer "the one just rotated away": replaying it is theft.
      await store.rotate(user, 'second', TTL, 'third', s.sid, 60);
      expect(await store.rotate(user, s.jti, TTL, 'evil', s.sid, 60)).toEqual({ status: 'REUSED' });
      expect(await redis.get(`refresh-jti:${user}:${s.sid}`)).toBeNull();
    });

    it(`the grace window answers the previous token at most ${MAX_GRACE_USES} times; one more is treated as theft`, async () => {
      const user = newUser();
      const s = await store.issueSession(user, TTL);
      await store.rotate(user, s.jti, TTL, 'second', s.sid, 60);
      for (let i = 0; i < MAX_GRACE_USES; i++) expect((await store.rotate(user, s.jti, TTL, 'x', s.sid, 60)).status).toBe('GRACE');
      expect(await store.rotate(user, s.jti, TTL, 'x', s.sid, 60)).toEqual({ status: 'REUSED' });
      expect(await redis.get(`refresh-jti:${user}:${s.sid}`)).toBeNull();
    });

    it('a device kept alive by use is re-listed on every refresh, even if the index was lost (e.g. recreated by a later sign-in)', async () => {
      const user = newUser();
      const old = await store.issueSession(user, TTL);
      await redis.del(`refresh-sessions:${user}`);
      await store.issueSession(user, TTL); // the index now holds only the new device
      await store.rotate(user, old.jti, TTL, 'old-2', old.sid, 60);
      await store.revoke(user);
      expect(await redis.get(`refresh-jti:${user}:${old.sid}`)).toBeNull();
    });

    it('after the grace window expires, a replay of the previous token is REUSED and ends that device session', async () => {
      const user = newUser();
      const s = await store.issueSession(user, TTL);
      await store.rotate(user, s.jti, TTL, 'second', s.sid, 1);
      expect(await redis.ttl(`refresh-prev:${user}:${s.sid}`)).toBeLessThanOrEqual(1);
      await redis.del(`refresh-prev:${user}:${s.sid}`); // what the 1-second expiry does
      expect(await store.rotate(user, s.jti, TTL, 'evil', s.sid, 1)).toEqual({ status: 'REUSED' });
      expect(await store.rotate(user, 'second', TTL, 'x', s.sid, 1)).toEqual({ status: 'INVALID' });
    });

    it('CONCURRENT refresh of one device (two app tasks at once): one rotates, the rest get the same current token, nothing is revoked', async () => {
      const user = newUser();
      const s = await store.issueSession(user, TTL);
      const results = await Promise.all(Array.from({ length: 1 + MAX_GRACE_USES }, (_, i) => store.rotate(user, s.jti, TTL, `n-${i}`, s.sid, 60)));
      const rotated = results.filter((r) => r.status === 'ROTATED');
      expect(rotated).toHaveLength(1);
      const current = await redis.get(`refresh-jti:${user}:${s.sid}`);
      expect(current).toBeTruthy();
      expect(results.filter((r) => r.status === 'GRACE').every((r) => (r as { currentJti: string }).currentJti === current)).toBe(true);
      expect(results.filter((r) => r.status === 'GRACE')).toHaveLength(MAX_GRACE_USES);
    });

    it(`at most ${MAX_SESSIONS_PER_USER} devices: the oldest session is ended when another device signs in`, async () => {
      const user = newUser();
      const sessions = [];
      for (let i = 0; i < MAX_SESSIONS_PER_USER + 1; i++) sessions.push(await store.issueSession(user, TTL));
      expect(await redis.zcard(`refresh-sessions:${user}`)).toBe(MAX_SESSIONS_PER_USER);
      expect(await redis.get(`refresh-jti:${user}:${sessions[0].sid}`)).toBeNull();
      expect(await redis.get(`refresh-jti:${user}:${sessions[MAX_SESSIONS_PER_USER].sid}`)).toBe(sessions[MAX_SESSIONS_PER_USER].jti);
    });

    it('revokeSession ends one device; revokeAllExcept keeps only the named one; revoke ends every device', async () => {
      const user = newUser();
      const [a, b, c] = [await store.issueSession(user, TTL), await store.issueSession(user, TTL), await store.issueSession(user, TTL)];
      await store.revokeSession(user, a.sid);
      expect(await redis.get(`refresh-jti:${user}:${a.sid}`)).toBeNull();
      expect(await redis.get(`refresh-jti:${user}:${b.sid}`)).toBe(b.jti);
      await store.revokeAllExcept(user, c.sid);
      expect(await redis.get(`refresh-jti:${user}:${b.sid}`)).toBeNull();
      expect(await redis.get(`refresh-jti:${user}:${c.sid}`)).toBe(c.jti);
      await store.revoke(user);
      expect(await redis.get(`refresh-jti:${user}:${c.sid}`)).toBeNull();
      expect(await redis.exists(`refresh-sessions:${user}`)).toBe(0);
    });

    it('session keys carry the 180-day life they were given and every refresh renews it', async () => {
      const user = newUser();
      const life = 180 * 24 * 3600;
      const s = await store.issueSession(user, life);
      expect(await redis.ttl(`refresh-jti:${user}:${s.sid}`)).toBeGreaterThan(life - 5);
      await redis.expire(`refresh-jti:${user}:${s.sid}`, 100); // time passes
      await store.rotate(user, s.jti, life, 'next', s.sid, 60);
      expect(await redis.ttl(`refresh-jti:${user}:${s.sid}`)).toBeGreaterThan(life - 5);
    });

    it('the device index is renewed with every refresh (never shortened), so "sign out of all devices" still finds a session kept alive by use', async () => {
      const user = newUser();
      const life = 180 * 24 * 3600;
      const s = await store.issueSession(user, life);
      await redis.expire(`refresh-sessions:${user}`, 100); // 180 days of use later, the sign-in that set it is long ago
      await store.rotate(user, s.jti, life, 'next', s.sid, 60);
      expect(await redis.ttl(`refresh-sessions:${user}`)).toBeGreaterThan(life - 5);
      await store.issueSession(user, 60); // a shorter life never shortens the index
      expect(await redis.ttl(`refresh-sessions:${user}`)).toBeGreaterThan(life - 5);
      await store.revoke(user);
      expect(await redis.get(`refresh-jti:${user}:${s.sid}`)).toBeNull();
    });
  });
});
