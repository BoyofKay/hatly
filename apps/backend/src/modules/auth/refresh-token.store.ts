import { Inject, Injectable } from '@nestjs/common';
import Redis from 'ioredis';
import { randomUUID } from 'crypto';
import { REDIS_CLIENT } from '../../common/redis/redis.constants';

/**
 * Tracks which refresh-token jti is currently valid per user, in Redis.
 *
 * Rotation/revocation strategy (Phase 1 hardening):
 *  - Every issued refresh token carries a unique `jti` claim.
 *  - The store only ever remembers the CURRENT jti per user
 *    (key: refresh-jti:<userId>), with a TTL matching the refresh
 *    token's own expiry.
 *  - On every successful `/auth/refresh` call, the old jti is
 *    consumed (deleted) and a new one is issued and stored — this is
 *    "rotation": a refresh token can only ever be used once.
 *  - If a refresh token is presented whose jti does NOT match the
 *    stored value, the request is rejected. M5 Batch 2 distinguishes two
 *    cases (see `rotate`): a jti that was ALREADY CONSUMED by an earlier
 *    rotation is REUSE — a signal of a stolen/replayed token — and the
 *    user's session is revoked outright (both the thief and the legitimate
 *    holder must sign in again); a jti the store never rotated away (a
 *    forged token, an expired/revoked session, or the old session of a
 *    device replaced by a newer login) is merely INVALID and revokes
 *    nothing, so ordinary multi-device churn cannot log anybody out.
 *  - `revoke(userId)` supports an explicit logout / "log out other
 *    devices" action later.
 *
 * PD-032 (owner 2026-12-10): customers get one session PER DEVICE (key
 * `refresh-jti:<userId>:<sid>`, the session id carried in the tokens as
 * `sid`), so a second phone does not sign the first out; staff keep the
 * single per-account session above. A rotation also remembers
 * "previous|successor" for a short grace window: the token rotated away a
 * moment ago (a reply lost on a weak connection, or two browser tabs
 * renewing together) gets the session's current tokens again instead of
 * being treated as theft. Outside that window reuse still revokes.
 */

export type RefreshRotation =
  | { status: 'ROTATED' }
  /** The token that was rotated away a moment ago was presented again inside the grace window (a reply lost on the way, or two
   *  browser tabs renewing together): nothing is rotated; the caller re-issues tokens for `currentJti`, the session's current jti. */
  | { status: 'GRACE'; currentJti: string }
  | { status: 'REUSED' }
  | { status: 'INVALID' };

/** At most this many concurrent customer sessions (devices) per account; signing in on one more ends the oldest. */
export const MAX_SESSIONS_PER_USER = 10;

/** How often the token rotated away a moment ago may still be answered inside the grace window (retries / parallel tabs); beyond
 *  that it is treated as reuse, so a stolen token cannot farm the window. */
export const MAX_GRACE_USES = 3;

/** How many already-consumed jtis per session are remembered for reuse detection (bounded: a long-lived session never grows unbounded). */
const MAX_REMEMBERED_USED_JTIS = 10;

