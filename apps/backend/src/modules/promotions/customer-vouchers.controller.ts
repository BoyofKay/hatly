import { Body, Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { DataSource } from 'typeorm';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/enums/role.enum';
import { AuthenticatedUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { RateLimitPolicies, Throttled } from '../../common/throttling/rate-limit-policies';
import { CartService } from '../cart/cart.service';
import { PromotionsService } from './promotions.service';

/**
 * Owner decisions 2026-12-04 (PD-020): "My vouchers" (unique codes given to or claimed by the customer), claiming a code from a QR /
 * flyer, and the basket's "deals for you" with "spend X more" (no delivery fee is known before an address, so delivery deals show their
 * minimum spend only).
 */
@ApiTags('customer-vouchers')
@Controller('customer')
@UseGuards(RolesGuard)
@Roles(Role.CUSTOMER)
export class CustomerVouchersController {
  constructor(
    private readonly promotions: PromotionsService,
    private readonly cart: CartService,
    private readonly ds: DataSource,
  ) {}

  @Get('vouchers')
  async vouchers(@CurrentUser() user: AuthenticatedUser) {
    return { data: await this.promotions.customerVouchers(user.id) };
  }

  /** Voucher history (owner 2026-12-10): newest first, 10 per page; pass `nextCursor` back as `cursor` for the next 10. */
  @Get('vouchers/history')
  async voucherHistory(@CurrentUser() user: AuthenticatedUser, @Query('cursor') cursor?: string, @Query('limit') limit?: string) {
    const { items, nextCursor } = await this.promotions.customerVoucherHistory(user.id, { cursor: cursor ?? null, limit: limit ? Number(limit) : 10 });
    return { data: items, meta: { nextCursor } };
  }

  /** The festive welcome card (owner 2026-12-05): deals for newly joined customers and their welcome vouchers. */
  @Get('welcome-offers')
  async welcomeOffers(@CurrentUser() user: AuthenticatedUser) {
    await this.promotions.issueAllCustomerVouchers(user.id); // owner 2026-12-21: the every-customer voucher arrives after sign-in
    return { data: await this.promotions.welcomeOffers(user.id) };
  }

  @Post('vouchers/claim')
  @Throttled(RateLimitPolicies.checkoutQuote)
  async claim(@CurrentUser() user: AuthenticatedUser, @Body() body: { code?: string }) {
    return { data: await this.promotions.claim(user.id, body?.code ?? '') };
  }

  @Get('deals')
  async deals(@CurrentUser() user: AuthenticatedUser) {
    await this.promotions.issueAllCustomerVouchers(user.id);
    const view = await this.cart.getCartView(user.id);
    const catalog = view.groups.filter((g) => g.vendorBranchId);
    if (catalog.length === 0) return { data: [] };
    const sectors: Array<{ id: string; marketplace_sector_id: string | null }> = await this.ds.query(
      `SELECT id, marketplace_sector_id FROM vendor_branches WHERE id = ANY($1)`,
      [catalog.map((g) => g.vendorBranchId)],
    );
    const sectorOf = new Map(sectors.map((r) => [r.id, r.marketplace_sector_id]));
    const decision = await this.promotions.decideFor(this.ds.manager, {
      customerId: user.id,
      groups: catalog.map((g) => ({ vendorBranchId: g.vendorBranchId, sectorId: sectorOf.get(g.vendorBranchId!) ?? null, subtotalMinor: g.subtotalMinor })),
      deliveryFeeMinor: null,
      existingStoreDiscountMinor: 0,
      code: null,
      lock: false,
    });
    return { data: decision.deals ?? [] };
  }
}
