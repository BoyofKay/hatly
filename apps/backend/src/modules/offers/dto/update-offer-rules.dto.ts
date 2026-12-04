import { PartialType } from '@nestjs/swagger';
import { CreateOfferDto } from './create-offer.dto';

/** Owner decision 2026-12-02: edit any field of an offer (rules checked in AdminOffersService.updateRules). */
export class UpdateOfferRulesDto extends PartialType(CreateOfferDto) {}
