import { Controller, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { RolesGuard } from '../../../common/guards/roles.guard';
import { Roles } from '../../../common/decorators/roles.decorator';
import { CurrentUser, AuthenticatedUser } from '../../../common/decorators/current-user.decorator';
import { Role } from '../../../common/enums/role.enum';
import { PriceConfirmationService } from './price-confirmation.service';

/** VN-09: the customer accepts or declines the price Operations entered for their request. */
@Controller('orders')
@UseGuards(RolesGuard)
@Roles(Role.CUSTOMER)
export class CustomerPriceConfirmationController {
  constructor(private readonly service: PriceConfirmationService) {}

  @Post(':orderId/price/accept')
  async accept(@CurrentUser() user: AuthenticatedUser, @Param('orderId', ParseUUIDPipe) orderId: string) {
    return { data: await this.service.accept(user.id, orderId) };
  }

  /** PD-037: optional "I saw the price" on an order that is not held for acceptance. */
  @Post(':orderId/price/acknowledge')
  async acknowledge(@CurrentUser() user: AuthenticatedUser, @Param('orderId', ParseUUIDPipe) orderId: string) {
    return { data: await this.service.acknowledge(user.id, orderId) };
  }

  @Post(':orderId/price/decline')
  async decline(@CurrentUser() user: AuthenticatedUser, @Param('orderId', ParseUUIDPipe) orderId: string) {
    return { data: await this.service.decline(user.id, orderId) };
  }
}
