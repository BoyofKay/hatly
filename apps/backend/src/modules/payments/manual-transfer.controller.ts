import { Body, Controller, Get, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { IsIn, IsOptional, IsString } from 'class-validator';
import { ApiTags } from '@nestjs/swagger';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/enums/role.enum';
import { CurrentUser, AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { ManualTransferService } from './manual-transfer.service';
import { TransferShortfallService } from './transfer-shortfall.service';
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
  constructor(
    private readonly manualTransferService: ManualTransferService,
    private readonly shortfall: TransferShortfallService,
  ) {}

  @Get('config')
  async getConfig() {
    const config = await this.manualTransferService.getConfig();
    return { data: config };
  }

  @Throttled(RateLimitPolicies.paymentClaim)
  @Post('orders/:orderId/claim')
  async claim(@CurrentUser() user: AuthenticatedUser, @Param('orderId', ParseUUIDPipe) orderId: string) {
    const p = await this.manualTransferService.claimTransfer(user.id, orderId);
    // Only customer-safe fields: never Operations' internal note or the reviewer's staff id.
    return {
      data: {
        id: p.id, orderId: p.orderId, method: p.method, electronicMethod: p.electronicMethod ?? null, status: p.status,
        amountMinor: p.amountMinor == null ? null : Number(p.amountMinor), receivedMinor: Number(p.receivedMinor ?? 0),
        rejectionCode: p.rejectionCode ?? null, claimedAt: p.claimedAt ?? null,
      },
    };
  }

  /** Owner UAT 2026-11-28 (MT-01): another transfer app, or cash on delivery — only before the transfer is sent. */
  @Throttled(RateLimitPolicies.paymentClaim)
  @Post('orders/:orderId/payment-method')
  async changeMethod(@CurrentUser() user: AuthenticatedUser, @Param('orderId') orderId: string, @Body() dto: ChangePaymentMethodDto) {
    return { data: await this.manualTransferService.changePaymentMethod(user.id, orderId, dto) };
  }

  /** F-06: the transfer was rejected (nothing, or less, arrived) — the customer will send what is still missing. */
  @Throttled(RateLimitPolicies.paymentClaim)
  @Post('orders/:orderId/send-rest')
  async sendRest(@CurrentUser() user: AuthenticatedUser, @Param('orderId', ParseUUIDPipe) orderId: string) {
    const r = await this.shortfall.sendRest(user.id, orderId);
    return { data: { amountToSendMinor: r.amountToSendMinor, status: r.payment.status } };
  }

  /** F-06: …or pays what is still missing in cash on delivery (the money that arrived stays counted). Cancelling uses the order's own cancel. */
  @Throttled(RateLimitPolicies.paymentClaim)
  @Post('orders/:orderId/rest-as-cash')
  async restAsCash(@CurrentUser() user: AuthenticatedUser, @Param('orderId', ParseUUIDPipe) orderId: string) {
    return { data: await this.shortfall.convertToCash(orderId, { customerId: user.id }) };
  }
}
