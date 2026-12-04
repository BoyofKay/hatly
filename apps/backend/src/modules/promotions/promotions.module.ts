import { Module } from '@nestjs/common';
import { CartModule } from '../cart/cart.module';
import { AdminPromotionsController } from './admin-promotions.controller';
import { CustomerVouchersController } from './customer-vouchers.controller';
import { PromotionsService } from './promotions.service';

@Module({
  imports: [CartModule],
  controllers: [AdminPromotionsController, CustomerVouchersController],
  providers: [PromotionsService],
  exports: [PromotionsService],
})
export class PromotionsModule {}
