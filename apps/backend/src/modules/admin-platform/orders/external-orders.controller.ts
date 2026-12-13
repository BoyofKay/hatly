import { Body, Controller, Get, Param, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { DataSource } from 'typeorm';
import { RequiresPermission } from '../../permissions/decorators/requires-permission.decorator';
import { Permission } from '../../permissions/permission.enum';
import { AuthenticatedUser, CurrentUser } from '../../../common/decorators/current-user.decorator';
import { AdminAuditAction, AdminAuditService } from '../../audit/admin-audit.service';
import { ExplicitlyAudited } from '../../audit/admin-mutation-audit.interceptor';
import { AdminCancelReason } from './admin-order-extras.service';
import { CreateExternalOrderInput, ExternalOrdersService } from './external-orders.service';

const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';

/** PD-039 (owner 2026-12-13): External orders (a store needs a driver) and Direct orders (phone / WhatsApp customers), created by Operations. */
@ApiTags('admin-orders')
@Controller('admin/external-orders')
export class ExternalOrdersController {
  constructor(
    private readonly service: ExternalOrdersService,
    private readonly audit: AdminAuditService,
    private readonly ds: DataSource,
  ) {}

  /** What the form offers: registered stores (pickup, External orders only) and the active neighbourhoods / villages (drop-off). */
  @Get('form-options')
  @RequiresPermission(Permission.MANAGE_EXTERNAL_ORDERS)
  async formOptions() {
    const zones = await this.ds.query(
      `SELECT z.id, z.name, z.name_ar, z.zone_name, z.zone_name_ar, z.city, z.city_ar
         FROM delivery_zones z JOIN service_areas a ON a.id = z.service_area_id
        WHERE z.is_active AND z.parent_is_active AND a.is_active AND z.deleted_at IS NULL
        ORDER BY z.area_order, z.zone_name, z.display_order, z.name LIMIT 2000`,
    );
    return {
      data: {
        stores: await this.service.pickupStores(),
        zones: zones.map((z: any) => ({ id: z.id, name: z.name, nameAr: z.name_ar, areaName: z.zone_name ?? null, areaNameAr: z.zone_name_ar ?? null, city: z.city, cityAr: z.city_ar })),
      },
    };
  }

  @Post()
  @RequiresPermission(Permission.MANAGE_EXTERNAL_ORDERS)
  @ExplicitlyAudited()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async create(@CurrentUser() actor: AuthenticatedUser, @Body() body: CreateExternalOrderInput) {
    const result = await this.service.create(actor.id, body);
    await this.audit.record({
      actorUserId: actor.id, actorRole: actor.role, action: AdminAuditAction.EXTERNAL_ORDER_CREATED, targetType: 'order', targetId: result.orderId,
      metadata: { kind: body?.kind, orderNumber: result.orderNumber, deliveryFeeMinor: result.deliveryFeeMinor },
    });
    return { data: result };
  }

  @Patch(`:id(${UUID})`)
  @RequiresPermission(Permission.MANAGE_EXTERNAL_ORDERS)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async update(@CurrentUser() actor: AuthenticatedUser, @Param('id') id: string, @Body() body: { contactName?: string | null; contactPhone?: string | null; description?: string; pickupText?: string; dropoffText?: string }) {
    return { data: await this.service.update(actor.id, id, body ?? {}) };
  }

  @Post(`:id(${UUID})/cancel`)
  @RequiresPermission(Permission.MANAGE_EXTERNAL_ORDERS)
  @ExplicitlyAudited()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  async cancel(@CurrentUser() actor: AuthenticatedUser, @Param('id') id: string, @Body() body: { reasonCode: AdminCancelReason; reasonText?: string }) {
    const result = await this.service.cancel(actor, id, body?.reasonCode, body?.reasonText);
    await this.audit.record({
      actorUserId: actor.id, actorRole: actor.role, action: AdminAuditAction.ORDER_ADMIN_CANCELLED, targetType: 'order', targetId: id,
      metadata: { reasonCode: body?.reasonCode, orderNumber: result.orderNumber, external: true },
    });
    return { data: result };
  }
}
