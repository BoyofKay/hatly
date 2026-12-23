import { Body, Controller, HttpCode, HttpStatus, Post, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Request } from 'express';
import { Public } from '../../common/decorators/public.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/enums/role.enum';
import { RolesGuard } from '../../common/guards/roles.guard';
import { AuthenticatedUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { AppEventsService } from './app-events.service';

/**
 * Customer app journey events (owner 2026-12-23). `POST /app-events` for guests, `POST /me/app-events` when signed in (the events are
 * then linked to the customer so Insights can follow them to their orders). Both answer 202 with how many events were kept. A phone
 * sends about 3 batches a minute; the guest limit (60 a minute per address) leaves room for many phones sharing one mobile-network
 * address, and a batch holds at most 50 events. The service also caps what is stored per hour.
 */
@ApiTags('app-events')
@Controller()
export class AppEventsController {
  constructor(private readonly events: AppEventsService) {}

  @Public()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Post('app-events')
  @HttpCode(HttpStatus.ACCEPTED)
  async guest(@Body() body: unknown, @Req() req: Request) {
    return { data: { kept: await this.events.record(body, null, req.get('x-hatly-app')) } };
  }

  @UseGuards(RolesGuard)
  @Roles(Role.CUSTOMER)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('me/app-events')
  @HttpCode(HttpStatus.ACCEPTED)
  async signedIn(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown, @Req() req: Request) {
    return { data: { kept: await this.events.record(body, user.id, req.get('x-hatly-app')) } };
  }
}
