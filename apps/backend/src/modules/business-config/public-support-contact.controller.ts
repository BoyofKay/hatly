import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/decorators/public.decorator';
import { BusinessConfigService } from './business-config.service';

/**
 * Owner 2026-12-25: the public support page (hatly.dev/support, needed as the App Store "Support URL") shows Hatly's support WhatsApp
 * number without sign-in. Exposes exactly that one published number (the same one the customer app shows), nothing else; null when unset.
 */
@ApiTags('support')
@Controller('support')
export class PublicSupportContactController {
  constructor(private readonly businessConfigService: BusinessConfigService) {}

  @Public()
  @Get('public-contact')
  async getPublicContact() {
    const whatsappNumber = await this.businessConfigService.getCustomerSupportWhatsappNumber();
    return { data: { whatsappNumber } };
  }
}
