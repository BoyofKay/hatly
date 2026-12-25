import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { RequiresPermission } from '../permissions/decorators/requires-permission.decorator';
import { Permission } from '../permissions/permission.enum';
import { CurrentUser, AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { AdminManualTransferService } from './admin-manual-transfer.service';
import { RejectManualTransferDto } from './dto/reject-manual-transfer.dto';
import { ManualTransferRefundService } from './manual-transfer-refund.service';
import { RecordRefundDto } from './dto/record-refund.dto';
import { MarkRefundSentDto } from './dto/mark-refund-sent.dto';
import { TransferShortfallService } from './transfer-shortfall.service';

/**
 * No @UseGuards here — PermissionsGuard is global, same pattern as
 * every other admin-facing controller in this codebase.
 */
@ApiTags('admin-manual-transfer')
@Controller('admin/manual-transfer-payments')
export class AdminManualTransferController {
  constructor(
    private readonly adminManualTransferService: AdminManualTransferService,
    private readonly manualTransferRefundService: ManualTransferRefundService,
    private readonly shortfall: TransferShortfallService,
  ) {}

  @Get()
  @RequiresPermission(Permission.VERIFY_MANUAL_PAYMENTS)
  async list() {
    const payments = await this.adminManualTransferService.listUnderReview();
    return { data: payments };
  }

  /** The Manual Transfer payment of an order, by its number (HT-…) — what the refund form uses instead of an internal id. */
  /** Owner 2026-12-25: transfers the customer has not confirmed in the app yet (open orders), for approval when the money arrived. */
  @Get('not-confirmed')
  @RequiresPermission(Permission.VERIFY_MANUAL_PAYMENTS)
  async listNotConfirmed() {
    return { data: await this.adminManualTransferService.listNotConfirmed() };
  }

  @Get('by-order/:orderNumber')
  @RequiresPermission(Permission.VERIFY_MANUAL_PAYMENTS)
  async byOrder(@Param('orderNumber') orderNumber: string) {
    return { data: await this.adminManualTransferService.findByOrderNumber(orderNumber) };
  }

  /** Recorded refund obligations; `?sent=false` = still to be sent, `?sent=true` = already sent. */
  @Get('refunds')
  @RequiresPermission(Permission.VERIFY_MANUAL_PAYMENTS)
  async listRefunds(@Query('sent') sent?: string, @Query('open') open?: string) {
    const filter = { ...(sent === 'true' ? { sent: true } : sent === 'false' ? { sent: false } : {}), ...(open === 'true' ? { open: true } : {}) };
    return { data: await this.adminManualTransferService.listRefunds(filter) };
  }

  /** Operations confirm the refund money was really sent to the customer (the ledger entry alone never says so). Audited as an admin mutation. */
  @Post('refunds/:eventId/mark-sent')
  @RequiresPermission(Permission.VERIFY_MANUAL_PAYMENTS)
  async markRefundSent(@CurrentUser() user: AuthenticatedUser, @Param('eventId') eventId: string, @Body() dto: MarkRefundSentDto) {
    return { data: await this.adminManualTransferService.markRefundSent(eventId, user.id, dto.note) };
  }

  /** Owner UAT 2026-11-28: the customer was told about the sent refund. Only after "mark sent"; once. */
  @Post('refunds/:eventId/customer-notified')
  @RequiresPermission(Permission.VERIFY_MANUAL_PAYMENTS)
  async markRefundCustomerNotified(@CurrentUser() user: AuthenticatedUser, @Param('eventId') eventId: string) {
    return { data: await this.adminManualTransferService.markRefundCustomerNotified(eventId, user.id) };
  }

  @Post(':paymentId/approve')
  @RequiresPermission(Permission.VERIFY_MANUAL_PAYMENTS)
  async approve(@CurrentUser() user: AuthenticatedUser, @Param('paymentId', ParseUUIDPipe) paymentId: string) {
    const payment = await this.adminManualTransferService.approve(paymentId, user.id);
    return { data: payment };
  }

  @Post(':paymentId/reject')
  @RequiresPermission(Permission.VERIFY_MANUAL_PAYMENTS)
  async reject(
    @CurrentUser() user: AuthenticatedUser,
    @Param('paymentId', ParseUUIDPipe) paymentId: string,
    @Body() dto: RejectManualTransferDto,
  ) {
    // F-06: with a reason code the payment waits for the customer's choice; without one (older clients) it is the terminal rejection.
    // A payment that already holds a confirmed part (the review of "the rest") is never rejected terminally: that money is real and must
    // stay refundable — an older client's plain reject means "the rest did not arrive".
    const code = dto.code ?? ((await this.shortfall.receivedSoFarMinor(paymentId)) > 0 ? 'NO_TRANSFER' : undefined);
    const payment = code
      ? await this.shortfall.reject(paymentId, user.id, { code, receivedMinor: dto.receivedMinor, note: dto.reason })
      : await this.adminManualTransferService.reject(paymentId, user.id, dto.reason);
    return { data: payment };
  }

  /** F-06: Operations settle a short transfer as cash on delivery for the rest (the same as the customer's choice). Cancel = the order's cancel. */
  @Post('orders/:orderId/rest-as-cash')
  @RequiresPermission(Permission.VERIFY_MANUAL_PAYMENTS)
  async restAsCash(@Param('orderId', ParseUUIDPipe) orderId: string) {
    return { data: await this.shortfall.convertToCash(orderId, {}) };
  }

  /**
   * PHASE F addition. Reuses VERIFY_MANUAL_PAYMENTS — the same Admin
   * authority that verifies a transfer is the natural one to record a
   * refund against it; no new permission introduced.
   */
  @Post(':paymentId/refund')
  @RequiresPermission(Permission.VERIFY_MANUAL_PAYMENTS)
  async refund(
    @CurrentUser() user: AuthenticatedUser,
    @Param('paymentId', ParseUUIDPipe) paymentId: string,
    @Body() dto: RecordRefundDto,
  ) {
    await this.manualTransferRefundService.recordAdminRefund({
      paymentId,
      amountMinor: dto.amountMinor,
      reason: dto.reason,
      actorUserId: user.id,
      requestId: dto.requestId,
    });
    return { data: { recorded: true } };
  }
}
