import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DeliveryZone } from './entities/delivery-zone.entity';
import { DeliveryZoneOutline } from './entities/delivery-zone-outline.entity';
import { ServiceArea } from '../service-areas/entities/service-area.entity';
import { DeliveryZonesService } from './delivery-zones.service';
import { AdminDeliveryZonesController } from './admin-delivery-zones.controller';
import { DeliveryZonesController } from './delivery-zones.controller';
import { ZoneFeeEstimatesService } from './zone-fee-estimates.service';
import { DeliveryFeeCalculationModule } from '../delivery-fee/delivery-fee-calculation.module';

@Module({
  imports: [TypeOrmModule.forFeature([DeliveryZone, DeliveryZoneOutline, ServiceArea]), DeliveryFeeCalculationModule],
  controllers: [AdminDeliveryZonesController, DeliveryZonesController],
  providers: [DeliveryZonesService, ZoneFeeEstimatesService],
  exports: [DeliveryZonesService, TypeOrmModule],
})
export class DeliveryZonesModule {}
