/** Read-only presentation of the existing operations board; never grants eligibility for a mutation. */
export type WorkspaceQueue = 'urgent' | 'all' | 'NEW' | 'PRICE' | 'VERIFY_TRANSFER' | 'STORES' | 'DISPATCH' | 'NEEDS_DRIVER' | 'PREPARING' | 'WITH_DRIVER' | 'EXCEPTIONS';
export interface WorkspaceRow {
  id: string;
  status: string;
  reason: string;
  priceHold?: string | null;
  unverifiedTransfer?: boolean;
  storeAcceptanceLate?: boolean;
  preparationLate?: boolean;
  addressReview?: boolean;
  fulfillmentType?: string;
  segments: { status: string; groupType?: string }[];
  driver?: { id: string; name: string } | null;
  exceptions?: { id: string; status: string; type: string; priority?: string }[];
  openDispatchAlerts?: string[];
}
const ACTIVE = new Set(['PENDING', 'CONFIRMED', 'PREPARING', 'READY_FOR_PICKUP', 'ASSIGNED_TO_DRIVER', 'PICKED_UP', 'ON_THE_WAY']);
const URGENT = new Set(['STORE_NOT_ACCEPTED', 'DRIVER_OFFLINE', 'NEEDS_DRIVER', 'VERIFY_TRANSFER', 'NEW', 'DRIVER_NOT_ACKNOWLEDGED', 'PREPARATION_LATE']);
export const isActiveWorkspaceOrder = (row: WorkspaceRow) => ACTIVE.has(row.status);
export function matchesWorkspaceQueue(row: WorkspaceRow, queue: WorkspaceQueue): boolean {
  if (!isActiveWorkspaceOrder(row)) return false;
  const pricing = Boolean(row.priceHold);
  const transfer = Boolean(row.unverifiedTransfer) && ['PENDING', 'CONFIRMED', 'PREPARING'].includes(row.status);
  const exceptions = Boolean(row.addressReview || row.exceptions?.length);
  const dispatch = row.reason === 'NEEDS_DRIVER' || Boolean(row.openDispatchAlerts?.length) || ['DRIVER_OFFLINE', 'DRIVER_NOT_ACKNOWLEDGED'].includes(row.reason);
  const stores = row.segments.some(s => s.groupType !== 'AD_HOC_SERVICE' && ['PENDING', 'CONFIRMED', 'PREPARING', 'READY_FOR_PICKUP'].includes(s.status));
  switch (queue) {
    case 'all': return true;
    case 'urgent': return URGENT.has(row.reason) || pricing || transfer || exceptions || dispatch || Boolean(row.storeAcceptanceLate || row.preparationLate);
    case 'NEW': return row.status === 'PENDING' || ['NEW', 'STORE_NOT_ACCEPTED'].includes(row.reason);
    case 'PRICE': return pricing;
    case 'VERIFY_TRANSFER': return transfer;
    case 'STORES': return stores;
    // This precise filter also powers the legacy bulk-assignment selection; do not include ineligible rows.
    case 'DISPATCH': return dispatch;
    case 'NEEDS_DRIVER': return row.reason === 'NEEDS_DRIVER';
    case 'PREPARING': return ['PREPARING', 'PREPARATION_LATE'].includes(row.reason) || row.segments.some(s => ['CONFIRMED', 'PREPARING'].includes(s.status));
    case 'WITH_DRIVER': return ['ASSIGNED_TO_DRIVER', 'PICKED_UP', 'ON_THE_WAY'].includes(row.status) || row.fulfillmentType === 'PICKUP' && row.status === 'READY_FOR_PICKUP';
    case 'EXCEPTIONS': return exceptions;
  }
}
