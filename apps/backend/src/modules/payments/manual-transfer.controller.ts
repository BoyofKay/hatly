import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { IsIn, IsOptional, IsString } from 'class-validator';
import { ApiTags } from '@nestjs/swagger';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/enums/role.enum';
import { CurrentUser, AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { ManualTransferService } from './manual-transfer.service';
import { RateLimitPolicies, Throttled } from '../../common/throttling/rate-limit-policies';

class ChangePaymentMethodDto {
  @IsIn(['MANUAL_TRANSFER', 'COD'])
  paymentMethod: 'MANUAL_TRANSFER' | 'COD';

  @IsOptional()
  @IsString()
  electronicPaymentMethod?: string;
}

@ApiTags('manual-transfer')
@Controller('payments/manual-transfer')
@UseGuards(RolesGuard)
@Roles(Role.CUSTOMER)
export class ManualTransferController {
  constructor(private readonly manualTransferService: ManualTransferService) {}

  @Get('config')
  async getConfig() {
    const config = await this.manualTransferService.getConfig();
    return { data: config };
  }

  @Throttled(RateLimitPolicies.paymentClaim)
  @Post('orders/:orderId/claim')
  async claim(@CurrentUser() user: AuthenticatedUser, @Param('orderId') orderId: string) {
    const payment = await this.manualTransferService.claimTransfer(user.id, orderId);
    return { data: payment };
  }

  /** Owner UAT 2026-11-28 (MT-01): another transfer app, or cash on delivery — only before the transfer is sent. */
  @Throttled(RateLimitPolicies.paymentClaim)
  @Post('orders/:orderId/payment-method')
  async changeMethod(@CurrentUser() user: AuthenticatedUser, @Param('orderId') orderId: string, @Body() dto: ChangePaymentMethodDto) {
    return { data: await this.manualTransferService.changePaymentMethod(user.id, orderId, dto) };
  }
}
