import { Body, Controller, ForbiddenException, Get, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { AuthenticatedUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { PermissionsService } from '../permissions/permissions.service';
import { OfferFundedBy } from './offer-mechanism.enum';
import { ApiTags } from '@nestjs/swagger';
import { RequiresPermission } from '../permissions/decorators/requires-permission.decorator';
import { Permission } from '../permissions/permission.enum';
import { AdminOffersService } from './admin-offers.service';
import { CreateOfferDto } from './dto/create-offer.dto';
import { UpdateOfferRulesDto } from './dto/update-offer-rules.dto';

/**
 * FINAL DECISION: Admin manages Offers; Vendors/Vendor Staff never do
 * — no Vendor-facing Offer endpoint or permission exists anywhere in
 * this codebase, deliberately. `@RequiresPermission` alone is
 * sufficient — PermissionsGuard is global (see AdminCommissionConfigController's
 * own comment for the identical established pattern).
 *
 * Deliberately minimal beyond create/list/get/deactivate: no
 * general-purpose field-level update endpoint exists here — changing
 * an already-targeted, already-consumed Offer's discount/limits after
 * the fact risks retroactively changing the meaning of historical
 * consumption records that snapshot the Offer's shape at redemption
 * time (mitigated, but not eliminated, by those snapshots) — left as
 * an explicitly out-of-scope "eventually" item per the approved
 * contract's own wording, not an oversight.
 */
@ApiTags('admin-offers')
@Controller('admin/offers')
export class AdminOffersController {
  constructor(
    private readonly adminOffersService: AdminOffersService,
    private readonly permissions: PermissionsService,
  ) {}

  /** PD-028 E: an offer Hatly pays for (fully or shared) also needs MANAGE_HATLY_FUNDED_DISCOUNTS. */
  private async mustFund(user: AuthenticatedUser, ...fundedBy: Array<OfferFundedBy | null | undefined>): Promise<void> {
    if (fundedBy.every((f) => (f ?? OfferFundedBy.STORE) === OfferFundedBy.STORE)) return;
    if (await this.permissions.actorHolds(user, Permission.MANAGE_HATLY_FUNDED_DISCOUNTS)) return;
    throw new ForbiddenException({
      message: 'Discounts paid by Hatly (or shared) need the "Hatly-paid discounts" permission.',
      details: { code: 'HATLY_FUNDED_DISCOUNT_PERMISSION', permission: Permission.MANAGE_HATLY_FUNDED_DISCOUNTS },
    });
  }

  @Post()
  @RequiresPermission(Permission.MANAGE_OFFERS)
  async create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateOfferDto) {
    await this.mustFund(user, dto.fundedBy);
    const offer = await this.adminOffersService.create(dto);
    return { data: offer };
  }

  @Get()
  @RequiresPermission(Permission.MANAGE_OFFERS)
  async list(@Query('vendorBranchId') vendorBranchId?: string) {
    const offers = await this.adminOffersService.listForBranch(vendorBranchId);
    return { data: offers };
  }

  @Get(':id')
  @RequiresPermission(Permission.MANAGE_OFFERS)
  async getOne(@Param('id') id: string) {
    const offer = await this.adminOffersService.getOne(id);
    return { data: offer };
  }

  /** Edit the offer itself (discount, targets, coupon, dates, limits) — owner decision 2026-12-02. */
  @Put(':id/rules')
  @RequiresPermission(Permission.MANAGE_OFFERS)
  async updateRules(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Body() dto: UpdateOfferRulesDto) {
    const current = await this.adminOffersService.getOne(id);
    await this.mustFund(user, current.fundedBy, dto.fundedBy ?? current.fundedBy);
    return { data: await this.adminOffersService.updateRules(id, dto) };
  }

  @Patch(':id/activate')
  @RequiresPermission(Permission.MANAGE_OFFERS)
  async activate(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    await this.mustFund(user, (await this.adminOffersService.getOne(id)).fundedBy);
    const offer = await this.adminOffersService.activate(id);
    return { data: offer };
  }

  @Patch(':id/deactivate')
  @RequiresPermission(Permission.MANAGE_OFFERS)
  async deactivate(@Param('id') id: string) {
    const offer = await this.adminOffersService.deactivate(id);
    return { data: offer };
  }
}
