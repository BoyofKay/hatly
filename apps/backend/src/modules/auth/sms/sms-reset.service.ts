import { ConfigService } from '@nestjs/config';
import { BadRequestException, ForbiddenException, HttpException, HttpStatus, Inject, Injectable, Logger, NotFoundException, Optional, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import type Redis from 'ioredis';
import * as bcrypt from 'bcrypt';
import { DataSource } from 'typeorm';
import { REDIS_CLIENT } from '../../../common/redis/redis.constants';
import { egyptPhoneVariants } from '../../../common/phone/egypt-phone';
import { Role } from '../../../common/enums/role.enum';
import { BusinessConfigService, SmsFlows } from '../../business-config/business-config.service';
import { AdminAuditAction, AdminAuditService } from '../../audit/admin-audit.service';
import { NotificationOutboxService } from '../../notifications/outbox/notification-outbox.service';
import { assertStrongStaffPassword } from '../../admin-platform/staff/staff-password-policy';
import { StaffMfaService } from '../mfa/staff-mfa.service';
import { RefreshTokenStore } from '../refresh-token.store';
import { PhoneProofService } from './phone-proof.service';
import { AccountBlocksService, SMS_RESETS_PER_DAY, smsResetDayKey } from './account-blocks.service';

export type SmsResetAccountType = 'CUSTOMER' | 'DRIVER' | 'DASHBOARD';

/** The reset pass (PD-034): one use, 10 minutes, this account only. */
export const RESET_PASS_TTL_SECONDS = 10 * 60;

interface ResetPass {
  userId: string;
  phone: string;
  role: string;
  staffLevel: string | null;
}

const passKey = (token: string) => `sms-reset-pass:${createHash('sha256').update(token).digest('hex')}`;

/** The request form is the way for this person (switch off, Admin / Super Admin, no authenticator, an unclear number…). */
function requestFormOnly(reason: string): ForbiddenException {
  return new ForbiddenException({ message: 'Use the request form: someone at Hatly will help you.', details: { code: 'USE_REQUEST_FORM', reason } });
}

/**
 * "Forgot password?" by SMS code (PD-034, owner decisions 2026-12-11), for customers, drivers, store staff and Ops team / Ops
 * supervisors. Admins and Super Admin use the request form only.
 *
 *  start: the client sends Google's proof (Firebase ID token) that the person holds the number. Before the code nobody learns whether
 *         a number has an account (Google sends the SMS either way); after it the person owns the number, so we may say "no account".
 *         Ops staff also give their authenticator code. Checks: the switch of this flow, 5 resets a day per number, then a reset pass.
 *  complete: the pass and a new password. The pass works once, for 10 minutes, for this account only. Afterwards the person is signed
 *         out everywhere, the wrong-password counter is cleared, the reset is audited and a "your password was changed" push is sent.
 */
export interface FirebaseWebConfig { apiKey: string; appId: string; projectId: string; authDomain: string }

@Injectable()
export class SmsResetService {
  private readonly logger = new Logger(SmsResetService.name);

  constructor(
    private readonly ds: DataSource,
    private readonly config: BusinessConfigService,
    private readonly proofs: PhoneProofService,
    private readonly sessions: RefreshTokenStore,
    private readonly blocks: AccountBlocksService,
    private readonly audit: AdminAuditService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    @Optional() private readonly mfa?: StaffMfaService,
    @Optional() private readonly outbox?: NotificationOutboxService,
    @Optional() private readonly env?: ConfigService,
  ) {}

  /** Which flows use an SMS code right now; the rest show the request form. Public: says nothing about any account. */
  async options(): Promise<SmsFlows & { web: FirebaseWebConfig | null }> {
    return { ...(await this.config.smsFlows()), web: this.webConfig() };
  }

  /** The admin panel's Firebase web settings (public identifiers), or null while they are not set. */
  private webConfig(): FirebaseWebConfig | null {
    const projectId = this.env?.get<string>('firebaseAuth.projectId');
    const apiKey = this.env?.get<string>('firebaseAuth.webApiKey');
    const appId = this.env?.get<string>('firebaseAuth.webAppId');
    if (!projectId || !apiKey || !appId) return null;
    return { apiKey, appId, projectId, authDomain: this.env?.get<string>('firebaseAuth.webAuthDomain') || `${projectId}.firebaseapp.com` };
  }

  async start(input: { accountType: SmsResetAccountType; idToken: unknown; mfaCode?: string; ip?: string }): Promise<{ resetToken: string; expiresInSeconds: number; passwordRule: 'STAFF' | 'BASIC' }> {
    const flows = await this.config.smsFlows();
    const kindOn =
      input.accountType === 'CUSTOMER' ? flows.customerReset : input.accountType === 'DRIVER' ? flows.driverReset : flows.storeStaffReset || flows.opsStaffReset;
    if (!kindOn) throw requestFormOnly('SMS_RESET_OFF');

    const proven = await this.proofs.check(input.idToken);
    const accounts: Array<{ id: string; phone: string; role: Role; staff_level: string | null; is_active: boolean }> = await this.ds.query(
      `SELECT id, phone, role::text AS role, staff_level, is_active FROM users WHERE phone = ANY($1) AND account_kind = $2 AND deleted_at IS NULL`,
      [egyptPhoneVariants(proven.phone), input.accountType],
    );
    if (accounts.length > 1) throw requestFormOnly('NUMBER_ON_SEVERAL_ACCOUNTS');
    const user = accounts[0];
    if (!user || !user.is_active) {
      await this.proofs.spend(input.idToken as string, 'RESET');
      throw new NotFoundException({ message: 'There is no account with this number.', details: { code: 'NO_ACCOUNT' } });
    }

    // Which flow this account belongs to, and whether it is on.
    let needsAuthenticator = false;
    if (input.accountType === 'DASHBOARD') {
      if (user.role === Role.VENDOR || user.role === Role.VENDOR_MANAGER) {
        if (!flows.storeStaffReset) throw requestFormOnly('SMS_RESET_OFF');
      } else if (user.role === Role.ADMIN && (user.staff_level === 'OPS_TEAM' || user.staff_level === 'OPS_SUPERVISOR')) {
        if (!flows.opsStaffReset) throw requestFormOnly('SMS_RESET_OFF');
        needsAuthenticator = true;
      } else {
        throw requestFormOnly('ADMINS_USE_REQUEST_FORM'); // Admins and Super Admin: the request form only (owner decision)
      }
    }

    const dayKey = smsResetDayKey(proven.phone);
    let usedToday = 0;
    try {
      usedToday = Number(await this.redis.get(dayKey)) || 0;
    } catch {
      throw new ServiceUnavailableException({ message: 'Please try again in a moment.', details: { code: 'SMS_PROOF_UNAVAILABLE' } });
    }
    if (usedToday >= SMS_RESETS_PER_DAY) {
      throw new HttpException({ message: 'Too many password resets today. Use the request form.', details: { code: 'USE_REQUEST_FORM', reason: 'DAILY_LIMIT' } }, HttpStatus.TOO_MANY_REQUESTS);
    }

    if (needsAuthenticator) {
      if (!this.mfa || !(await this.mfa.isEnabledFresh(user.id))) throw requestFormOnly('NO_AUTHENTICATOR');
      if (!input.mfaCode) {
        // The proof is NOT spent: the same one is sent again with the code, within its 5 minutes.
        throw new UnauthorizedException({ message: 'Enter the code from your authenticator app.', details: { code: 'MFA_REQUIRED' } });
      }
      await this.mfa.verifyLoginCode({ id: user.id, role: user.role }, input.mfaCode, input.ip, 'password-reset');
    }

    // Count first, then check: parallel requests cannot all slip under the daily limit.
    let count: number;
    try {
      count = await this.redis.incr(dayKey);
      if (count === 1) await this.redis.expire(dayKey, 48 * 60 * 60);
    } catch {
      throw new ServiceUnavailableException({ message: 'Please try again in a moment.', details: { code: 'SMS_PROOF_UNAVAILABLE' } });
    }
    if (count > SMS_RESETS_PER_DAY) {
      await this.redis.decr(dayKey).catch(() => undefined);
      throw new HttpException({ message: 'Too many password resets today. Use the request form.', details: { code: 'USE_REQUEST_FORM', reason: 'DAILY_LIMIT' } }, HttpStatus.TOO_MANY_REQUESTS);
    }
    await this.proofs.spend(input.idToken as string, 'RESET');
    try {
      const resetToken = randomBytes(32).toString('base64url');
      const pass: ResetPass = { userId: user.id, phone: user.phone, role: user.role, staffLevel: user.staff_level ?? null };
      await this.redis.set(passKey(resetToken), JSON.stringify(pass), 'EX', RESET_PASS_TTL_SECONDS);
      const staff = [Role.VENDOR, Role.VENDOR_MANAGER, Role.ADMIN, Role.SUPER_ADMIN].includes(user.role);
      return { resetToken, expiresInSeconds: RESET_PASS_TTL_SECONDS, passwordRule: staff ? 'STAFF' : 'BASIC' };
    } catch {
      throw new ServiceUnavailableException({ message: 'Please try again in a moment.', details: { code: 'SMS_PROOF_UNAVAILABLE' } });
    }
  }

  async complete(input: { resetToken: unknown; newPassword: unknown; ip?: string }): Promise<void> {
    if (typeof input.resetToken !== 'string' || input.resetToken.length < 20 || input.resetToken.length > 200) throw this.passInvalid();
    let raw: string | null;
    try {
      raw = await this.redis.get(passKey(input.resetToken));
    } catch {
      throw new ServiceUnavailableException({ message: 'Please try again in a moment.', details: { code: 'SMS_PROOF_UNAVAILABLE' } });
    }
    if (!raw) throw this.passInvalid();
    const pass = JSON.parse(raw) as ResetPass;
    const [user] = await this.ds.query(`SELECT id, phone, role::text AS role, staff_level, is_active FROM users WHERE id = $1 AND deleted_at IS NULL`, [pass.userId]);
    // The pass is for this account, this number and this role only: a deactivated account, a changed number
    // or a change of role (for example a promotion to Admin) makes it worthless.
    if (!user || !user.is_active || user.phone !== pass.phone || user.role !== pass.role || (user.staff_level ?? null) !== (pass.staffLevel ?? null)) {
      await this.redis.del(passKey(input.resetToken)).catch(() => undefined);
      throw this.passInvalid();
    }

    // The password is checked before the pass is used up, so a typo does not cost a new SMS.
    const newPassword = input.newPassword;
    if ([Role.ADMIN, Role.SUPER_ADMIN, Role.VENDOR, Role.VENDOR_MANAGER].includes(user.role)) assertStrongStaffPassword(newPassword as string);
    else if (typeof newPassword !== 'string' || newPassword.length < 8 || newPassword.length > 128) {
      throw new BadRequestException({ message: 'The new password must be 8–128 characters.', details: { code: 'WEAK_PASSWORD' } });
    }

    // Claim the pass: DEL answers 1 only once, so it works once even if two requests race.
    let claimed: number;
    try {
      claimed = await this.redis.del(passKey(input.resetToken));
    } catch {
      throw new ServiceUnavailableException({ message: 'Please try again in a moment.', details: { code: 'SMS_PROOF_UNAVAILABLE' } });
    }
    if (claimed !== 1) throw this.passInvalid();

    await this.ds.transaction(async (m) => {
      await m.query(`UPDATE users SET password_hash = $2, must_change_password = false, session_version = session_version + 1, updated_at = now() WHERE id = $1`, [
        user.id,
        await bcrypt.hash(newPassword as string, 10),
      ]);
      await m.query(`UPDATE password_reset_requests SET resolved_at = now(), resolution = 'COMPLETED', temp_password_hash = NULL WHERE user_id = $1 AND resolved_at IS NULL`, [user.id]);
      await this.audit.record(
        { actorUserId: user.id, actorRole: user.role, action: AdminAuditAction.PASSWORD_RESET_BY_SMS, targetType: 'user', targetId: user.id, ipAddress: input.ip },
        m,
      );
      await this.outbox?.enqueue(m, {
        eventKey: `password-changed:${user.id}:${Date.now()}`,
        recipientUserId: user.id,
        recipientKind: user.role === Role.CUSTOMER ? 'CUSTOMER' : 'STAFF',
        channel: 'PUSH',
        category: 'ACCOUNT_SECURITY',
        title: 'تم تغيير كلمة المرور · Password changed',
        body: 'تم تغيير كلمة مرور حسابك في هاتلي. إن لم تكن أنت، تواصل معنا فورًا. · Your Hatly password was changed. If this was not you, contact us now.',
        data: { type: 'PASSWORD_CHANGED' },
      });
    });
    await this.sessions.revoke(user.id); // signed out everywhere (with the session version bumped above, access tokens end too)
    await this.blocks.clearLoginBlock(user.phone); // the wrong-password counter; the daily SMS-reset count stays (it is the abuse limit)
  }

  private passInvalid(): BadRequestException {
    return new BadRequestException({ message: 'This reset has expired. Start again.', details: { code: 'RESET_PASS_INVALID' } });
  }
}
