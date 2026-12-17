import { Body, Controller, Post, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/enums/role.enum';
import { CurrentUser, AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { DeviceTokensService } from './device-tokens.service';
import { RegisterDeviceTokenDto } from './dto/register-device-token.dto';

/**
 * Driver Push Notifications. Role-gated the same way DriverController
 * already is (Role.DRIVER, RolesGuard) — a small, dedicated controller
 * kept in this self-contained notifications module rather than
 * touching the existing (large) DriverController/DeliveryModule.
 * `user.id` (never a request body field) is the sole source of
 * ownership — see RegisterDeviceTokenDto's own comment.
 */
@ApiTags('driver-device-token')
@Controller('driver/device-token')
@UseGuards(RolesGuard)
@Roles(Role.DRIVER)
export class DeviceTokensController {
  constructor(private readonly deviceTokensService: DeviceTokensService) {}

  @Post()
  async register(@CurrentUser() user: AuthenticatedUser, @Body() dto: RegisterDeviceTokenDto, @Req() req?: { get(name: string): string | undefined }) {
    // Owner 2026-12-17: keep the driver app build (x-hatly-app: driver-android/N) for the app versions on Admin → Reports.
    const app = (req?.get('x-hatly-app') ?? '').trim();
    await this.deviceTokensService.registerToken({
      userId: user.id,
      token: dto.token,
      platform: dto.platform,
      clientApp: /^driver-(android|ios)\/\d{1,10}$/.test(app) ? app : null,
    });
    return { message: 'Device registered.' };
  }
}
