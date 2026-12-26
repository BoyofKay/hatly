import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { RequiresPermission } from '../../permissions/decorators/requires-permission.decorator';
import { Permission } from '../../permissions/permission.enum';
import { PermissionsService } from '../../permissions/permissions.service';
import { AuthenticatedUser, CurrentUser } from '../../../common/decorators/current-user.decorator';
import { InsightsService } from './insights.service';

/** Insights (analytics plan phase 1, owner 2026-12-23). Read-only aggregates; money figures need VIEW_FINANCIALS. */
@ApiTags('admin-insights')
@Controller('admin/insights')
export class InsightsController {
  constructor(
    private readonly insights: InsightsService,
    private readonly permissions: PermissionsService,
  ) {}

  @Get('funnel')
  @RequiresPermission(Permission.VIEW_REPORTS)
  async funnel(@Query('from') from?: string, @Query('to') to?: string) {
    return { data: await this.insights.funnel(from, to) };
  }

  @Get('cohorts')
  @RequiresPermission(Permission.VIEW_REPORTS)
  async cohorts(@Query('weeks') weeks?: string) {
    return { data: await this.insights.cohorts(weeks ? Number(weeks) : 12) };
  }

  @Get('heatmap')
  @RequiresPermission(Permission.VIEW_REPORTS)
  async heatmap(@Query('from') from?: string, @Query('to') to?: string) {
    return { data: await this.insights.heatmap(from, to) };
  }

  @Get('zones')
  @RequiresPermission(Permission.VIEW_REPORTS)
  async zones(@CurrentUser() user: AuthenticatedUser, @Query('from') from?: string, @Query('to') to?: string) {
    return { data: await this.insights.zones(from, to, await this.permissions.actorHolds(user, Permission.VIEW_FINANCIALS)) };
  }

  @Get('segments')
  @RequiresPermission(Permission.VIEW_REPORTS)
  async segments() {
    return { data: await this.insights.segments() };
  }

  @Get('abandoned-carts')
  @RequiresPermission(Permission.VIEW_REPORTS)
  async abandonedCarts(@CurrentUser() user: AuthenticatedUser) {
    return { data: await this.insights.abandonedCarts(await this.permissions.actorHolds(user, Permission.VIEW_FINANCIALS)) };
  }

  @Get('journey')
  @RequiresPermission(Permission.VIEW_REPORTS)
  async journey(@Query('from') from?: string, @Query('to') to?: string) {
    return { data: await this.insights.journey(from, to) };
  }

  @Get('screens')
  @RequiresPermission(Permission.VIEW_REPORTS)
  async screens(@Query('from') from?: string, @Query('to') to?: string) {
    return { data: await this.insights.screens(from, to) };
  }

  @Get('app-versions')
  @RequiresPermission(Permission.VIEW_REPORTS)
  async appVersions() {
    return { data: await this.insights.appVersions() };
  }
}
