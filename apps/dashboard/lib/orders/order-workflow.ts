import type { AdminOrderDetail } from '../api/admin-failed-deliveries';

type WorkState = 'done' | 'active' | 'waiting' | 'blocked' | 'failed' | 'skipped';
export type WorkStep = { id: 'received' | 'validation' | 'stores' | 'dispatch' | 'outcome'; state: WorkState };
export const TERMINAL_ORDERS = ['DELIVERED', 'COLLECTED', 'FAILED_DELIVERY', 'CANCELLED'];
export function orderWorkFacts(order: AdminOrderDetail) {
  const terminal = TERMINAL_ORDERS.includes(order.status);
  const successful = ['DELIVERED', 'COLLECTED'].includes(order.status);
  const segments = order.segments.filter(s => s.status !== 'CANCELLED');
  const vendor = segments.filter(s => s.groupType !== 'AD_HOC_SERVICE');
  const pendingPrices = segments.flatMap(s => s.items).filter(i => i.priceStatus === 'PENDING').length;
  const pricing = pendingPrices > 0 || order.priceConfirmation?.status === 'PRICING' || order.priceNotice?.status === 'PRICING';
  const awaitingPrice = order.priceConfirmation?.status === 'AWAITING_CUSTOMER';
  const transfer = order.paymentMethod === 'MANUAL_TRANSFER' && order.payment?.status !== 'PAID';
  const storePending = vendor.filter(s => s.status === 'PENDING').length;
  const storePreparing = vendor.filter(s => ['CONFIRMED','PREPARING'].includes(s.status)).length;
  const storeReady = vendor.length > 0 && vendor.every(s => ['READY_FOR_PICKUP','PICKED_UP','DELIVERED','COLLECTED'].includes(s.status));
  const assigned = !!order.driver || !!order.delivery?.assignedAt;
  const pickedUp = !!order.delivery?.pickedUpAt || ['PICKED_UP','ON_THE_WAY','DELIVERED'].includes(order.status);
  const pickup = order.fulfillmentType === 'PICKUP';
  const dispatchAlerts = (order.dispatchAlerts ?? []).filter(a => !a.resolvedAt);
  const removed = order.segments.flatMap(s => s.removedItems ?? []);
  const special = segments.flatMap(s => s.items).filter(i => !!i.notes?.trim() || !!i.options?.length || i.productId === null).length;
  // Independent lanes: assignment can happen before price acceptance or store readiness.
  // A stopped/cancelled order never fabricates completion of unfinished stages.
  const stopped = terminal && !successful;
  const unfinished = (state: WorkState): WorkState => stopped ? 'waiting' : state;
  const steps: WorkStep[] = [
    { id: 'received', state: 'done' },
    { id: 'validation', state: pricing || awaitingPrice || transfer ? unfinished('blocked') : 'done' },
    { id: 'stores', state: vendor.length === 0 ? 'skipped' : storeReady || successful ? 'done' : unfinished(storePending > 0 || storePreparing > 0 ? 'active' : 'waiting') },
    { id: 'dispatch', state: pickup ? (successful ? 'done' : unfinished(order.status === 'READY_FOR_PICKUP' ? 'active' : 'waiting')) : pickedUp || successful ? 'done' : unfinished(dispatchAlerts.length ? 'blocked' : assigned ? 'active' : 'waiting') },
    { id: 'outcome', state: successful ? 'done' : terminal ? 'failed' : 'waiting' },
  ];
  return { terminal, successful, pricing, awaitingPrice, transfer, pendingPrices, vendor, storePending, storePreparing, storeReady, assigned, pickedUp, pickup, dispatchAlerts, removed, special, steps };
}

// The persisted unit/weight amount is gross; the persisted item offer is recorded separately.
// Do not infer an order-level coupon allocation or calculate any payable balance in the UI.
export function orderLineAmounts(item: AdminOrderDetail['segments'][number]['items'][number]) {
  if (item.priceStatus === 'PENDING') return { gross: null, discount: null, net: null };
  const gross = item.productId === null
    ? item.actualAmountMinor
    : item.finalAmountMinor ?? item.estimatedAmountMinor ?? (item.unitPriceMinor != null ? item.unitPriceMinor * item.quantity : null);
  const discount = item.offerDiscountAmountMinor ?? 0;
  return { gross, discount, net: gross == null || discount > gross ? null : gross - discount };
}
