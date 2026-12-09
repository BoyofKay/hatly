import { Body, Controller, ForbiddenException, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { PermissionsService } from '../permissions/permissions.service';
import { ApiTags } from '@nestjs/swagger';
import { AuthenticatedUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequiresPermission } from '../permissions/decorators/requires-permission.decorator';
import { Permission } from '../permissions/permission.enum';
import { PromotionAlertsService } from './promotion-alerts.service';
import { PromotionInput, PromotionsService } from './promotions.service';

/** Admin › Offers › Promotions: Hatly-wide / per-store codes and delivery-fee campaigns, with their uses (owner decision 2026-11-27). */
@ApiTags('admin-promotions')
@Controller('admin/promotions')
export class AdminPromotionsController {
  constructor(
    private readonly promotions: PromotionsService,
    private readonly alerts: PromotionAlertsService,
    private readonly permissionsService: PermissionsService,
  ) {}

  /** Campaign board: every promotion's uses, spend against budget, orders kept / cancelled, codes given / used. */
  @Get('board')
  @RequiresPermission(Permission.MANAGE_OFFERS)
  async board() {
    return { data: await this.promotions.board() };
  }

  @Get('alerts')
  @RequiresPermission(Permission.MANAGE_OFFERS)
  async listAlerts(@Query('status') status?: string) {
    return { data: await this.alerts.list(status), meta: { open: await this.alerts.openCount() } };
  }

  @Post('alerts/:alertId/resolve')
  @RequiresPermission(Permission.MANAGE_OFFERS)
  async resolveAlert(@CurrentUser() user: AuthenticatedUser, @Param('alertId', ParseUUIDPipe) alertId: string, @Body() body: { status?: string; note?: string }) {
    return { data: await this.alerts.resolve(alertId, String(body?.status ?? ''), body?.note, user.id) };
  }

  @Get()
  @RequiresPermission(Permission.MANAGE_OFFERS)
  async list() {
    return { data: await this.promotions.list() };
  }

  @Get(':id/redemptions')
  @RequiresPermission(Permission.MANAGE_OFFERS)
  async redemptions(@Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.promotions.redemptions(id) };
  }

  @Post()
  @RequiresPermission(Permission.MANAGE_OFFERS, Permission.MANAGE_HATLY_FUNDED_DISCOUNTS) // PD-028 E: Hatly pays
  async create(@CurrentUser() user: AuthenticatedUser, @Body() body: PromotionInput) {
    return { data: await this.promotions.create(body, user.id) };
  }

  @Put(':id')
  @RequiresPermission(Permission.MANAGE_OFFERS, Permission.MANAGE_HATLY_FUNDED_DISCOUNTS) // PD-028 E: Hatly pays
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() body: PromotionInput) {
    return { data: await this.promotions.update(id, body) };
  }

  @Patch(':id/active')
  @RequiresPermission(Permission.MANAGE_OFFERS)
  async setActive(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string, @Body() body: { active: boolean }) {
    // PD-028 E: switching a Hatly deal ON spends Hatly's money; switching it off needs only MANAGE_OFFERS.
    if (body?.active === true && !(await this.permissionsService.actorHolds(user, Permission.MANAGE_HATLY_FUNDED_DISCOUNTS))) {
      throw new ForbiddenException({ message: 'Switching on a Hatly deal needs the "Hatly-paid discounts" permission.', details: { code: 'HATLY_FUNDED_DISCOUNT_PERMISSION' } });
    }
    return { data: await this.promotions.setActive(id, body?.active === true) };
  }

  // ---- unique voucher codes (owner decisions 2026-12-04) ----
  @Post(':id/batches')
  @RequiresPermission(Permission.MANAGE_OFFERS, Permission.MANAGE_HATLY_FUNDED_DISCOUNTS) // PD-028 E: Hatly pays
  async createBatch(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string, @Body() body: { label?: string; quantity?: number; prefix?: string; customerId?: string | null }) {
    return { data: await this.promotions.createBatch(id, body ?? {}, user.id) };
  }

  @Get(':id/batches')
  @RequiresPermission(Permission.MANAGE_OFFERS)
  async batches(@Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.promotions.batches(id) };
  }

  @Get('batches/:batchId/codes')
  @RequiresPermission(Permission.MANAGE_OFFERS)
  async batchCodes(@Param('batchId', ParseUUIDPipe) batchId: string) {
    return { data: await this.promotions.batchCodes(batchId) };
  }

  @Post('batches/:batchId/disable')
  @RequiresPermission(Permission.MANAGE_OFFERS)
  async disableBatch(@Param('batchId', ParseUUIDPipe) batchId: string, @Body() body: { disabled?: boolean }) {
    return { data: await this.promotions.setBatchDisabled(batchId, body?.disabled !== false) };
  }

  /** "Show next QR" (owner decision 2026-12-04, round 2): one new code shown on this screen; the unscanned one before it is switched off. */
  @Post(':id/next-qr')
  @RequiresPermission(Permission.MANAGE_OFFERS)
  async nextQr(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string, @Body() body: { skipCodeId?: string | null }) {
    return { data: await this.promotions.nextOnScreenCode(id, user.id, body?.skipCodeId && /^[0-9a-f-]{36}$/i.test(body.skipCodeId) ? body.skipCodeId : null) };
  }

  /** The screen was closed or moved on while its QR was not scanned. */
  @Post(':id/codes/:codeId/withdraw')
  @RequiresPermission(Permission.MANAGE_OFFERS)
  async withdraw(@Param('id', ParseUUIDPipe) id: string, @Param('codeId', ParseUUIDPipe) codeId: string) {
    return { data: await this.promotions.withdrawShownCode(null, id, codeId) };
  }

  @Get(':id/codes')
  @RequiresPermission(Permission.MANAGE_OFFERS)
  async codes(@Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.promotions.promotionCodes(id) };
  }

  @Get('codes/:codeId')
  @RequiresPermission(Permission.MANAGE_OFFERS)
  async codeStatus(@Param('codeId', ParseUUIDPipe) codeId: string) {
    return { data: await this.promotions.codeStatus(codeId) };
  }

  @Post('codes/:codeId/disable')
  @RequiresPermission(Permission.MANAGE_OFFERS)
  async disableCode(@Param('codeId', ParseUUIDPipe) codeId: string, @Body() body: { disabled?: boolean }) {
    return { data: await this.promotions.setCodeDisabled(codeId, body?.disabled !== false) };
  }
}
