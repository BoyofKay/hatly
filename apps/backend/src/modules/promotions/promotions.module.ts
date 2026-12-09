import { PermissionsModule } from '../permissions/permissions.module';
import { Module } from '@nestjs/common';
import { CartModule } from '../cart/cart.module';
import { AdminPromotionsController } from './admin-promotions.controller';
import { CustomerVouchersController } from './customer-vouchers.controller';
import { PromotionAlertsService } from './promotion-alerts.service';
import { PromotionsService } from './promotions.service';
import { HatlyCreditService } from './hatly-credit.service';

@Module({
  imports: [CartModule, PermissionsModule],
  controllers: [AdminPromotionsController, CustomerVouchersController],
  providers: [PromotionsService, PromotionAlertsService, HatlyCreditService],
  exports: [PromotionsService, PromotionAlertsService, HatlyCreditService],
})
export class PromotionsModule {}