const ROTATE_SCRIPT = `
local cur = redis.call('GET', KEYS[1])
if cur and cur == ARGV[1] then
  redis.call('LPUSH', KEYS[2], ARGV[1])
  redis.call('LTRIM', KEYS[2], 0, tonumber(ARGV[4]) - 1)
  redis.call('EXPIRE', KEYS[2], tonumber(ARGV[3]))
  if ARGV[2] ~= '' then
    redis.call('SET', KEYS[1], ARGV[2], 'EX', tonumber(ARGV[3]))
    if tonumber(ARGV[5]) > 0 then
      redis.call('SET', KEYS[3], ARGV[1] .. '|' .. ARGV[2] .. '|0', 'EX', tonumber(ARGV[5]))
    end
    -- A per-device session stays listed in the account's index (scored by last use), and the index outlives every session it lists
    -- (never shortened here), so "all devices" revocation always finds it.
    if ARGV[6] ~= '' then
      local score = tonumber(ARGV[7])
      local newest = redis.call('ZREVRANGE', KEYS[4], 0, 0, 'WITHSCORES')
      if newest[2] and newest[1] ~= ARGV[6] and tonumber(newest[2]) >= score then score = tonumber(newest[2]) + 1 end
      redis.call('ZADD', KEYS[4], score, ARGV[6])
      if redis.call('TTL', KEYS[4]) < tonumber(ARGV[3]) then
        redis.call('EXPIRE', KEYS[4], tonumber(ARGV[3]))
      end
    end
  else
    redis.call('DEL', KEYS[1], KEYS[3])
  end
  return {1, ''}
end
if cur and tonumber(ARGV[5]) > 0 then
  local prev = redis.call('GET', KEYS[3])
  local head = ARGV[1] .. '|' .. cur .. '|'
  if prev and string.sub(prev, 1, string.len(head)) == head then
    local uses = tonumber(string.sub(prev, string.len(head) + 1)) or 0
    if uses < tonumber(ARGV[8]) then
      redis.call('SET', KEYS[3], head .. (uses + 1), 'KEEPTTL')
      return {2, cur}
    end
  end
end
local used = redis.call('LRANGE', KEYS[2], 0, -1)
for _, v in ipairs(used) do
  if v == ARGV[1] then
    redis.call('DEL', KEYS[1], KEYS[3])
    return {-1, ''}
  end
end
return {0, ''}
`;

@Injectable()
export class RefreshTokenStore {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  /** `sid`: a per-device customer session (PD-032); absent = the account's single session (staff, and customers signed in before it). */
  private key(userId: string, sid?: string | null): string {
    return sid ? `refresh-jti:${userId}:${sid}` : `refresh-jti:${userId}`;
  }

  /** The most recent already-consumed jtis of this session (bounded list) — what makes reuse detectable. */
  private usedKey(userId: string, sid?: string | null): string {
    return sid ? `refresh-used:${userId}:${sid}` : `refresh-used:${userId}`;
  }

  /** "previous|successor" of the last rotation, kept for the grace window only. */
  private prevKey(userId: string, sid?: string | null): string {
    return sid ? `refresh-prev:${userId}:${sid}` : `refresh-prev:${userId}`;
  }

  /** The user's per-device sessions, scored by when each was opened (oldest is evicted past MAX_SESSIONS_PER_USER). */
  private sessionsKey(userId: string): string {
    return `refresh-sessions:${userId}`;
  }

  /** The account's single session (staff; replaces any previous one). */
  async issue(userId: string, ttlSeconds: number): Promise<string> {
    const jti = randomUUID();
    await this.redis.set(this.key(userId), jti, 'EX', ttlSeconds);
    return jti;
  }

  /**
   * PD-032 (owner 2026-12-10): a new per-device customer session. Other devices stay signed in; past MAX_SESSIONS_PER_USER the oldest
   * session is ended. Returns the session id (carried in the tokens as `sid`) and its first jti.
   */
  async issueSession(userId: string, ttlSeconds: number): Promise<{ sid: string; jti: string }> {
    const sid = randomUUID();
    const jti = randomUUID();
    const index = this.sessionsKey(userId);
    // Strictly later than the newest listed session: two sign-ins in the same millisecond must still have a clear "oldest".
    const newest = await this.redis.zrevrange(index, 0, 0, 'WITHSCORES');
    const score = Math.max(Date.now(), newest.length === 2 ? Number(newest[1]) + 1 : 0);
    await this.redis.multi().set(this.key(userId, sid), jti, 'EX', ttlSeconds).zadd(index, score, sid).exec();
    // The index must outlive every session it lists, or "sign out of all devices" could miss one: extend it, never shorten it.
    if ((await this.redis.ttl(index)) < ttlSeconds) await this.redis.expire(index, ttlSeconds);
    // Forget sessions that expired on their own, then end the oldest beyond the cap.
    const members = await this.redis.zrange(index, 0, -1);
    const alive = await Promise.all(members.map((m) => this.redis.exists(this.key(userId, m))));
    const expired = members.filter((_, i) => alive[i] === 0);
    if (expired.length) await this.redis.zrem(index, ...expired);
    const live = members.filter((_, i) => alive[i] === 1);
    for (const old of live.slice(0, Math.max(0, live.length - MAX_SESSIONS_PER_USER))) await this.revokeSession(userId, old);
    return { sid, jti };
  }

