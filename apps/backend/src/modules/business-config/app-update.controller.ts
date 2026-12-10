import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/decorators/public.decorator';
import { BusinessConfigService } from './business-config.service';

/**
 * Owner decision 2026-12-06: the customer app asks, on opening, whether a newer build exists and shows "Update now / Remind me
 * later". Public (guests browse too) and read-only; it exposes only the latest build number and the update link, nothing else.
 */
@ApiTags('app-updates')
@Controller('app-updates')
export class AppUpdateController {
  constructor(private readonly businessConfigService: BusinessConfigService) {}

  @Public()
  @Get('customer')
  async customer() {
    return { data: await this.businessConfigService.getCustomerAppUpdateInfo() };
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
}
