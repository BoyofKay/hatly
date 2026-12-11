import { Inject, Injectable } from '@nestjs/common';
import type Redis from 'ioredis';
import { REDIS_CLIENT } from '../../../common/redis/redis.constants';
import { egyptPhoneVariants } from '../../../common/phone/egypt-phone';
import { LoginAttemptLimiter } from '../login-attempt-limiter';

/** Hatly's own daily limit on SMS password resets per number (PD-034): 5 a day, then the request form only until tomorrow. */
export const SMS_RESETS_PER_DAY = 5;

/** Cairo calendar day, e.g. "2026-12-11" — the "day" of the daily limit. */
export function cairoDay(nowMs = Date.now()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(nowMs));
}

export function smsResetDayKey(e164: string, nowMs = Date.now()): string {
  return `sms-reset:day:${e164}:${cairoDay(nowMs)}`;
}

/**
 * Hatly's own blocks on an account's sign-in (PD-034 §6): the 15-minute wrong-password block and the daily SMS-reset limit. An admin
 * "Reset password" clears both, so the person can sign in at once. (A block Google puts on a phone for too many code requests is not
 * ours to clear; it lifts by itself — and the admin's temporary password needs no SMS.)
 */
@Injectable()
export class AccountBlocksService {
  constructor(
    private readonly limiter: LoginAttemptLimiter,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  /** The wrong-password block only, for every form of the number (accounts may hold "010…" or "+2010…"). Never throws. */
  async clearLoginBlock(storedPhone: string): Promise<void> {
    const forms = new Set([storedPhone, ...egyptPhoneVariants(storedPhone)]);
    for (const phone of forms) await this.limiter.clear(phone);
  }

  /** Admin "Reset password": the wrong-password block AND today's SMS-reset count. Never throws. */
  async clearAll(storedPhone: string): Promise<void> {
    await this.clearLoginBlock(storedPhone);
    const e164 = egyptPhoneVariants(storedPhone)[0];
    if (e164) await this.redis.del(smsResetDayKey(e164)).catch(() => undefined);
  }
}
