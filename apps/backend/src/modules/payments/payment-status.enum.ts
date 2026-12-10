/**
 * CONFIRMED business decision (Manual Transfer payment). PAID and
 * REJECTED are terminal — no transition is ever defined out of
 * either. CUSTOMER_CLAIMED_TRANSFER -> UNDER_REVIEW happens
 * automatically as part of the same claim action (confirmed: "an
 * automatic state transition, not a separate Admin action") — see
 * PaymentStateMachineService's own doc comment for exactly how.
 */
export enum PaymentStatus {
  PENDING = 'PENDING',
  CUSTOMER_CLAIMED_TRANSFER = 'CUSTOMER_CLAIMED_TRANSFER',
  UNDER_REVIEW = 'UNDER_REVIEW',
  PAID = 'PAID',
  REJECTED = 'REJECTED',
  /**
   * F-06 (owner 2026-12-10): Operations rejected the transfer WITH a reason (no transfer arrived, or a smaller amount arrived —
   * `receivedMinor` holds what did arrive). Not terminal: the customer sends the rest (→ PENDING), pays the rest in cash (→ PAID for
   * the received amount, or REJECTED when nothing arrived, and the order becomes cash on delivery) or cancels (the received money is
   * refunded). Operations may also convert to cash or cancel. Fulfilment stays blocked, exactly as before approval.
   */
  AWAITING_CUSTOMER = 'AWAITING_CUSTOMER',
}
