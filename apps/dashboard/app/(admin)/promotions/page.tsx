'use client';

import { PromotionsManager } from '../../../components/marketing/PromotionsManager';

/** Codes & deals («أكواد وخصومات», PD-022): promo codes and automatic deals. Voucher pools are on /vouchers. */
export default function PromotionsPage() {
  return <PromotionsManager mode="deals" />;
}
