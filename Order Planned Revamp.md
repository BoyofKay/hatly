# Order Planned Revamp

**Date:** 2026-12-23 • **Product:** Hatly • **Target:** QA Admin panel only  
**Baseline:** main `e908508e2815acc9e2bf81e20f7e0f9c66203b1f`  
**Status:** First QA implementation (PR #158) technically released but rejected by the owner. Corrective frontend iteration: actual workflow, information hierarchy, and action-oriented workspace; owner acceptance pending.

## 1. Purpose and non-negotiable principles

The Operations Workspace is a working console, not a reporting dashboard or a collection of links. Operators should instantly detect which orders need attention, understand why, reach the relevant information and act directly with minimal clicks. Delivery dispatch, approving manual transfers, price work, store fulfilment and exceptions are all parts of active order processing. Failed deliveries and refunds belong to Order Outcomes (post-order resolution), not a separate competing active-processing workflow.

This is an information architecture and operational usability change; do not change established business rules for Hatly, Wasaly, store-specific requests, catalog/weighted items, multi-store orders, pickup, pricing, payments, vouchers, dispatch, permissions, cancellation, refund or accounting. Follow current PRODUCT_DECISIONS.md (latest decisions supersede older ones). No mobile release, data reset, production rollout or financial configuration changes.

## 2. Target navigation

| Area | Purpose | Proposed route / existing source |
|---|---|---|
| Operations Workspace | Real-time active work, short paths to actions | /operations; reuse OperationsBoard |
| Order Outcomes | Completed, cancelled, failed deliveries and open/closed outcome work; refunds | New /order-outcomes; reuse failed-deliveries and refunds capabilities |
| All Orders | Searchable historical and active master register, full details | Consolidate existing /order-search and /order-management capabilities without losing filters, actions or direct/external orders |
| Payment Records | Financial transaction register, reference and audit | /payments; pending verification is worked from Workspace |

Keep global alerts accessible from all pages; acknowledge is not resolve. Home may reuse a compact Workspace preview or link to Workspace, not a competing independent source of truth. Preserve old URLs/deep links, including failed-delivery details, transfer, exceptions, stores-now, control-tower and order IDs; use redirects or contextual views only after parity is proven. Do not remove a usable route if the replacement lacks equivalent functionality.

## 3. Workspace — user experience

### 3.1 Processing stages and perspectives

The board is an actionable operational queue derived from existing authoritative states; not a newly persisted order lifecycle. Suggested queue chips (counts from matching records, not fabricated totals):
- New/intake and pricing: new orders, Hatly/Wasaly/custom requests awaiting quote or required customer/operations confirmation.
- Transfers to verify: payment evidence, amount, method, pending state; approve/reject using established transfer actions.
- Stores: waiting for acceptance, preparing, ready, overdue, partially rejected segments; show each relevant vendor segment independently and parent order context.
- Dispatch: eligible waiting orders, assignment/redispatch alerts, no eligible driver, timeouts, assigned driver and readiness.
- Delivery / collection: assigned, pickups, in transit, customer pickup and other active fulfilment stages; distinguish pickup from delivery.
- Exceptions: unavailable items, recorded customer decisions, address correction, blockers, required follow-up. An exception can coexist with another processing stage.

Default perspective **By order**; optional **By store**, **By driver**, **Dispatch** views focus on the same underlying records. Store view groups vendor segments and shows order references; driver view groups assigned orders/current load plus unassigned tasks; dispatch focuses on assignable and blocked items. All perspectives respect permissions and existing readiness rules. Show count, severity, age, last update; search order reference, customer (where entitled), vendor, driver, zone/neighbourhood; filter by order/service type, stage, priority and payment state as supported. Keep active and outcome-only work distinct. A partially cancelled but otherwise active order stays in active processing while any independent refund obligation is visible in Outcomes.

### 3.2 Actionable cards/rows

At a glance show order ref, elapsed time, type (catalog/Hatly/Wasaly/external/direct, pickup/delivery), customer/contact only where authorized, store(s), segments and statuses, payment amount/status (distinguish unpaid/awaiting proof/verified/COD), dispatch status/driver and location context, exception reasons, and the next permitted action. Use compact severity indicators and readable status words; distinguish an actual fault from a normal waiting period. Do not present mocked data as operational facts. Do not hide secondary simultaneous blockers behind a single primary reason; if backend currently returns a primary reason only, extend read model safely or show other actual indicators from authoritative response.

Provide direct quick actions in context: accept/decline or price an eligible request; view/approve/reject a manual transfer (with proof and reason); accept/reject a store segment on behalf where permitted, mark preparing/ready; dispatch/assign/reassign or inspect dispatch alerts via existing DriverPicker/DispatchAction; handle unavailable-item/customer decision exceptions; inspect delivery/collection and only execute existing eligible operations; open order drawer, contact customer/store/driver using supported links, record notes. Never add a new transition solely because a visual button is convenient. If more data/confirmation is needed, open a small contextual dialog or relevant drawer tab instead of a navigation detour. Preserve reason fields, role authorization, customer choice, audit and concurrency/idempotency. Disabling an action must explain eligibility where feasible; failures show actual server message. Pending action locks and refresh on success; retain search/filter/scroll and avoid stale duplicates. Do not confuse opening a WhatsApp link with confirmation that customer was contacted.

### 3.3 Alerts

Use existing staff alerts/change feed: grouped by order, expose urgency, linked task and exact reason. Deep-link to the relevant Workspace perspective or specific record; share action components rather than duplicate business mutations. Keep acknowledgement, resolution and financial payout separate. Live/poll refresh keeps counts and cards current, including new orders, changed transfer states, driver assignments and exceptions.

## 4. Order Outcomes

Provide an outcomes screen with views/filters for delivered/collected, cancelled, failed deliveries, unresolved failed deliveries, refund obligations awaiting payout, proof/customer notification follow-up, and resolved/history. Completion should be easy to distinguish from open follow-up. Counts and filters are based on existing outcome/refund records; no duplicate refund generation. Keep both order outcome and financial resolution visibly separate. A terminal delivery status is not proof that money was returned.

Failed delivery: show order and driver/attempt/reason, snapshot financial data and current resolution, the actual available choices (existing refund customer vs resolve no refund) and established required reason/permissions. Do not create a new retry or generic edit-status path. Refunds: distinguish pending entitlement on unverified transfer, actual payable, wallet/credit handling under current decisions, recorded external refund, money actually sent, and proof/customer communication. Surface refund request and payout actions only when eligible, including confirm sent and proof workflow where implemented. Existing service computes amounts and prevents double refunds; never calculate new financial amounts on the client. Preserve per-segment distinctions, partial cancellation and prior payments/refunds; use current backend as authority. No synthetic 'closed' state fabricated from unrelated status fields.

## 5. All Orders and contextual detail

Master order register includes active + terminal; retain existing search, pagination, status/type/store/driver/customer/date/payment filters where supported, external/direct-order creation/filtering, order IDs/links, permissions and export capabilities. It is the audit/search view rather than a second live board. Preserve existing order management actions, not duplicate them.

One shared OrderDetailView for drawer and full page. Prioritize a compact order header (reference, type, status, elapsed/creation, total and one contextual primary action). Organize existing information into Overview, Items & Stores, Delivery/Collection, Payments & Refunds, Issues, Notes, Activity. A tab opens directly from a queue/alert when applicable. Retain all existing data and functions: segment breakdown, pricing/discounts, payment evidence, driver, addresses, exceptions, audit actor and timestamp, notes, refunds, attempts and order timeline. No duplicate rendering or action implementation between drawer and full page. Preserve PII masking, existing access controls and Arabic/English language parity.

## 6. Technical implementation

- Start one iteration branch from current main. Inspect actual routes/layout, permission checks and all active flows; verify baseline has not changed since this plan.
- Reuse `apps/dashboard/components/operations/OperationsBoard.tsx`, `DispatchAction.tsx`, `DriverPicker.tsx`, `SegmentOperations.tsx`, `RejectTransferDialog.tsx`, `RefundRequests.tsx`, `RefundsToSend.tsx`, `OrderRefundsAndAttempts.tsx`, existing admin pages for manual transfer, exceptions, stores-now, control-tower, failed-deliveries, refunds, payment records and search/management, and shared order detail. Use current API clients under `apps/dashboard/lib/api/`, existing operations messages and translation conventions.
- Audit OperationsBoardService and related read DTOs. Existing prioritized reason may obscure concurrently actionable tasks. Derive multiple tasks/reasons from actual statuses and active records, not a duplicate state machine. Preserve compatible responses and avoid adding per-row API calls. For bounded queues/pagination show scope and avoid misleading counts; retain performance limits, filters and change-feed refresh.
- Extract shared queue/action components as needed, with a single mutation path, same server-side permission guards, validation, state machine and audit. Avoid backend write/migration unless truly needed; if a read-only change suffices, choose it. Never relax existing cancellation, dispatch, price acceptance, payment or refund rules. If necessary additive read-model changes must have regression tests.
- English LTR and Arabic RTL; compact desktop, responsive tablet/mobile, consistent existing Hatly design tokens. Accessible keyboard/focus, tooltips with actionable text, clear empty/error/loading states, no fake controls. Do not introduce unrelated admin navigation changes.
- Preserve all legacy deep links and permission-gated routes; remove duplicates from primary nav only once replacement provides parity. Validate route and direct access for authorized and unauthorized users. No hidden bypass via UI.
- Maintain server-driven monetary values in integer minor units, no client-side recalculation. No real transfers, refund payouts, test orders using production customer data, or external messages during QA verification.

## 7. Acceptance and regression checklist

| ID | Verification |
|---|---|
| W1 | Open Workspace: find active order, reason, age, payment, store and driver status without opening full detail. Active rows only; outcome-only work excluded. |
| W2 | Price/request confirmation, including Hatly/Wasaly and vendor-specific custom requests, reuses existing path. |
| W3 | Verify or reject an eligible manual transfer from Workspace; proof/amount/reason and permission preserved; row/count updates. |
| W4 | Act on eligible store segment in multi-store order; other segment remains unaffected; early pickup/dispatch rules preserved. |
| W5 | Dispatch/assign/reassign eligible order, including alert/no driver; readiness/capacity/override rules preserved; no action on pickup-only/terminal records if not eligible. |
| W6 | Handle simultaneous exception and dispatch/payment/store task; both visible; documented customer consent and existing rules preserved. |
| W7 | Order/store/driver/dispatch perspectives refer to same order/segments; search/filter retained after error and success. |
| W8 | Global alert opens correct context; acknowledgement differs from resolution; live refresh updates actual state. |
| O1 | Delivered, collected, cancelled, failed orders and independent refund tasks are easy to find; active partial-cancel orders remain active. |
| O2 | Resolve failed delivery using existing choices, record reason, and maintain clear payout lifecycle. |
| O3 | Refund entitlement, recorded obligation, wallet/credit (where applicable), payout sent and communication evidence are distinct; repeated/concurrent action cannot double-refund; no invented amount. |
| A1 | All Orders includes active and historical, direct/external, existing details/filters/actions and pagination. |
| A2 | Payment Records remain available; Workspace and Outcomes link to correct record; no duplicate approvals. |
| D1 | Drawer and full page show same facts/actions; tab deep link; all legacy URLs remain functional. |
| S1 | Permissions and PII masking; unauthorized API writes rejected; no new privilege. |
| S2 | English and Arabic RTL, viewport sizes, accessibility and loading/error/empty states. |
| R1 | Existing order, transfer, cancellation, pricing, exception, dispatch, refunds, wallet, voucher, segmentation and order detail tests pass (no weakening). |
| R2 | Typecheck, unit/build tests and relevant E2E tests; CI affected jobs successful. |
| R3 | QA release matches pinned merged source; health/admin checks; existing QA data retained; no Production or mobile builds. |

## 8. Single iteration and release protocol

1. Commit this specification first. Review latest source and release state; reconcile conflicts rather than overwrite other work. One implementation iteration / PR from latest main.
2. Implement complete scope and tests, including bilingual behavior and route parity. Record what passed, what failed and what is intentionally out of scope. Do not treat a partial UI or navigation-only change as a completed revamp.
3. Integrate once following AGENTS.md: CI checks for affected code; merge approved checks. Pin exact merged SHA. Do not deploy if tests fail.
4. QA only: use existing Production ops workflow with `ACTION=qa-update` (keeps QA's own data; do NOT use `qa-refresh` or `deploy`). Use the established `ops-request` branch procedure and required environment approval. Verify request commit contains exact candidate source. Verify QA API/admin health, release ID, route smoke tests; retain logs. Existing workflow name is shared infrastructure, not authorization to deploy Production. No customer/driver build required for admin-only compatible changes.
5. Owner UAT: use the checklist; record results and remaining gaps. No Production release/tag approval or production data mutation. Record SHA, PR, test evidence, QA run/release, rollback reference and UAT status in the master project handoff per project convention.

## 9. Implementation / Claude handoff record

- Specification baseline: `e908508e2815acc9e2bf81e20f7e0f9c66203b1f`.
- Iteration branch: `iteration/2026-12-23-order-revamp`.
- Implementation candidate: active Workspace queue filters (including independent pricing, transfer, store, dispatch, and exception facts), driver perspective, shared direct transfer/exception dialogs, shared order-detail tabs and drawer, grouped Workspace/Outcomes/All Orders/Payment Records navigation, terminal outcome history, separate failed-delivery and refund-request/record views. Existing legacy routes retained. Backend changes are read-only; no migration or financial/transition changes.
- Implementation choices: keep the existing store and Control Tower views as Workspace subpages rather than rewrite them; keep All Orders' existing advanced filters/actions; Overview retains the complete detail for compatibility, other tabs focus the same shared data and actions. Customer contact/PII remains in the authorized existing detail/transfer/exception views, not a new broad board data field. Use existing transfer verification evidence/context only (no new bank-proof storage). The board's bounded counts represent visible active records; outcome counts are open work records, not distinct orders.
- Local verification: dashboard and backend typecheck PASS; dashboard unit 108/108 PASS; backend unit 2743/2743 PASS. Existing dashboard build passed during development; final build/checks recorded with candidate. Added focused queue unit and real-HTTP E2E regression; updated navigation tests to reflect the revised IA. Full isolated DB/Playwright E2E execution and owner visual/RTL workflow UAT still required; this environment has no local PostgreSQL/Redis test services. No production release or changed live data.
- PR / checks: pending.
- QA workflow / release: pending.
- Owner UAT: pending.
- Production: not authorized.

**Instruction for the next coding agent:** read this file, AGENTS.md, CLAUDE.md, current PRODUCT_DECISIONS and current handoff/runbooks, then inspect the actual branch and changed files. Use the checklist as the delivery contract; preserve business rules and QA data, and report evidence rather than assuming that proposed actions already exist. If another agent has begun work, inspect its commits and continue the same iteration instead of starting a competing implementation.


## 10. Corrective design contract — owner feedback 2026-12-23

The prior iteration was rejected because existing cards, audit events and details were merely redistributed into tabs. The following is mandatory, not optional polish:

- An actual order-workflow header, derived from the persisted order, payment, price, store-part, assignment, delivery and outcome facts. Pricing/store work and dispatch can be concurrent; apply the real lifecycle rather than invent a common sequential state. A failed/cancelled order does not imply prior steps completed. Pickup never implies a driver.
- One working overview with the ordered items and customer requests, store states, **current corrected destination**, actual entered/custom prices (including zero), recorded line discounts and actual weighted quantities. Highlight missing/removed/cancelled items distinctly and indicate not charged; direct active exception handling from the same screen.
- An always reachable action/contact panel showing independently relevant next tasks, not a duplicate history feed. Use existing permission-checked transfer approval, item pricing, store/dispatch and exception components; the UI must not add mutations or alter eligibility.
- Total and amount due visible, **fees and discounts in a collapsed chevron disclosure**; per-route calculation also a disclosure. Use persisted gross, discount and actual/final values; presentation of the recorded item offer is not allocation of an order-level discount. Never guess customer payable amounts.
- Current business facts in working tabs; audit history, financial events, historical segment statuses, dispatch attempts and address-correction history only in Activity/audit. Notes are separate. No legacy "show everything" rule for Overview.
- Workspace: visible task queue with live counts, search, store progress, payment/delivery facts and next actions in distinct regions; work directly from each row. Do not hide simultaneous blockers or introduce a second order state machine.
- Acceptance: both desktop English and mobile Arabic RTL browser UI regression with synthetic fixtures, checking content placement, collapsed fees, independent lifecycle states, current corrected address, discounts, special/removed items and absence of audit events in Overview. Real-backend flow/UAT remains separate and required for owner acceptance. QA only, existing data preserved; no Production/mobile release.

Corrective source is developed in a single new iteration from latest main following AGENTS.md. First iteration remains rejected until owner visually accepts the corrected candidate.

## 11. Owner-approved UI consolidation and density — 2026-12-23

The owner accepted the corrected workflow direction in QA, then identified duplicative controls and excess white space. Preserve §10 detail workflow, prices, requests, corrections, fees, audit separation and all existing operational mutations; this iteration changes information architecture and presentation only.

- Workspace uses one counted queue rail. Remove the large duplicate workload cards and redundant Workspace subnavigation on the board itself. Keep dedicated stores, driver control tower, transfer verification and full exception case links together, with system alert and assignment-error facts inline. Active orders with issues and global exception case counts remain distinct.
- Desktop queue rail is compact; mobile uses a single selectable queue with counts plus specialized links. Preserve the existing order/driver perspective, search, direct-order creation, all row actions and bulk dispatch.
- Outcomes retains its subnav; remove duplicated action links on history. Replace large failed delivery, refund request and refund ledger metric cards with inline counts/amounts. Compact empty states and filter bars only on affected pages.
- All Orders: move every existing queue preset into Filters, retain URL deep links, raw status, search, export and all existing filters. Show active preset even when the filter panel closes. Do not repeat live attention strips.
- Home renders the analytics overview only; authorized operations users enter the shared Workspace after sign-in, Home remains directly reachable. Preserve non-order catalog/store pending approvals in a small strip. Keep non-operations role landing rules and permission checks.
- Consolidate device setup into the compact global alarm area (direct enable, setup/test, Later); keep the first urgent alert's immediate actions, expandable additional alerts and all alarm/acknowledgment semantics. Orders navigation wraps without horizontal scrollbar; More retains existing items. No other application changes.
- QA gate: unchanged original order-detail regression, compact Workspace, outcomes, all register filters, Home routing, mobile RTL, alarm expansion in real Chromium with fictional API fixtures; no live QA writes. Owner's authenticated UAT remains mandatory. QA-only `qa-update` retains QA data. No Production or mobile.

## 12. Dedicated operational views — owner feedback, 2026-12-23

Owner accepted §11's clean Workspace but the four dedicated destinations still used their old, oversized control dashboards. Apply the same compact treatment across the complete Operations Workspace.

- Stores now: one compact count strip for overdue acceptance, awaiting acceptance and late preparation; one filter/search toolbar; actual per-store and per-order facts, contacts and on-behalf actions stay visible.
- Driver control tower: one compact set of attention counts/links plus fleet and automatic-dispatch state. Remove the duplicate desktop KPI cards; keep released-manual-assignment guidance and assignment errors visible. Expand secondary operational details/status breakdown and saved-view/export tools on demand. Preserve live deliveries, dispatch alerts, filters, assignments/reassignments, bulk actions, and keyboard shortcuts. Refund follow-up links to Order Outcomes.
- Transfer verification: compact review count/search; put order/customer, payment method, expected remaining amount, received amount, destination and approve/reject controls together. Preserve money-received confirmation and all existing approval/rejection rules. Embedded per-order review stays usable.
- Exception cases: counts inside status controls instead of duplicate cards; open cases, unassigned and oldest open as small inline facts; keep filters, next steps, customer-decision rules and case actions.
- Orders top-level navigation shows every permitted destination directly: Workspace, Outcomes, All Orders, Payment Records, Alerts, Notifications, Notification setup. Retain permission checks, wrap on narrow screens; do not change More in other sections. Specialized destinations retain one consistent Workspace sub-navigation. Suppress the redundant general operations banner on these four views, not the global urgent alarm or its direct actions.
- Acceptance: render every dedicated destination from Workspace with populated fictional fixtures, desktop and mobile Arabic RTL, then check direct tabs, compact density, no duplicate banner/KPI, visible actions, expandable details, and no page overflow. No API, lifecycle, financial, or permission changes. QA-only release; preserve existing QA data; no production/mobile deployment. Real authenticated owner UAT remains required.

## 13. Persistent Workspace navigation — owner approved 2026-12-23

- Keep the same vertical Work queues and Dedicated views rail on all five existing Workspace routes. The top-level Orders tabs remain visible; remove the duplicate Workspace secondary horizontal navigation only. Order Outcomes and other sections retain their own navigation.
- Use one shared permission-aware rail and one shared read-only board feed, retaining the existing live order counts, assignment errors, transfer/store counts, exception case facts and system alerts. Counts reflect the bounded board data, not a new business state. Highlight only the active work queue or dedicated view.
- Queue links select the same existing filters on /operations, using a validated queue query parameter so they can be reached directly, refreshed, and navigated with browser back/forward. Existing dedicated URLs, deep links, page-specific search/filters and authorized operations remain intact. Transfer-only users see only their permitted Workspace destination; do not fetch the order board or exception summary on their behalf.
- On desktop, the rail stays at the side; on mobile, one selectable menu switches between work queues and dedicated views. Keep Arabic RTL, active-state semantics and no page-level horizontal overflow. Control Tower chooses its table/card layout from the actual content pane width; exception tables use their existing card layout when narrow; transfer/store rows wrap without squeezing the operational facts.
- Acceptance: inspect all four dedicated views and board from the same rail, test count and selection persistence, direct queue and back navigation, permission-only transfer view, large and medium desktop, Arabic mobile, existing order detail and Outcomes regression. All mutations/backend rules/QA data unchanged; QA-only update, no production or mobile release.

### §13 QA release evidence — 2026-12-23

- PR #164 merged to main: `c467f7800dafe7fa331430a134cbd474d87db5e4`.
- Dashboard TypeScript check, 111/111 dashboard unit tests, dashboard production-mode build, and source diff whitespace check passed. PR CI run 51396853581 and rendered browser run 51396853467 succeeded (9/9; populated fictional order, all five Workspace views, Arabic mobile, medium desktop, transfer-only permissions, existing order detail and Outcomes checks). Visually inspected desktop and responsive browser screenshots. Main CI run 51397727435 succeeded.
- QA-only operation request `aaea76d7ef58880774d8ce091b5f0c5e40a6f416`, run 51397796008, succeeded. Release `20261223T174407Z-d8e01e2b7a6f`, previously `20261223T172319Z-5306469d93be`. QA readiness reports environment qa; dashboard 307 (authentication redirect); no migrations pending; QA data, uploads, queues and sign-ins kept. Production API 200 and admin 307; no production deployment or APK builds.
- Owner UAT remains pending on https://sales.hatly.dev/operations. Rendered tests used synthetic fixtures; no live customer/order mutation was performed. Review navigation and existing action entry points across the five Workspace pages in the authenticated QA panel.
