import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsInt, IsString, Matches, Max, Min, ValidateNested } from 'class-validator';
import { AuthenticatedUser, CurrentUser } from '../../../common/decorators/current-user.decorator';
import { Roles } from '../../../common/decorators/roles.decorator';
import { Role } from '../../../common/enums/role.enum';
import { RolesGuard } from '../../../common/guards/roles.guard';
import { ExplicitlyAudited } from '../../audit/admin-mutation-audit.interceptor';
import { TeamMonitoringService } from './team-monitoring.service';

class ScheduleSlotDto {
  @IsInt() @Min(0) @Max(6) weekday: number;
  @IsString() @Matches(/^([01]\d|2[0-3]):[0-5]\d$/) start: string;
  @IsString() @Matches(/^([01]\d|2[0-3]):[0-5]\d$/) end: string;
}

class ScheduleDto {
  @IsArray() @ArrayMaxSize(28) @ValidateNested({ each: true }) @Type(() => ScheduleSlotDto) slots: ScheduleSlotDto[];
}

/**
 * PD-028 B, C, D — Team performance. Access is decided inside the service by permission and staff level (own / lower levels), so
 * every route here is open to staff accounts and refuses with 403 when the person holds neither performance permission.
 */
@ApiTags('admin-team')
@Controller('admin/team')
@UseGuards(RolesGuard)
@Roles(Role.ADMIN, Role.SUPER_ADMIN)
export class TeamMonitoringController {
  constructor(private readonly team: TeamMonitoringService) {}

  /** Presence, not an action: kept out of the audit log (it would add a row a minute per person). */
  @Post('heartbeat')
  @HttpCode(204)
  @ExplicitlyAudited()
  async heartbeat(@CurrentUser() user: AuthenticatedUser): Promise<void> {
    await this.team.heartbeat(user.id);
  }

  /** Sign-out from the panel ends the current stretch of activity (sign-in itself is already in the audit log). */
  @Post('sign-out')
  @HttpCode(204)
  @ExplicitlyAudited()
  async signOut(@CurrentUser() user: AuthenticatedUser): Promise<void> {
    await this.team.signOut(user.id);
  }

  @Get('now')
  async now(@CurrentUser() user: AuthenticatedUser) {
    return { data: await this.team.now(user) };
  }

  @Get('staff-kpis')
  async staffKpis(@CurrentUser() user: AuthenticatedUser, @Query('from') from?: string, @Query('to') to?: string) {
    return { data: await this.team.staffKpis(user, from, to) };
  }

  @Get('driver-kpis')
  async driverKpis(@CurrentUser() user: AuthenticatedUser, @Query('from') from?: string, @Query('to') to?: string) {
    return { data: await this.team.driverKpis(user, from, to) };
  }

  @Get('activity')
  async activity(
    @CurrentUser() user: AuthenticatedUser,
    @Query('userId', new ParseUUIDPipe({ optional: true })) userId?: string,
    @Query('orderId', new ParseUUIDPipe({ optional: true })) orderId?: string,
    @Query('orderNumber') orderNumber?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('before') before?: string,
    @Query('limit') limit?: string,
  ) {
    return { data: await this.team.activity(user, { userId, orderId, orderNumber, from, to, before, limit: limit ? Number(limit) : undefined }) };
  }

  @Get('schedules/:userId')
  async schedule(@CurrentUser() user: AuthenticatedUser, @Param('userId', ParseUUIDPipe) userId: string) {
    return { data: await this.team.getSchedule(user, userId) };
  }

  @Put('schedules/:userId')
  async setSchedule(@CurrentUser() user: AuthenticatedUser, @Param('userId', ParseUUIDPipe) userId: string, @Body() body: ScheduleDto) {
    return { data: await this.team.setSchedule(user, userId, body.slots) };
  }

  @Get('targets')
  async targets(@CurrentUser() user: AuthenticatedUser) {
    return { data: await this.team.getTargets(user) };
  }

  @Put('targets')
  async setTargets(@CurrentUser() user: AuthenticatedUser, @Body() body: Record<string, unknown>) {
    return { data: await this.team.setTargets(user, body) };
  }
}
