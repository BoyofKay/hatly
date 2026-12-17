import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/decorators/public.decorator';
import { DataSource } from 'typeorm';
import { BusinessConfigService } from './business-config.service';
import { readAppVersions } from './app-versions';

/**
 * Owner decision 2026-12-06: the customer app asks, on opening, whether a newer build exists and shows "Update now / Remind me
 * later". Owner 2026-12-11: the same call tells each app channel (?platform=android|ios&build=N) whether it is ACTIVE, under
 * MAINTENANCE, must UPDATE, should or must MOVE to a replacement app, or is REVOKED, so an app published by someone else can be
 * redirected or switched off without a new version. Public (guests browse too; it still answers a blocked app) and read-only: it
 * returns the channel's state, its links, an optional message and the support number — no customer data, nothing privileged.
 * Without parameters it answers for Android exactly as before (older apps).
 */
@ApiTags('app-updates')
@Controller('app-updates')
export class AppUpdateController {
  constructor(
    private readonly businessConfigService: BusinessConfigService,
    private readonly ds: DataSource,
  ) {}

  @Public()
  @Get('customer')
  async customer(@Query('platform') platform?: string, @Query('build') build?: string) {
    if (platform === undefined && build === undefined) {
      return { data: await this.businessConfigService.getCustomerAppUpdateInfo() };
    }
    const p = platform === 'ios' ? 'ios' : 'android';
    const b = typeof build === 'string' && /^\d{1,10}$/.test(build) ? Number(build) : null;
    return { data: await this.businessConfigService.getCustomerAppStatus(p, b) };
  }

  /**
   * Owner 2026-12-10: which customer services are open (Hatly Service, Wasaly, store custom requests), so the app can grey a closed
   * one out like a closed store. Public (guests browse too), three booleans only; the server enforces the switches on its own.
   */
  @Public()
  @Get('services')
  async services() {
    return { data: await this.businessConfigService.getServiceAvailability() };
  }

  /**
   * Owner 2026-12-17: the newest version of each app in this environment (admin release id; newest customer / driver build phones
   * reported in 60 days). Public so the other environment's Reports page can read it server-side; build numbers only, no people.
   */
  @Public()
  @Get('versions')
  async versions() {
    return { data: await readAppVersions(this.ds) };
  }
}
