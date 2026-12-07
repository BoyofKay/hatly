/**
 * Offers — Final System. Exactly two mechanisms, each Offer uses
 * exactly one — CONFIRMED, never mixed, never a third mechanism.
 * SUBTOTAL_DISCOUNT: percentage/fixed off the ELIGIBLE SUBTOTAL of a
 * VendorBranch segment. FLASH_SALE: a fixed special selling price for
 * specific product(s), with cumulative per-customer and global
 * quantity allocation.
 */
export enum OfferMechanism {
  SUBTOTAL_DISCOUNT = 'SUBTOTAL_DISCOUNT',
  FLASH_SALE = 'FLASH_SALE',
  /**
   * PD-027 (owner 2026-12-07): buy X, get Y at Z% off (Z = 100: free). "Buy 1 get 1", "50% off the second piece", "the 3rd free".
   * The cheapest qualifying pieces get the discount; repeats (buy 4 under 1+1 = 2 discounted), at most `perOrderLimit` times per
   * order. Never weighed items. Recorded per order item, like a flash sale.
   */
  BUY_X_GET_Y = 'BUY_X_GET_Y',
}

/** PD-027: who pays an offer's discount. STORE: the driver pays the store less at pickup. HATLY: the store is paid in full. SHARED: the
 * store is paid in full at pickup and owes its percentage at its settlement. */
export enum OfferFundedBy {
  STORE = 'STORE',
  HATLY = 'HATLY',
  SHARED = 'SHARED',
}

/** The item-level mechanisms (recorded per order item). */
export const ITEM_MECHANISMS = [OfferMechanism.FLASH_SALE, OfferMechanism.BUY_X_GET_Y];
