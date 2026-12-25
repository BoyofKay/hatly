import { apiClient } from './client';

/**
 * Mirrors the real `Payment` entity exactly (payments/entities/payment.entity.ts).
 * CONFIRMED: no InstaPay/Wallet distinction exists on the backend —
 * `method` is only ever `'MANUAL_TRANSFER'` here (this list is already
 * filtered to `UNDER_REVIEW`, all of which are manual transfers); that
 * sub-choice is only visible in the customer's WhatsApp message to
 * Admin, never a backend field. Not fabricated here.
 */
export interface ManualTransferPayment {
  id: string;
  orderId: string;
  method: string;
  status: string;
  amountMinor: number | null;
  claimedAt: string | null;
  verifiedByUserId: string | null;
  verifiedAt: string | null;
  rejectionReason: string | null;
  /** Context for the reviewer (added 2026-11-07; optional for older backends). */
  orderNumber?: string | null;
  orderStatus?: string | null;
  orderTotalMinor?: number | null;
  customerName?: string | null;
  customerPhone?: string | null;
  /** Owner UAT 2026-11-28: the app the customer chose and Hatly's number on it. */
  electronicPaymentMethod?: string | null;
  hatlyNumber?: string | null;
  /** F-06: money already confirmed as received for this payment (a second transfer for the rest); the review checks amount − received. */
  receivedMinor?: number;
  rejectionCode?: 'NO_TRANSFER' | 'WRONG_AMOUNT' | null;
  /** Not-confirmed list only: when the order was placed. */
  createdAt?: string;
}

/** The Manual Transfer payment of an order, found by its number (HT-…). */
export interface TransferByOrder {
  paymentId: string;
  orderId: string;
  orderNumber: string;
  status: string;
  amountMinor: number | null;
  refundedMinor: number;
  customerName: string | null;
}

export async function findTransferByOrderNumber(orderNumber: string): Promise<TransferByOrder> {
  const res = await apiClient.get(`/admin/manual-transfer-payments/by-order/${encodeURIComponent(orderNumber.trim())}`);
  return res.data.data;
}

export async function listUnderReviewPayments(): Promise<ManualTransferPayment[]> {
  const res = await apiClient.get('/admin/manual-transfer-payments');
  return res.data.data;
}

/** Owner 2026-12-25: transfers the customer has not confirmed in the app yet (open orders) — Operations may approve one whose money arrived. */
export async function listNotConfirmedPayments(): Promise<ManualTransferPayment[]> {
  const res = await apiClient.get('/admin/manual-transfer-payments/not-confirmed');
  return res.data.data;
}

export async function approvePayment(paymentId: string): Promise<void> {
  await apiClient.post(`/admin/manual-transfer-payments/${paymentId}/approve`);
}

/** F-06 (owner 2026-12-10): a rejection always says why; a smaller amount carries what arrived. `note` stays optional. */
export async function rejectPayment(paymentId: string, r: { code: 'NO_TRANSFER' | 'WRONG_AMOUNT'; receivedMinor?: number; note?: string }): Promise<void> {
  await apiClient.post(`/admin/manual-transfer-payments/${paymentId}/reject`, { code: r.code, ...(r.receivedMinor != null ? { receivedMinor: r.receivedMinor } : {}), ...(r.note ? { reason: r.note } : {}) });
}

/** F-06: Operations settle a short transfer by collecting the rest in cash on delivery (the same as the customer's own choice). */
export async function restAsCash(orderId: string): Promise<{ paymentMethod: 'COD'; receivedMinor: number; amountDueMinor: number | null }> {
  const res = await apiClient.post(`/admin/manual-transfer-payments/orders/${orderId}/rest-as-cash`);
  return res.data.data;
}

/**
 * M3a (Launch-Readiness Gap Audit, G-25). Reuses the existing, unchanged
 * `POST admin/manual-transfer-payments/:id/refund` exactly — a manually
 * recorded refund against an already-PAID transfer (distinct from, and
 * never a replacement for, the automatic partial-cancellation refund
 * path or the separate Failed-Delivery refund endpoint). The backend
 * computes/validates everything (PAID-only, idempotent per paymentId);
 * this never recalculates an amount.
 */
export async function recordManualTransferRefund(paymentId: string, amountMinor: number, reason?: string, requestId?: string): Promise<void> {
  // F-42: `requestId` is one id per refund form, so a second refund of the same transfer is recorded (not taken for a replay) and a
  // double click or retry of the same form is recorded once.
  await apiClient.post(`/admin/manual-transfer-payments/${paymentId}/refund`, { amountMinor, ...(reason ? { reason } : {}), ...(requestId ? { requestId } : {}) });
}
