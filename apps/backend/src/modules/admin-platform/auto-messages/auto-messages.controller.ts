import { Body, Controller, Get, HttpCode, Param, Patch, Post, Put, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { RateLimitPolicies, Throttled } from '../../../common/throttling/rate-limit-policies';
import { requireUploadedFile, singleFileMultipartLimits } from '../../products/multipart-limits';
import { ApiTags } from '@nestjs/swagger';
import { RequiresAnyPermission, RequiresPermission } from '../../permissions/decorators/requires-permission.decorator';
import { Permission } from '../../permissions/permission.enum';
import { Roles } from '../../../common/decorators/roles.decorator';
import { Role } from '../../../common/enums/role.enum';
import { RolesGuard } from '../../../common/guards/roles.guard';
import { AuthenticatedUser, CurrentUser } from '../../../common/decorators/current-user.decorator';
import { AutoMessagesService } from './auto-messages.service';

const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';

/** PD-059: Messages & campaigns → Automatic messages (settings, each rule, test send, results). */
@ApiTags('admin-auto-messages')
@Controller('admin/auto-messages')
export class AdminAutoMessagesController {
  constructor(private readonly auto: AutoMessagesService) {}

  @Get()
  @RequiresAnyPermission(Permission.MARKETING_VIEW, Permission.MANAGE_OFFERS, Permission.MANAGE_CAMPAIGNS, Permission.MANAGE_BROADCASTS)
  async overview() {
    return { data: await this.auto.overview() };
  }

  @Patch('settings')
  @RequiresPermission(Permission.MANAGE_BROADCASTS)
  async settings(@CurrentUser() actor: AuthenticatedUser, @Body() body: any) {
    return { data: await this.auto.updateSettings(body ?? {}, actor.id) };
  }

  @Patch('rules/:key([A-Z0-9_]{2,30})')
  @RequiresPermission(Permission.MANAGE_BROADCASTS)
  async rule(@CurrentUser() actor: AuthenticatedUser, @Param('key') key: string, @Body() body: any) {
    return { data: await this.auto.updateRule(key, body ?? {}, actor.id) };
  }

  /** The notification's picture: JPEG/PNG, up to 1 MB (what phones reliably show in the banner). */
  @Post('rules/:key([A-Z0-9_]{2,30})/image')
  @RequiresPermission(Permission.MANAGE_BROADCASTS)
  @Throttled(RateLimitPolicies.productImageUpload)
  @UseInterceptors(FileInterceptor('image', { limits: singleFileMultipartLimits(5 * 1024 * 1024) }))
  async image(@CurrentUser() actor: AuthenticatedUser, @Param('key') key: string, @UploadedFile() file: Express.Multer.File) {
    return { data: await this.auto.uploadImage(key, requireUploadedFile(file, 'image'), actor.id) };
  }

  @Post('rules/:key([A-Z0-9_]{2,30})/test')
  @HttpCode(200)
  @RequiresPermission(Permission.MANAGE_BROADCASTS)
  async test(@Param('key') key: string, @Body() body: { phone?: string }) {
    return { data: await this.auto.testSend(key, String(body?.phone ?? '')) };
  }
}

/** The customer's own "Offers & reminders" switch and the rating popup (additive; older app builds never call them). */
@ApiTags('customer-auto-messages')
@Controller('customer')
@UseGuards(RolesGuard)
@Roles(Role.CUSTOMER)
export class CustomerAutoMessagesController {
  constructor(private readonly auto: AutoMessagesService) {}

  @Get('notification-preferences')
  async preferences(@CurrentUser() user: AuthenticatedUser) {
    return { data: await this.auto.preferences(user.id) };
  }

  @Put('notification-preferences')
  async setPreferences(@CurrentUser() user: AuthenticatedUser, @Body() body: { offersAndReminders?: unknown }) {
    return { data: await this.auto.setPreferences(user.id, body?.offersAndReminders) };
  }

  @Get('rating-prompt')
  async ratingPrompt(@CurrentUser() user: AuthenticatedUser) {
    return { data: await this.auto.ratingPrompt(user.id) };
  }

  @Post(`rating-prompt/:orderId(${UUID})/seen`)
  @HttpCode(200)
  async seen(@CurrentUser() user: AuthenticatedUser, @Param('orderId') orderId: string, @Body() body: { dismissed?: boolean }) {
    return { data: await this.auto.ratingPromptSeen(user.id, orderId, body?.dismissed === true) };
  }
}
