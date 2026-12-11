import { Body, Controller, Get, HttpCode, HttpStatus, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IsIn, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { Public } from '../../../common/decorators/public.decorator';
import { CsrfMode } from '../../../common/decorators/csrf-mfa.decorators';
import { Roles } from '../../../common/decorators/roles.decorator';
import { Role } from '../../../common/enums/role.enum';
import { RolesGuard } from '../../../common/guards/roles.guard';
import { AuthenticatedUser, CurrentUser } from '../../../common/decorators/current-user.decorator';
import { AuthService } from '../auth.service';
import { SmsResetService } from './sms-reset.service';

const KINDS = ['CUSTOMER', 'DRIVER', 'DASHBOARD'] as const;

class SmsResetStartDto {
  @IsIn(KINDS) accountType: (typeof KINDS)[number];
  @IsString() @MinLength(20) @MaxLength(8192) firebaseIdToken: string;
  /** Ops team / Ops supervisors: the authenticator code (or a recovery code). */
  @IsOptional() @IsString() @MaxLength(40) @Matches(/^[0-9a-fA-F-]+$/) mfaCode?: string;
  /** Hidden bot-trap field: people never see it, so it is always empty for them. */
  @IsOptional() @IsString() @MaxLength(200) website?: string;
}

class SmsResetCompleteDto {
  @IsString() @MinLength(20) @MaxLength(200) resetToken: string;
  @IsString() @MinLength(1) @MaxLength(128) newPassword: string;
  @IsOptional() @IsString() @MaxLength(200) website?: string;
}

class VerifyPhoneFirebaseDto {
  @IsString() @MinLength(20) @MaxLength(8192) firebaseIdToken: string;
}

/**
 * SMS codes sent by Google Firebase (PD-034, owner decisions 2026-12-11). The client asks Firebase for the code and sends Hatly only
 * Google's signed proof; see PhoneProofService for what is checked. Every switch is off until an admin turns it on in Settings.
 */
@ApiTags('auth-sms')
@Controller('auth')
export class SmsAuthController {
  constructor(
    private readonly resets: SmsResetService,
    private readonly auth: AuthService,
  ) {}

  /** Which flows use an SMS code right now (the rest show the request form). The same answer for everyone. */
  @Public()
  @CsrfMode('skip')
  @Get('sms/options')
  async options() {
    return { data: await this.resets.options() };
  }

  /** Step 1 of "Forgot password?" by code: Google's proof (+ authenticator code for Ops staff) -> a reset pass (10 minutes, once). */
  @Public()
  @CsrfMode('skip') // no session is involved; the origin check still applies
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('password-reset/sms/start')
  @HttpCode(HttpStatus.OK)
  async start(@Body() dto: SmsResetStartDto, @Req() req: Request) {
    if (dto.website) return { data: { status: 'done' } }; // bot trap: answer "done", do nothing
    return { data: await this.resets.start({ accountType: dto.accountType, idToken: dto.firebaseIdToken, mfaCode: dto.mfaCode, ip: req.ip }) };
  }

  /** Step 2: the reset pass and the new password. Signs the person out everywhere. */
  @Public()
  @CsrfMode('skip')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('password-reset/sms/complete')
  @HttpCode(HttpStatus.OK)
  async complete(@Body() dto: SmsResetCompleteDto, @Req() req: Request) {
    if (dto.website) return { message: 'Done.' };
    await this.resets.complete({ resetToken: dto.resetToken, newPassword: dto.newPassword, ip: req.ip });
    return { message: 'Your password was changed. Sign in with it now.' };
  }

  /** "Verify your phone number" with Google's proof, for the signed-in customer's OWN number. */
  @UseGuards(RolesGuard)
  @Roles(Role.CUSTOMER)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('customer/verify-phone/firebase')
  @HttpCode(HttpStatus.OK)
  async verifyPhone(@CurrentUser() user: AuthenticatedUser, @Body() dto: VerifyPhoneFirebaseDto) {
    return { data: await this.auth.verifyPhoneWithFirebase(user.id, dto.firebaseIdToken) };
  }
}
