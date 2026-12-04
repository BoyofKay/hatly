import { Module } from '@nestjs/common';
import { CartModule } from '../cart/cart.module';
import { AdminPromotionsController } from './admin-promotions.controller';
import { CustomerVouchersController } from './customer-vouchers.controller';
import { PromotionAlertsService } from './promotion-alerts.service';
import { PromotionsService } from './promotions.service';

@Module({
  imports: [CartModule],
  controllers: [AdminPromotionsController, CustomerVouchersController],
  providers: [PromotionsService, PromotionAlertsService],
  exports: [PromotionsService, PromotionAlertsService],
})
export class PromotionsModule {}
