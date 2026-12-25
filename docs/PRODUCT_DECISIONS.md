# Hatly — Canonical Product Decisions

This is the canonical, append-only record of business decisions that code, tests and UI must honour.
Each decision has a stable ID, a status and the date it was locked. **A decision listed here is not an
open question.** Historical reports (e.g. the Group 8 E2E report) are preserved as written; where they
called one of these items "open" or "not implemented", the entry below supersedes them.

Implementation status is tracked separately from approval: **APPROVED** means the product rule is locked;
**NOT IMPLEMENTED** means the backend does not yet behave this way. The impact audit for the three
decisions below is in [`IMPACT_AUDIT_POST_GROUP_8.md`](./IMPACT_AUDIT_POST_GROUP_8.md).

---

## POST-GROUP-8 APPROVED PRODUCT DECISIONS

Locked after Group 8 was closed. They came out of Group 8 open items 19 ("wallet payment is not
implemented") and the "partial cancellation money" item; they are **not** Group 8 findings to reopen.

### PD-001 — Wallet payment is REQUIRED in V1

Status: **APPROVED — IMPLEMENTED; AMENDED (rules 3–4 and the refund waterfall below replace the original wording).**

Wallet must be usable as a payment method at Customer Checkout in V1. **The Wallet is an independent payment source.**

1. The customer may pay the **full** order with Wallet.
2. The customer may pay **partially** with Wallet.
3. Wallet is consumed **first**; the remaining amount is paid by another supported method: **Cash on Delivery, Pay at Delivery
   or Manual Transfer.**
4. **Wallet may therefore be combined with `COD`, `PAY_AT_DELIVERY` and `MANUAL_TRANSFER`.** *(Amended — the original rule 4,
   "Wallet + Manual Transfer is NOT allowed", is withdrawn.)* With a transfer: the wallet part is settled at once and needs no
   approval; the `Payment` row holds **only the remainder** (`amountMinor = total − wallet`, never the full total); PREPARING and
   dispatch stay blocked until that remainder is `PAID`. A full-wallet order creates no external `Payment` row.
5. **Wallet + Online Payment is not part of V1.**
6. Wallet balance must **never become negative**.
7. The Wallet debit and the corresponding order payment are **atomic** — one database transaction. The amount is **server-authoritative**:
   the client may send `useWallet` and a cap that can only *lower* it.
8. The operation is **concurrency-safe and idempotent**.
9. The Wallet ledger remains **append-only** (a debit is a new row, never an edit).
10. Loyalty → Wallet conversion stays a **separate** flow; Driver Cash Remainder → Wallet credit stays a **separate** flow.
11. Refund and cancellation behaviour must be compatible with the existing Wallet ledger design
    (`ORDER_PAYMENT` debit / `ORDER_REFUND` credit types already exist in the ledger).
12. **Refund waterfall — EXTERNAL PAYMENT FIRST → WALLET SECOND.** The wallet is attributed as paying the *first* part of the order, the
    external payment the rest. When the amount owed drops (vendor segment cancellation, failed-delivery refund), what the external
    (Manual Transfer) payment still has to cover is `owed − wallet`; it is refunded down to that first, and only when it is exhausted
    (`owed < wallet`) does the excess go back to the **wallet**. The customer's net payment always equals the amount still owed, and
    no refund ever exceeds what was actually paid, per component. Example — total 100 = wallet 30 + transfer 70:
    owed 60 → refund **40** through the transfer, wallet keeps 30 (net 60); owed 20 → refund the whole 70 transfer, then 10 to the wallet (net 20).
    A whole-order cancellation returns the paid transfer (existing manual-transfer refund flow, or the PD-004 pending entitlement if it is
    not verified yet) and the wallet part to the wallet. COD / Pay-at-Delivery amounts were never collected and are never refunded.
    A failed-delivery `REFUND_CUSTOMER` (`refundAmountMinor`) is split by the same waterfall and capped at what was paid.

### PD-002 — Partial Vendor Cancellation removes the cancelled segment from the active order

Status: **APPROVED (clarified) — NOT IMPLEMENTED** (Group 8 E2E currently characterises: totals unchanged after a segment cancel).
*Clarification history: locked after Group 8; clarified once, below, to state that the Order is not cancelled, to make the
Additional Vendor Fee rule general, and to record the zero-active-segments edge case as unresolved.*

Scope: a multi-vendor **CATALOG** order in which one Vendor cancels **its own** Vendor Segment.

1. The **Order itself is NOT automatically cancelled**, and is never treated as cancelled merely because one Vendor cancelled.
2. The cancelled segment is **removed from the active financial/order flow**.
3. The Order total is **recalculated from the remaining active Vendor Segments** plus the unchanged fixed Delivery Fee.
4. The cancelled Vendor's item/subtotal amount is removed.
5. Discounts belonging to the cancelled segment are removed from the current Order total.
6. Flash Sale allocation/consumption belonging to the cancelled segment is reversed/released according to the approved Flash Sale rules.
7. The **Additional Vendor Fee is recalculated from the number of remaining active Vendors**:
   **Additional Vendor Fee = configured fee × (remaining active vendor count − 1)**.
   - 3 Vendors → 2 Vendors: one Additional Vendor Fee is removed.
   - 2 Vendors → 1 Vendor: the remaining Additional Vendor Fee is removed.
8. The **Delivery Fee remains FIXED** and is not recalculated (PD-003). **No new Maps/Routes request** is made because of the cancellation.
9. The remaining Vendor Segments continue normally.
10. The Order **returns to / remains in the appropriate active workflow** according to the state of the remaining Vendor Segments.
11. Any customer refund / financial settlement is based on the **actual difference** between what was previously paid/owed and the newly recalculated total.
12. Inventory restoration for the cancelled segment remains required (already implemented in Group 8).
13. Commission for the cancelled segment must not remain booked (already implemented for pickup-time booking in Group 8).
14. Payment/refund behaviour is **atomic and idempotent**.

Worked example (normative; 2 → 1 vendors):

| | Before | After Vendor B cancels |
|---|---|---|
| Vendor A | 200 | 200 |
| Vendor B | 300 | — |
| Additional Vendor Fee | 20 | **0** |
| Delivery Fee | 40 | **40 (unchanged)** |
| Vendor B discount | −50 | — |
| **Total** | **510** | **240** |

**UNRESOLVED EDGE CASE (U1) — zero active Vendor Segments.** If the cancellation leaves *no* active Vendor Segment,
this decision does **not** define what happens (in particular: it does **not** decide that the Order is cancelled
automatically, nor any automatic refund). No cancellation/refund behaviour may be invented for it; it needs a
**separate product decision**. See "Unresolved edge cases" below.

### PD-003 — The Delivery Fee is FIXED during partial cancellation (amended by PD-051: Operations may correct the address before pickup, which recalculates the fee)

Status: **APPROVED INVARIANT.** (Currently true in code, because nothing recalculates it — it must stay true when PD-002 is implemented.)

When a Vendor Segment is cancelled:

- do **not** recalculate road distance;
- do **not** call Google Maps / Routes again;
- do **not** change the existing Delivery Fee;
- do **not** remove the Delivery Fee because the order went from several vendors to one;
- only the **Additional Vendor Fee** is removed, when applicable (PD-002 rule 4).

The Delivery Fee is the already-established fixed fee of the order. Anything that would call
`DeliveryFeeCalculationService.calculate(...)` after order creation violates this invariant.


### PD-004 — Manual Transfer: pending refund entitlement when a vendor cancels before the transfer is verified

Status: **APPROVED — IMPLEMENTED** (backend). Builds on PD-002 (partial cancellation, implemented) and does not change PD-003.

A customer may already have sent a Manual Transfer while the payment is still `PENDING` / `CUSTOMER_CLAIMED_TRANSFER` /
`UNDER_REVIEW` (an admin has not verified it). A vendor-segment cancellation in that window must not lose the customer's
refund entitlement — and must not create a payable for money Hatly may never have received.

1. Cancellation determines the financial entitlement **independently of payment approval**.
2. If the cancellation reduces what is ultimately owed, the difference is recorded as a **pending refund entitlement** on the
   payment (`payments.pending_refund_minor` / `pending_refund_status` = `PENDING`) — **not** as a refund event.
3. **No refund/payable event is written before the transfer is verified `PAID`** (it may still be rejected).
4. The entitlement is **re-derived, never accumulated**: `max(0, amount the customer was asked to pay − amount currently owed)`.
   Several cancellations therefore always leave exactly the final overpayment. `Payment.amountMinor` (what the customer may
   have sent) is never rewritten. A whole-order cancellation makes the entitlement the whole amount.
5. On **approval (`PAID`)**, in the same transaction, the payment is reconciled against the order's current amount owed and
   the refunds already recorded; a `PENDING` entitlement becomes **exactly one** refund payable (`CONVERTED`) for
   `paid − owed − already refunded` (re-derived from the order, never from the stored value).
6. On **rejection**, the entitlement is `VOIDED` and **nothing is paid** — Hatly never confirmed receipt. A cancellation after
   a rejection creates no entitlement.
   *AMENDED by PD-029 (2026-12-10) for §4 and §6: a rejection with a reason may confirm that a smaller amount arrived; that amount is
   real money (refunded on cancellation, kept on a switch to cash), and `Payment.amountMinor` is then set to the money actually settled.*
7. **Already-`PAID`** transfers keep the immediate per-segment refund (PD-002). **COD / PAY_AT_DELIVERY** have no payment row and never
   get an entitlement or a refund event.
8. Idempotent and concurrency-safe: the entitlement is a pure function of (paid, owed); conversion uses the fixed event key
   `manual-transfer-refund:{paymentId}:pending-conversion` and a terminal state; approval locks the **order row before the
   payment row** (as cancellation does), so cancellation and approval serialize and can neither double-refund nor lose it.

Not covered (would need a new decision): a refund on an order whose total is unknown (`totalMinor` null) is never guessed — the
entitlement is left `PENDING` and nothing is refunded automatically.


### PD-005 — Customer cancellation of an order — OVERRIDDEN by R3/R40

> **OVERRIDDEN by R3/R40 (final decision register 2026-11-06; marked 2026-12-10 on the owner's confirmation).** The customer may cancel a store order until the driver picks it up (any status up to `ASSIGNED_TO_DRIVER`), even after preparation started; a Hatly / Wasally order until the driver records the purchase. After that, Operations handle the case. The text below is kept as history.

Status: **APPROVED — IMPLEMENTED** (backend: `POST /orders/:id/cancel`). Uses the PD-002 / PD-004 money handling unchanged.
**Amended by PD-006 (below): the rule is now also blocked by any vendor segment that has started preparing.**

1. A customer may cancel **their own whole order** only while it is **`PENDING` or `CONFIRMED`**.
2. From **`PREPARING`** on (`READY_FOR_PICKUP`, `ASSIGNED_TO_DRIVER`, `PICKED_UP`, `ON_THE_WAY`, `DELIVERED`, `FAILED_DELIVERY`) and once
   `CANCELLED`, the backend **refuses** (400 `ORDER_NOT_CANCELLABLE_BY_CUSTOMER` / `ORDER_ALREADY_CANCELLED`). Hiding a UI button is not the rule.
3. Ownership comes from the authenticated customer, never the request; someone else's order is a 404.
4. **Whole order only.** A customer cancelling an individual vendor segment is **not** part of this decision and remains a separate,
   open product decision.
5. Single- and multi-vendor: every still-active vendor segment is cancelled with the order, atomically; segments already cancelled
   stay as they were and are never processed twice.
6. Money: delivery fee 0 and nothing owed; stock and flash-sale allocation restored exactly once; a `PAID` Manual Transfer gets the
   existing idempotent refund of what was not already refunded; an unverified transfer updates the PD-004 pending entitlement
   (refunded on later approval, voided on rejection); COD / PAY_AT_DELIVERY create no refund event.
7. Concurrent or repeated cancellations produce exactly one cancellation, one refund and one restoration.

**Amendment (PD-006, approved and implemented) — resolves the note that used to end this section.** *(OVERRIDDEN by R3/R40 — see the note at the top of PD-005.)* The order-level status only moves
to `CONFIRMED`/`PREPARING`/`READY_FOR_PICKUP` once every active vendor segment is ready, so a vendor can be preparing its segment
while the order is still `PENDING`. The approved rule is therefore:

- The customer may cancel the whole order only while **every still-active vendor segment is before `PREPARING`** (`PENDING` or
  `CONFIRMED`) **and** the order itself is `PENDING`/`CONFIRMED`. If **any** active segment has reached `PREPARING` or later, the
  backend refuses with `ORDER_NOT_CANCELLABLE_BY_CUSTOMER` and `details.reason = 'VENDOR_SEGMENT_PREPARING'`.
- A segment that a vendor already cancelled is ignored by this check.
- The customer can **never** cancel a single vendor segment (whole order only). A vendor keeps cancelling their **own** segment
  (PD-002), unchanged.
- The order/details/tracking views expose `customerCanCancel` (computed by the same server rule, `customerCancellationBlock`) so the
  app only *offers* the action when it will succeed; the server re-checks on the request.


### PD-006 — Checkout + Order Lifecycle

Status: **APPROVED — IMPLEMENTED** (backend + customer app). Migration `1700004200000-CheckoutOrderLifecycle` (additive, reversible).
Everything money- or eligibility-related below is decided **by the server**; the app only displays and relays the customer's choices.
**Amended (production-readiness slice)** — the quote token, order number, ETA and native Maps/location entries below replace their
original wording; see each subsection.

**A. Delivery address**
1. The **map pin (latitude/longitude) is the authoritative location.** The map provider's address text (`formattedAddress`) is only an
   assistive suggestion; the app stores it only if the customer accepts it. The customer types the details the driver needs
   (governorate, city, building, floor, apartment, landmark, instructions, label). `line1` is required (non-empty, ≤ 255).
2. The server validates the address (well-formed, inside Egypt) and **service-area eligibility** (the point must fall in an active
   service area and every vendor branch in the cart must deliver to it). An unserviceable address blocks the order with a machine-readable
   code (`ADDRESS_OUT_OF_SERVICE_AREA`, `VENDOR_DOES_NOT_DELIVER`, `VENDOR_OUTSIDE_DELIVERY_AREA`, `INVALID_DELIVERY_LOCATION`).
3. A customer has at most one **default** address (their first becomes the default). Checkout preselects it **only if it is serviceable**.
4. The order stores an **immutable address snapshot**; later edits/deletes of the saved address never change past orders. A pickup order
   has no address snapshot.

**B. Delivery quote** — `POST /checkout/quote` (read-only, no locks): overall fee with breakdown (base fee, additional-vendor charge,
vendor count, distance, per-vendor distance), eligibility, overall ETA range, per-vendor preparation time, coupon, payment options.
The response carries an HMAC-signed `quoteToken` that **freezes the delivery fee** for the inputs it was made for (customer, cart, address,
coupon). `POST /orders` with that token honours the frozen fee. If the token expired (`CHECKOUT_QUOTE_TTL_SECONDS`, default 900 s), the
inputs changed, or the amounts would now differ, the order is **not** created: `409 QUOTE_STALE` with `reason`
(`QUOTE_EXPIRED` / `INPUTS_CHANGED` / `AMOUNTS_CHANGED`), the changed fields and the **current quote**; the customer confirms again.
**Amended — the token is now REQUIRED for a `DELIVERY` order.** `POST /orders` for a delivery fulfilment without a valid,
unexpired, input-matching `quoteToken` is refused with `400` and `details.code = 'QUOTE_TOKEN_REQUIRED'` (a clear, machine-readable
domain error, never a generic 500). A **`PICKUP`** order has no delivery fee to freeze and still does not need one. The check is
positioned **after** every other business validation (address/eligibility/inventory/coupon/wallet/final-price) has already had the
chance to raise its own specific error, so the token requirement never masks a different, more specific rejection. The token
remains bound to customer, cart, fulfilment type, lines, address and coupon (`inputsHash`) and to its expiry
(`CHECKOUT_QUOTE_TTL_SECONDS`); it never bypasses any of that validation — it only freezes the delivery-fee number. All
internal/test callers that created delivery orders without first fetching a quote were migrated before this was enforced.

**C. Fulfilment** — Delivery, or Pickup **only** for an order from a **single registered vendor whose branch supports pickup**
(`PICKUP_SINGLE_VENDOR_ONLY`, `PICKUP_REGISTERED_VENDOR_ONLY`, `BRANCH_PICKUP_DISABLED`). Pickup has no delivery fee and no address.

**D. Payment**
| Method | Meaning |
|---|---|
| `COD` | cash on delivery |
| `PAY_AT_DELIVERY` | paid electronically to the driver on arrival; the chosen electronic method is stored |
| `MANUAL_TRANSFER` | electronic **prepayment**; the payment stays pending until an admin approves it; the electronic method is stored on the order and the payment |
| `HATLY_WALLET` (`WALLET`) | paid entirely from the Hatly wallet |
| electronic methods | `INSTAPAY`, `VODAFONE_CASH`, `ORANGE_CASH`, `ETISALAT_CASH`, `WE_PAY` — required for `PAY_AT_DELIVERY` and `MANUAL_TRANSFER`; which are **offered** is BusinessConfig `CHECKOUT_ENABLED_ELECTRONIC_METHODS` (unset = all five) |
1. The wallet is **partial or full and server-authoritative**: the client sends `useWallet` (and optionally a `walletAmountMinor` cap that can only lower
   the amount); the server applies `min(balance, total, cap)`. If it covers the whole total the order becomes `WALLET` (no electronic
   method); otherwise the remainder is paid by the chosen method (COD, PAY_AT_DELIVERY **or MANUAL_TRANSFER** — PD-001, amended).
2. The wallet is refused for an order with a weighed or still-unpriced item (its final amount is unknown — C4/C5).
3. Wallet debits and refunds go through the ledger with idempotency keys (`order-payment:{orderId}`, `order-refund:{orderId}:cancel`,
   `order-refund:{orderId}:segment:{segmentId}`); **refunds of a wallet-paid amount return to the wallet.**
4. `Order` stores `paymentMethod`, `electronicPaymentMethod`, `walletAmountMinor` and `amountDueMinor` (total − wallet).

**E. Gating (enforced in the state machines, not in the UI)** — while a `MANUAL_TRANSFER` payment is not `PAID`, the order **and** the
vendor segment cannot move to `PREPARING`, and the order cannot move to `ASSIGNED_TO_DRIVER`. "Order created" is never shown as "paid".
*AMENDED by PD-029 (2026-12-10): the order and segment cannot be accepted (`CONFIRMED`) either — not by the store, Operations acting for it, or an admin.*

**F. Coupons** — a coupon is a `SUBTOTAL_DISCOUNT` offer with a `coupon_code`; it is **never applied automatically** and applies only when the code is
entered. The server validates it, scopes it to **that offer's vendor branch**, and freezes it on the order (order coupon snapshot + segment
`couponCodeSnapshot`). A coupon on a vendor that already has an automatic subtotal offer is refused (`COUPON_CONFLICTS_WITH_OFFER`).
A refused code returns a machine-readable reason (`COUPON_NOT_FOUND`, `_EXPIRED`, `_NOT_STARTED`, `_MINIMUM_NOT_MET`, `_NOT_APPLICABLE_TO_CART`,
`_USAGE_LIMIT_REACHED`, `_CUSTOMER_LIMIT_REACHED`, `_BUDGET_EXHAUSTED`, …).

**G–I. Atomic creation and snapshots** — order creation is one transaction (cart lock → wallet lock → order, segments, items, payment, ledger,
status history). Names, prices, options, coupon, delivery breakdown, address, payment choice and the quote are stored as snapshots; the
order views read snapshots, never the live catalog.

**J. ETA** — operational only, never financial, never invented. It is derived on read: each active vendor segment's `expectedReadyAt` (from
the branch's configured `preparation_time_minutes`; **null = no estimate**) plus the travel time frozen with the quote. If any ingredient is
unknown the answer is `UNAVAILABLE` with a reason (`PREPARATION_TIME_NOT_CONFIGURED`, `TRAVEL_TIME_UNAVAILABLE`, …). The range's upper end
adds BusinessConfig `ETA_RANGE_BUFFER_MINUTES` (unset = no buffer, a single value). A past ETA on an open order is reported as `delayed`
and changes nothing (no money, no cancellation).
**Amended.** While a payment blocks fulfilment (PD-006.E — an unapproved `MANUAL_TRANSFER`), the ETA is `UNAVAILABLE` with reason
`PAYMENT_NOT_APPROVED`, never a normal preparation countdown — a pending review must never look like preparation has started. The
instant that payment is approved (`PAID`), every non-cancelled segment's preparation timing is **re-anchored** from the approval
moment (not from order-creation time), so the countdown reflects when preparation could actually begin. This never invents an ETA
and never auto-cancels an order for payment delay; it changes no financial snapshot.

**K. Customer cancellation** — see the amendment under PD-005.

**L–N. Views** — order list tabs (server-defined; `?tab=`): **active** = `PENDING`…`ON_THE_WAY`; **completed** = `DELIVERED`; **cancelled** =
`CANCELLED` **and `FAILED_DELIVERY`** (an undelivered order is neither ongoing nor completed). Order details expose the timeline (status history),
per-vendor status/ETA, pricing, discount/coupon, frozen delivery breakdown, wallet/payment state and the address snapshot. **Tracking V1**
(`GET /orders/:id/tracking`): status, ETA, timeline, per-vendor status + preparation ETA, payment state, support entry. **No live map, no driver card,
no driver location** — none of that exists yet and nothing is faked.

**Order number.** **Amended — Hatly now has a dedicated, human-friendly order number.** Every order gets an immutable,
server-generated `orderNumber` (`HT-NNNNNN`), stored in its own `varchar` column: `NOT NULL`, `UNIQUE`, indexed. It is assigned
exactly once, inside the same transaction that creates the order, from a dedicated Postgres sequence (`order_number_seq`,
started at an offset so the running order count is never obvious from the number). It is exposed on every customer-facing order
response (create, list, details, tracking) and shown everywhere the app used to show a shortened internal id — the Success
screen, the Orders list, Order Details, Tracking, and the pre-filled support message — labelled "رقم الطلب". The internal UUID
(`id`) is never shown to the customer; it still exists for internal joins/foreign keys and routing. Admin/support lookup accepts
either the internal id or the order number through the same endpoint (`GET /admin/orders/by-number/:orderNumber`, resolving to
the same service method as the id lookup, without duplicating lookup logic).

**Migration notes.** Legacy orders keep working: address snapshot columns are unchanged (`delivery_address_snapshot` is now nullable for
pickup); `amount_due_minor` is back-filled to `total_minor`; legacy orders get a best-effort status history flagged `actor_role = 'LEGACY'`;
new order/segment/item snapshot columns are nullable and views fall back to the live name only for rows that pre-date snapshots.
The migration's `down()` restores the previous schema.

**Known limitations (deliberately not decided or built)**
- **Interactive map.** **Amended — native Maps SDK wiring now exists on both platforms.** iOS reads `GOOGLE_MAPS_API_KEY` from a
  git-ignored `ios/Flutter/Local.xcconfig` into `Info.plist`'s `GMSApiKey`; `AppDelegate.swift` only calls
  `GMSServices.provideAPIKey` when that value is non-empty, so a missing key is a silent no-op, never a crash. Android reads the
  same key, the same way, from `local.properties` or an environment variable into a Gradle manifest placeholder. This is a
  **mobile-restricted key** (locked to the app's bundle id/package + SHA fingerprint) — it must never be the same value as the
  backend's own server-side `GOOGLE_MAPS_API_KEY` (used for Directions/Geocoding), and neither key is committed to the repo. The
  `GoogleMap` widget itself still only compiles in with `--dart-define=HATLY_MAPS_ENABLED=true`; with the flag off (the default)
  or with no key registered, the picker falls back to **GPS + address search + assistive reverse-geocoding through the server**
  (`GET /geo/reverse`, `GET /geo/search`), which still produces a real, server-validated pin. Every location-permission state —
  granted, services-disabled, denied, permanently-denied, position-unavailable — is handled with a clear, non-crashing message;
  permanently-denied is the only one that offers a direct path to the OS Settings app. Google Places autocomplete is still **not
  implemented** — no concrete product/technical requirement for it was found.
- **Per-method transfer destinations.** Only one `MANUAL_TRANSFER_DESTINATION` exists in BusinessConfig; all five electronic methods share it
  (the chosen method is stored on the order/payment and sent in the proof message). Until an operator sets both this key and
  `CUSTOMER_SERVICE_WHATSAPP_NUMBER` (Business Config, existing convention — no code path invents either), Manual Transfer stays
  reported as unavailable (`payment.options.manualTransfer.available: false`, `reason: 'NOT_CONFIGURED'`) at quote time, and order
  creation itself refuses it outright (`409 MANUAL_TRANSFER_NOT_CONFIGURED`) — never a broken/silently-failing payment option.
- Preparation time is configured per vendor branch (admin API); branches without one show "no estimate", never a default.
- **Server-side Maps provider (`MAPS_PROVIDER`).** The delivery distance/ETA/fee calculation (`DeliveryFeeCalculationService`)
  always goes through the existing `MapProvider` interface. `MAPS_PROVIDER=google` (the default, and the **only** value ever
  accepted when `NODE_ENV=production` — enforced at application bootstrap, not merely by convention) requires a real
  `GOOGLE_MAPS_API_KEY` and calls the real Google Distance Matrix/Geocoding APIs; with no key, it fails closed
  (`400 DELIVERY_FEE_UNAVAILABLE` for pricing, `SMS_PROVIDER_UNAVAILABLE`'s Maps-side counterpart for geocoding), exactly as
  before — no fake distance is ever substituted in production. `MAPS_PROVIDER=deterministic` is a new, dev/test-only
  implementation of the *same* interface: a straight-line (Haversine) approximation with no network calls and no credentials, so
  the full delivery checkout/quote/order flow can be exercised locally or in a fresh environment without a real Maps key. The
  application refuses to start with this value if `NODE_ENV=production`. E2E/integration tests pin `MAPS_PROVIDER=google`
  explicitly (with the existing fake-fetch boundary), independent of whatever a developer's local `.env` happens to say.

### PD-007 — Driver Core + Dispatch Foundation

Status: **APPROVED — IMPLEMENTED** (backend + driver app). Closes the operational loop (dispatchable → assigned →
accepted-by-acting → pickup → out for delivery → delivered/failed) on top of the pre-existing driver/dispatch
architecture (`Driver`/`Delivery`/`DispatchAlert` entities, `DeliveryAssignmentService`, `AdminDispatchService`,
`AutomaticDispatchService`, `DriverRankingService`, `OrderStateMachineService`'s driver transitions,
`FailedDeliveryResolutionService`) — none of that was redesigned; this records three genuine, confirmed gaps this
milestone closed in it.

1. **Driver verification approval.** `Driver.verificationStatus` defaults to `PENDING` at creation and
   `DriverRankingService` requires exactly `APPROVED` before a driver is ever ranked/assigned — no endpoint
   anywhere previously moved a driver out of `PENDING`, so an Admin-created driver could never actually receive
   work. `PATCH admin/drivers/:id/verification` (`MANAGE_DRIVERS`, the same permission as the rest of that
   controller) now sets `APPROVED` or `REJECTED` — no new state, the entity's existing three-value union.
2. **Driver accept/reject stays exactly as previously decided — NOT reopened.** Assignment itself (moving a
   delivery to `ASSIGNED_TO_DRIVER`) already is the point of acceptance in this architecture; the driver simply
   acts (`PICKED_UP`) or explicitly rejects (`ASSIGNED_TO_DRIVER → READY_FOR_PICKUP`, freeing them for
   reassignment) — both already existed and are unchanged. No separate Accept/Reject action or state was added.
3. **Controlled failed-delivery reasons.** A driver reporting `FAILED_DELIVERY` through `driver/deliveries/:id/status`
   must now supply a reason from `DriverFailedDeliveryReason` (`CUSTOMER_UNREACHABLE`, `CUSTOMER_REFUSED`,
   `ADDRESS_NOT_FOUND`, `UNSAFE_LOCATION`, `VEHICLE_ISSUE`, `OTHER`) when one is supplied at all — omitting it
   entirely remains valid, preserving the existing optional-reason contract. `Order.failureReason` itself is
   unchanged (still a plain string column, no migration) — this only constrains what a DRIVER may put in it; an
   Admin-initiated `FAILED_DELIVERY` (still permitted) keeps its existing free-text reason. The generic,
   multi-role `PATCH orders/:id/status` endpoint does **not** enforce this same vocabulary — deliberately out of
   scope for this milestone (see its own transition-table test) — only the driver app's real action endpoint does.
   The failed-delivery resolution queue/refund path (`FailedDeliveryResolutionService`) is unchanged: it already
   discovers `FAILED_DELIVERY` orders on its own and remains the sole authority over any refund.
4. **COD/PAY_AT_DELIVERY collection amount.** `DriverDeliveryView` now also exposes `amountDueMinor` (never
   `totalMinor`, which can overstate it once a wallet credit already covered part of the order) and
   `electronicPaymentMethod` — purely additive exposure of fields the order model already computed; no new
   ledger, no new calculation, no financial-state change on delivery.

**Not changed by this milestone (deliberately):** route optimization, live driver maps, surge pricing, batching,
an Admin Control Tower UI, and timeout-driven automatic reassignment when a driver never acts within
`acceptDeadlineAt` (already flagged as future work by `DeliveryAssignmentService`'s own comment — still open).

---

### PD-008 — Timeout-driven automatic driver reassignment (closes PD-007's flagged open item)

Status: **APPROVED — IMPLEMENTED** (backend only). Closes the "still open" item PD-007 explicitly flagged: a
driver assigned a delivery who never acts before `acceptDeadlineAt` (the existing 30s window
`DeliveryAssignmentService` already set on every assignment, previously unenforced by anything) is now
automatically released and reassigned, entirely by reusing existing machinery — no new order/delivery state, no
new ranking/eligibility/capacity/retry rule, no Accept/Reject action.

1. **Trigger.** `AutomaticDispatchService` runs a periodic sweep (`reassignTimedOutDeliveries()`) that finds every
   Delivery whose `acceptDeadlineAt` has passed while its Order is still exactly `ASSIGNED_TO_DRIVER`.
2. **Mechanism, byte-for-byte reused.** Each expired delivery is released via the SAME
   `ASSIGNED_TO_DRIVER → READY_FOR_PICKUP` transition the driver's own rejection path and
   `AdminDispatchService.reassign()` already use, then re-ranked and reassigned via the SAME
   `DriverRankingService`/`DeliveryAssignmentService` primitives `attemptAutomaticDispatch()` already uses. No
   eligibility/ranking rule was added or changed.
3. **No "don't re-offer the same driver" rule invented.** If the just-timed-out driver is still the only/best
   eligible candidate (e.g. a solo-driver service area), the fresh ranking call can legitimately re-select them,
   with a fresh `acceptDeadlineAt` — this is the unmodified ranking's normal behavior, not a new rule, and no
   blacklist/cooldown was added (would have been an invented business rule).
4. **No eligible driver.** Same existing outcome as `attemptAutomaticDispatch()`'s own "no eligible driver" case:
   the order stays at `READY_FOR_PICKUP` and the existing `DispatchAlert` (`NO_ELIGIBLE_DRIVER`) is raised — no
   new alert type, no automatic retry loop beyond the next scheduled sweep tick.
5. **`AUTOMATIC_DISPATCH_ENABLED` unchanged.** The sweep itself is gated by the same existing config key with the
   same semantics; no new config key was introduced for this feature.

**Technical hardening note (Dispatch Hardening milestone, technical only — no business decision changed, so this
is recorded here rather than as a new PD number):** the sweep above is now safe under multiple concurrently-
running app instances. The whole-sweep Redis lock (`dispatch-timeout-sweep-lock`) uses an ownership token and an
atomic Lua compare-and-delete release (`AutomaticDispatchService.acquireSweepLock`/`releaseSweepLock`) instead of
a blind `DEL`, closing a genuine bug where a sweep outliving its own lock TTL could delete a DIFFERENT instance's
legitimately re-acquired lock. The sweep query is now batch-limited (`dispatch.sweepBatchLimit`, technical config,
never `BusinessConfig`) and backed by a new partial index (`idx_deliveries_accept_deadline_at` — see the
`DeliveryAcceptDeadlineIndex` migration). `onModuleDestroy` now awaits any in-flight sweep before shutdown. A
genuine Postgres deadlock was found and fixed under true concurrency between this sweep's release transaction and
a driver's own status-update transaction (both locked Order and Delivery in opposite orders); the fix was
reordering the sweep's own locks to Order-then-Delivery, matching this codebase's existing lock-ordering
discipline elsewhere (see `automatic-dispatch.service.ts`'s own comment on `releaseIfStillExpired`) — not a new
retry-on-deadlock mechanism. See that file's own doc comments for the full design reasoning, and its `.spec.ts` /
the e2e suite's "Dispatch Hardening milestone" describe block for the concurrency proofs (multi-instance
contention, admin-vs-timeout race, driver-progression-vs-timeout race, restart recovery, Redis-outage,
notification-failure).

**Known limitation, deliberately not addressed here (pre-existing, not introduced by this milestone):** if a
process crashes between committing the release transition (`ASSIGNED_TO_DRIVER → READY_FOR_PICKUP`) and the
subsequent re-ranking/reassignment call, the order safely lands at `READY_FOR_PICKUP` with no `DispatchAlert`
raised for it (alerting only happens after a ranking/assignment attempt is actually made) and no automatic retry
beyond the next scheduled sweep tick picking it up on its OWN next expiry check — which won't happen, since its
`acceptDeadlineAt` was already cleared by the release. The identical exposure already existed before this
milestone for a driver's own explicit rejection followed by the same crash window. Candidate open business
question for a future milestone: should Hatly periodically retry ANY orphaned `READY_FOR_PICKUP` order, not only
freshly-ready or freshly-timed-out ones? Not decided here — no new retry-business-rule was invented to fill this
gap.

### PD-009 — Delivery Zones (V1 serviceability + pricing without geocoding) and zone-based Hatly Service pricing

Status: **APPROVED — IMPLEMENTED** (backend, Admin Dashboard, customer app, driver app). Migrations
`1700005000000-DeliveryZones` and `1700005100000-HatlyServiceDeliveryFeeMultiplier` (additive, reversible).
**Amends PD-006.A** (the map pin is no longer mandatory) and **supersedes the Phase F Hatly Service formula**.

**A. Delivery Zone.** A named local delivery area (e.g. "بلبيس — أبو نصيب") inside an existing **Service Area**: governorate,
city, name (EN + AR), active flag, **delivery fee in integer minor units** (`bigint`, ≥ 0), display order, and an OPTIONAL
representative point that is **metadata only** — never used for pricing or containment, and never invented (both NULL or both
set). Zones are deactivated, never deleted. Admin: `admin/delivery-zones` — `MANAGE_SERVICE_AREAS` for list/edit/order/point/
activate/deactivate; creating a zone or changing its fee **also** needs `MANAGE_DELIVERY_FEE_MULTIPLIER` (the existing delivery-
pricing permission). Customers: read-only `GET /delivery-zones` (active zones of active service areas).

**B. Saved address.** Every new/edited address carries the `deliveryZoneId` the customer **selected** (must be active); a detailed
free-form address (`line1`) is required; building / floor / apartment / landmark / label are optional; **the map pin is optional**
(latitude + longitude as a pair). Governorate and city are **derived from the zone** by the server. Addresses saved before zones
keep `delivery_zone_id = NULL` and are **never guessed into a zone** — the app asks the customer to choose one
(`zoneStatus: MISSING`); an address whose zone was deactivated reports `UNAVAILABLE`. Geocoding stays assistive only.

**C. Serviceability and the delivery fee (server-authoritative).**
| Address | Serviceability | Base delivery fee |
|---|---|---|
| has a map pin | the existing service-area radius check (unchanged) | the existing `max(minimum, distance fee)` (unchanged) |
| no pin, **active** zone | the zone (its service area restricts branches exactly like a pin's area) | **the zone's fee** |
| no pin, no zone | `ADDRESS_ZONE_REQUIRED` | — |
| zone inactive / deleted / its service area inactive | `DELIVERY_ZONE_UNAVAILABLE` (also when a pin exists — no fallback zone) | — |

`total = baseFee + additionalVendorFee × (vendorCount − 1)` — the ONE existing `composeDeliveryFee` formula for both sources, so
partial vendor cancellation (PD-002/PD-003) works unchanged off the frozen breakdown. The quote fingerprint includes the zone,
its **current fee** and the pricing source: changing the zone, or an admin changing the zone's fee, makes an earlier quote stale
(`QUOTE_STALE`) — a fee is never silently kept. A zone price has no distance and no travel ETA (none is invented).

**D. Hatly Service — ZONE-BASED (amended).** **Hatly Service fee = the address's ACTIVE Delivery Zone fee ×
`HATLY_SERVICE_DELIVERY_FEE_MULTIPLIER`.** The active zone is the ONLY serviceability and pricing source for Hatly Service:
coordinates are optional and never take part in the price (a pinned and a pin-less address in the same zone pay the same; a pin
outside every service-area radius changes nothing). No zone → `ADDRESS_ZONE_REQUIRED` (also for a pinned legacy address — there
is no fallback to distance pricing); inactive zone → `DELIVERY_ZONE_UNAVAILABLE`. The customer's own place stays required by type
(BUY_FROM_PLACE pickup / DELIVER_TO_PLACE destination — never a Hatly default). The multiplier is a Business Config value
(positive, ≤ 10, ≤ 4 decimals, validated on write); its approved default **1.5** is seeded as data by migration — never a
constant in code; unset fails closed. `HATLY_SERVICE_DISTANCE_MULTIPLIER` is retired and read by nothing. The quote shows both
parts (`delivery.hatlyService = { zoneDeliveryFeeMinor, multiplier }`); a quote becomes stale when the zone fee changes
(`INPUTS_CHANGED`) or the multiplier changes (`AMOUNTS_CHANGED`). COD-only / unpriced-order payment rules are unchanged.
Dispatch: no location is invented — a BUY_FROM_PLACE order is ranked from the customer's chosen place; a DELIVER_TO_PLACE order
from a pin-less address has no point to rank from and is left to manual dispatch.

**E. Snapshots.** The order's `delivery_address_snapshot` freezes the zone (`deliveryZoneId` + `deliveryZone` names, city,
governorate) and the written address / coordinates when present; the delivery breakdown freezes `pricingSource`,
`zoneDeliveryFeeMinorUsed` (and, for Hatly Service, `multiplierUsed` + `chargeMinor`). Renaming, re-pricing or
deactivating a zone, or changing the multiplier, never changes a placed order. Customer / admin / driver views show
"المدينة — المنطقة" before the written address; the driver app shows no Maps button when there is no pin.

**F. Dev seed.** `npm run seed:dev-delivery-zones` — `hatly_dev` only, idempotent, additive. Seeds **Abu Naseeb / أبو نصيب**
(the only Belbeis area name verified for this project); further areas are added by an admin (or a `DEV_DELIVERY_ZONES_FILE`).
No coordinates are seeded; the fee defaults to the configured minimum delivery fee.

**G. Maps deferred — `MAPS_PROVIDER=none` (APPROVED by the owner 2026-10-24 — IMPLEMENTED).** A deployment may run with Google Maps
deliberately disabled (no Google Cloud billing/key needed). It is an explicit, reversible environment setting, allowed in production;
the development stub `deterministic` stays forbidden there. While Maps are disabled:
1. **Pricing + serviceability:** the address's ACTIVE Delivery Zone is the ONLY source for EVERY delivery order — registered vendors
   too, pin or not (the Hatly Service rule of D applied to all; **amends C row 1** for this mode). A pin is kept on the order for the
   driver but never priced and never decides serviceability (it is only sanity-checked to lie in Egypt). No zone →
   `ADDRESS_ZONE_REQUIRED`; inactive zone / service area → `DELIVERY_ZONE_UNAVAILABLE`; a branch of another service area →
   `VENDOR_OUTSIDE_DELIVERY_AREA`. Quote and order use the same planner and the frozen breakdown says `pricingSource: DELIVERY_ZONE`
   (no distance, no ETA — none is invented).
2. **Dispatch ranking:** drivers are ranked by **straight-line (haversine) distance** to the first pickup point — an ordering heuristic
   only, never a price and never shown to anyone; every other eligibility rule is unchanged (online, available, approved, known
   location, same service area). **Bicycle drivers are not auto-ranked** (their limit is a road-distance rule that cannot be verified);
   an admin with `OVERRIDE_DISPATCH` can still assign one. Each ranking logs `dispatch ranking basis=STRAIGHT_LINE`.
3. **Address search / place suggestions** (`/geo/search`, `/geo/reverse`) answer "nothing" (no error); the customer types the address.
   `POST /cart/delivery-fee-quote` (coordinates only, unused by the current app) fails closed with `DELIVERY_FEE_UNAVAILABLE`.
4. **Visibility:** a boot WARN ("Maps DISABLED") and an env-validation warning; no Google request is ever made (`UnavailableMapProvider`
   throws `MAPS_DISABLED` on every call).
5. **Back to Google:** add `GOOGLE_MAPS_API_KEY` and set `MAPS_PROVIDER=google` — the rules of A–F apply again unchanged.
Tests: unit (`env.validation`, `location.module`, `unavailable-map.provider`, `delivery-fee-calculation`, `driver-ranking`,
`checkout-planner`) and e2e `105-maps-disabled`.

### PD-011 — Two ALTERNATIVE address methods (GPS / manual) and the Hatly & Wasally multiplier (amends PD-009 B, C, D, G)

Status: **APPROVED by the owner 2026-10-30 — IMPLEMENTED LOCALLY, NOT DEPLOYED.** Migration `1700006100000-AddressMode` (additive: one nullable column + CHECK
constraints; existing addresses keep `mode = NULL`).

**A. Two methods, never two steps.** Every NEW address uses exactly one method (`addresses.mode`):
- **MANUAL** — the customer picks an active delivery area (zone) and writes the detailed address. No GPS permission, no map, no coordinates are collected
  or accepted. Base delivery fee = the selected zone's fixed fee (Admin → Delivery Zones).
- **GPS** — the customer's current location / a map point; the coordinates ARE the address (no zone, no typed text required; `line1` is stored as `''`).
  Serviceability = the existing **service-area coverage** check (radius is Admin-configured, never hardcoded), validated on the server. Base delivery fee =
  the actual **road distance** (Google Maps provider) priced with the Admin **price per 100 m** and **minimum fee** and the existing rounding
  (`max(minimum, rounded distance ÷ 100 × rate)`), computed at checkout from the vendor branch(es) → the customer. A point is NOT required to map to a zone.
- GPS needs the road-distance provider: with `MAPS_PROVIDER=none` (Production until Maps + billing are authorized) it is reported **unavailable**
  (`DISTANCE_PRICING_UNAVAILABLE`, `GET /addresses/capabilities`) — never silently priced by a zone fee or a straight-line distance.
- An address with no mode (saved before this decision) behaves exactly as before. Editing preserves the method; switching is explicit and CLEARS the other
  method's fields (the app says what is discarded first).

**B. Hatly and Wasally** use the SAME two base-pricing methods, then ONE multiplier: `final fee = base fee × HATLY_SERVICE_DELIVERY_FEE_MULTIPLIER`
(Business Config, approved default 1.5, Admin → Settings; never hardcoded; never applied to the per-100 m rate; ordinary delivery = base fee only).
MANUAL base = the zone fee; GPS base = the road-distance fee of the order's route (Hatly: place → customer; Wasally: customer → place). The order freezes the
method, base fee, multiplier, final fee, the distance inputs and the address method; later changes never alter it.

**C. Out of scope / unchanged:** the Hatly and Wasally route-ENDPOINT defaults and selection (no default points are invented — `HATLY_SERVICE_DEFAULT_*` stay unread);
the Egyptian phone policy; wallet money-math.

### PD-012 — Hatly & Wasally ROUTE ENDPOINTS (origin → destination, customer choice or per-service default) (amends PD-011 B/C, supersedes the 2026-10-02 "customer-supplied only" location rule)

Status: **APPROVED by the owner 2026-10-30 — IMPLEMENTED LOCALLY, NOT DEPLOYED.** Migration `1700006200000-AdHocRouteLabels` (additive: two nullable label columns on `cart_vendor_groups`).

**A. Every Hatly / Wasally request has a route ORIGIN → DESTINATION.** Each end is, in this order: the customer's own choice → the service's configured default (Admin → Settings) → otherwise the request is refused with a clear code. The customer's own delivery address is **never silently substituted** for a missing end (the customer may pick it explicitly, like any saved address with a pin).
- **Hatly ("هاتلي من مكان", `BUY_FROM_PLACE`)**: origin default `HATLY_SERVICE_DEFAULT_PICKUP_LOCATION`, destination default `HATLY_SERVICE_DEFAULT_DESTINATION_LOCATION`; both changeable independently.
- **Wasally ("وصّلي لمكان", `DELIVER_TO_PLACE`)**: the **origin is always the customer's** (current GPS, a saved address with a pin, or a map point — never assumed to be home; there is no origin default); destination default `WASALLY_SERVICE_DEFAULT_DESTINATION_LOCATION`, changeable.
- Hatly and Wasally **never share a default**. Defaults are `{ latitude, longitude, label }`, validated on write (inside Egypt, label 1-120 chars), **never seeded or invented**; an Admin clears one with `DELETE /admin/business-config/:key` (only these three keys are clearable). Codes: `DELIVER_TO_PLACE_ORIGIN_REQUIRED`, `HATLY_DEFAULT_PICKUP_NOT_CONFIGURED`, `HATLY_DEFAULT_DESTINATION_NOT_CONFIGURED`, `WASALLY_DEFAULT_DESTINATION_NOT_CONFIGURED`.

**B. Pricing is unchanged in principle (PD-011):** the customer's delivery-address METHOD decides the base fee — MANUAL/legacy: the selected zone's fixed fee (the route does not change it); GPS: the actual road distance of the **resolved route origin → destination**, priced with the Admin rate per 100 m and minimum fee. Final fee = base × `HATLY_SERVICE_DELIVERY_FEE_MULTIPLIER`, once. GPS with Maps unavailable stays `DISTANCE_PRICING_UNAVAILABLE` (never a zone fallback).

**C. Server-authoritative and frozen.** The planner resolves the route for the quote AND the order. The quote shows it (origin → destination, label, source CUSTOMER/DEFAULT); the quote fingerprint includes both ends, so changing an end (or the Admin default it fell back to) makes an earlier quote stale (`QUOTE_STALE`). The order freezes the route (coordinates, labels, sources) in the delivery breakdown and in the segment's pickup/destination snapshot slots; later default changes never alter a placed order. Old orders (breakdown without `route`) are untouched.

**D. API.** `GET /hatly-service/route-defaults` (customer), `PATCH /cart/adhoc-route` (each end independently; `null` = back to the default), `pickupLabel` / `destinationLabel` on `POST /cart/adhoc-items`, `deliveryRoute` on the customer order details.

**E. Owner must enter (nothing is invented):** the real coordinates + names of the three defaults (Dashboard → Settings → "Hatly & Wasally default route points"). Until then customers choose both ends themselves (the app says so).

### PD-013 — Order operations: partial rejection, on-behalf handling, branch acceptance mode, never-silent dispatch, Hatly/Wasally readiness (APPROVED 2026-10-30; implemented locally, NOT deployed)

**A. Partial rejection (extends PD-002/PD-003/PD-004; no money rule changed).** A vendor (or Hatly operations on its behalf) rejects ONE vendor part with a **required reason** (≤ 500 chars; empty/blank is a 400). Only that segment is cancelled; the others continue. The base delivery fee stays fixed, the additional-vendor fee drops per rejected vendor, SUBTOTAL_DISCOUNT / Flash Sale allocation behave exactly as PD-002/PD-003 already define, there is no new coupon policy and no gateway refund. When the **last** active segment is rejected the whole order is cancelled and refunded. A repeated or concurrent rejection never refunds twice (the second is a 400; the refund writes are atomic with the cancellation and idempotency-keyed). One `ORDER_PART_CANCELLED` customer notification per order (the `(order, type)` uniqueness is kept).
**Manual Transfer refunds.** A refund against an approved transfer stays a ledger **obligation** (`MANUAL_TRANSFER_REFUND_RECORDED`). Operations (permission `VERIFY_MANUAL_PAYMENTS`) mark it **sent** once the money really went out (`refund_payouts`, one marker per refund, a repeat is a 409). The customer and the Dashboard say "sent" only then. An unverified transfer shows "will be settled after review" (PD-004), never "refunded".

**B. Who may act.** Vendor staff use the Vendor Dashboard. Hatly operations act **on the vendor's behalf** through `PATCH admin/orders/segments/:id/status`, permission `MANAGE_ORDER_FULFILMENT` (SUPER_ADMIN always) — the SAME transition code as the vendor endpoint (state table, payment gate, readiness, dispatch, money). Every transition writes `order_vendor_segment_events` in the same transaction: actor user, role, previous/new state, time, reason, on-behalf flag. The customer sees what happened and why, never which staff member (role shown as "Hatly"/"vendor").

**C. Acceptance mode is per branch** (`vendor_branches.auto_accept_enabled`, default manual). Automatic = the new segment is created **CONFIRMED** (accepted only — never preparing, never ready) with a SYSTEM history row. Changed on the branch page (`MANAGE_VENDOR_COMMISSION`). The old global `VENDOR_SEGMENT_AUTO_ACCEPT_ENABLED` setting was dead (nothing read it) and is retired from the Dashboard and the backend reader; the config row/enum value stays so the seeded row remains valid.

**D. Dispatch is never silent.** Automatic assignment first. Otherwise exactly one **open** alert per (order, reason): `AUTO_ASSIGN_DISABLED`, `NO_ELIGIBLE_DRIVER`, `ASSIGNMENT_ERROR`, `DRIVER_NOT_RESPONDING` (after 3 consecutive unanswered attempts). Every attempt is a `dispatch_attempts` row. A successful assignment (automatic or manual) resolves the order's open alerts. Admin assign/reassign stays the fallback. A dispatch failure never makes an already-committed vendor transition look failed (the error is stored as an ASSIGNMENT_ERROR alert, not thrown at the vendor).

**E. Hatly & Wasally segments have no vendor.** Once the existing payment gate passes (COD/pay-at-delivery/wallet at once; Manual Transfer only after approval) the segment moves to READY_FOR_PICKUP by itself through the same state machine (SYSTEM actor, full history). Triggered at order creation and by a 10-second pass for approvals. **Consequence recorded for the owner:** these orders leave PENDING immediately, so the customer's own cancel window (PENDING/CONFIRMED only) closes at once; an admin can still cancel. **Resolved by PD-014 A:** the customer may cancel until a driver is assigned.

**F. Operations visibility.** Control Tower `operations` facts (pending acceptance, **5-minute** overdue threshold, `expectedReadyAt` overdue, open alerts by reason, refunds to send, partially rejected active orders, `actionRequired`), a Dashboard navigation counter and persistent banner polling every 20 s, manual-address vendor filtering by `deliveryZoneId`.

**Resolved by PD-014 B:** coupon / discount restoration on a rejected segment. **Left as before:** a driver becoming unavailable after assignment is handled by the existing timeout/hand-back flow and manual reassignment.

### PD-014 — Customer cancellation of Hatly / Wasally orders, and discount / coupon restoration on rejection or cancellation (APPROVED 2026-10-30; implemented locally, NOT deployed) — section A OVERRIDDEN by R3/R40

**A. Customer cancellation of Hatly / Wasally orders (resolves the open point in PD-013 E).** *(OVERRIDDEN by R3/R40 (marked 2026-12-10): a Hatly / Wasally order is cancellable until the driver records the purchase; a store order until pickup. Section B onwards of PD-014 stays in force.)* A Hatly or Wasally order has no vendor: it is READY_FOR_PICKUP as soon as the payment gate passes (COD / pay-at-delivery / wallet at once; Manual Transfer after approval). The customer may cancel it **until a driver is assigned** — i.e. while the order is PENDING, CONFIRMED (e.g. a Manual Transfer awaiting approval — unchanged), or **READY_FOR_PICKUP and made only of service segments**. From ASSIGNED_TO_DRIVER on the customer is refused (`400 ORDER_NOT_CANCELLABLE_BY_CUSTOMER`). An order with a vendor part keeps the PD-005/006 rule (blocked once a vendor part is preparing/ready); a service segment's automatic "ready" never blocks a mixed order (carts cannot mix vendor and service items today, so this is defensive). One definition, `customerCancellationBlock`, serves the customer endpoint, the order-details `customerCanCancel` flag and — re-checked under the order lock — the state machine. Admin cancellation is unchanged (same transition table and permissions).
**Money (existing whole-order cancellation, unchanged):** wallet → one idempotent `ORDER_REFUND` credit of what the wallet paid; COD → the amount due simply disappears (no refund event); Manual Transfer PAID → one `MANUAL_TRANSFER_REFUND_RECORDED` **obligation** of the amount paid, "sent" only when operations mark it; unverified transfer → the PD-004 pending entitlement. Open dispatch alerts of the cancelled order are resolved; a driver is freed only if one actually holds the order (a cancellation from READY_FOR_PICKUP frees nobody — a stale delivery row may name a driver who is on another order by now).
**Race with driver assignment.** Both run in one transaction that takes the **order row lock first** and re-reads the status under it: the customer path (segments locked first, then order) re-checks READY_FOR_PICKUP-service-only → CANCELLED; the assignment (order lock, status must be READY_FOR_PICKUP, delivery row, driver, READY→ASSIGNED in the same transaction) re-checks the status. Whichever takes the lock second sees the other's result: a cancelled order cannot be assigned (`409 ORDER_NOT_ASSIGNABLE`, nothing written, driver stays free) and an assigned order cannot be cancelled by the customer (`400`). Repeated/concurrent cancellations: one wins, the rest are `400 ORDER_ALREADY_CANCELLED`, the refund is idempotency-keyed (`order-refund:<order>:cancel`; transfers: one refund per payment).

**B. Discount / coupon restoration.** *How the existing model works:* a coupon is an Offer with a code (SUBTOTAL_DISCOUNT); it applies to ONE vendor branch's segment and never spreads over other vendors; automatic SUBTOTAL_DISCOUNT offers work the same way, per segment. The discount is frozen on the segment (`offerDiscountAmountMinor`) and consumed in ONE `offer_consumptions` row per segment (`discount_applied_minor`), counted by `offers.consumed_units_count` (usage limit), `offers.consumed_discount_minor` (budget cap) and the per-customer limit (rows of that customer). Flash-sale discounts are separate, per item, and already reversed on rejection.
*Rule (PD-014):* when a vendor part is rejected, **the entire discount attributable to that part is given back — and only that part's**: restored = that segment's consumption row (ratio 100 % of the part; there is no apportioning over other vendors and therefore **no rounding step** — every amount is an integer in minor units that was frozen at checkout, and the order's discount becomes the sum of the remaining parts' frozen discounts, so `total = subtotal + delivery − discount` keeps holding). Restoration = mark that row reversed (kept as history: `is_reversed`, `reversed_at`), `consumed_units_count − 1`, `consumed_discount_minor − discount_applied_minor`, each floored at 0 and never by more than the row recorded (an offer is never credited beyond what was consumed), and the per-customer limit counts only non-reversed rows (so the customer can use the code again). When the last part is rejected or the whole order is cancelled (customer, admin, vendor) every still-unreversed segment discount is restored. Exactly once: only `is_reversed = false` rows are touched, under the order lock and a lock on the Offer row; a repeat or concurrent request finds nothing.
*Interaction with the refund:* **restoring the entitlement moves no money.** The customer never paid the discount, so the refund is computed from the reduced order total by the existing PD-002/003/004 logic — rejected part = its subtotal − its discount, plus the additional-vendor fee that disappears (base delivery fee fixed) — and wallet / Manual Transfer / amount-due follow that amount. Example: part B 200.00 with a 12.00 coupon, 2 vendors → the customer is refunded 200.00 − 12.00 + 5.00 = 193.00 (wallet credit, or transfer obligation, or the COD amount due shrinks by it) **and** the coupon's use/budget comes back; the 12.00 is not credited a second time. Supersedes the earlier "SUBTOTAL_DISCOUNT rows are never reversed" characterization (C3).
*Financial event (PD-015):* the informational `HATLY_FUNDED_OFFER_DISCOUNT_RECORDED` event is never amended; a compensating `HATLY_FUNDED_OFFER_DISCOUNT_RESTORED` event is appended instead (see PD-015); a coupon whose offer window has since ended is restored in the counters but is naturally not usable after `endAt`.

### PD-015 — Compensating event for the Hatly-funded offer discount (APPROVED 2026-10-30; implemented locally, NOT deployed)

**What exists.** At order creation one INFORMATIONAL event `HATLY_FUNDED_OFFER_DISCOUNT_RECORDED` (key `hatly-funded-offer-discount:<orderId>`, amount = the order's whole offer discount: flash-sale + subtotal/coupon) records the promotional cost Hatly funds. It moves no money and never enters vendor/driver settlement (commission is on the pre-offer subtotal). Financial events are append-only: a correction is a NEW event, never an edit (FinancialEvent's own rule).
**What is added.** `HATLY_FUNDED_OFFER_DISCOUNT_RESTORED` — the compensating event. Whenever PD-014 reverses an offer consumption (a vendor part rejected, or the order cancelled by customer / admin / vendor), **one** compensating event is appended **per reversed consumption row**: INFORMATIONAL, `amountMinor` **positive** (= that row's `discount_applied_minor`, the amount restored), `relatedEventId` = the original event, `orderVendorSegmentId` = the affected segment (a flash-sale row's segment is its item's), idempotency key `hatly-funded-offer-discount-restored:<consumptionId>`, written in the SAME transaction as the reversal (`FinancialEventService.record(params, manager)`), so it commits or rolls back with the rejection/cancellation. The original event is never modified or deleted.
**Net value.** `net = recorded − restored` (`FinancialEventService.hatlyFundedDiscountSummary`; also `hatlyFundedDiscount` on the admin order detail, shown on the order page). For every order that recorded the original, `net` always equals the discount the order still carries (`orders.discount_minor`) — and is 0 after a full cancellation. The compensation is never also counted as a refund: the customer's money (wallet / transfer / amount due) is derived from the order total as before (PD-002/003/004/014), and these events carry no money.
**Idempotency / concurrency.** Triple guard: (1) the reversal only touches `is_reversed = false` consumptions under the order lock and a lock on the Offer, so a repeat finds nothing to compensate; (2) the per-consumption idempotency key (unique index) makes a second write return the first; (3) the write is inside the caller's transaction. Concurrent rejection/cancellation: one wins, the others find nothing (tested with 3–4 parallel requests, e2e and real-PostgreSQL integration).
**Settlement / reports.** Settlement reads only VENDOR_COMMISSION / DRIVER_* events; the new event is not read by it. It deliberately carries **no `vendorBranchId`** (settlement derives a vendor's "first activity" from any event with that column; this informational event must not move it) — the branch is reachable through the segment. A report of Hatly's promotional cost must read `recorded − restored` (the summary), never the original alone.
**Edge cases.** An order that never recorded the original event (none exists for orders with a discount since Phase G) is not compensated — a restoration without an original would make the net negative; the entitlement itself is still restored. Orders cancelled BEFORE this release have no compensation (their original event stays as recorded); no backfill was done — owner decision if wanted.

### PD-016 — Final owner decisions of 2026-10-31: C4 confirmed, no product substitution, unavailable-product resolution (APPROVED — specification only; nothing implemented yet)

These decisions are FINAL. They supersede the earlier proposals in the Marketplace Transformation brief (customer approval of a weight price difference; replacement products).

**A. C4 is approved exactly as defined, with no customer-approval step.**
1. The actual-weight price difference is settled as C4 says: the wallet is debited on the total known at checkout; an increase is settled in the cash-on-delivery portion, a decrease is credited back to the wallet. The customer is not asked to approve the difference and the order is not paused for it.
2. Unchanged and still authoritative: the formula `round(unitPriceMinor × weightGrams / 1000)` on the frozen unit price, "first actor wins" (Vendor or Driver) in `OrderItemWeightRecordService`, the single correction path `applyOrderItemAmountDelta`, and the existing tests (backend e2e `80-weighted-payments`, the weight specs). Customers still cannot write the final weight.
3. Verified 2026-10-31: no weight-approval table, endpoint, screen, notification or test exists in the repository, so there is nothing to remove from code. None will be added. Any wording elsewhere that asks for customer approval of a weight difference is withdrawn.
4. Still in scope (not touched by this decision): the vendor-defined minimum weight and step per product, and the customer estimate before adding to the cart.

**B. Product substitution is removed from the program.**
No replacement suggestion, replacement selection, replacement approval, replacement notification type, deep link, data model, API, screen or acceptance test will be built. Verified 2026-10-31: the repository contains none of these today.

**C. A product is unavailable after the order was placed — the approved workflow.**
1. **Who and when.** The vendor (or Hatly operations on the vendor's behalf, permission `MANAGE_ORDER_FULFILMENT`) marks one or more items of the vendor's OWN segment unavailable for this order, before the segment is picked up and while it is not cancelled. A vendor never touches another vendor's segment or the parent order.
2. **What the customer is asked.** Exactly two options: **continue the order without the unavailable item(s)**, or **cancel the entire order**. There is no replacement, no price increase, no partial acceptance of a different product.
3. **Customer response.** Recorded with the choice, timestamp and channel (app, or phone/WhatsApp recorded by an Operations employee together with that employee's identity). The first valid response wins; repeats are idempotent. **Silence is never consent and nothing happens automatically on a timeout.**
4. **No response.** The case stays an open operational exception, appears in the Operations queue and notifies the relevant staff. Operations contacts the customer by phone or WhatsApp, and contacts the vendor when needed, and **records the customer's documented decision** (who, when, what). Operations may execute only what the customer decided; it cannot consent for the customer.
5. **Continue without the item(s).** The item amount leaves the order through the existing correction path (`applyOrderItemAmountDelta`, delta = −the item's current amount), and money follows the existing approved rules, nothing new: cash on delivery — the amount due falls; wallet — the difference is credited back (C4); manual transfer — a refund obligation under PD-004, "sent" only when Operations marks it; the delivery fee stays fixed (PD-003); commission is recognised later from the delivered snapshot as today; an already-frozen discount is not recalculated, exactly as for a weight decrease. If this would remove every item of the order, "continue" is not allowed — the order is cancelled instead.
6. **Cancel the entire order.** Executed only through the existing cancellation paths, the existing state machine and the existing authorization (Operations needs Supervisor/Manager-level authority and a documented reason; refunds, coupon restoration and the compensating event follow PD-014/PD-015). The customer's choice is recorded either way. Default taken while building this: an in-app "cancel" choice is recorded and placed in the Operations queue for execution; it does not create a new customer-side cancellation permission (PD-005/PD-014 stay as they are).
7. **Record and visibility.** Every step is in the order timeline and the audit log (actor, role, previous/new state, reason, correlation id). Delay alerts to the vendor and escalation to Operations follow the Notification design; the customer is not sent repeated reminders.
8. **Reuse, no duplicates.** One operational exception record (introduced for the Operations Command Center), the existing order notes, the existing customer notification channel and deep link to the order, and the existing financial helper. No substitution tables or notification types are created.
9. **Stock.** Marking an item unavailable for one order does not by itself change the product's catalogue availability or stock; the vendor does that as a separate action.
10. **Owner QA 2026-12-11 (engineering, no rule changed):** when nothing would be left of the order (or of that store's part) without the unavailable items, "continue without" is not offered at all: the customer app and the admin case show cancel only, with the reason, and the server refuses that answer (`CONTINUE_NOT_POSSIBLE`) instead of recording it and handing it to Operations. *(The "or of that store's part" case: OVERRIDDEN by item 11, 2026-12-11.)*
11. **Owner decision 2026-12-11:** when only ONE store's part would be left with nothing (other stores still have items), the customer may still continue: that store's part is dropped exactly as a rejected part (PD-002/PD-003/PD-004 money rules: its items and one additional-store fee leave, prepaid money is returned by the usual rules), the store is told to stop preparing, and the rest of the order goes ahead. The app and the admin case say so before the answer. The cancel message says money paid in advance "is returned under our usual rules" (approved wording; Hatly credit comes back as credit).
12. **Owner decision 2026-12-11 (later the same day):** when nothing of the order would be left and the customer chooses **cancel**, the order is cancelled **at once** through the ordinary cancellation (same refunds, stock and discount restoration) — it is not sent to Operations as a request. Before pickup only; otherwise it stays a request. When one store would be left with nothing, the two answers read **"Cancel this store only, keep the rest"** and **"Cancel the whole order"**. (Item 6's "a customer cancel is a request for Operations" still applies when items would remain.) *(The "only when nothing would be left" limit: OVERRIDDEN by item 13, 2026-12-11.)*
13. **Owner decision 2026-12-11:** the customer's "cancel the whole order" answer **follows the ordinary customer cancellation rules** (R3/R40): while the customer may cancel the order in the app (a store order until the driver picks it up; a Hatly/Wasaly part until the driver records the purchase), it is cancelled at once, whatever is left of the order. Only when those rules no longer allow it is it a request for Operations, as before. *(This overrides item 6's "a cancel is only a request" for the app answer.)*

### PD-010 — Pickup completion (U2) and redispatch after a driver hand-back (U3)

Status: **APPROVED — IMPLEMENTED** (backend + dashboard + customer app). Migration `1700005300000-OrderStatusCollected`
(adds `COLLECTED` to `orders_status_enum`; `down` is a no-op, same convention as `OrderStatusFailedDelivery`).

**A. Pickup completion (U2)**
1. **State.** `READY_FOR_PICKUP → COLLECTED`, terminal (no transition out of it). Only a `PICKUP` order can be collected
   (`409 NOT_A_PICKUP_ORDER`); `DELIVERED` stays delivery-only. A pickup order can never reach `ASSIGNED_TO_DRIVER` through
   any endpoint (`409 PICKUP_ORDER_NOT_DISPATCHABLE`, enforced in the state machine under the order lock).
2. **Actor.** The branch's vendor staff (`VENDOR` / `VENDOR_MANAGER`, ownership checked by branch — another branch gets the
   same 404 as a non-existent order); an `ADMIN` holding `MANAGE_ORDER_ISSUES` as the support fallback (the existing rule
   for an admin moving an order); `SUPER_ADMIN`. Customers and drivers cannot. Immediate — no OTP, QR or proof.
3. **At COLLECTED** (same mechanisms as a delivery order, nothing parallel): `VENDOR_COMMISSION_RECOGNIZED` per segment —
   same rate rule and idempotency key (`vendor-commission:{segmentId}`) as at a delivery's `PICKED_UP`, so it is booked at
   most once; loyalty earning (inside the transition's transaction, like `DELIVERED`); best-selling counts; customer push
   `ORDER_COLLECTED`. Nothing driver-side: no driver commission, no reimbursement, no proof of delivery, no cash remainder.
4. **Weighed items.** The existing "weight recorded before it is finally picked up" gate applies to `COLLECTED` too.
5. **Payment.** A **new** pickup order is cash at the counter only (`COD`): Wallet, Manual Transfer and Pay at Delivery are
   not offered by the quote and refused by the server (`400 PICKUP_CASH_ONLY`). Existing pickup orders keep their method.
6. **Never collected.** Unchanged: the vendor (or an admin) cancels it at `READY_FOR_PICKUP`.
7. **Derived (no new rule):** `COLLECTED` is listed with `DELIVERED` wherever the meaning is "the customer received the
   order": the customer's "completed" tab, the ETA (no countdown), vendor/product ratings (driver rating stays
   delivery-only — there is no driver), segment locking and weight-recording closure.

**B. Redispatch after a driver hand-back (U3)**
1. When a **driver** hands an assigned order back (`ASSIGNED_TO_DRIVER → READY_FOR_PICKUP`, driver app or the generic
   endpoint), automatic dispatch makes **one immediate attempt** — only while `AUTOMATIC_DISPATCH_ENABLED` — through the
   existing `attemptAutomaticDispatch` (same ranking, atomic assignment, locks, push, alerts).
2. The releasing driver is **excluded from that attempt only** (no blacklist, no cooldown); the ranking itself is unchanged.
3. Nobody else eligible → the existing `NO_ELIGIBLE_DRIVER` alert; the order waits for an admin. No delay, no retry loop.
4. `reassignmentCount` is not incremented (same as a timeout re-assignment); it counts admin reassignments.
5. An admin who assigns it first wins (the attempt stops on `ORDER_NOT_ASSIGNABLE`); a failure of the attempt never fails
   the driver's request (logged; the order stays visible as "released" in the Control Tower).
6. Not changed: an admin-initiated release, and the timeout sweep (PD-008, which may legitimately re-pick the same driver).

**C. Technical note.** A driver's status change re-checks delivery ownership under the order lock (Operational Completion
milestone), so a driver who was just reassigned away can never advance the order.

### Control Tower milestone — operational hardening (technical; no new business rule)

Status: **IMPLEMENTED**. Migration `1700005200000-DriverAvailabilityReflectsActiveDelivery` (data correction).

- **Admin Control Tower** (`/control-tower`; read-only `admin/control-tower/summary|deliveries` need `VIEW_ORDERS`, the dispatcher
  driver picker `admin/control-tower/drivers` needs `ASSIGN_REASSIGN_ORDERS`). Every figure is a query over existing data — no new
  state, no polling, no retry rule. "Waiting without a dispatch alert" is reported as a fact (it includes the PD-008 orphan
  case); no automatic retry interval was introduced. `/dispatch` now forwards to it.
- **Assignment is atomic.** Order status check, driver lock-out, delivery row, alert resolution and the
  `READY_FOR_PICKUP → ASSIGNED_TO_DRIVER` transition are one transaction (previously a refused assignment could leave a driver
  locked out and the delivery pointing at an un-notified driver). **Reassignment** validates everything first and releases +
  re-assigns in one transaction; refusals change nothing (`ORDER_NOT_REASSIGNABLE`, `DRIVER_UNAVAILABLE`,
  `DRIVER_ALREADY_ASSIGNED`, and `ASSIGNMENT_CHANGED` when the caller's `expectedCurrentDriverId` is stale).
- **DispatchAlert** is now resolved by the assignment that fixes it (its documented contract; nothing set `resolvedAt` before).
- **A released order** (back to `READY_FOR_PICKUP`) no longer reports the driver it was released from.
- **`OVERRIDE_DISPATCH` for SUPER_ADMIN**: in-handler permission checks now apply the guard's rule (SUPER_ADMIN holds all).
- **Driver availability** = "has no active delivery": a new driver is available (previously defaulted false, so admin-created
  drivers could never be dispatched); existing rows realigned by migration.
- **PICKUP orders are never assigned a driver** (PD-006.C: the customer collects them; no address) — neither automatically nor
  manually. **Open product question (not decided here):** the state machine has no "customer collected" step, so a PICKUP order
  has no defined completion after `READY_FOR_PICKUP` (see U2). **Resolved by PD-010.**

### Operational Completion milestone (technical; no new business rule)

Status: **IMPLEMENTED**. No migration.

- **Driver-row writes are column-targeted.** The location heartbeat, online toggle, verification, commission rate and vehicle
  type used to `save()` the whole driver row read moments earlier — a concurrent assignment's `is_available = false` was then
  written back to `true` (a busy driver offered new orders). Each writer now updates only its own column(s).
- **A driver's status change re-checks ownership under the order lock** (`OrderTransitionParams.actingDriverId`, Order → Delivery
  lock order). Before, a driver whose order an admin reassigned at that instant could still move it (reproduced: `PICKED_UP`
  by the old driver while the delivery named the new one).
- **Released orders are visible, not retried.** An order back at `READY_FOR_PICKUP` because its driver was released (driver
  hand-back, or the timeout sweep) is flagged on its Control Tower row (`released: { at, byRole }`, from its status history),
  filterable (`?releasedOnly=true`), and counted under "needs attention" when no open alert carries it
  (`releasedAwaitingManualAssignment`). No retry was added in this milestone (U3). **Superseded by PD-010 B:** a driver
  hand-back now gets one immediate redispatch without that driver; the flag/count still show what is left waiting.
- **Driver vehicle type** is managed by an admin with `MANAGE_DRIVERS` (`PATCH admin/drivers/:id/vehicle-type`, `null` clears;
  the active catalog for the picker: `GET admin/drivers/vehicle-types`). Only an existing, **active** `vehicle_types` row can be
  given; no category is invented. It stays **optional for dispatch** (only an `isBicycle` type is distance-limited, at ranking
  time); a change applies from the next ranking and never revisits an assignment already made.
- **Pickup orders are findable**: admin order search filters by `fulfillmentType`; the Control Tower's "pickup orders ready"
  count opens that list. They are still never assigned a driver (completion: PD-010 A).
- **Error messages**: Vendor pages and the login page read the backend error envelope. Login keeps "Invalid phone number or
  password." for a 401 only; a 429 (rate limit / account lock) now says so instead of claiming the password was wrong.

---

### PD-017 — Owner decisions of 2026-11-28 (UAT round 4): Operations price unpriced requests, the customer accepts; weight margin; per-app transfer numbers (APPROVED; implemented on `feature/uat-fixes-20261127`) — *A.2 decline on several-store orders amended by PD-040*

**A. Prices of unpriced requests (VN-09).** Applies to a Hatly request (هاتلي من مكان) and to a store's custom request (the bubble).
1. Operations enter the price, on behalf of the store until the vendor app exists (the store may still enter it from its own side). The **driver no longer enters or changes a price** (`PRICE_SET_BY_OPERATIONS`); a different price at the shop is reported to Operations by phone.
2. When the last unpriced item has its price, the customer is notified (`ORDER_PRICE_READY`) and must **accept** the total within `PRICE_CONFIRMATION_WINDOW_MINUTES` (Admin setting, default 10, allowed 2–120). **Decline** = the order is cancelled (`PRICE_DECLINED`). **No answer in time** = cancelled automatically (`PRICE_NOT_CONFIRMED`), through the ordinary Operations cancellation.
3. Until the customer accepts, nothing moves: the store cannot accept it, it is not prepared, and no driver is sent. After acceptance the normal cycle runs (store accept → preparing → ready → driver).
4. Orders placed before this rule (`requires_price_confirmation = false`) keep their old flow.
5. Kept so settlements stay right (engineering, flagged to the owner): the driver still pays the shop for a Hatly request, so "Hatly owes the driver" (`DRIVER_REIMBURSEMENT_OWED`, same amount and idempotency key as before) is recorded when the driver picks the order up. An Operations price is not a "purchase" for R40: the customer may cancel a Hatly order until pickup.

**B. Weighed items.** The driver (or the store) confirms the final weight as before, but it must be **within ±0.5 kg** of the ordered weight, for everyone, Operations included (`WEIGHT_OUTSIDE_MARGIN`); outside it the store adjusts the actual weight to the customer's order. The price difference is shown as an **"Adjustment of weight"** line (+/−) in the customer app, driver app and Admin; the totals already include it. PD-016 A / C4 (no customer approval of a weight difference) is unchanged.

**C. Manual transfer.** Each transfer app has its own Hatly receiving number (`MANUAL_TRANSFER_METHOD_NUMBERS`). Once that setting is saved, an app without a number is **not offered at checkout**; while it was never saved, the single destination number serves every app.

### PD-018 — Owner decisions of 2026-11-29 (UAT round 7): Hatly / Wasally From → To, neighborhood centre points, optional address pins, straight-line pricing (APPROVED; implemented on `feature/uat-fixes-20261127`, NOT deployed)

A Hatly / Wasally request is two points, **From → To**, and the customer's delivery address is always one of them (never entered twice).

| Service | From | To |
|---|---|---|
| Hatly (هاتلي من مكان) | the chosen place / store (map, saved address, or pasted link); else Hatly's default start | **always** the delivery address chosen at checkout (no map on the request screen) |
| Hatly bubble (store custom request) | the store | the delivery address |
| Wasally (وصّلي لمكان) | the delivery address chosen at checkout (default address preselected, changeable), or another place on the map | a place on the map (first choice) or a saved address (no preselection); else Wasally's default destination |

1. From and To cannot be the same place (< 50 m → `ROUTE_SAME_POINT`).
2. **Where an address is on the route**: its map pin; without one, its **neighborhood / village centre point** (Admin → Delivery Zones → each neighborhood → map icon: click the map, paste a Google Maps link or type "lat, lng"; it must lie inside the service area — `ZONE_CENTER_OUTSIDE_SERVICE_AREA`). With neither, checkout refuses with `ADDRESS_LOCATION_UNKNOWN`.
3. **Manual addresses** (area + written text) may carry an **optional** map pin (OpenStreetMap; no Google key needed). The pin never changes a store order's zone fee. *(OVERRIDDEN by PD-035 (2026-12-12): the pin prices store, Hatly and Wasaly orders once it passed the neighborhood check or the customer kept it.)*
4. **Fee** = distance From → To at the rate per 100 m with the minimum (`REGISTERED_VENDOR_PRICE_PER_100M_MINOR`, `REGISTERED_VENDOR_MINIMUM_DELIVERY_FEE_MINOR`) × `HATLY_SERVICE_DELIVERY_FEE_MULTIPLIER`. Until road routing (Google Routes) is available the distance is the **straight line × 1.3** (road factor); the quote and the frozen order record which method was used. The zone fee is no longer used for Hatly / Wasally.
5. **No pickup** for Hatly / Wasally (`PICKUP_NOT_AVAILABLE_FOR_SERVICE`) — only the bubble (a store request) keeps its store's pickup rule. **No wallet** for Hatly / Wasally / bubble requests (`WALLET_NOT_ALLOWED_FOR_UNPRICED_ORDER`).
6. A given rating reads as one compact pill "★ 3/5".

**Deployment prerequisite:** the rate per 100 m and the minimum fee must be set in Production before this is deployed — otherwise Hatly / Wasally checkout is refused (`BUSINESS_CONFIG_NOT_SET`). Neighborhood centre points should be set for every neighborhood customers use without a pin.

### PD-019 — Owner decision of 2026-12-02: everything customers see, or that is created / uploaded, is editable in the admin panel (APPROVED; `iteration/2026-12-02-crud-audit`)
"CRUD concept must apply in the entire system." Reverses two earlier locks, with safeguards:
- **Product unit (piece ↔ per kg)** is editable in the product form and the menu sheet. The new price is entered in the same save (and the stock, in the new unit, when counted). Refused while an unfinished order contains the product (cancelling it would return stock in the wrong unit) and while the product is linked to a shared catalog item (one unit per catalog card — unlink first). The product leaves every open cart; placed orders keep their own unit snapshot. Items sold per kg are not discounted by offers (Decision C), so a switched product leaves its offers' discount.
- **Offer rules** are editable (`PUT /admin/offers/:id/rules`), checked exactly like a new offer. Before the first use: everything. Once used: the kind of offer (subtotal discount / flash sale), percent-vs-fixed, the store, the start and the coupon code stay fixed (clone the offer for those); total, per-customer and budget limits can only rise; discount value, minimum, maximum, special price, name and targets change for future orders only (each order keeps the discount it got). The edit locks the offer row so a first use cannot slip in between.
- **Customers**: staff with MANAGE_CUSTOMERS edit name, sign-in phone (unique; signs the customer out) and email.
- **Subcategories**: created, edited, switched on/off and deleted on the Sections page; a store's subcategories are ticked on its page.
- Not changed by design: money records (settlements, wallet adjustments, loans, transfers) are corrected through their approval flows; customer reviews are hidden, not rewritten.

### PD-020 — Owner decisions of 2026-12-04: promotions, promo codes and vouchers hardened against abuse (APPROVED; `iteration/2026-12-04-promotions-hardening`)
- **Verification (no SMS yet):** (*amended by PD-034, 2026-12-11: customers can now also be verified by an SMS code from Google Firebase when its switch is on; Operations verification stays.*) Operations verify each new sign-up (call / met in person) on Admin › Customers › Verify sign-ups. Only verified customers get "new account" deals (new customers only, first N orders, welcome vouchers). Backfill: customers with a verified phone or a DELIVERED/COLLECTED order count as verified.
- **One per phone (promos only):** the Android app sends a per-app device id; the server keeps only a hash. A new-account deal is used once per phone; Ops can "allow this phone" when it changed hands. Old app versions do not get these deals ("update the app"). The id is sent by the app, so a tampered app can fake it: Ops verification remains the real gate.
- **Guessing limits:** wrong codes per hour — 10 per customer, 10 per phone, 100 per network address (many phones share one address on mobile networks; needs `TRUST_PROXY` set behind the proxy). New public codes ≥ 6 characters; existing shorter codes keep working.
- **Concurrency:** a customer's (and a phone's) orders are placed one at a time; campaign counters only count while room is left — a deal that ran out between quote and order refuses the order (`PROMO_JUST_RAN_OUT`), never overspends.
- **Combining:** at most one delivery deal + one items deal (+ wallet). A non-stackable deal applies alone. (Open: whether a store's own offer/coupon counts as "the items deal" — today a combinable Hatly items deal can stack on a store offer.)
- **First N orders:** counts DELIVERED/COLLECTED orders plus orders on their way that already used the same deal.
- **Unique voucher codes:** a Voucher promotion has server-generated codes (`PREFIX-XXXX-XXXX`) in batches, with a printable QR sheet for street marketing; a code becomes the customer's when claimed (QR / typed) or given by staff, is used once, and returns to its owner if the order is cancelled.
- **Welcome voucher (first N verified new users):** a Voucher promotion marked "give automatically"; the number of generated codes is the quota. Given when Ops verify a new customer (no delivered order yet), one per phone, valid N days from the day given, minimum order and a maximum share of the order. It is a promotion discount paid as set on the promotion — **not wallet cash** (cannot be withdrawn, refunded as cash or kept past expiry).
- **Who pays:** defined on each promotion (existing settings).
- **Checkout:** "Deals for you" (applied ✓, own vouchers with "Use", "add X more" with progress, fixable reasons), "You saved X", and a basket nudge for the closest deal.
- **Fraud alerts** (Admin › Promotions › Promo alerts; they block nobody): one phone with 3+ accounts, wrong-code limit reached, a campaign at 80% of its budget or uses, 3+ orders with a deal cancelled in 30 days (check who cancelled). **Campaign board** with cost and results per promotion.
- **Rollback note:** migrations 1700011200000–1700011400000 are additive; once Voucher promotions exist, rolling back 1700011300000 fails by design — roll back by restoring the backup.
- **Privacy:** the device id is declared in the privacy policy and the Play Data safety form (Device or other IDs → fraud prevention) from customer app 1.4.0.

### PD-021 — Owner decisions of 2026-12-04 (round 2): on-screen voucher QR, phone per account type, pinned item bar, stores with no items, one delivery zone per driver (APPROVED; `iteration/2026-12-04-vouchers-accounts-dispatch`)

- **A. Vouchers are shown, not printed.** Admin › Promotions › a voucher deal › "Show QR" makes ONE new code and shows it as a QR on the screen. The customer scans it with the Hatly app and it is added to their account; the screen shows "Added to <name>'s account" and offers the next QR. A QR nobody scanned is switched off when the marketer skips it or closes the window, so a photo of it cannot be used later. A voucher deal has an optional "up to N vouchers" limit; a welcome voucher (given automatically to new verified customers) must have one. The codes list shows used / in the customer's account / shown, not scanned / switched off, and downloads as a spreadsheet. The printable QR sheet is removed.
- **B. A phone number is unique per account type, not across the system.** One phone may hold one customer account, one driver account and one dashboard account (Hatly staff — operations or admin — or store staff; they share one sign-in page, so one dashboard account per phone). Each app signs in only to its own account type; "forgot password" requests name the account type. A second account of the same type with the same phone is still refused.
- **C. Item screen.** Quantity (or weight), the total and "Add to basket" are pinned to the bottom of the item screen; less space above the item name. Weighed items keep their quick amounts in the page and the weight stepper in the bar.
- **A — follow-up (owner, same day).** A QR can be scanned once: the customer who scans it owns it, nobody else can take it, and scanning it again only shows it to its owner. One customer (and one phone) gets one voucher per deal. A QR not scanned within 15 minutes of being shown is switched off. Every other promotion rule (verification, device, limits, minimum order, expiry) still applies at checkout.
  - **How the customer scans:** with the phone's own camera. The QR is a Hatly link, so the Hatly app opens on the voucher (Android app link); a signed-out customer signs in or registers first and comes back to it. The voucher is then in "My vouchers" and is offered at checkout. Without the app, the link opens a Hatly web page showing the code and the Play Store link; after installing, the customer scans again or types the code in My vouchers. (iPhone universal links are not set up yet — iOS app pending.)
- **D. A store may have no items listed.** Its page shows a themed card — "Tell Hatly what you need from <store> and we'll bring it to you." — with an "Order with Hatly Service" button that opens Hatly Service with the store's name filled in. The floating Hatly Service bubble is hidden on that store (and shown on stores with items). A search or filter with no result inside a store keeps the plain "no products" message.
- **E. Empty sector.** Same concept: "Tell Hatly what you need from <sector> and we'll bring it to you.", the sector named in the customer's language; with a search or filter it says "No matches in <sector>".
- **F. Dispatch: one delivery zone per driver (owner answers 2026-12-04; setting, OFF by default).** Admin › Settings › Dispatch & drivers › "One delivery zone per driver" and "\"On the way\" extra distance" (default 1.5 km).
  - While on, a driver who carries orders is offered a new order automatically only if, for each order they carry, the drop-off is in the same delivery zone (the parent zone — the city of Belbeis is one zone, whatever its areas) or the new drop-off is on the way (it adds at most 1.5 km, straight line, to that order's route from its pickup). A driver with no orders always qualifies.
  - An address with no zone (a map pin) combines only through "on the way". For Wasaly (deliver to a place) the zone is the customer's address zone and the drop-off is the place.
  - Operations assigning by hand see a warning naming the orders and zones and may assign anyway.
  - Operations (OVERRIDE_DISPATCH) may also go past a driver's capacity after a warning; the load then shows as 6/5 ("over capacity"), and automatic dispatch gives that driver nothing until they are back under capacity.
  - Distances are straight lines, so the rule costs nothing to run (no Maps calls).

### PD-022 — Owner decisions of 2026-12-05: discounts and vouchers revamp (APPROVED; `iteration/2026-12-05-discounts-vouchers-revamp`)
- *Amended by PD-047 (2026-12-14): codes, deals and vouchers may again be limited to chosen stores.*

Principle (owner): **discounts are different from vouchers.** The Admin menu group «الخصومات» Discounts holds four pages: «عروض المتاجر» Store offers, «أكواد وخصومات» Codes & deals, «القسائم» Vouchers, «النتائج والتنبيهات» Results & alerts. Banners, broadcasts, audiences, campaigns and growth move to «الرسائل والحملات» Messages & campaigns.

- **A — store discounts live in Store offers only.** A new Codes & deals promotion applies to all stores or to chosen sectors; "chosen stores" is refused (`PROMO_SCOPE_STORES_MOVED`). Promotions already set for chosen stores keep working until they end and can still be edited.
- **B — delivery-fee offers are Hatly's.** Hatly operates delivery, so a store cannot discount the delivery fee. Store offers show a "delivery fee discount" option, **disabled**, with a hint. Each branch has a "has its own delivery drivers" checkbox (`vendor_branches.has_own_drivers`). It defaults to unchecked, so every current store uses Hatly drivers, and its hint says the feature is not ready. Nothing else changes yet; the business process for stores with their own drivers will be set later.
- **C — a voucher is a pool.** Admin creates a voucher with its rules and a required pool size (e.g. 200 vouchers, `PROMO_POOL_SIZE_REQUIRED`). Every channel takes codes from that one pool:
  - **automatic:** today only "each new customer when our team verifies the sign-up";
  - **"Show next code":** Marketing shows one code at a time on the Admin screen; this works for every pool, including automatic ones;
  - **pre-made batches:** these now also respect the pool size (`PROMO_CODES_LIMIT`).

  All the fraud rules stay: one per customer and per phone, a shown code works for 15 minutes, a skipped one is switched off, and wrong guesses are throttled. These checks now also apply when a shown code is typed straight into checkout; before, only adding it in My vouchers checked them.

  A shown code from a welcome pool can be taken only by a new customer (no delivered order yet), as the pool is for new customers (`PROMO_NEW_CUSTOMERS_ONLY`). *Owner to confirm.*

  A pool size, once set, cannot be cleared.

  The customer scans the QR **inside the app**: My vouchers → "Scan a voucher QR" (camera, asked only then), or types the code. The voucher then appears in My vouchers. There is no link or website: the QR holds the plain code. The scanner also accepts the older `/v/CODE` links.

  A spare automatic code that was never shown is still refused when typed. Other channels (loyal customers, store apology vouchers, delayed-order vouchers, Facebook campaigns, invite-a-friend) are **future** and not built.
- **D — Results & alerts.** The Campaign board and Promo alerts are one page (`/promotions/results`). The old links redirect.
- **E — campaigns can schedule codes, deals and vouchers.** Campaign items now include `PROMOTION`. As with offers and banners, a campaign switches on at its start only the ones it switched on itself, and switches them off at its end. It reports their uses and discount.

### PD-023 — Owner decisions of 2026-12-05 (round 2): display orders set in the admin panel, and Hatly Service from a store with no items (APPROVED; `iteration/2026-12-05-sorting-and-store-hatly`)

Principle (owner): **what the customer sees follows the order Hatly arranged in the admin panel.** Sorting is display only; it never changes a price, a rule or a cart.

- **A — neighborhoods / villages.** The delivery zones keep their own display order. Inside a zone, the neighborhoods / villages are now arranged with ↑ / ↓ arrows in the zone form, and customers see them in that order when they pick an address (`delivery_zones.area_order`). Existing zones keep today's order (Arabic name A→Z) until an admin moves one.
- **B — option groups inside an item.** In the admin item editor, an item's option groups ("Size", "Extras"…) are arranged with ↑ / ↓ arrows. Customers see them in that order on the item page (`product_options.sort_order`). A new group goes last. Existing items keep today's order (oldest group first). Admin only (`MANAGE_CATALOG`); store staff cannot reorder yet.
- **C — a store's item list.** The default list ("All") is the store's menu exactly as arranged in the admin panel: category by category in the categories' order, then the items inside each category (items with no category come last). Before, the first item of every category came first, then the second of each, and so on. The customer's sort button now reads «ترتيب المتجر» "Store's menu" for this default; «الأحدث» "Newest" is a separate, real choice (newest item first). Before, "Newest" was the button's label but the list was actually the menu order. Highest rated, best selling, price and offers are unchanged.
- **D — the list of stores is unchanged.** A sector's stores show newest store first by default, with "Highest rated", "Newest" and "Offers" choices. There is no admin order for stores yet. *Option for the owner: an admin-arranged store order per sector as the default.*
- **E — Hatly Service from a store with no items.** The "Order with Hatly Service" button on a store with no items now works like that store's own Hatly Service bubble: the customer is not asked where from or where to. **From** is the store's own location (its name is the request's place). **To** is the customer's delivery address, which they can change at checkout. They only say what they need (text, photos or a voice note). It is still a Hatly Service request, priced by Operations: a store with no items listed may have nobody to price a store request. If the cart already holds a Hatly Service request, the customer is asked to complete or remove it first; it is never merged (merging would silently drop the store as From). "Like the bubble" means the route only: the store's bubble is a store custom request (the store prices it, store pickup and fees apply), while this stays a Hatly Service request (Hatly Service fee, no pickup, no wallet; the store never sees it). This amends PD-021 D. To check in UAT: a customer within 50 m of the store is refused ("same place") and can only change the address; a store outside an active service area is refused when the request is added.

### PD-024 — Owner decisions of 2026-12-05 (round 3): one distance fee with a hub, Hatly credit vouchers, zone-limited deals, one village list (APPROVED; `iteration/2026-12-05-distance-fees-credit-vouchers`)

- **A — one delivery-fee formula, with a hub per service area.** Every service area may have a **hub** (a point), a **free radius** and a **far-store surcharge per km** (admin: Service areas → Edit). Every order, store or Hatly / Wasally, is priced the same way:
  `fee = max(minimum fee, store → customer distance × rate) + far-store surcharge + extra-store fee for each additional store`.
  - Distance is the road distance when a routing service is connected, otherwise the straight line × 1.3 (unchanged, 2026-11-29).
  - *(This pin rule is OVERRIDDEN by PD-035 (2026-12-12): a MANUAL address's pin is priced once it passed the neighborhood check or the customer kept it.)* The customer's point is the address's map pin (GPS or a saved pin; a hand-typed MANUAL pin is never priced). Without a pin, the **village / neighborhood centre point** is used. Only when the village has no centre point does the zone's fixed fee apply (fallback).
  - Far-store surcharge = (hub → store distance − free radius, never below 0) × surcharge per km, measured to the first store of the route (Hatly / Wasally: to "From"). It is part of the base fee, so a partial cancellation keeps it (PD-003).
  - Hatly / Wasally: (distance fee + far-store surcharge) × the multiplier (PD-012 route kept).
  - A service area with no hub, or a surcharge of 0, has no surcharge.
- **B — a second voucher type: "Hatly credit" (رصيد هاتلي).** The existing voucher stays a discount.
  - A credit voucher is a **separate balance**, not wallet money: it cannot be withdrawn, it **expires** N days after the customer gets it (N set when the voucher is created), and it is used across several orders until it runs out.
  - It pays the order total **including delivery**, after discounts and **before the wallet**; it is applied automatically from "My vouchers" (a typed credit code at checkout is refused with a message to add it from My vouchers).
  - All voucher rules apply: one per customer / phone, verified customers only, minimum order, maximum share of the order, sectors / stores, zones.
  - **Not for** Hatly / Wasally requests, pickup orders or orders whose price is still pending.
  - Refunds (cancellation, removed items, weight decrease) return money in this order: external payment first, wallet second, **credit last**; credit returned to a voucher keeps that voucher's expiry.
  - The store's and the driver's amounts do not change; only what the customer still pays changes.
- **C — deals for specific delivery zones.** A Hatly discount, campaign or voucher may be limited to whole delivery zones and/or single villages. A whole zone includes all its villages. An order whose address is outside them gets "This offer isn't available for your delivery address".
- **D — customer address screen.** Governorate / city / zone are no longer chosen. The customer picks from **one searchable list of every village / neighborhood**, with its zone name in small grey text (and the city when there are several). Search ignores Arabic letter forms (أ/إ/آ/ا, ة/ه, ى/ي). A single offered village is still selected automatically.
- **Known limits (to decide later):** a GPS-only address with no village never matches a zone-limited deal; a failed-delivery refund does not return Hatly credit automatically (Operations handles it); zone limits apply to Hatly deals, not to stores' own offers.
- **Owner decisions of 2026-12-05 (credit follow-up):**
  1. **Pausing a credit deal freezes the credit customers hold:** while paused it neither pays at checkout nor shows in My vouchers; it comes back when the deal runs again. Each voucher's own expiry keeps running while paused.
  2. **A failed delivery does NOT give credit back automatically** (confirmed; Operations decides case by case). A cancelled order still returns it.
  3. **Credit spent counts against the deal's budget:** a voucher pays at most what is left of the budget (shared by all customers; checked again under lock when the order is placed). Admin shows credit spent and budget left. While choosing how many credit vouchers to make, the form shows the total if every voucher is fully used and warns when that is more than the budget.
- **Owner decisions of 2026-12-05 (offer form review):**
  1. **"New customers only" = accounts created on or after the deal's start date** (a welcome on board). Older accounts that never ordered do not qualify. Checked at checkout and when a voucher is taken (scan/claim/automatic welcome). These customers see a festive welcome card in the app after signing in, with the deals and welcome vouchers they qualify for (once per deal on that phone).
  2. **"Only the first N orders" is one limit shared by all customers** (a competition, e.g. the first 30 orders on Friday). Counted when the order is placed; a cancelled order frees its place for the next customer. This is the former "Total uses" field. The older per-customer rule ("each customer's first N delivered orders") is no longer offered; deals that already use it keep it until cleared.
  3. **Voucher form:** no "Total uses", "Uses per customer" or "Budget" — the pool size is the limit and its total (count × amount, shown while typing) is the most the vouchers can cost; one voucher per customer and phone. "Maximum discount" shows only for a percentage discount (for credit: "Max credit per order"). Credit vouchers do not show "Can combine with other promotions". A voucher also stops on the deal's end date, whichever comes first.
- **Owner QA 2026-12-11 (engineering, no rule changed):** checkout never hides credit the customer holds. When it pays nothing, the summary shows what is left and why (phone not verified yet, add a set amount more from the covered stores, not available right now, or not usable on this order: other stores/area, pickup, or a Hatly/Wasaly request).

### PD-025 — Owner decisions of 2026-12-06: option value order, update prompt, village sorting, photo counts (APPROVED; `iteration/2026-12-06-menu-order-photos`, `iteration/2026-12-06-app-update-prompt`)
- **Option values have an order.** Existing menus (QA and Production) were arranged once: cheapest first; values of the same price follow the order the item's description names them (Arabic description first, then English); values the description does not name follow the order the same value has on the store's other items, so a store's "Extras" read the same on every item. New values go last (the order they are entered); admins drag them (grip, Ctrl/⌘+click for several) or use ▲ / ▼. Display only — prices, rules, carts and orders unchanged.
- **Villages of a delivery zone** are arranged like menu items: drag grip plus ▲ / ▼; Ctrl/⌘+click (Shift+click for a range) selects several to move together.
- **Photo count** on every item in the admin store page; items without photos are marked red and counted next to "Products".
- **Customer app update prompt** (1.5.0+42 on): "Update now / Remind me later" when a newer build exists (Admin → Settings → Latest customer app build); "later" = 24 h for that version; never blocks. **"Never blocks" AMENDED by PD-033 (2026-12-11):** the prompt itself still never blocks, but each customer app can now be blocked on purpose (by the operations command, not from Admin). **The server-set build number is REPLACED by PD-033's amendment (2026-12-11)** for apps from 1.12.0+53, which ask the phone's store.

### PD-026 — Owner decision of 2026-12-06: a lower rate for long distances (option A) (APPROVED; `iteration/2026-12-06-long-distance-rate`)

- **Amends PD-024 A** (the distance part of the fee only). Distance fee = the first **"Full rate up to"** km × the price per 100 m + the rest × the **"Long-distance price per 100 m"**; then at least the minimum fee; then at most the **"Maximum distance-based delivery fee"** when one is set. The far-store surcharge, the extra-store fee and the Hatly / Wasally multiplier are added as before.
- **Blanks:** long-distance price blank = the full price for the whole distance (as before); "Full rate up to" blank = **3 km**; maximum blank = **no cap** (the real calculation applies).
- **Values chosen (option A):** 0.40 EGP per 100 m (4 EGP/km) after 3 km; no maximum. Set in Production (and its QA copy) by migration `LongDistanceRateVillageFees1700012300000`, which also sets the "fee for this area" of the 54 villages / neighborhoods beyond 3 km of the hub to the owner's option A table (whole EGP; checkout may show piastres, e.g. 38.40 for a 38 EGP area fee).
- The settings used are frozen on each order's fee breakdown (`longDistance`, `maximumDeliveryFeeMinorUsed`); orders already placed keep their fee. Admin → Settings → Delivery fees shows the formula step by step; every setting has a hint with an example.
- **Zones map:** hovering a village centre point shows its distance from the hub (straight line × 1.3, rounded to 100 m) and the fee by distance for a store at the hub (same formula as checkout), next to its "fee for this area".

### PD-027 — Owner decisions of 2026-12-07: who pays a discount, Buy X get Y, pickup per store, driver cash limits, store phones and WhatsApp messages, special requests (APPROVED; `iteration/2026-12-07-offer-funding-driver-ops`)

**A. Who pays a discount (store offers and Hatly deals).** Every store offer says who pays it:
- **Store** (the default for new offers): the driver pays the store the reduced amount at pickup. Hatly records no cost. The store's settlement and the store reports show the discount it paid.
- **Hatly**: the store is paid the full amount at pickup; the driver collects the reduced amount from the customer. Hatly bears the discount (the "Hatly-funded discount" ledger).
- **Shared (store %)**: the store is paid the full amount at pickup and owes its percentage of the discount at its next settlement. Hatly records only its own part.
- A **Hatly deal** (promotion) on items may list stores that pay a % of the discount given on their own items (answer 5: yes). They are paid in full at pickup and owe their share at settlement. Codes and vouchers with no store listed stay 100% Hatly.
- **Commission** is on the full amount, before any discount (answer 4).
- **Nothing is backdated** (answer 2). Existing offers were recorded as Hatly-paid, which is what happened until now. Who pays applies to orders placed after the change and is frozen on each order.
- A cancelled order gives back only Hatly's part of the discount.
- Store due at settlement = commission + the store's share of shared offers and Hatly deals. The store-paid discount is shown for information; it was already deducted from the cash at pickup.

**B. Buy X get Y / Nth piece** (answer 1: yes). This is a store offer type: buy X, then Y more get N% off (100 = free). The cheapest pieces get the discount. The discount is recorded on each order item. The customer app shows "Buy 1, get 1 free" or "at 50% off" on products, and the basket says how many more pieces reach the offer.

**C. What the driver sees on every order.** "Pay the store" per store (after a discount the store pays), the total for all stores, "Collect from the customer" (what is left after the wallet, Hatly credit and Hatly-paid discounts), and what the wallet or credit already paid.

**D. Pickup per store.** On an order with more than one store, the driver marks "Picked up" at each store. "On the way" opens only after the last store, then "Delivered". A single-store order keeps the one "Picked up" button. Older app versions still work: the order-level "Picked up" marks every store.
- A store that is ready can be picked up while another store of the order is still preparing (early dispatch); the last store is picked up once the whole order is assigned.
- If the order is given to another driver, the store marks are cleared; the new driver confirms each store himself.
- A store's part enters its settlement only after the whole order is picked up (when its commission is recorded), dated by the store's own pickup time.
- A discount that is reversed (item removed, order or store part cancelled) also lowers the store's part of it.

**E. Driver cash warning and cap** (correction of 2026-12-07). These are measured on **what the driver owes Hatly**, never on order value. The figure is:
- Delivered, not yet closed: the driver's net balance by the courier closing rule. That is cash collected − goods paid to the stores − his own delivery earnings + change kept; for prepaid orders, minus the goods Hatly owes him. A positive balance in the driver's favour lowers what he owes and counts as zero at worst.
- Plus the daily cash float he still holds.
- Plus closings he has not yet paid.
- Plus, for active cash orders and the candidate order, Hatly's expected commission on the delivery fee.

**F. Store phones and the WhatsApp order message.** Each store branch has phone numbers, each marked with whether it has WhatsApp. On the admin order page, each store of the order has its own button. The button opens a ready message in Egyptian Arabic: order number, items, quantities, choices, extras, removals and notes. Operations can copy it or open WhatsApp with it. It is not offered for plain Hatly / Wasally requests. It is offered for a Hatly request from a known store, where it includes the special details.

**F2. Reports (to confirm by the owner).** The revenue report (S10) now also subtracts delivery-fee discounts that Hatly pays and Hatly credit spent, so Hatly's net revenue shows every discount it bears. Report S28 shows discounts per store. Owner to confirm the S10 change; it can be reverted.

**G. Special requests in the admin order page.** Items with choices, extras, removals or a note, and custom (off-menu) requests, get a light red card and red text, so Operations notice them.

### PD-028 — Owner decisions of 2026-12-09: staff names on actions, staff schedules and performance, Hatly-paid discounts, QA data kept, store Excel sheet (APPROVED)
- **A. Who did it (corrected by the owner the same day):** every staff action keeps recording the exact person. The name is shown only inside the admin panel and only "downwards": the Super Admin sees every staff member's name; a supervisor sees the names of staff at LOWER levels. Anyone else — staff of the same or a higher level, drivers, stores and customers — sees "Hatly" only.
  - *How it shows (2026-12-09):* "Hatly – <name>" where the name may be seen, otherwise "Hatly" (Arabic screens: "هاتلي"). A person always sees their own name. Applied everywhere a staff name appeared: order page and history, notes, alerts, exceptions, wallet, settlements, marketing, reports, audit log (screen and export), store stock history and change requests. Names of store staff, drivers and customers are unchanged by this rule.
- **B. Staff time:** working hours come from activity (signed in and using the admin panel), compared against a **pre-defined shift schedule per staff member, set by an admin**.
- **C. KPI targets:** no history yet — Claude proposes default green/amber/red targets; the owner edits them later in settings.
  - *Suggested starting targets (green / amber):* staff attendance ≥ 90% / ≥ 75%; late or missed shifts in the period 0 / ≤ 2; typical time to answer an alert ≤ 2 / ≤ 5 min; alerts answered within 5 min ≥ 90% / ≥ 75%; driver response rate ≥ 90% / ≥ 75%; driver typical time to accept ≤ 60 / ≤ 120 s; pick-up to door ≤ 25 / ≤ 35 min; a shift start more than 10 min late counts as late. Edited on Team performance → Targets.
- **D. Who sees performance:** by permission. A staff member with the "own performance" right sees only themselves; seeing staff of lower levels needs a separate permission (levels as in the staff hierarchy: a person never sees their own level or above, except the Super Admin).
  - *How it works (2026-12-09; since the same day's feedback "Team performance" is its own sidebar module with pages Now / Staff / Drivers / Who did what):* **Now** — each visible staff member is Online · on shift / Online · off shift / On shift · not online / Off, with first sign-in today and the current shift; drivers with shift, online, app last seen and active deliveries. **Staff** — for a chosen period (up to 31 days): time active on the panel, scheduled time, attendance (active minutes inside the schedule ÷ scheduled minutes), late and missed shifts, alerts answered, typical time to answer, share answered on time, actions and orders handled; plus the whole team's alerts. **Drivers** — time on shift, orders offered / accepted / left unanswered, response rate (accepted ÷ offered), typical time to accept, handed back, delivered, pick-up-to-door time. **Who did what** — every order step, alert answered and admin action, by person and/or order number, newest first. Each figure is green / amber / red against the targets (C).
  - *Activity:* "online" = used the admin panel (key, click, touch or scroll) in the last 10 minutes while the tab is visible; an open tab nobody touches does not count. Signing out ends the stretch at once. Sign-ins stay in the audit log; the heartbeat itself is not audited.
  - *Default grants on release (owner edits per person):* everyone on staff — "My performance"; Admin- and supervisor-level staff — also "Team performance"; Admin-level staff — also "Staff schedules and targets". Schedules can be set only for staff below one's level (the Super Admin: anyone).
  - *Schedules and targets (owner feedback 2026-12-09):* both live under **Settings › Users** ("Shift schedules", "Performance targets"). Shifts are defined once by name (English and Arabic, start and end; an end before the start runs past midnight). The weekly schedule is shown **read-only** (people × days, shift or Off); **Assign shifts** opens one choice per day (a shift or Off, with quick fill for every day or Sun–Thu). Changing a shift's times changes every day that uses it (refused if it would make someone's days overlap); a shift in use cannot be deleted. Same level rule: only staff below one's level (the Super Admin: anyone).
- **E. Hatly-paid discounts:** creating or changing a discount that Hatly pays for (fully or shared) needs its own permission, separate from "manage offers".
  - *How it works (2026-12-09):* the permission "Hatly-paid discounts" (`MANAGE_HATLY_FUNDED_DISCOUNTS`) is needed, on top of "Store offers", to create, edit or switch on a Hatly deal (promotion, code, voucher batch) or a store offer paid by Hatly or shared — including moving such an offer back to the store. Store-paid offers, viewing, showing the next voucher QR and switching any discount **off** need only "Store offers". On release everyone who already had "Store offers" also gets it (nobody loses access); the owner removes it where it should not be. The "Admin (general)" recommended set leaves it with the Super Admin; the "Marketing" set includes it.
  - *Permissions review (2026-12-09):* the permission screens show plain bilingual names and descriptions in 9 groups instead of codes. Two permissions that guard nothing are no longer offered: "driver–store preferences" (never used) and "loyalty settings" (no such screen yet; it returns when one is built). Existing grants of them do nothing and are left in place.
- **F. QA data is kept:** after each iteration QA gets the new app version on its own data (`ACTION=qa-update`); replacing QA data with a copy of Production (`ACTION=qa-refresh`) only when the owner asks.
- **G. Store Excel sheet (owner choice: option B, 2026-12-09):** the store's stock and price sheet uses the same columns, names and order as Hatly's full menu template, with rows in menu order. A store can change only name, Arabic name, price, stock, quantity and available; the other columns (category, positions, description, unit, photo) are shown for reference and ignored. Price increases and name changes still go to Hatly for approval. Building the menu (new products, categories, choices, order) stays with Hatly. Sheets downloaded before this change are still accepted.
- **Audit log follow-up (2026-12-09, from the staff-accountability plan the owner approved):** each audit entry reads in plain words ("Changed: products"), and a change to one record lists what changed, **before → after**. Business values (names, prices, fees, statuses, switches) are shown; personal and payment details (phone, e-mail, national id, addresses, locations, bank/wallet/payout details) show only "changed (value not kept)"; passwords, codes, tokens and keys are never listed. Store accounts' changes in the store panel are now on record too (`vendor.mutation`). This replaces the earlier rule that the generic audit kept only the names of the fields sent.

### PD-029 — Owner decision of 2026-12-10: a short or missing Manual Transfer, and no acceptance before payment (APPROVED; F-06 / F-14)

- **A. Rejecting with a reason.** Operations reject a transfer as either **"No transfer"** (nothing arrived) or **"Wrong amount"** with the amount that really arrived, which must be **less** than the amount expected. More than expected is handled manually: approve it and refund the excess through Refund Requests.
- **B. The customer is told and chooses** (the order waits; nothing is accepted, prepared or sent meanwhile):
  - **send the rest**: another transfer for exactly what is missing, reviewed as usual;
  - **pay the rest in cash**: the order becomes cash on delivery for what is missing; the money that arrived stays counted (the driver collects only the rest) and the store sees the order at once;
  - **cancel**: the money that arrived is refunded through Refund Requests.
  Operations have the cash and cancel options too. "No transfer" gets the same choices (owner answer 1: yes).
- **C. No answer** within the existing transfer-review window (counted from the rejection) cancels the order with the same refund (owner answer 2: yes).
- **D. No acceptance before payment (F-14).** A Manual Transfer order cannot be accepted, prepared or sent to a driver — by the store, by Operations acting for it, or by an admin — until its payment is approved (amends PD-006.E). An order the Hatly credit pays in full has nothing to approve (PD-024).
- **E. Cancelled orders.** A transfer reviewed after the order was cancelled refunds exactly the amount Operations confirm (nothing if nothing arrived); nobody is asked to act. If the order is cancelled while "the rest" is under review, the part already confirmed is refunded at once and the rest is still reviewed: approved → refunded too; not arrived → nothing more (PD-004 kept).
- **F. Manual handling (recorded):** more than expected; money arriving after a cancellation beyond what was reviewed; a switch to cash when what arrived already covers the order.

### PD-030 — Owner decision of 2026-12-10: Wasaly conditions accepted by the customer, and a pickup photo (APPROVED; F-17)

- **A. Customer consent.** Before a Wasaly ("وصّلي لمكان", DELIVER_TO_PLACE) request is placed, the customer reads the conditions — grouped, one checkbox per group — and must tick every group. The groups are: money and valuables; dangerous or illegal items; people and animals; other people's documents; fragile, leaking or refrigerated items; size and weight; unknown contents; responsibility ("Hatly is not responsible for the item; it may refuse or return an item that breaks these conditions"). The value (1,000 EGP) and weight (50 kg) limits are **text only** — the system does not measure or enforce them (owner answer: "No just text").
- **B. What is kept.** The accepted version, the server's own copy of the text and its fingerprint, the time, the customer's name and phone at that moment, the app version, platform and language, and the connection's IP and device string. The record is permanent and can never be changed or deleted. The admin order page shows a summary (no IP or device string).
- **C. Pickup photo (Wasaly only).** The driver takes at least one photo of the item before marking it picked up (at most 5 per item). Hatly "هاتلي من مكان" requests and store orders are unchanged. Orders already picked up when this was released are not affected.
- **D. Emergency switches.** Settings → "Wasaly conditions required" and "Wasaly pickup photo required" (both on unless switched off). An older customer app (before 1.8.0) cannot place a Wasaly request while the first is on; an older driver app (before 1.5.0) cannot mark a Wasaly pickup while the second is on.
- **E. Owner answers of 2026-12-10 (closed).**
  - **No override.** There is no "picked up without a photo" exception; the driver app shows a "Take picture(s)" step on the Wasaly item and "Picked Up" stays unavailable until at least one photo is saved. The camera never opens by itself from "Picked Up". (The customer may optionally add photos of the item when creating the request.)
  - **Consent kept for legal records.** The consent record, including the customer's name, phone and IP at the time of acceptance, is kept permanently, also after the customer's account is deleted (it is not scrubbed).
  - **Wording.** There is no lawyer yet; the responsibility group was rewritten more firmly (ownership/right to send, truthful description, full responsibility for the contents, closed packaging not opened, no liability for contents or for damage from packaging or rule-breaking, right to refuse/stop/return; no mention of reporting to the authorities — owner 2026-12-10). Revisit with a lawyer when one is available; a wording change after release must use a new consent version.
  - **"Hatly box" size line** stays as text only.
  - **A closed store takes no order of any kind** (owner 2026-12-10): its "Order with Hatly Service" card (shown when the store has no items listed) is greyed out with "This store is closed now", like the store itself. Admin wording: "Close (no orders)" keeps a store visible and greyed out; "Deactivate / إيقاف" removes it from the customer app (the button was briefly labelled "Hide from the app"; the owner asked on 2026-12-10 to keep "Deactivate").
  - **Customers on an older app** (before 1.8.0) see the update message; once 1.8.0 is in the store the owner sets "Latest customer app build" to it in Settings.

### PD-031 — Owner decision of 2026-12-10: switch each customer service on or off (APPROVED)

- **A. What.** Admin → Settings → Orders has three switches, each **on unless switched off**: "Hatly Service open" ("هاتلي من مكان", BUY_FROM_PLACE — including a store's "Order with Hatly Service" card), "Wasaly open" ("وصّلي لمكان", DELIVER_TO_PLACE) and "Store custom requests open" (the Hatly bubble: custom items at a store). They sit beside each store's own open/closed switch and working hours, which are unchanged. Each switch shows only ON or OFF (owner 2026-12-10: no "Unset"); one never saved shows ON.
- **B. Customer app (1.9.0+).** A switched-off service is shown greyed out like a closed store, with "Closed now / مقفولة دلوقتي"; tapping it says the service is closed and opens nothing. The home entry stays usable while either Hatly Service or Wasaly is open (the closed one is greyed inside). The app reads the switches each time a screen that shows a service opens; if it cannot read them it shows the service as open and the server decides.
- **C. Server.** A switched-off service cannot be added to the cart, quoted or ordered — also for a cart filled before it was switched off (error `SERVICE_CLOSED` with the service named). Menu orders from stores are never affected by these switches. A sector's own custom-request setting still applies when the bubble switch is on. Orders already placed continue normally.

### PD-032 — Owner decision of 2026-12-10: customers stay signed in (APPROVED)

- **A. Why.** Customers and staff were signed out without reason. Every failed renewal counted as "session over", including no signal, a time-out or the server restarting during a release. A renewal reply lost on a weak connection looked like a stolen token. Two dashboard tabs renewing together looked the same way. Signing in on a second phone ended the first.
- **B. Customers (customer app 1.10.0+ and server).**
  - Sessions last **180 days** and every use renews them: a customer who opens the app at least once in 180 days is never asked to sign in again.
  - Each phone has **its own session** (at most 10; the oldest ends when an eleventh signs in).
  - "Log out" ends **this phone only**.
  - The new "Sign out of all devices / تسجيل الخروج من كل الأجهزة" in Profile ends every phone at once.
  - Changing the password keeps this phone signed in and signs out the others.
  - No internet, a time-out or a server error **never** signs anyone out; the app only signs out when the server says the session is over.
- **C. Security kept.**
  - The 15-minute access pass is unchanged.
  - Every renewal still replaces the long-life token.
  - A token used again is still treated as theft and ends that phone's session. The one exception: the token replaced **in the last 60 seconds** is answered with the current session, at most 3 times (a lost reply, a retry or two tabs); a fourth use is treated as theft. Each such use is logged.
  - Blocking a customer, a password reset by the admin, a phone-number change, account deletion and "Sign out of all devices" end every session at once.
- **D. Admin.**
  - Customers → a customer → Account has **"Sign out of all devices"** (permission Manage customers; recorded in the audit log as `customer.signed_out_everywhere`). Use it for a lost phone or a misused account; the account stays active.
  - The dashboard keeps its own rule: sign in again after **12 hours without activity**, one session per staff account. It now also follows B's last point and the 60-second rule from C (no sign-out on a network or server error; two tabs renewing together no longer sign out).
- **E. Not changed.**
  - The driver app keeps its current behaviour; it will be a separate change.
  - Older customer apps get the server-side part (the 180 days and the 60-second rule) but still sign out on a network error until they are updated to 1.10.0.

## Derived rules to CONFIRM before implementation (not part of the locked text above)

These are consequences the locked decisions do not spell out. They are listed so nobody has to guess later;
none of them changes what is locked above.

| # | Question | Working assumption (to confirm) |
|---|---|---|
| C1 | ~~3 vendors → 2: is one Additional Vendor Fee removed?~~ | **RESOLVED by the PD-002 clarification** — fee × (remaining active vendors − 1). |
| C2 | ~~Every segment cancelled~~ | **WITHDRAWN — no assumption is made.** Moved to unresolved edge case U1 below. (An earlier draft of this table assumed the order becomes CANCELLED; that assumption is retracted.) |
| C3 | Cancelled segment used a SUBTOTAL_DISCOUNT | The discount leaves the order total (PD-002 rule 5) but the offer's consumption/budget is **not** returned — the existing approved rule ("SUBTOTAL_DISCOUNT rows are never reversed") is kept. |
| C4 | Weighed items when Wallet pays | **APPROVED exactly as defined (owner, 2026-10-31 — see PD-016 A; it supersedes any customer-approval step).** Wallet is debited on the order total known at checkout; a later weight delta is settled in the cash-on-delivery portion (increase) or credited back to Wallet (decrease). |
| C5 | Unpriced orders (Hatly Service, vendor custom items) | Wallet is an electronic method → not allowed while the price is unknown (same rule as `ELECTRONIC_PAYMENT_NOT_ALLOWED_FOR_UNPRICED_ORDER`). |
| C6 | `PAY_AT_DELIVERY` (weighted-order cash variant) and PICKUP orders | Treated like COD for the "remaining amount" and eligible for Wallet. |
| C7 | ~~How the client asks for Wallet~~ | **RESOLVED by PD-006** — `useWallet` (+ an optional `walletAmountMinor` that can only LOWER the amount); the server decides the amount. |

---

## Unresolved edge cases (need a separate product decision — do NOT implement or assume)

| ID | Edge case | Why it is open |
|---|---|---|
| U1 | ~~A vendor cancellation leaves **zero** active Vendor Segments~~ **RESOLVED by PD-013 A** — the whole order is cancelled and refunded. (Original wording:) A vendor cancellation leaves **zero** active Vendor Segments (the last active segment is cancelled). | PD-002 says the Order is not automatically cancelled because *one* vendor cancelled, but with nothing left to fulfil, whether the Order is cancelled, how the Delivery Fee and any payment are refunded, and what the customer is told are **undecided**. Current behaviour (Group 8, unchanged): the Order simply stays in its status with no active segment, and nothing advances it. |
| U2 | ~~Completion of a PICKUP order~~ | **RESOLVED — PD-010 A.** |
| U3 | ~~Automatic retry of a released order~~ | **RESOLVED — PD-010 B** (driver hand-back). A timeout release keeps PD-008's own behaviour. |

---

## Group 8 open-item cross-reference

| Group 8 report item | Now |
|---|---|
| 19 — Wallet payment is NOT implemented | Requirement → **PD-001** |
| "Partial cancellation money" (totals/fee/discounts/allocation not recalculated) | Requirement → **PD-002** (clarified) + **PD-003**; the zero-active-segments case remains open → **U1** |
| Delivery fee "may be recalculated" | Forbidden → **PD-003** |
| 20 — no customer wallet endpoint | Still true today; a wallet balance/history endpoint is a prerequisite of PD-001 (see audit) |
| All other Group 8 open items | Unchanged and still open |

### PD-033 — Owner decision of 2026-12-11: iPhone through a publishing provider, and remote control of each customer app (APPROVED; owner brief "Secure iOS Publishing", 2026-12-11)

- **iPhone app:** one Production app **`dev.hatly.customer`** (amended 2026-12-11: Apple refused to register `com.hatly.customer` as unavailable; the iPhone app now uses the same id as the Android app, Android package ids unchanged), published from a provider's Apple account. He receives a compiled archive, never source code. There is no TestFlight and no iOS QA app. Runbooks: `docs/launch/IOS_RELEASE_TRACK.md` §0.
- **Each customer app is controlled on its own** (~~Admin → Settings → Customers~~ — the admin-panel place is **OVERRIDDEN by the 2026-12-11 amendment below**). The iPhone app and the Android app can each be set to: ACTIVE, MAINTENANCE, MIGRATION_RECOMMENDED, MIGRATION_REQUIRED or REVOKED. Each also has its own oldest-allowed build. This **amends PD-025** ("never blocks") and the "no minimum-supported-version gate" line in RELEASE_VERSIONING.md.
- **A blocked app shows a full-screen notice and is not signed out.** The server refuses that app's requests, sign-in included. Accounts, orders, wallets and points are never changed. Drivers, stores, the admin panel and the other app keep working.
- **Only apps from 1.12.0+52 onwards can be blocked.** Those apps say which app they are; older Android builds don't, so they are never blocked.
- ~~**Open question for the owner:** whether a blocked app may still finish orders the customer already placed (price acceptance, item answers, transfer receipt, cancelling). Until decided, Operations check for orders waiting on a customer before blocking an app.~~ **ANSWERED 2026-12-11 (Option A), below.**
- **Amendment, owner decisions of 2026-12-11 (same day, after seeing the admin screen):**
  - **Not in the admin panel.** "I would never use it or let anyone mistakenly use it." The app switches, minimum builds, replacement links, notices and the old update-prompt settings are removed from Admin → Settings, and the admin API refuses them (403 `BUSINESS_CONFIG_OPS_ONLY`). The owner asks the engineering agent, who runs the operations command `ACTION=app-status` (IOS_RELEASE_TRACK.md §C). Production needs the owner's explicit request each time.
  - **Option A:** a switched-off app still lets a signed-in customer finish orders already placed — follow them, accept or decline a price, answer item questions, pay by transfer, cancel, rate. Cart, checkout and new orders stay refused. No manual check by Operations is needed.
  - **Update prompt from the phone's store.** "With each update, encourage the users to update … I don't have to define which version, and the link." From 1.12.0+53 the app asks Google Play (in-app update) / the App Store (public lookup) whether a newer version is waiting and shows "Update now / Remind me later" (24 h per version). This **replaces** the server-set build number of PD-025 for new apps; Android apps up to build 51 still read it.

### PD-034 — Owner decisions of 2026-12-11: SMS codes by Google Firebase (APPROVED; owner brief "SMS code (OTP) readiness for Hatly, using Firebase", branch `claude/otp-firebase-1796977722`)

- **Provider: Google Firebase**, not Unifonic. The Unifonic code stays in place, switched off. The privacy page names Google Firebase.
- **Who uses what:** customer sign-up and "Verify your phone number" use the Firebase code. "Forgot password?" by code then a new password: customers, drivers, store staff, and the Ops team / Ops supervisors (they also enter their authenticator code). Admins and the Super Admin use the request form only.
- **The request form stays for everyone.** It opens by itself when a switch is off or the SMS fails, and from "No access to this phone?".
- **The server accepts Google's proof only if:** Google signed it for our project; it is at most 5 minutes old; it came from a phone sign-in; its number matches after normalising to +20…; and it is used once, for one purpose.
- **Limits:** 5 resets a day per number, then the request form. The reset pass works once, for 10 minutes, for that account only. After a reset: signed out everywhere, wrong-password counter cleared, an audit entry, and a "password changed" notification.
- **The same answer before the code** for known and unknown numbers. After the code it may say "no account".
- **A hidden bot-trap field** on the request forms and on sign-up.
- **Settings: one switch per flow, all OFF by default** — customer sign-up / verify, customer reset, driver reset, store staff reset, Ops reset.
- **Apps:** the resend button waits 60 s, then 120 s, then 300 s. The SMS is in the app's language (Arabic by default). App Check (Play Integrity / App Attest). reCAPTCHA on the panel (Google's hosts are allowed on the sign-in page only).
- **Alerts and cost:** about $0.14 per SMS on the Blaze plan. A notice at 500 SMS a day (≈ $70) and a warning at 1,000 a day (≈ $140). Switch a flow off if fewer than 75% of codes succeed. Google budget alert $3,000 a month, with emails at 50 / 90 / 100%.
- **V1:** the welcome voucher is given on SMS verification — to new customers, and to existing customers too when the promotion is active.
- **V2:** the device is recorded first, then the voucher is given.
- **V3:** the checkout and wallet text "Our team will call you to verify your number" becomes "Verify your phone number" with a button while SMS is on. While it is off the current text stays.
- **V4:** "Verified (called)" also marks the phone verified. "Met in person" gives deals only.
- **V5:** when an admin changes a customer's phone, both marks are cleared. Vouchers already given stay.
- **V6:** the panel shows how each person was verified. "Remove verification" is shown only where it works (not for an SMS code).
- **V7:** tick boxes and "Select all on this page" (up to 100). Rows that share a phone are left out of "select all". Each customer is handled on its own and a summary follows. Every verification is audited. Permission: Manage customers.
- **Wording:** "verified by SMS code or by our team" on Verify sign-ups and on the promotions screens.
- **Admin reset (section 6):** an admin password reset also clears Hatly's blocks — the 15-minute wrong-password block and the day's reset count.
- **Go-live order** (one flow a day, after QA with Firebase test numbers and App Check enforcement): customer sign-up → customer reset → driver reset → store staff reset → Ops reset. Watch each for 48 hours, and switch it off below 75% success.
- **Owner answers of 2026-12-11 (after the PR):**
  - **Old apps before SMS sign-up goes on:** customer apps 1.12.0 and older do not know the code step, so before `SMS_CUSTOMER_SIGNUP_ENABLED` is turned on, those versions are sent to the store with the PD-033 operations command (`ACTION=app-status`, "update required"). Old apps do not keep signing up without a code.
  - **V1 for existing customers:** parked by the owner ("I will deal with the existing customer later"). Until then the PD-024 rules stand: no voucher on a "new customers only" promotion for accounts older than the promotion, and none after a delivered order.
  - **A stopped customer app** (PD-033 maintenance / update required) still lets customers see their wallet and points and reach support. Approved; not built yet (next iteration).

### PD-035 — Owner decisions of 2026-12-12: the map pin and the neighborhood are checked against each other (APPROVED; `iteration/2026-12-12-address-pin-check`)

Why: customers' pins were sometimes far from the neighborhood they chose, and a hand-placed pin was never used for the price, so fees were wrong in both directions.

- **One address form, both ways (the layout stays).**
  - *Map first (optional):* the map opens where the phone is (location permission asked) and the customer places the pin. The nearest neighborhood is filled in for them; they can change it.
  - *Neighborhood first:* the map opens at that neighborhood's centre. The pin must still be moved by the customer: **an untouched pin is not saved.**
  - *Location refused:* the map opens at the neighborhood centre, else the town centre. Nobody is ever blocked.
  - **"Use my location"** is one tap: the phone's place becomes the pin and the nearest neighborhood is suggested. It replaces the separate GPS method on this form.
- **"Switch or keep?"** When the pin is clearly nearer another neighborhood the app asks once: switch to the nearer one, keep both as chosen, or move the pin. It is only a suggestion. **Keep** saves both and is not asked again for that address. The server checks again on save.
- **Price point (all of store orders, Hatly and Wasaly):** the address pin when it passed the check or the customer kept it; otherwise the neighborhood centre. A neighborhood with no centre yet: store orders use its fixed zone fee (unchanged), Hatly / Wasaly the pin. Client-sent, unsaved addresses are never "kept". Orders already placed keep their frozen price.
- **The driver always goes to the pin** (store, Hatly and Wasaly). Only the fee waits for the check: an unchecked pin stays the route end the driver navigates to, and its fee is measured from the neighborhood centre. A saved address picked as the *other* end of a Hatly / Wasaly trip (a place, not the delivery address) is that exact place: its pin, else its centre.
- **Town / Village** is set on each delivery zone (Admin → Delivery Zones). Town: مدينة بلبيس - الشمال الشرقي، مدينة بلبيس - الشمال الغربي، مدينة بلبيس - الجنوب الشرقي، مدينة بلبيس - الجنوب الغربي، سعدون، طريق عبد المنعم رياض، خلف المحطة. Every other zone is Village. The owner can switch any zone.
- **When to ask** (Settings → Delivery fees & routes → Address check; empty = default):
  - Town: the pin is more than **300 m** from its own centre **and** another centre is at least **100 m** nearer.
  - Village: more than **700 m** **and** another centre at least **300 m** nearer; always ask beyond **1.5 km**.
- **Saved addresses from before:** asked once at checkout ("Switch" or "Keep"; no "move the pin" there). Nothing changes without the customer's answer; until then the neighborhood centre prices the order. Addresses whose pin already passes the check were marked as passed when the change was installed.
- **Admin help text** for the customer point was corrected to this rule.
- Overrides: the "hand-typed pin is never priced" rule of PD-024 and "the pin never changes a store order's zone fee" of PD-018 item 3 (both marked, kept as history).

### PD-036 — Owner decisions of 2026-12-12: how a store's menu sections appear in the customer app (APPROVED; `iteration/2026-12-12-store-category-view`)

Why: stores with many sections (supermarkets) are hard to browse with small chips; the customer should pick a section first, then see its products.

- **One setting per store** (Admin → Vendors / المتاجر → open the store → *Menu look in the app* / «شكل المنيو في التطبيق»), the same for all its branches:
  - **Automatic** (default for every store): large tiles when the store has **8 or more** sections with items a customer can see, small chips otherwise.
  - **Small buttons** (chips at the top — the look before this change).
  - **Large tiles** (always).
- **Large tiles:** the store opens on its sections, two per row, each with a picture and the section name; a section with no visible items gets no tile, and the last tile, **All items** / «كل المنتجات», opens the whole menu. Tapping one shows that section's products, with the chips at the top to switch sections; the first chip, **Sections** / **الأقسام**, and the phone's Back return to the tiles. Searching, sorting or filtering shows the matching products as before. A store with no items keeps its "Order with Hatly Service" invite.
- **Section picture:** uploaded per section in the branch menu (Admin → Branch → Categories → Edit; JPEG/PNG/WebP up to 5 MB, saved immediately, can be removed). Without one, the tile shows the photo of the first approved, not deleted item of that section in the menu's order (as the store lists it), else an icon.
- **One level only.** Sub-sections inside a section are not built; the owner will decide later.
- Older customer app versions ignore the setting and keep the chips. Nothing changes for orders, prices or the driver.

### PD-037 — Owner decisions of 2026-12-12: price acceptance is a switch (APPROVED; `iteration/2026-12-12-price-acknowledge-switch`)

Why: holding every priced request until the customer accepts slows orders down; the owner wants to choose, per period, whether the customer must accept the price.

- **One switch for Hatly requests and stores' custom requests** (Admin → Settings → Orders → *Customer must accept the price* / «يجب أن يوافق العميل على السعر»). **On** (default, also when empty) = VN-09 / PD-017 A unchanged: the order waits, the customer accepts or declines within the set time, else it is cancelled.
- **Off:**
  - The order is **not held**: a Hatly request is ready for a driver and a store can accept its custom request at once (an AUTO store accepts automatically). Operations still enter the price; the board, "Stores now" and alerts show **Enter the price** (the order is not held) beside the usual store actions until they do.
  - **The driver cannot mark the order picked up until Operations have entered the price** (the app shows "Call Operations before leaving the shop"). This keeps PD-017 A.5: the driver's repayment for the goods is recorded at pickup, and the cash to collect is known before delivery. A store's custom request already cannot be marked ready until priced.
  - The customer app shows **the same card** on the order: "Hatly is pricing your request — your order continues" and, once priced, the total with an **optional "Acknowledge the price"** button. **No timer, no decline, never cancelled** for not answering. The customer gets one notification, "Your order price is set".
  - A tap on Acknowledge is recorded once and shown in the order timeline (customer app and admin: "Customer acknowledged the price").
  - The customer can still cancel under the ordinary cancellation rules.
- **Only new orders follow the switch.** Each order keeps the rule it was placed under: orders already waiting when it is turned off keep acceptance and their timer.
- Older customer app versions show no card for orders placed while it is off (the order still continues normally).
- Open question for the owner (not built): when off, the customer may learn the price only after a driver is assigned, when ordinary rules no longer let them cancel a Hatly request.

### PD-038 — Owner decisions of 2026-12-13: price-needed orders are never held while being priced (APPROVED; `iteration/2026-12-13-price-flow-checkout-external-orders`) — *decline on several-store orders amended by PD-040*

Why: waiting for the price before a store starts or a driver is sent slows every priced order down. The owner accepts that a driver may wait at the shop and the customer may then decline ("usually the driver calls the customer at once"); no cancellation fee.

- **Applies with the price switch (PD-037) ON or OFF.** Overrides PD-037's "ON = the order waits" for the start of the order; the customer's acceptance still decides whether the goods are collected.
- **Store custom request:** the store sees the order and can accept and prepare it at once (an AUTO store accepts automatically). It **cannot mark it Ready until it is priced**; Operations or the store enter the price.
- **Hatly request:** a driver is sent at once under the normal dispatch rules (manual assign / reassign as usual). **Only Operations enter the price; the driver never types one.** The driver **cannot mark Picked up until the order is priced** ("Operations have not entered the price yet — wait, or call Operations, before leaving the shop").
- **Switch ON:** the customer must accept within the timer **before Ready (store request) or Picked up (Hatly request)** — the driver sees "The customer has not accepted the price yet". Declining, or no answer in time, cancels the order as before.
- **Operations can accept or decline the price for the customer** (Admin → order → *Accept for the customer* / *Declined by the customer*; permission *Manage order issues*). Each is audited; the timeline shows "Operations accepted the price for the customer".
- Board, "Stores now" and alerts: **Enter the price** while not priced, **Waiting for the customer** once priced (switch ON); both sit beside the usual store actions — nothing is hidden.
- Orders already waiting on release day are left as they are (the owner cleans them up).

### PD-039 — Owner decisions of 2026-12-13: External and Direct orders created by Operations (APPROVED; same iteration)

- **Created in the admin panel** (Operations board → *+ New external / direct order*), with the new permission **External and direct orders** / «الطلبات الخارجية والمباشرة» (`MANAGE_EXTERNAL_ORDERS`).
- **Two kinds, labelled in the admin panel and the driver app:**
  - **External order** / «طلب خارجي» — a store needs a Hatly driver.
  - **Direct order** / «طلب مباشر» — a customer ordered by phone or WhatsApp.
- **Places:** pickup and drop-off as text, each with an optional pin or pasted maps link. An External order can pick a registered store as the pickup. The drop-off needs a neighbourhood / village (second-level delivery zone).
- **Contact:** name optional; phone optional for External, **required for Direct**. **Description required.**
- **Fee:** calculated like every Hatly request (pin, else the store's location, else Hatly's default points); Hatly takes its normal commission. Dispatch is normal (automatic or assign / reassign).
- **Direct order:** a Hatly request — priced under PD-037 / PD-038 (Operations enter the price and, with the switch ON, accept or decline it for the customer); **cash on delivery only**; the goods and the fee are Hatly's, the driver's repayment for the goods is recorded at pickup.
- **External order:** the driver collects **only the delivery fee** for Hatly; **the goods money stays between the store and the driver, outside the system**. The store does **not** pay through its settlement and does not see the order in its panel. No Wasaly pickup photo.
- **The customer app is not involved.** Each kind belongs to a fixed system account (*External dummy customer*, *Direct dummy customer*) that cannot sign in and is left out of customer lists and reports; the order shows the contact entered by Operations instead.
- Operations can edit the contact, description and place texts until pickup, and cancel with the usual reasons.

### Checkout clean-up — owner decisions of 2026-12-13 (APPROVED; same iteration)

- If the addresses were chosen on the request before checkout: no change.
- **Hatly request from a customer with no usable address:** checkout hides the two default-point rows and shows only "select your delivery address".
- **Wasaly:** the customer can change the **To** at checkout on every Wasaly order, with the same picker as the request screen; the fee is re-quoted.
- Hatly's **From** stays as it is and cannot be changed at checkout. All existing rules stay (same picker, fee recalculated, the two points cannot be the same place).

### PD-040 — Owner decisions of 2026-12-13 (second round): price 0, the external-order button, automatic dispatch of External orders, several stores (APPROVED; `iteration/2026-12-13b-pricing-zero-external-form`) — *the decline on orders with menu items amended by PD-041*

- **Price 0 with a reason:** Operations may confirm a price-needed item at **0 EGP**, only with a written reason (at least 5 characters, up to 500). The reason is stored with the price, shown on the admin order next to the price, and enforced by the database. A 0 price never creates a "Hatly owes the driver" amount. Stores and drivers still cannot enter 0.
- **New external / direct order button:** beside the board search on **Home and Orders** (Operations board); it opens the form in a popup (permission *External and direct orders*). *Owner 2026-12-15:* the separate *External & direct orders* page was removed as a duplicate; the **Orders** page lists these orders with the others (with their badge) and has an **"External & direct orders only"** filter under *More filters*. Old links to the page open Orders. The **store** and **neighbourhood / village** lists can be searched by typing (Arabic and English).
- **External orders are dispatched automatically** like every order: dispatch starts from the pickup Operations gave (pin, else the store, else Hatly's default point). Before this, an External order without a drop-off pin found no starting point, so no driver was suggested (HT-100168).
- **Orders from several stores where only one has a custom request** (price switch ON):
  - only the store with the custom request waits for the customer's acceptance before **Ready**; a menu-only store marks Ready and hands its part to the driver at once;
  - if the customer declines, Operations record a decline, or the time runs out, **only the store parts with a custom request are cancelled**. This happens exactly as when a store rejects its own part (PD-002/PD-003/PD-004): its items and the extra-store fee leave the total, the base delivery fee stays, any prepaid amount is refunded, and the customer is told part of the order was cancelled. The rest of the order continues with no further acceptance;
  - the whole order is still cancelled when nothing would be left, and for Hatly / Wasaly requests (always a single place);
  - the customer app and the admin order say in advance which store's part a decline cancels (store names in the reader's language).
  - *Amends* PD-017 A.2 and PD-038 ("declining cancels the order") for orders from several stores.
- **Driver goods in settlement and the cash limit** count only the Hatly / Wasaly prices of parts that were not cancelled. A store's custom-request price is already part of that store's total and is no longer added a second time. A cancelled part is never counted.
- **Item names:** the admin order screens and the store panel show the product's Arabic name in Arabic and its English name in English.

### PD-041 — Owner decisions of 2026-12-13 (third round, QA test): a declined price removes only the custom items; reasons in the reader's language; clear admin totals (APPROVED; `iteration/2026-12-13c-decline-custom-items`)

- **A declined custom price removes only the custom items.** When the customer declines the price of custom (off-menu) items, Operations record a decline, or the acceptance time runs out:
  - in a store part that **also has menu items**, only the custom items are taken off the order. The store's menu items and the other stores continue. The money follows the existing "continue without the unavailable items" path (PD-016 C5): the custom item's price leaves that store's part and the order, the delivery fee is unchanged (the store count does not change), and any wallet / transfer payment of that amount is returned (PD-003/PD-004). The store gets an alert to prepare without those items, and the customer sees them under "Removed from your order" with their own words;
  - a store part with **nothing but custom items** is cancelled as a store rejecting its part (PD-002, as in PD-040);
  - the whole order is cancelled only when no menu item would be left (including a single store that has only custom items), and for Hatly / Wasaly requests;
  - a store part's discount or coupon is not recalculated: a custom item had no price at checkout, so it never counted toward it;
  - a case the approved money rules do not settle automatically (a second Manual Transfer refund on the same part) changes nothing and is left to Operations.
  - *Amends* PD-040 ("only the store parts with a custom request are cancelled") and PD-017 A.2 / PD-038.
  - **When the acceptance time runs out** and only custom items are removed, the customer gets a message (in-app and push): *"Custom items removed from your order"* / «أُزيلت الأصناف الخاصة من طلبك», saying the rest of the order continues. A customer who declines themselves gets no extra message.
  - **Older customer apps** still say "if you decline, the order is cancelled". The owner decided (2026-12-13) to force customers to update once the new app is published in the stores; the owner will say when, and the minimum build is then raised (`ACTION=app-status`).
- **Cancellation reasons in the reader's language:** an automatic store-part cancellation is stored as a code (`PRICE_DECLINED`, `PRICE_NOT_CONFIRMED`, `OUT_OF_STOCK`) and the customer app shows its own Arabic / English sentence for it, for the store part as for the whole order. A store's own written reason is still shown as written.
- **Admin order totals:** *Vendor items* counts only what is still charged. A cancelled store part and removed items are listed below it as *Not charged*, with their amounts struck through, so *Vendor items + delivery fee − discount = Total* can be read at a glance.


### PD-042 — Owner decisions of 2026-12-13 (fourth round): optional Wasaly photo, optional External drop-off address, Hatly requests without a price when the switch is OFF (APPROVED; `iteration/2026-12-13d-optional-hatly-price`)

- **Wasaly pickup photo is optional by default.** The setting *Wasaly pickup photo required* (`WASALY_PICKUP_PHOTO_REQUIRED`) is now **Off when never saved**. The server tells the driver app the setting's real value, so the photo step is only enforced when Operations switch it On. The driver can still add photos either way. *Amends* F-17.
- **External / Direct orders: the written drop-off address is optional.** The neighbourhood / village stays required. Without a written address, the driver and the admin screens show the neighbourhood's name (and its larger zone, when it has one). Editing the address later works as before. *Amends* PD-039.
- **Hatly requests may be completed without a price — only when the price-acceptance switch was OFF when the order was placed (PD-037).**
  - Applies to Hatly requests (*هاتلي من مكان*, an unregistered place) only. A registered store's custom item still needs its price (the store cannot mark it Ready without one), and an order placed while the switch was ON keeps the acceptance rules (PD-038).
  - **Money model (owner):** the driver pays the shop with their own money and collects that money back from the customer, plus the delivery fee. Hatly takes its commission from the driver. Hatly pays the driver back only for what the customer paid Hatly (wallet, transfer, offers, discounts).
  - **The driver app** uses the existing money box: *Pay the store: No price* and *Collect from the customer (delivery fee): X*, with a short note that the goods money is collected from the customer on top. Older driver apps still show the delivery fee to collect.
  - **When delivered without a price:** the goods count as 0, so the order total and the cash due are the delivery fee (minus discount and wallet, as usual), and the order no longer shows as "being priced". No "Hatly owes the driver" entry is recorded.
  - **If Operations enter the price after pickup** (before delivery), the price counts as normal: the customer owes goods + fee, and the driver is credited for paying the shop (the same entry pickup records).
  - The customer app stops showing "being priced" once the order is delivered, cancelled or failed.
  - Orders placed before the price flags existed (PD-017 A.4) keep their old flow.
  - *Amends*, for Hatly requests placed with the switch OFF: PD-037 ("the driver cannot mark the order picked up until Operations have entered the price") and PD-017 A.5 / PD-038 (the driver's repayment is recorded at pickup — now at pickup or when the price is entered later, and none when there is no price).

### PD-043 — Owner decisions of 2026-12-13 (QA of PD-042): Direct orders from a registered store, names in the reader's language, fewer notes in the driver app (APPROVED; `iteration/2026-12-13e-driver-polish`)

- **Direct orders follow the price switch and its rules**, exactly like a Hatly request (PD-037/PD-038/PD-042): with the switch OFF they may be picked up and delivered without a price. *Amends* PD-039 ("the driver's repayment for the goods is recorded at pickup") accordingly.
- **Direct orders can start at a registered store**, like External orders: Operations may pick the store from the list (optional). The store's location is the pickup and prices the fee; the goods are still priced by Operations. The store does not see the order in its panel.
- **The driver app shows names in the reader's language:** store names (the branch's Arabic name, else the store's, else the English name), product names, and the customer's neighbourhood / zone (English names in English, Arabic in Arabic).
- **External / Direct orders:** the order details show what Operations wrote — *What to buy* (Direct) / *What to deliver* (External) — and the item line shows the same text instead of "External order" / "Direct order".
- **Fewer explanatory sentences in the driver app:** the "No price: pay the store yourself…" sentence (PD-042) and the "External order: collect only the delivery fee…" note (PD-039) are removed; the money box already shows what to pay and what to collect.
- **Follow-up of 2026-12-13 (QA of driver 1.8.1, `iteration/2026-12-13f-names-by-language`):** on External / Direct orders the pickup store and the drop-off neighbourhood are shown in the reader's language in the admin order page and the driver app (worked out when the order is read, so older orders read correctly too; what Operations typed is shown as typed). The store list in the External / Direct form shows each store in the reader's language only (the branch name is added only when a store has several branches). The *What to buy / What to deliver* text appears once in the driver app — in the item line — not again at the top of the order details. The driver app no longer shows map coordinates as the address line when the order has a neighbourhood.

### PD-044 — Owner decision of 2026-12-14: Wasaly orders without a map pin are assigned automatically (APPROVED; `iteration/2026-12-14-wasaly-zone-dispatch`)
- **Problem (QA orders HT-100186/187/189):** a Wasaly order starts from the customer's address. When the address was chosen from the neighbourhood list without a pin, automatic assignment had no point to start from and left every such order for manual assignment (PD-009 "no coordinate is invented"), recording a misleading "no online driver" reason.
- **Decision:** such an order starts from the chosen neighbourhood's centre point, else its service area's centre. *Amends* PD-009 for **driver choice only**: the point is never used for a price, a distance shown to anyone, or the order's address.
- When an order still has no starting point at all, the alert says so plainly ("The order has no map location to choose a driver from — assign a driver manually").

### PD-045 — Owner decision of 2026-12-14: one admin-arranged order for the stores (APPROVED; `iteration/2026-12-14-store-order`)
- **One order for all stores**, arranged on the existing admin **Vendors** list (drag the dots or use the ↑ / ↓ arrows; saved at once; only while no filter is set; `MANAGE_VENDORS`). Each sector shows its own stores in that order. Stores never arranged follow, newest first (today's order, so nothing changes until the order is arranged). *Amends* PD-023 D.
- **It is the customers' default list** whenever no sort is chosen. Served by the server, so it reaches every app version at once.
- **Customers can still sort** by Newest, Highest rated or Offers. From customer app **1.22.0+65** the sort button reads a neutral **"Sort" / «الترتيب»** (never "recommended" or "default"), and the customer's choice is kept in every sector until the app is closed (memory only), then the list silently returns to the arranged order. Older apps keep their "Newest" label on the unchosen button, though the list follows the arranged order.
- Unchanged: the home page / Explore "Popular stores" row (ranked in the app) and search results (best match).

### PD-046 — Owner decision of 2026-12-14: simpler Hatly request from a place; extra places priced by Operations (APPROVED; `iteration/2026-12-14-hatly-simple-stops`)
- **Unchanged:** a Hatly request from a store with no menu (From = the store) and a custom request inside a store.
- **Hatly from a place (هاتلي من مكان):** the request form no longer asks for, or shows, the two points (From / To). The fee is always worked out from the **Hatly default start** (`HATLY_SERVICE_DEFAULT_PICKUP_LOCATION`) to the delivery address. Checkout shows the normal **Delivery Address** card, like any order, where the customer can change the address; the From/To route is not shown. *Amends* PD-012 for this request type. From customer app **1.23.0+66**; older apps may still send a place they picked until they update (the server still accepts it).
- **One place per request:** the form shows a short note — "One place per request. If you need things from more than one place, an extra delivery fee may be added for each extra place."
- **Operations set the number of places** on the admin order page ("Number of places", 1–10, starting at 1 so Operations can also confirm a one-place request — owner 2026-12-14 UAT; under the request's items), **on its own** — with or without a price, so a request that goes ahead without a price (PD-042) is still charged for its extra places. Each place after the first adds the **"Additional vendor delivery fee"** setting (`REGISTERED_VENDOR_ADDITIONAL_VENDOR_FEE_MINOR`, the same fee as an extra store on a store order) to the delivery fee and the total, after the Hatly multiplier. It is set **once per request** and cannot be changed afterwards (pricing another item never changes it); once saved it stays on the order page as a read-only line ("Number of places: N — saved"). It is set **before or with the price**, in either switch position: once a price was recorded (the customer accepted or was told a total) it is refused, so a total the customer saw never changes behind them. Who set it and when is kept with the order. Allowed on a Hatly request from a place and on a Hatly request from a store with no menu (owner 2026-12-14); not on Wasaly, External / Direct orders or a store's custom request. (The API also still accepts the count together with the price.)
- **Delivery-fee offers cover the first place only** (owner 2026-12-14): a free-delivery or fixed-fee deal applies to the delivery fee at checkout; the extra-places charge is added on top.
- **Older customer apps** do not show the extra-places line; the minimum app version is raised only when the owner says so.
- **The customer sees it** in the price card ("Your request covers N places, so the delivery fee includes X for the extra places") and in the order's **"show delivery fee details"** breakdown — the same breakdown as a store order: base delivery fee, **Extra places (N)**, distance (owner 2026-12-14 UAT: no separate line of its own). The admin fee calculation shows the same lines.
- **Order details** of a Hatly request from a place show the **Delivery Address** card only — no From/To route and no pick-up / drop-off point lines (owner 2026-12-14 UAT). A request from a store with no menu and Wasaly keep their route.
- **The extra-places charge goes to the driver** (like the extra-store charge); the Hatly multiplier premium stays Hatly revenue.

### PD-062 — Approving a transfer the customer did not confirm (owner 2026-12-25; `iteration/2026-12-25-confirm-unclaimed-transfer`)

- Operations (permission *Verify manual payments*) may approve a bank / wallet transfer as **paid** even when the customer never tapped "I sent the transfer" (payment still `PENDING`), once the money is seen in Hatly's wallet. Amends PD-006 (`MANUAL_TRANSFER`): the claim is no longer required before approval.
- Same approval with the same effects as after a claim: the order is released to the store, preparation timing starts then, pending refund entitlements convert as before (PD-004). Not for a delivered or failed order, and only when its amount is known; one decision only (a second approval is refused). A "send the rest" transfer (part already received, F-06) is approved the same way, for the missing part. **Owner 2026-12-26: money that arrives after the order was cancelled** (e.g. it expired before the customer confirmed) may be approved too: the order stays cancelled, the store is not told, and the approval records the refund owed back in Refund Requests (PD-004 / PD-016 E). Such cancelled orders stay in the list for 7 days, marked "Order cancelled".
- The Manual Transfer screen lists these under **"Customer has not confirmed the transfer yet"** (newest first, open orders only) with **"Money received — approve"** and the usual confirmation dialog. A transfer the customer did not confirm cannot be *rejected* (nothing was claimed); it simply expires as today.
- If the customer taps "I sent the transfer" afterwards, nothing changes.

### PD-061 — Owner decisions of 2026-12-24 (QA feedback): a shorter checkout and request journey; the Offers section tag (APPROVED for QA; `iteration/2026-12-24b-checkout-polish`)

- **Checkout, "How do you want it":** hidden when the cart's store does not offer pickup — there is nothing to choose. It stays when pickup is off only because the cart has several stores, so the customer learns why.
- **Checkout, delivery time:** no separate delivery box (the fee is already in the order cost). The expected time sits next to the **Order summary** title; with no estimate it says **"Time unknown"**. Amends PD-060's "fee total only" box.
- **Hatly Service and Wasaly:** no "Review your request" screen. The form's **Add to cart** adds the request and opens the cart, like a store item. The route is still shown at checkout before the customer confirms (PD-012 unchanged).
- **A store's Offers section:** the section (chip and tile) and **every item in it** carry the offer tag — in the store menu and on the item page, as on Home (amends PD-058). Prices are unchanged.
- **Explore → New on Hatly:** the store's name under each item, as on Home (PD-058).
- **Automatic messages admin:** the rating popup is listed first (the owner's priority order); "Pause all" is an On / Paused switch like each message's.

### PD-060 — Owner decisions of 2026-12-24: the Offers page redesign; one discount style; delivery fee total only (APPROVED for QA; `iteration/2026-12-24-automatic-messages`)
- **Offers page** (Profile → Offers, and Home's "See all" for Offers) follows the approved proposal, **without promotional banners** (owner): search, sector chips, the customer's vouchers and **Hatly's own deals** (free / cheaper delivery, order discounts — shown to everyone, the checkout still decides who gets them), **"Ending soon"** (offers ending within 48 h, with a countdown), then **offers grouped by store** (one cart is one store): logo, open / closed, rating, the store-wide deal ("10% off orders over 200 EGP") and its offer items. Closed stores go to the bottom. Sort: recommended (most offers), top rated, biggest discount, newest.
- **Every kind of offer appears:** item discounts and special prices, Buy X get Y, items of a store's Offers section (PD-058), store-wide minimum-order deals, Hatly deals and the customer's vouchers. One public request (`GET /home/offers-page`), cached like Home. App 1.28; older apps keep the old list.
- **One discount style in the cart and at checkout** (owner): the old price crossed out first, the new price in green — item prices, a store's total, the subtotal and the delivery fee (the checkout's delivery box was removed by PD-061). A price is crossed out only when the offer really lowers it.
- **Delivery fee: the total and its discount only** (owner): the customer no longer sees the base fee, extra stores / places, distance, the area-pricing line or the far-store note — at checkout and on the order details (the "show fee details" link is removed). *Amends* PD-009 (the checkout naming the area the fee comes from), PD-024 A (the far-store note at checkout) and PD-046 (the customer's fee details). Pricing itself is unchanged; Operations still see the full breakdown.

### PD-059 — Owner decisions of 2026-12-24: automatic customer messages (APPROVED for QA; `iteration/2026-12-24-automatic-messages`)
- **Messages, most important first:** (1) **rating** — not a push: an in-app popup the next time the app opens, at least 30 min after delivery, once per order, for the latest delivered unrated order of the last 3 days; (2) **cart reminder 1** — cart untouched 30 min; (3) **voucher ending** — an unused voucher ends within 1 day; (4) **cart reminder 2** — cart untouched 3 h (up to 24 h); (5) **new offer at a favourite store** (an offer open to everyone started within 1 day); (6) **never ordered** — signed up 1 day ago (within 30 days), no order; (7) **we miss you** — no order for 14 days, once per quiet spell.
- **Limits:** a **daily limit for promotional messages** (0–10; default 1, set to **10** for the end-of-year offers season by the owner on 2026-12-24 — admin broadcasts count towards it, and since 2026-12-25 the same number (at least 1) is also the per-customer daily cap for broadcasts, which was a fixed 1 before; promotional = new offer, never ordered, we miss you, and admin broadcasts). **Cart reminders and "voucher ending" never count** toward it. A cart reminder never goes out on a day the customer got a promotional message, and the other way round. Each customer gets each message once per subject (cart change, voucher, offer, order).
- **Quiet hours** (Cairo) are editable, default **01:00–10:00** (orders run until 1 am); messages due then wait, and a cart reminder too late by then is dropped. Admin broadcasts keep their own quiet hours (env `BROADCAST_QUIET_HOURS`, 22:00–08:00) for now.
- **Each message** goes to the app's message list (its button opens the cart, vouchers, the store, Home or Offers) and as a push in the customer's language, with an optional **picture** (Android now; iPhone needs a Notification Service Extension and an extra signing profile from the iOS provider — not built yet).
- **Admin — Messages & campaigns → Automatic messages:** a switch per message (**all start OFF**), timing, English / Arabic title and text (`{store}` puts the store name), picture (JPEG, PNG or WebP up to 5 MB, always stored as a JPEG so every phone shows it — owner 2026-12-24), link, a test send to a customer phone, and 30-day results (sent, opened, ordered within 24 h); at the top the daily limit, quiet hours and **Pause all** (an *All messages* On / Paused switch since PD-061). Permissions: view with marketing access; change with *Manage broadcasts*.
- **Customer control:** Settings → **"Offers & reminders"** switch (app 1.28): off stops every automatic message and broadcast pushes (broadcasts still land in the message list). Order updates always arrive. Android 1.28 also has two notification types, "Order updates" and "Offers & reminders", that the customer can mute separately in Android settings.
- Migration `1700015000000-AutomaticMessages` (new tables `auto_message_rules`, `auto_message_settings`, `auto_message_sends`; `users.marketing_push_opt_out`; two indexes). Customer app 1.28.0+75.

### PD-058 — Owner decisions of 2026-12-24: Offers sections, Recommended stores, Home rows from every store (APPROVED for QA; `iteration/2026-12-24-home-offers-recommended`)
- **Offers section (instead of building bundles as offers).** A store category can be marked **"Offers section"** (Stores → branch → New / Edit category). The admin builds bundles there as normal items with one price (e.g. "½ chicken + 2 kofta + salad, rice and tahini — 150 EGP"). Its items are **offers by placement only**: the section is shown **first in the store's menu**, and its items appear on the **Offers page** (Home → Offers "See all", Profile → Offers), the **Home Offers row** and **Explore**, with an "Offer" badge. They sell at **the price set on each item** — no discount is applied, nothing is shared with the store, no offer counters or limits. Real offers (PD-056 etc.) are unchanged; "decision C" still means no **discount** on items sold by weight — a weight item may sit in an Offers section (placement only, its normal price per kg). The Offers section is always first in the menu, before the admin's category order. Offers-section items also feed the Home promo banners like other offers.
- **Recommended stores.** Stores → **"Recommended on Home"**: the admin chooses stores and their order (↑ ↓, Remove). They appear in their **own "Recommended stores" row** on Home, below "Featured stores". **Featured stores keep the rating rule** (best-rated stores of the first three sectors). Only active stores can be added; one branch per store (the first in the arranged store order) in the customer's zone; up to 20 (the list holds at most 20).
- **Home rows from every store.** Offers, Most ordered and New used to come from only the six Featured stores, so most stores (e.g. Yaseen cleaning supplies) never appeared and the rows hardly changed. They now draw from **every store the customer can open** (their zone): **Most ordered** = items in the most orders **placed in the last 30 days and delivered** (a cancelled store part or an item taken off the order does not count), at most 3 per store in the row, 10 in all; **New** = items added in the last 30 days, newest first, at most 3 per store, 10 in all; **Offers** = every store's offers and Offers-section items, taken in turn from each store (Home row 12 cards; "See all" lists them all). Only approved, available items.
- **New on Hatly** (Explore) lists the newest stores of every sector, not only the first sectors.
- **Store name** under each item in the Home rows and their "See all" lists.
- **App:** customer app **1.27.0+74** shows the Recommended row, the store names, the Offers-section items and asks the server for the full "See all" lists. Older apps already get the wider Most ordered / New / Offers rows (with real discounts only); they show no Recommended row and no store names.

### PD-057 — Owner decision of 2026-12-23: a message's link is chosen from lists, not pasted (APPROVED for QA; `iteration/2026-12-23-broadcast-link-picker`)
- In **Messages → New broadcast / Edit draft**, the "Opens" box is replaced by **"When tapped, the message opens"**: Nothing, Home, **a store** (store — branch), **a category in a store**, **an item**, **a sector**, **all offers**, **Hatly** (buy from a place), **Wasaly** (deliver to a place), **my vouchers**, **my addresses**. Stores, categories and items are picked from lists with a search box (English or Arabic). Under it the panel says in words what the message will open; the broadcast page shows the same words instead of the code.
- New links: `category/<branch>/<category>` (the store opens on that category), `offers`, `hatly`, `wasaly` (opens on "Deliver to a place"), `addresses`. Existing links keep working.
- **Customer app 1.26.0+73** opens the new links. Older apps open a store, an item, a sector, Home and My vouchers; for the new kinds they show the message without a button.
- The picker's lists need only the marketing permissions and return names and ids only.
- Found while doing this: the Stores page's "Copy app link" copied the company id, not the branch id, so a store link copied there opened "not found". The owner asked to **remove the "Copy app link" buttons from the menus once the picker is accepted on QA**.

### PD-056 — Owner decision of 2026-12-23: one flash sale, a different price for each product (APPROVED; `iteration/2026-12-23-multi-product-offers`)
- A **Flash sale** offer can cover **several products**, and each chosen product can have **its own price after discount** (EGP) **or its own % off** its normal price (1–99%). A product left on **"Offer price"** uses the offer's shared special price, as before.
- **Store offers → New offer:** *Targeting → Specific products* is now a tick list (one or more products, each with its normal price). In a flash sale, a **"Price for each product"** box lists every ticked product with *Offer price / Price after discount / % off* and shows the result (e.g. "−20%" or "= 12.75"). The **Edit** window has the same box. The offer list shows each product's price.
- The shared **offer price** is needed only for products without their own price; when every chosen product has its own price (and no category is chosen), it can be left empty.
- Rules (checked by the server): a product's own price must be **below its normal price**; a product has a price **or** a %, not both; only products in the offer can have one. Taking a product out of the offer drops its own price. Clone copies the prices.
- **% off** is worked out from the product's price at the time of the order: `round(price × (100 − %) / 100)`, in piastres — so if the store changes the price, the sale price follows. It applies to the product's own price only; paid options stay full price (as with the shared price) — confirmed by the owner 2026-12-23. The customer sees and pays that price; the order keeps the sale price each item got.
- Own prices are only for flash sales; sending them with another kind of offer is refused.
- Everything else is unchanged: who pays the discount (PD-027), limits, dates, and the rule that a product cannot be in a flash sale and another kind of offer at the same time. Subtotal discounts and Buy X get Y are unchanged.
- Server-only for customers: works for every app version; no app release. Migration `1700014800000-OfferProductPrices` (adds two empty columns; existing offers unchanged). The owner asked (2026-12-23) for this to reach Production on its own, without the order changes that are on QA: it is released from a branch made from the running Production release. **Rollback:** undoing the migration switches off every flash sale that uses own prices, deletes those with no shared price, and drops the own prices — re-enter them by hand.

### PD-055 — Owner decisions of 2026-12-23: Insights, journey events on Hatly's own server, crash reports (APPROVED; `iteration/2026-12-23-insights`, `iteration/2026-12-23-journey-events`)
- **Insights** is its own admin section, just before Reports (`/analytics`; VIEW_REPORTS; money only with VIEW_FINANCIALS). All dashboards of the analytics plan: ordering funnel per service, weekly retention, orders vs drivers on shift by weekday × hour, neighborhoods, customer segments, abandoned carts, and (from customer app 1.25.0) the app journey and the screens where visits end.
- **Journey events stay on Hatly's own server** (not Firebase Analytics or PostHog). Only a fixed list of events with ids and whole numbers is stored, never typed text; kept 120 days; at most 100,000 stored per hour. Analytics only: no business rule reads them.
- **Firebase Crashlytics** in the customer (1.25.0+71) and driver (1.9.0+43) apps: free; no user id; phone numbers and e-mails blanked from error text. The privacy page and the Play Data safety worksheet list both.
- **Screen recordings / tap heatmaps (Microsoft Clarity): later**, only if the journey shows a screen where many customers leave and the reason is unclear.

### PD-054 — Owner decision of 2026-12-22: vouchers no longer need a verified phone; one per phone stays (APPROVED; `iteration/2026-12-22-vouchers-no-verification`)
- **Retired for vouchers:** a voucher (discount or Hatly credit, welcome and every-customer vouchers included) pays without a verified phone (SMS code, Operations call or a delivered order). Reason (owner): it blocked real customers and adds little protection; delivery-fee vouchers can only be turned into value by placing and paying for real orders. To revisit when a voucher pays for the order's items.
- **Kept:** one voucher per customer and **per phone** (device id), the pool, budget, expiry and per-order maximum.
- New-account promo **codes and deals** (not vouchers) still need a verified customer, as before. Welcome vouchers are still *given* on verification (that is their trigger).
- **iPhone:** the app had no phone id on iPhone, so iPhone customers could never be given device-checked vouchers (every-customer, welcome). Customer app **1.24.1+70** keeps a random id in the iPhone's Keychain (this device only: survives reinstalling, not copied by backups), sent like Android's. Until iPhones have that build, iPhone customers are not given those vouchers.
- **Follow-up (owner, same day):** a phone the app cannot identify (iPhones before 1.24.1, older Android apps) no longer holds a customer back: every-customer and welcome vouchers are given and pay with **one per account**; one per phone still applies wherever the phone is known. Every-customer vouchers are given at once to every active customer (not only known phones).
- Supersedes for vouchers: PD-052 "using it needs a verified phone" and the verification part of PD-022 / PD-024 for vouchers.

### PD-053 — Owner decision of 2026-12-22: a voucher announces itself to the customers who get it (APPROVED; `iteration/2026-12-22-voucher-announcements`)
- Every voucher has an **Announce to customers** tick box (ticked by default when *every customer* or *welcome on verification* is chosen on a new voucher).
- Ticked: each customer it is for gets, **once**, a message from Hatly with the voucher details, opened **by itself as a popup** on Home with a **My vouchers** button (it stays in the bell list), and a **push notification**.
  - **Only customers who get the voucher are told** (owner 2026-12-22, over telling every customer); customers who get none are not told.
  - **Every-customer vouchers are given at once** (owner 2026-12-22, amends PD-052 "lands in My vouchers the next time they open the app"): when the voucher goes live, the server gives one to every active customer whose phone is already known (the app has sent it), one per phone, while the pool lasts, expiry counted from that moment; they are told by push at once (outside the quiet hours) and see the popup when they next open the app. Customers whose phone is not known yet (older app versions) still get it, and the announcement, on opening the app.
  - Any other voucher (welcome vouchers included): each customer holding an unused, valid one.
- The text (title and message, Arabic and English) is written from the voucher details (amount, what it pays, max per order, stores, expiry); Operations can change it before saving.
- Pushes are held between 22:00 and 08:00 Cairo (the broadcast quiet hours); the popup shows at any hour. A message already opened in the app, or a voucher paused or ended meanwhile, gets no push. An announcement not opened yet stops popping up (it stays in the bell list, no push) once the voucher is paused or ended, or the customer no longer holds an unused one. The announcement does **not** count toward the daily broadcast limit.
- No change to who gets a voucher, its value, pool or verification. Old app versions get the push and the message in the bell list (no My vouchers button); the automatic popup and the button come with customer app 1.24.0+69. Migration `1700014500000-VoucherAnnouncements` (additive).

### PD-052 — Owner decisions of 2026-12-21: a credit voucher for every customer, delivery fee only; one delivered order verifies a customer (APPROVED; `iteration/2026-12-21-all-customer-credit`)
Owner: "a vouchers of 100 EGP for all the current and new users that goes to them in the vouchers screen … used as discounts on the delivery fees only for the registered stores with expiry by the end of day of 27, with max of discounts of 20 EGP per order … keep the rule of one account per phone … anyone who has one successful order is verified account … create that rule in the admin panel and run it automatically".

- **Hatly credit can pay the delivery fee only** (amends PD-024 B): a credit voucher has "The credit pays: the order total | the delivery fee only". Delivery-fee credit pays only what is left of the delivery fee after any delivery deal, at most "Max credit per order", until the credit runs out or expires. All other credit rules stay (store orders only, not Hatly / Wasaly or pickup, verified phone, stores / sectors / zones, budget, cancel gives it back).
- **A voucher for every customer, current and new** (amends PD-022 C, whose automatic channel was new sign-ups only): "How customers get them" → "Automatically: every customer, current and new". It appears in My vouchers by itself the next time the customer opens the app (sign-in, My vouchers, deals, checkout), while the pool lasts — the pool size is the most customers who get it. One per customer and **one per phone**: the app must have told us the phone (every current app does), and another account already holding it on the same phone does not get it (unless Operations allowed the phone). Expiry: the valid days from when it is given, never past the deal's end; empty = until the deal ends. **Using** it needs a verified phone. It does not show the "welcome" card (that stays for new-customer deals).
- **One delivered order verifies a customer** (amends PD-020): Settings → Customers → "One delivered order verifies the customer" (unset = on). When an order is delivered (or collected), its customer counts as verified for deals and vouchers, marked "from order history"; they leave the Verify sign-ups list. Customers who already had one were marked when this was released. Off: only an SMS code or our team verifies; marks made stay. A new customer still needs an SMS code, our team (call / in person) or a first delivered order before new-account deals and credit pay.
- The customer app shows the voucher's name, credit left and expiry: the name should say what it is (e.g. "100 EGP delivery credit — up to 20 EGP per order"). Server and admin only; no app release.

- **Follow-up 2026-12-22:** the rule now also covers successful orders from before it was released (migration `1700014600000-VerifyCustomersWithPastOrders`, once). Before this, 375 of the 416 holders of the live every-customer voucher could not use it because their only successful orders were older.

### PD-051 — Owner decision of 2026-12-17: Operations correct an order's delivery address before pickup (APPROVED; `iteration/2026-12-17-address-correction`)
Answers PD-050 open item (1) and amends PD-003 (the frozen delivery fee may be recalculated only through this correction). Owner answers: "Yes, but only on privilege"; the new fee: "System recalculates"; deals: "recalculated again including the deal eligibility"; the customer: "the same setting of the pricing … (same switch On/Off)" (PD-037); which orders: "Any order before pickup".

- **Who:** staff holding the new permission **Correct order address** (`CORRECT_ORDER_ADDRESS`; in no template, granted per person; super admin has it). Everyone with *View orders* sees the corrections.
- **Which orders:** customer delivery orders (stores, Hatly and Wasaly requests), any payment method, while nothing has been picked up (Pending, Confirmed, Preparing, Ready, Assigned — and no store part or "From" place picked up). Not pickup orders, External / Direct orders (edited on their own page), or orders already on the way.
- **On the order page:** "Correct address" → choose the new neighborhood / village (the customer app's list), optionally the address text, "the map pin is right — keep it" (only when there is a pin; otherwise the pin is removed and the neighborhood centre is used), and a reason (required). **Preview** shows old → new neighborhood, delivery fee, delivery deal, total, money given back or extra cash, and what the customer will be asked; nothing is saved until **Correct address**.
- **Fee:** recalculated exactly as at checkout for the new address (zone fee, distance fee from the hub, PD-046 extra stops kept; for Hatly / Wasaly the route end at the customer moves). Store and item offers are not touched.
- **Deal:** the order's delivery-fee deal is decided again for the new neighborhood (zone scope included), judged for the phone the order was placed from, combined with the order's kept items deals as checkout would, and on the first place only (PD-046 extra places stay on top). A used voucher is kept only if it still applies, otherwise it is given back to the customer.
- **Customer:** only when what they pay changed and the total is known. **A higher total** follows the rule the order was placed under (PD-037; an order that never needed a price answer follows the switch as it is now): ON → they must accept the new total in the app (same card and time limit; declining or not answering cancels the **whole** order); OFF → they are told. **A lower total is only told** (nothing to accept, so no order is cancelled for not answering). A notification says the address was corrected. While the customer is still answering a custom price (PD-041) the correction waits for their answer.
- **Money:** a lower total is given back the existing ways (wallet / Hatly credit; a transfer is recorded as owed back, PD-004); a higher total on a cash order is added to what the driver collects. **A higher total on an order paid in full in advance (wallet, transfer or online) is refused** — Operations call the customer and cancel or keep the address. (Collecting the difference in cash is an open owner choice.)
- **Safety:** saving is refused if the fee or total changed since the preview; a correction that changes nothing is refused.
- **Record:** every correction is kept (who, when, why, old / new address, fee, deal, total, customer step, refund) and listed on the order page. The PD-050 address flags stay as they were, with the strong flag cleared.
- **Not in this version:** the customer's saved address book is not changed; the driver gets no separate alert (the order page / app shows the new address); the customer app card uses the existing price wording. Server and admin only: every app version, no app release.

### PD-050 — Owner decision of 2026-12-16: orders whose address may not match the priced neighborhood are flagged for Operations (APPROVED; `iteration/2026-12-16-address-guard`)

Why: order HT-100217 typed a Kafr Ayoub (village) address but chose a city neighborhood (المحطة) from the list, and its map pin sat on the town centre and was never checked. It was priced as a city order. The customer's app was older than the PD-035 address check (build 59), so no warning could have been shown.

- **Every new order keeps which customer app placed it** (`customer-android/68`, `customer-ios/68`; "older than build 52" when the app does not say). Not shown as its own line on the order page (owner 2026-12-16: the page is busy); it appears only inside the address note when the app is too old.
- **Old Android app audience** (owner 2026-12-16): each phone's push registration (every app start while signed in) keeps the app build it reports. Marketing → Audiences has the rule "Android app older than build N": Android customers with no Android phone on build N or newer. Apps too old to report a build (before 52) count as old, and so do phones not opened since the change, so wait a few days after it reaches Production before sending. The broadcast itself is created and sent by Marketing as usual; it reaches all of the customer's phones.
- **Address flags are worked out when the order is placed** and frozen on it (older orders have none):
  - **The typed address names another Hatly place** of a different kind — a village on a town address, a town neighborhood on a village address, or another village (parts of the same village do not count; two town neighborhoods are not compared, because street names repeat across the town). *Strong.*
  - **The map pin is clearly nearer another neighborhood** (the PD-035 distances), even when the customer chose "keep". *Strong.*
  - **The pin was never checked** (a hand-typed address saved by an app older than the check): the fee came from the neighborhood centre. *Note.*
  - **Old app**: placed from an app older than build 59, or one that does not say its build. *Note.*
- **Operations see it:** a strong flag shows a red "Check the address before this order goes out" card on the order page (which place the address names, its area fee, how far the pin is) and a red "Check the address" badge on the Operations board until a driver has it. Notes show as an amber card.
- **A flag only:** the order is placed, priced and dispatched exactly as before; nothing is refused or re-priced. Operations call the customer, then go ahead or cancel. Server and admin only: every app version, no app release.
- **Open (owner to decide):** (1) ~~whether Operations may correct an order's neighborhood and fee~~ — decided in PD-051; (2) whether to stop customer apps older than build 59 from placing orders (Android build 64 is already the minimum for apps that say their build; apps up to build 51 do not say it and cannot be stopped by the minimum).

### PD-049 — Owner decision of 2026-12-15: open / close stores and the services from one popup (APPROVED; revised the same day after QA, `iteration/2026-12-15-pause-all-stores`)
- **Stores → Vendors** has an **"Open / close stores & services"** button. Its popup has on/off switches that save at once:
  - **Pause all stores** (global): closes every store for customers in one step, *without* changing any store's own open / closed switch (business setting `STORES_PAUSED`, unset = not paused). Turning it off brings every store back exactly as it was — a store that was closed on purpose stays closed. Asks to confirm; while on, the popup and the **Operations board** show a red "All stores are paused" banner. Closed stores stay visible, greyed out, and take no new orders (add to cart and placing an order are refused by the server); orders already placed carry on.
  - **Stores (N of M open)**: an expandable list of every active branch of every active store, with a search box and each store's own on/off switch (the same switch as on the store page). It can be changed during a pause; the change takes effect when the pause ends. Inactive stores are not listed.
  - **Hatly (Buy from a place)**, **Wasaly (Deliver to a place)** and **Store custom requests** (the Hatly bubble in stores) — the same switches as before, with the same effect.
- Revision note: the first version had one "All stores" switch that rewrote every store's own switch; it showed off with 10 of 11 stores open and lost which stores were closed on purpose, so it was replaced by the pause above before reaching Production.
- Those three service switches were **removed from Settings** (they live only in this popup now; the stored values are unchanged).
- Permissions: *Open or close branches* for the pause and the store switches; *Business settings* for the service switches.
- Server-only for customers: works for every app version; no app release needed.

### PD-048 — Owner decision of 2026-12-14 (UAT): Wasaly destination starts empty; the default point is not named (APPROVED; `iteration/2026-12-14b-hatly-places-fixes`)
- **Wasaly (وصّلي لمكان)** keeps both points (From / To) and its rules. Only the form changes: the **To** no longer starts on the default point — it shows a placeholder, **"Choose the destination location" / "اختر المكان اللي عاوز توصل ليه"**, and the request cannot continue until the customer chooses a place, a saved address or **"Use the default point"**.
- **From and To at the same place** (within 50 m) are stopped **on the request form**: the form says "The pickup and the destination are the same place. Choose a different place." and cannot continue — the customer no longer finds out at checkout (owner 2026-12-14). A To picked on the map is also checked against the delivery address. The server still refuses it (ROUTE_SAME_POINT) as before.
- A service's **default point is never shown by its configured name** in the customer app: the picker says just "Use the default point" / "استخدام النقطة الافتراضية", and a route end on the default reads "Default point" / "النقطة الافتراضية" (with the "Default" badge). Server, pricing and older apps unchanged.

### PD-047 — Owner decision of 2026-12-14: where an offer applies — chosen stores, and the Hatly / Wasaly services (APPROVED; `iteration/2026-12-14-hatly-simple-stops`)
- **Codes & deals and vouchers** say where they apply in two parts:
  - **Stores:** *All stores*, *Chosen sectors*, **Chosen stores** (pick one or more, with a search box) or **No stores (services only)**. *Amends* PD-022 A: a discount for chosen stores may again be made as a code, deal or voucher (Store offers stay as they are).
  - **Also applies to:** two tick-boxes, **Hatly service** (هاتلي من مكان, including a request from a store with no menu) and **Wasaly service** (وصّلي لمكان), each on its own, whatever the stores choice. At least one store choice or service is needed.
- **Existing offers keep today's behaviour:** an offer for all stores also covered Hatly and Wasaly requests (both boxes ticked); one for chosen sectors / stores did not (both unticked).
- Hatly and Wasaly requests have no item price at checkout, so on them only a **delivery-fee** discount takes effect (the form says so); a deal for the services only (no stores) must be a delivery-fee discount and cannot be Hatly credit.
- On the admin form the service boxes start ticked only with *All stores* (or *No stores*); choosing sectors or stores unticks them, so a deal never covers more than Operations chose.
- A store that pays a share of a deal (PD-027) must be inside the deal's chosen stores / sectors; a services-only deal has no store shares.
- Rollback note: undoing migration `1700014000000` returns every all-stores deal to covering Hatly / Wasaly and pauses services-only deals. Hatly credit vouchers are still not used on Hatly / Wasaly requests (PD-024, unchanged).
- Server-only change for customers: it reaches every app version at once. Migration `1700014000000-PromotionServiceScope` (additive; existing rows filled as above).
