'use client';

import { PromotionsManager } from '../../../components/marketing/PromotionsManager';

/** Vouchers («القسائم», PD-022 C): pools of unique codes, given automatically and/or shown on screen from the same pool. */
export default function VouchersPage() {
  return <PromotionsManager mode="vouchers" />;
}