  /**
   * Atomically rotates a session's refresh token. ONE Lua script = one indivisible Redis operation, so two concurrent
   * requests carrying the same token cannot both rotate it:
   *   - presented == current  → the current jti becomes "used", `newJti` (when given) becomes the current one → ROTATED
   *   - presented is the jti rotated away within the last `graceSeconds` and the session has not moved on since → GRACE
   *     (nothing changes; the caller re-issues for the current jti — a lost reply or two tabs renewing together is not theft)
   *   - presented is in the session's recent "used" list otherwise → REUSED: the session is revoked in the same step
   *   - anything else → INVALID (nothing is touched)
   * Only this session's keys are ever read or written, so no other session or user can be affected.
   */
  async rotate(
    userId: string,
    presentedJti: string,
    ttlSeconds: number,
    newJti: string | null,
    sid: string | null = null,
    graceSeconds = 0,
  ): Promise<RefreshRotation> {
    const [code, current] = (await this.redis.eval(
      ROTATE_SCRIPT,
      4,
      this.key(userId, sid),
      this.usedKey(userId, sid),
      this.prevKey(userId, sid),
      this.sessionsKey(userId),
      presentedJti,
      newJti ?? '',
      String(ttlSeconds),
      String(MAX_REMEMBERED_USED_JTIS),
      String(graceSeconds),
      sid ?? '',
      String(Date.now()),
      String(MAX_GRACE_USES),
    )) as [number, string];
    if (code === 1) return { status: 'ROTATED' };
    if (code === 2) return { status: 'GRACE', currentJti: current };
    if (code === -1) return { status: 'REUSED' };
    return { status: 'INVALID' };
  }

  /** Single-use consumption without issuing a successor (kept for callers that only need the yes/no answer). */
  async consume(userId: string, presentedJti: string): Promise<boolean> {
    const outcome = await this.rotate(userId, presentedJti, 1, null);
    return outcome.status === 'ROTATED';
  }

  /** Ends ONE session (this device's sign-out). `sid` absent = the account's single session. */
  async revokeSession(userId: string, sid: string | null): Promise<void> {
    await this.redis.del(this.key(userId, sid), this.prevKey(userId, sid));
    if (sid) await this.redis.zrem(this.sessionsKey(userId), sid);
  }

  /** Ends every session of the account except `keepSid` (a password change keeps the device that made it signed in). */
  async revokeAllExcept(userId: string, keepSid: string | null): Promise<void> {
    const sids = await this.redis.zrange(this.sessionsKey(userId), 0, -1);
    for (const sid of sids) if (sid !== keepSid) await this.revokeSession(userId, sid);
    if (keepSid) await this.revokeSession(userId, null); // the account's single (older-style) session is another device
  }

  /** Ends EVERY session of the account (all devices): blocking, password reset by staff, phone change, account deletion, sign out everywhere. */
  async revoke(userId: string): Promise<void> {
    const sids = await this.redis.zrange(this.sessionsKey(userId), 0, -1);
    await this.redis.del(this.key(userId), this.prevKey(userId), this.sessionsKey(userId), ...sids.flatMap((sid) => [this.key(userId, sid), this.prevKey(userId, sid)]));
  }
}
