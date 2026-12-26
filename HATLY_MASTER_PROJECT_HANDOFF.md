# HATLY — MASTER PROJECT HANDOFF (project-wide; read this first, always)
Written 2026-11-01 for a permanent account switch on the same Mac. Companion for the in-flight task: `HATLY_ADMIN_VENDOR_HANDOFF.md` (same folder) — do not duplicate it; read it for the Admin/Vendor transformation state and its exact next steps. **No secret values are in this file; never add any.**

## 0. How to start (new account)
1. `cd /Users/abdullahrezk/Downloads/hatly-current-mac-handoff/hatly` (project root = monorepo; parent folder `hatly-current-mac-handoff/` also holds the original handoff material).
2. Read in order: this file → `HATLY_ADMIN_VENDOR_HANDOFF.md` → `docs/PRODUCT_DECISIONS.md` → `docs/launch/LAUNCH_PROGRESS.md` (newest sections §3ab, §3ac at the end of the "3x" run; §3aa vendor operations) → memory index `~/.claude/projects/-Users-abdullahrezk-Downloads-hatly-current-mac-handoff/memory/MEMORY.md` (≈25 project/feedback notes; copy or re-read them — they are the long-term decisions record).
3. Owner working style (from feedback memory): works autonomously, wants ONE consolidated final report, no repeated approvals for routine work, honest reporting of gaps, never weaken tests, never invent business/financial rules (isolate unresolved ones), Arabic-first RTL + English LTR, orange/white identity.

## 1. Repository & git
Root `/Users/abdullahrezk/Downloads/hatly-current-mac-handoff/hatly`; git toplevel is the same folder; branch `master`; HEAD `ebfab84 release: freeze Hatly live candidate` (parent `b8e2df9 snapshot`). **Working tree is very dirty (~808 entries) — all the 2026-10/11 work is uncommitted by owner rule.** Do NOT commit/push/reset/clean/stash without explicit owner authorisation. Backups of the tree: `~/Downloads/hatly-backups/` (worktree tarballs with sha256, bundles, `prod/` DB dumps, mode 600). Single repo, npm workspaces (`apps/backend`, `apps/dashboard`, `apps/customer-app`(Flutter), `apps/driver-app`(Flutter), `packages/`, `infra/`, `deploy/`, `scripts/`, `docs/`). `Archive.zip` at root is a legacy archive (excluded from release bundles).

## 2. Architecture (per app)
**Backend** `apps/backend` — NestJS + TypeORM + PostgreSQL 16 + Redis 7 (rate limiting, queues). Modules under `src/modules/`: auth, users, permissions, vendors, catalog/products, cart, orders (+checkout, segments, state machines, admin-orders, vendor orders), payments, wallet, loyalty, delivery (dispatch, drivers, earnings, control tower), settlement/finance (financial events ledger, vendor/driver settlement), admin-platform (executive, directory, reports, system), marketing, notifications (outbox + staff alerts + change feed), uploads/media, config (business config). Raw SQL via `DataSource.query`; 73 migrations (`src/database/migrations`, last `1700007200000-VendorOperationsFoundations`). API prefix `/api/v1`, response envelope `{data, meta}`. Money = integer minor units (piastres). Auth: JWT + single-use refresh with reuse detection; dashboard uses HttpOnly cookies + CSRF; admin MFA optional/required by policy.
**Dashboard** `apps/dashboard` — Next.js 15 (app router), Tailwind, SWR-based `useApi`, `useLang().t(en,ar)` pairs, shared kit `components/ui/index.tsx` (+`Drawer.tsx`, `charts.tsx`), shells `components/shell/{AdminShell,VendorShell}.tsx`, admin nav `components/shell/nav.ts` (7 groups). Route groups: `(admin)`, `(vendor)`, `(auth)`. Vendor and Admin share URL space (vendor `/orders`, admin `/order-management`) — never reuse a path across groups (a past bug: admin search returned `/orders/…` and bounced to login).
**Customer app** `apps/customer-app` — Flutter, riverpod, go_router, dio, ARB l10n (template `app_ar.arb`; run `flutter gen-l10n`), design tokens `lib/core/theme/{hatly_theme,hatly_palette,hatly_typography}.dart`, shared widgets `lib/shared_widgets/`. Features in `lib/features/*` (home, catalog, vendors, products, cart (+compatibility check), checkout, addresses (GPS + saved), orders, wallet, loyalty, favorites, search, notifications, profile, hatly_service, ratings). Package id `dev.hatly.customer` (code namespace `com.hatly.customer`).
**Driver app** `apps/driver-app` — Flutter, shell Orders/History/Earnings/Profile, bilingual via `context.t(en,ar)` (`lib/core/localization/bilingual.dart`), integer-only money (`lib/core/utils/money.dart`), polling + optional FCM, GPS timer only while online. Package `com.hatly.driver`. **No Accept/Reject anywhere** (assignment by Admin/system).

## 3. Environments, infra, releases
Production host `ubuntu@152.228.240.4` (ssh key already authorised on this Mac), dir `/opt/hatly-prod` (`RELEASE` file + `current` symlink → `releases/<id>`; images tagged per release; `incoming/`, `backups/`). Domains: `api.hatly.dev` (API), `admin.hatly.dev` (dashboard), Cloudflare edge + Caddy origin; sales/staging `api-sales.hatly.dev` (`/opt/hatly-staging`, older bundle only). Compose: `deploy/production/docker-compose.production.yml`; control script `deploy/production/prod.sh` (`build|env-check|plan|backup|migrate|apps|stop-apps|status|logs`; migrate needs `CONFIRM_MIGRATE=hatly_prod`). Env file lives on host only (`/opt/hatly-prod/.env.production`) — never read/print it.
**Release history (newest first):** `20261101T102911Z-6abe9a04c7d9` LIVE (73 migrations; driver-privacy fix: released drivers no longer see READY orders) · `20261101T084822Z-5fa93b99c384` (driver earnings/transactions API, idempotent driver status, cart compatibility check, CSV export, admin editors) · `20261101T050831Z-24badedcb209` (vendor operations, migration 73) · `20261031T214027Z-bcf556957636` · earlier `…97e64fe22247`, `…cff7808bf657`, `20261030T133417Z-d37d5469afb7`, `20261025T203941Z-86a4f42e14a8`. Previous release is always kept for rollback: `echo <old> > RELEASE && ln -sfn releases/<old> current && prod.sh apps` (schema 73 is backward compatible for the last three).
**Deploy procedure (used every time):** worktree tarball to `~/Downloads/hatly-backups` → `bash deploy/production/make-release-bundle.sh` (refuses secrets) → upload to host `incoming/` + sha256 verify → extract to `releases/<id>` → `prod.sh build`, `env-check` (PASS with exactly 4 known warnings: Redis not TLS, Maps `none`, no SMS provider, no FCM), `plan` → `prod.sh backup` + `restore-drill.sh` + copy dump off-host (`~/Downloads/hatly-backups/prod/`, mode 600, hash-compare) → (migrate only if plan shows pending, guarded) → switch RELEASE/current + `prod.sh apps` → verify (health, route-guard 401s, dashboard routes 200, DB counts identical, 0 ERROR logs). Runbooks: `docs/launch/RELEASE_*_RUNBOOK.md`, `OPERATIONS_BACKUP_RESTORE_ROLLBACK.md`, `deploy/staging/RUNBOOK.md`. Production DB facts: ~23 orders, 15 users, 0 tracked-stock products, 0 vendor-staff accounts (owner must sign in himself to check signed-in screens; the agent must never enter production credentials).
**Local dev:** Postgres :5432 (`hatly_dev`; disposable copy `hatly_pw` for browser tests), Redis :6379 (db 13 for tests), backend :3000, dashboard :3002 (`next start` of a production build). Helpers (may be gone, recreate from the descriptions): `/tmp/pwlogs/stack-up.sh` (copy hatly_dev→hatly_pw, migrate, start backend+dashboard; `NOBUILD=1`), `pw-all.sh`, `gates4.sh`, `routes.sh`, `live.sh`, `verify-db.sh`.

## 4. Tests & latest verified results
Commands: backend `cd apps/backend && npx tsc --noEmit -p tsconfig.json; npx jest` (unit) · `npx jest --config test/integration/jest-integration.json --runInBand` · `NODE_OPTIONS=--max-old-space-size=6144 npx jest --config test/jest-e2e.json --runInBand` (never pipe jest into `head`). Dashboard `cd apps/dashboard && npx tsc --noEmit; npm run test:unit; npx playwright test e2e/<file>.spec.ts` (needs the local stack; Control Tower specs need clean READY/ASSIGNED orders precondition — `e2e/README.md`; flush `redis-cli -n 13 FLUSHDB` between files to avoid 429). Flutter `flutter analyze; flutter test` in each app.
Last full green: backend unit 163/2,444 (flaky: `uploads/image-validation.spec.ts` 2 s wall clock under load), integration 27/314, e2e 81/1,127; Playwright 40 spec files green (1 pre-existing skip); dashboard unit 45; customer app 1,168; driver app 81. Dashboard changes after that (AdminOverview, shells, vendor overview, min-w-0 fix) are **not yet re-gated** (see Admin/Vendor handoff).

## 5. Mobile apps — builds and distribution
Versions: customer `1.0.0+6` (`dev.hatly.customer`), driver `1.0.0+3` (`com.hatly.driver`). Build via `scripts/launch/build-android-release.sh <customer|driver> --api-url https://api.hatly.dev/api/v1` (verifies signing, package, versionCode, prod host, no debug/cleartext); signing config in each `android/key.properties` pointing to a keystore OUTSIDE the repo — never print/copy it. Bump the number after `+` in `pubspec.yaml` for every new binary. Artifacts in `~/Downloads/`: `hatly-customer-1.0.0+6.aab/.apk` (customer AAB SHA-256 f8feab50…18bf5), `hatly-driver-1.0.0+3.apk` (SHA-256 4ec9c450…1855; **the Driver distribution file**), `hatly-driver-1.0.0+3.aab` (spare, never upload). `docs/launch/RELEASE_UPLOAD_LOG.tsv` records uploads (only customer vc1 logged; Play once rejected vc1 as used).
**Play constraints:** Customer goes ONLY to the EXISTING Closed Testing track (12 testers, 14-day continuous opt-in requirement for production access; owner says keep the track/testers untouched; no Production promotion unless eligibility confirmed + owner says so). No Play service-account key exists on this Mac (`~/.hatly/play-service-account.json` absent) → the owner uploads the AAB in Play Console; afterwards run `build-android-release.sh record-upload customer closed-testing`. Whether a new release resets the testing clock is unverified (Google docs describe continuous tester opt-in, not per-build). Driver = signed APK direct delivery to couriers, NO Play upload. Firebase `google-services.json` missing → push off. iOS: Apple enrolment pending (`docs/launch/APPLE_INDIVIDUAL_ENROLLMENT_CHECKLIST.md`); Play/store texts in `docs/launch/PLAY_*.md`, `docs/launch/store/`, `play-testing/`.

## 6. Product & business rules (authoritative: `docs/PRODUCT_DECISIONS.md`, memory notes)
Multi-vendor orders: one Order → many OrderVendorSegments; vendors act only on their own segments (never the parent order). Cart rules: single-vendor pickup, registered-vendor-only pickup, branch pickup flag, max 3 vendor groups, ad-hoc/catalog mix refused; multi-vendor flag enforced at checkout and in the cart compatibility check (`POST cart/items/check`). Fulfillment defaults to DELIVERY on every new cart. Weighted items: `requestedWeightGrams` 1..100000, line = round(unit×grams/1000); **actual weight must be recorded (driver/vendor, first wins) before PICKED_UP (C4)**. Totals = subtotal + delivery fee − discounts; wallet part + amount due = total; commission follows goods only (vendor commission recognised on delivery; driver commission per driver rate, fails closed if unset); driver settlement net = earnings − commission + reimbursements; vendor ledger = Hatly commission RECEIVABLE (no vendor net-payable invented); settlements WEEKLY/MONTHLY per vendor (default global). Dispatch: `AUTOMATIC_DISPATCH_ENABLED` on = auto eligible driver, off = manual assignment by authorised admin; accept-deadline sweeper releases unacted assignments; drivers have NO accept/reject. Cancellation, unavailable-item (PD-016), manual transfer, refunds-recorded≠sent, closures overlay (never rewrite manual open switch; checkout refuses active closure only), stock ledger trigger (migration 73), Hatly Service (PD-012 route defaults, pending price → ops confirm). Privacy: customer phone/address hidden from vendors; admin PII masked unless `VIEW_CUSTOMER_PII`; driver sees customer name/phone/address only for orders they are on. Permissions: backend `RequiresPermission` is the authority; UI hiding is cosmetic; roles SUPER_ADMIN/ADMIN(+templates)/VENDOR_MANAGER/VENDOR(operator)/DRIVER/CUSTOMER.
**Open owner decisions (never guess):** driver cash-in-hand/remittance balance; driver↔vendor reimbursement calculation and recording; vendor net-payable rule; whether manual closed switch should block checkout; who may create/promote managers; vendor "pickup instructions" data model (only vendor note exists); reorder (no backend); stocktake policy alternatives.

## 7. Design system & references
Brand: original Hatly logo (orange rounded "H" with delivery rider) — assets `apps/customer-app/assets/images/hatly-logo.jpg` (canonical; copies in driver-app assets and `apps/dashboard/public/`); launcher icons identical in both apps; **never alter the logo**. Palette: primary orange `#FF7A1A`, dark `#E0650A`, white/`#FAFAFA`; text `#1A1A1A`/`#6B6B6B`; Arabic-first RTL (Cairo/Inter type), English LTR; radius 16 cards, soft shadows, 44 px touch targets. Customer-app design system tokens in `hatly_theme.dart`; warm placeholders (`#FFF3E8→#FFE6D1`) instead of grey boxes; image-first vendor cards; orange accent bars on headings. Approved visual reference for Admin/Vendor: the owner's two-panel image (Admin Panel dashboard: KPI cards with deltas, orders-per-day area chart, status donut, recent-orders table, filled-orange active nav, user chip; Vendor dashboard: KPI + weekly bar chart + latest orders) — shown in chat only; if the file is needed, ask the owner to re-send. Other references: `docs/transformation/screenshots/control-tower/`, `docs/admin-revamp/` (5 spec docs for the 16-module admin), `docs/assets/` (asset contract; 0 real product photos exist — placeholders everywhere), Fast Sonic banner reference (supplied earlier in chat; do not copy branding).

## 8. Integrations & external services
Maps: provider `none` in prod (delivery fee/serviceability from Delivery Zones; Google Maps keys are build-time `GOOGLE_MAPS_API_KEY`, not configured natively). Payments: COD, wallet, manual transfer (admin verifies), pay-at-delivery; electronic methods exist as types — no live gateway integrated. SMS: Unifonic code path exists, **not configured** (OTP can't be sent; customer auth is phone+password with optional OTP proof when enabled). Push: FCM code exists, **not configured** (driver/customer notifications = polling + in-app; notification outbox/staff alerts internal). Email: none. Storage: local volume driver in prod with backups (S3-style drivers exist, unused). Cloudflare edge + Caddy TLS; backups on host + manual off-host copy (no automated off-site). Never claim external notifications work.

## 9. Roadmap
**Done:** backend 73 migrations; Admin 16-module enterprise panel; vendor operations (team, closures, stock ledger, stocktake, finance centre + CSV); order operations; notifications outbox/change feed; cart compatibility; driver earnings/transactions; customer & driver app redesigns (shared-component level) with signed builds; Admin Orders workspace, Vendor board, 7-group nav, quick-find fix (local, not deployed).
**In progress:** Admin/Vendor reference-style dashboard (Control Tower overview, shells, vendor overview built; remaining modules, new overview spec, gates, deployment) — see Admin/Vendor handoff.
**Future/blocked:** per-screen bespoke Customer redesign (order tracking, addresses, Hatly Service); Customer AAB → Play closed track (owner action); Production access eligibility; iOS builds/TestFlight (Apple enrolment); FCM/SMS providers; Maps key; real product/vendor photos; off-host automated backups; owner decisions in §6; Staging refresh (`/opt/hatly-staging` is older).

## 10. Security & credential rules
Never print, copy or commit: env files, `key.properties`, keystores, `google-services.json`, Play/Firebase/service-account JSON, ssh keys, DB URLs, JWT/CSRF secrets, production passwords/tokens. Dev-only fixture accounts for local Playwright/emulator tests are defined in `apps/dashboard/e2e/env.ts` (local dev DB only; not production). Do not enter credentials into production sites; owner signs in himself. Don't change MFA/security settings. Don't create real customer transactions as test data. `scripts/launch/make-release-bundle` refuses secrets — keep it that way. Keep keystore outside the repo (script enforces).

## 11. Operating rules for the next account
Preserve the working tree; no reset/clean/stash/checkout-discard; no commit/push unless the owner says so. Prefer editing existing code; keep tests honest (fix regressions, don't weaken auth/tests). Money math integer-only. Document each release in `docs/launch/LAUNCH_PROGRESS.md` + update memory. zsh gotchas: `path` var clobbers PATH in loops; `$var` isn't word-split (use bash scripts); unquoted `--include=*.ts` globs fail; never pipe jest to `head`. Flutter: debug runs write `ios/Flutter/Generated.xcconfig` (restore with `flutter build ios --config-only --simulator`), a stale `GeneratedPluginRegistrant.java` can break release builds (re-run the release script). Emulator tips: uninstall a differently-signed app first; `adb input text` needs `!` escaped. Local processes (backend :3000, dashboard :3002, emulators) may still be running — check before starting new ones.

## 12. Launch readiness — iteration log (newest first)

### 2026-12-26 08:02 UTC — PRODUCTION RELEASE of main `a43be031` (approve a transfer that arrived after the order was cancelled → refund recorded, PR #186; owner: "Deploy to Production")
- QA first. Production: ops run 51918758798, release `20261226T075949Z-2b4abc950b43`, backup `hatly-prod-20261226T080155Z.dump`, no migrations, 0 backend errors, health 200. Rollback target: `20261225T231712Z-538ee996e5e0`.

### 2026-12-25 23:19 UTC — PRODUCTION HOT FIX of main `a416fbc7` (approve a transfer the customer did not confirm, PD-062, PR #185; owner: "hot fix … deploy to the production right away")
- Production first (an order was waiting), QA updated after. Ops run 51863007075, release `20261225T231712Z-538ee996e5e0`, backup `hatly-prod-20261225T231913Z.dump`, 0 backend errors, health 200. Rollback target: `20261225T154733Z-7ec7050f9b75`.

### 2026-12-25 15:50 UTC — PRODUCTION RELEASE of main `462db95c` (public support page hatly.dev/support, PRs #183–#184)
- Ops run 51809516799, release `20261225T154733Z-7ec7050f9b75`, backup `hatly-prod-20261225T154930Z.dump`, health 200. Also: ops action `broadcast-resend` (PR #182) resent broadcast a1675e64 to 624 customers skipped on the old cap (run 51670687232, SENT 629).

### 2026-12-24 21:21 UTC — PRODUCTION RELEASE of main `3a3aeba7` (notification pictures reach phones; broadcasts follow the promotional daily limit, PR #180; owner: "Deploy both fixes")
- Found with push-report (ops run on prod): the auto-message picture was a relative `/uploads/files/...` reference (dropped by the push provider), and broadcast a1675e64 skipped 624 customers on the fixed 1-per-day broadcast cap.
- QA first: qa-update run 51668221829. Production: ops run 51668679246, release `20261224T211821Z-562719f301d0`, backup `hatly-prod-20261224T212019Z.dump` (off-site still not configured), no migrations, 0 backend errors, health 200.
- Rollback target: `20261224T205045Z-9ee0a09b8474`.

### 2026-12-24 20:53 UTC — PRODUCTION RELEASE of main `bf8c4ebf` (notification pictures accept WebP, stored as JPEG, PR #178; owner: "Deploy picture fix")
- QA first: qa-update run 51664270546. Production: ops run 51664791191, release `20261224T205045Z-9ee0a09b8474`, backup `hatly-prod-20261224T205241Z.dump` (off-site still not configured), no migrations, 0 backend errors, health 200.
- Rollback target: `20261224T201024Z-b69dd8f17167`. Production customer app 1.29.0+76 built: `customer-app-v1.29.0-b76-run51659803382` (owner uploads to Play).

### 2026-12-24 20:13 UTC — PRODUCTION RELEASE of main `106390e2` (PD-058 to PD-061, PRs #172–#176; owner: "deploy to the production" + promotional limit 10)
- Offers category, Recommended stores, Home rows from all stores (PD-058); Offers page redesign, one discount style, delivery fee total only (PD-060); automatic messages, all OFF until switched on in admin (PD-059); checkout and Hatly/Wasaly request polish, Offers-section tag (PD-061); promotional daily limit set to 10 for the season.
- QA first: qa-update runs 51640870398, 51654472804, 51658558172; QA customer app `customer-qa-v1.29.0-b76-run51654471909`.
- Production: ops run 51658997859, release `20261224T201024Z-b69dd8f17167`, backup `hatly-prod-20261224T201240Z.dump` (restore drill OK; off-site still not configured), migrations 1700014900000, 1700015000000, 1700015100000 applied, 0 backend errors, health 200.
- Rollback target: `20261223T223242Z-82b1996b1b1a`. Customer app 1.29 for the stores not built yet (owner asks); older apps keep working (the new fields are additive).

### 2026-12-23 22:35 UTC — PRODUCTION RELEASE of main `f014c57f` (notifications popup + compact, PR #170; owner: "Deploy to Production")
- Notification setup opens as a popup (no Orders tab; /notification-setup kept for old links); Notifications screen compact; "Settings" tab renamed "What reaches me". QA first: qa-update run 51452525682.
- Production: ops run 51454084214, release `20261223T223242Z-82b1996b1b1a`, backup `hatly-prod-20261223T223444Z.dump` (restore drill OK; off-site still not configured), 0 pending migrations, health 200.
- Rollback target: `20261223T215214Z-71eed58a7478` (the 21:52 release of `ab32c2e8`). No app build needed.

### 2026-12-23 21:56 UTC — PRODUCTION RELEASE of main `ab32c2e8` (owner: "push the order revamp to the prod now and any other updates on the QA")
- Contents: Order revamp / Operations Workspace (#158, #161–#164), events-report ops action (#159), customer app route-tracking fix (#160), per-product flash-sale prices (#165, already live since 20:12), broadcast link picker (#168, PD-057), release records (#166, #167). Approved version: main `ab32c2e8` (the `approved-2026-12-23` tag could not be pushed from the agent session; create it from this SHA if wanted).
- Production: ops run 51446675882 (ops commit `8f2d110e`), backup `hatly-prod-20261223T215515Z.dump` (restore drill OK; off-site backup still not configured). Pending migrations: 0. Backend errors after the switch: 0; health 200.
- Rollback target: `20261223T200912Z-47ea3f1aac55` (no migrations in this release).
- App builds from `ab32c2e8`: customer **1.26.0+73** — QA run 51438281053 (`customer-qa-v1.26.0-b73`), Production run 51446806710 (`customer-app-v1.26.0-b73`: aab + apk, Firebase + Crashlytics), iOS provider archive run 51446811913 (`hatly-ios-provider-1.26.0+73`; the `INTERNAL-dsyms` artifact is not for the provider). Driver app unchanged (1.9.0+43).
- Insights journey check (events-report run 51447838508): 42 of 44 app orders in 2 days came from old builds (Android 64, iOS 60) that send no events; Android 1.25.0 (71) does not report store / item screens (fixed from 1.25.1). Numbers fill in as customers update.
- Owner to do: upload 1.26.0+73 to Play, then ask to raise the minimum customer app version (planned 2026-12-24); send the iOS 1.26.0 package to the provider; return the repository to private; after UAT of the link picker, ask to remove the menus' "Copy app link" buttons (the Stores one copies the company id and opens "not found").

### 2026-12-23 20:12 UTC — PRODUCTION RELEASE of branch `iteration/2026-12-23-multi-product-offers` `422ea875` WITHOUT the QA order revamp (owner: "deploy it to the production without deploying the other order revamp in the QA"; PR #165, PD-056)
- What: one flash-sale offer for several products, each with its own price after discount or its own % off; admin New offer / Edit get a product tick list and a "Price for each product" box (EN/AR). Server-only for customers.
- Source: the branch was made from `ff10a83e` (the previous Production release) so Production did **not** receive the order revamp (#158, #161–#164) that is on `main` / QA. PR #165 merged into `main` as `abee32b0` for QA and future releases. Deployed with `production-ops.yml` workflow_dispatch on that branch.
- Production: run 51427092017, release **`20261223T200912Z-47ea3f1aac55`**, backup `hatly-prod-20261223T201118Z.dump` (restore drill OK: 127 tables, 148 migrations, 638 users; off-site backup still not configured). Migration applied: `1700014800000-OfferProductPrices` (two nullable columns on `offer_products`; flash sale shared price may be empty). Health 200; no backend errors after the switch.
- Rollback target: `20261223T103712Z-aa9fbc7832d1`. The old release ignores the new columns, but an offer created with **no** shared price gives no discount on it — switch such offers off if rolling back. Reverting the migration switches off every flash sale with own prices (see PD-056).
- QA: ops `qa-update` of `main` `abee32b0` (offers on top of the order revamp), run 51427960331 (success; migration applied on QA).
- Note for the next Production release from `main`: it will bring the order revamp; this migration is already applied there.

### 2026-12-23 10:40 UTC — PRODUCTION RELEASE of main `ff10a83e` (owner: "Deploy and build"; PR #154 Insights, PR #155 journey events + Crashlytics, PD-055)
- QA first: run 51297732572 (Insights, release `20261223T092710Z-e4e26b24eb1e`), run 51306907777 (journey events, release `20261223T101454Z-82eef7fa0b29`; live event accepted).
- Production: run 51311180842, release **`20261223T103712Z-aa9fbc7832d1`**, backup `hatly-prod-20261223T103913Z.dump` + uploads backup (off-site backup still not configured). Migration applied: `1700014700000-AppEvents` (additive). Health 200; `POST /app-events` answers 202.
- Rollback target: `20261222T153209Z-01407d32aef7` (the old release ignores `app_events`).
- App builds from `ff10a83e`: QA run 51307781216 (`customer-qa-v1.25.0-b71`, `driver-qa-v1.9.0-b43`; QA builds carry no Firebase, so Crashlytics is untested there); Production runs 51311871602 (`customer-app-v1.25.0-b71`: aab + apk) and 51311876426 (`driver-app-v1.9.0-b43`: aab + apk), both with Firebase + Crashlytics; iOS provider archive run 51314641204 (`hatly-ios-provider-1.25.0+71`; the `INTERNAL-dsyms` artifact is not for the provider).
- Owner to do: install the Production APKs on a phone before uploading to Play; update Play Console Data safety (App interactions, Crash logs / Diagnostics = Yes) before 1.25.0 is published; return the repository to private; send the iOS 1.25.0 package to the provider (Push Notifications capability on).
- Earlier, not logged here: 22 Dec Production releases `20261222T075440Z` (PD-053), `20261222T085808Z`, `20261222T151236Z` (PD-054, migration 1700014600000) and `20261222T153209Z-01407d32aef7` (PR #153).

### 2026-12-21 23:08 UTC — PRODUCTION RELEASE of main `82733aec` (owner: "Deploy to Production"; PR #144 PD-052 every-customer delivery credit voucher + one delivered order verifies; also carried PR #142 PD-051 address correction by Operations and PR #143 CI artifact retention, already on QA since 17 / 19 Dec)
- QA first: run 50027154820 (PD-051, release `20261217T100347Z-b22429a7fb4a`), run 50918893921 (PD-052, release `20261221T225217Z-e42fda28b569`).
- Production: run 50921066674, release **`20261221T230441Z-87feda83c5fc`**, backups `hatly-prod-20261221T230736Z.dump` (restore drill OK: 125 tables, 584 users) and `hatly-prod-20261221T230749Z.dump` (off-site backup still not configured). Migrations applied: `1700014300000-OrderAddressCorrections` (new table + boolean column), `1700014400000-AllCustomerVouchersVerifyByOrder` (auto_issue check widened; customers with a delivered order marked verified "from order history"). Health OK (database, Redis up).
- Rollback target: `20261217T091847Z-59feb8c6c4a7` (both migrations are additive; the old release ignores them).
- Owner to do: pause the earlier "100 EGP vouchers"; create the delivery-credit voucher (credit 100, delivery fee only, max 20 per order, all stores, ends 27 Dec 23:59, every customer); grant "Correct order address" only to chosen staff (PD-051 is in no template).
- Not done: Production driver app 1.8.3+42 build.

### 2026-12-19 13:40 UTC — GitHub Actions storage clean-up (owner: "yes"), by Claude
- Cause found: the account's shared Actions artifact storage was full (OneSpace QA build failed 17–19 Dec with "Artifact storage quota has been hit"). Hatly held 14 files, 796 MB; its last stored file was 14 Dec, and its builds since then passed only because they store no artifact (QA APKs go to Releases).
- Deleted 9 old Hatly artifacts (588 MB, owner approved): customer 1.0.1+7 (×2) and driver 1.0.1+10 (22 Nov); Play bundles driver 1.6.0+36, 1.7.0+37, customer 1.17.1+60, 1.21.0+64; iOS dSYMs 1.13.0+54, 1.21.0+64. Kept the newest: customer 1.23.2+68 AAB, driver 1.8.2+41 AAB, dSYMs 1.23.2+68, provider packages 1.21.0+64 and 1.23.2+68 (expire 20–21 Dec). Hatly now stores ≈ 201 MB.
- Play bundles (driver, customer) are now kept 7 days instead of 30 — the owner downloads them at once. iOS dSYMs stay 30 days: this workflow uploads them nowhere, so the artifact is the only copy needed to read iPhone crash reports; download each one if it must be kept longer.

### 2026-12-17 09:21 UTC — PRODUCTION RELEASE of main `1d85f843` (PR #138 PD-050 address guard, PR #139 old Android app audience + no "Customer app" line on the order page, PR #140 "Copy app link" for broadcasts, readable admin version, App versions on Reports, driver app reports its build)
- QA first: runs 49870505201 (PD-050), 49882724761 (#139), 50014251050 (#140, release `20261217T085128Z-6e79387dee1b`); QA driver APK 1.8.3+42 (run 50014528560, release `driver-qa-v1.8.3-b42-run50014528560`).
- Production: run 50019058718, release **`20261217T091847Z-59feb8c6c4a7`**, backup `hatly-prod-20261217T092044Z.dump` (off-site backup still not configured). Migrations applied: `1700014100000-OrderAddressCheck`, `1700014200000-DeviceTokenAppBuild` (nullable columns only). Health OK; `GET /api/v1/app-updates/versions` answers on Production and QA.
- Rollback target: `20261215T153607Z-61b8228d76a5` (the two migrations only add nullable columns; the old release ignores them).
- Not done: Production driver app 1.8.3+42 (needs its own build before drivers report their version); address correction by Operations (PD-051, designed, not built).

### 2026-12-15 15:38 UTC — PRODUCTION RELEASE of main `3c3e1c0d` (PR #133 + #134 PD-049 "Open / close stores & services" popup with **Pause all stores** (`STORES_PAUSED`, keeps each store's own switch) and per-store list; PR #135 page-header buttons on the end side), by Claude (owner-authorized: "deploy to the prod")
- QA first: run 49564246515 (main f26f9cae). Production: run 49577249988, release `20261215T153244Z-322a9bde90f8` (main f26f9cae, backup `hatly-prod-20261215T153438Z.dump`), then run 49578005670, release **`20261215T153607Z-61b8228d76a5`** (main 3c3e1c0d, backup `hatly-prod-20261215T153805Z.dump`). No migrations, health OK. Rollback target: `20261215T130916Z-dc006134a137` (before PD-049). No app builds (server + admin panel only; works for every app version).

### 2026-12-15 13:11 UTC — PRODUCTION RELEASE of main `751fcf3c` (PR #131: duplicate "External & direct orders" admin page removed; Orders gets an "External & direct orders only" filter; /external-orders redirects to Orders), by Claude (owner-authorized: "deploy to the prod")
- QA first: run 49545173484. Production: run 49547504035, release **`20261215T130916Z-dc006134a137`**, no migrations, backup `hatly-prod-20261215T131112Z.dump`, health OK. Rollback target: `20261214T192853Z-9958b695b16a`. No app builds (admin panel only).

### 2026-12-14 19:31 UTC — PRODUCTION RELEASE of main `51659590` (PR #127 PD-046 Hatly places + PD-047 offer scope; PR #128 PD-046 UAT fixes + PD-048 Wasaly To; PR #129 Wasaly same-place check), by Claude (owner-authorized: "release to the production")
- **QA:** server and admin on main `2472c149` (run 49366748877; PR #129 is app-only). QA customer APK **1.23.2+68**: run 49373149706, https://github.com/BoyofKay/hatly/releases/download/customer-qa-v1.23.2-b68-run49373149706/hatly-customer-QA-1.23.2%2B68.apk
- **Production:** run 49373030338, release **`20261214T192853Z-9958b695b16a`**. Migration `1700014000000-PromotionServiceScope` applied (141 migrations). Backups `hatly-prod-20261214T193059Z.dump` and the uploads archive taken first (off-site not configured). Health check OK (database and Redis up). Rollback target: `20261214T100759Z-b12c3aeeb4db` (undoing the migration returns all-stores deals to covering Hatly/Wasaly and pauses services-only deals; see PD-047).
- **Customer app 1.23.2+68 (store build):** Play bundle (signed with the upload key): run 49373140789, artifact `customer-app-1.23.2+68-aab`, expires 2027-01-13. iOS provider archive (Team ID 83YH99T3ND): run 49373145947, artifact `hatly-ios-provider-1.23.2+68`, expires **2026-12-21**. Nothing was uploaded to Google Play or Apple.
- **Driver app:** no change since 1.8.2+41, so no driver builds were made. The minimum customer app version is unchanged (64); raise it to 68 only on the owner's word.

### 2026-12-14 10:10 UTC — PRODUCTION RELEASE of main `c37b45c2` (PR #125 PD-045 store order), by Claude (owner-authorized)
- **Owner authorization (2026-12-14):** "deploy to both production and QA".
- **Change:** one admin-arranged order for all stores (Vendors list: drag dots / arrows); the customers' default store list follows it (served by the server, all app versions); Newest / Highest rated / Offers unchanged. Customer app 1.22.0+65 (not yet in the stores): neutral "Sort" label, picked sort kept until the app closes.
- **QA:** `ACTION=qa-update` run 49260916091 (migration `1700013900000` applied); QA customer APK 1.22.0+65 run 49260913262.
- **Production:** run 49261606242, release **`20261214T100759Z-b12c3aeeb4db`**; migration `1700013900000-VendorDisplayOrder` applied; backup `hatly-prod-20261214T100958Z.dump`, restore drill OK; backend healthy. Rollback target: `20261214T001500Z-991d921b0ce9`.
- **Customer Android forced update (owner, 09:12 UTC):** `CUSTOMER_ANDROID_MIN_BUILD` and `CUSTOMER_APP_LATEST_BUILD` 60 → 64 (runs 49251586063, 49251768148); iOS unchanged (not yet uploaded).
- **Known test debt:** add e2e 20 "M3b" permissions-catalogue test (fails identically on main).

### 2026-12-14 00:17 UTC — PRODUCTION RELEASE of main `d7e09873` (PR #118–#123) + driver app 1.8.2+41, by Claude (owner-authorized)
- **Owner authorization (2026-12-14):** "Yes, and deploy to both QA and Prod" / "push everything to the production".
- **Changes (no migration; customer app unchanged):** PR #118 driver refusal messages; PR #119 PD-042 (optional Wasaly photo, optional External address, Hatly request without price when the switch is OFF); PR #120 PD-043 (Direct orders from a registered store, names by language, fewer notes); PR #121 External/Direct names by language, one-language store list, no duplicate "what to buy"; PR #122 read-only `order-trace` for QA + driver rule check; PR #123 PD-044 (Wasaly order without a pin starts automatic assignment from the neighbourhood centre; driver choice only).
- **Why PD-044:** QA HT-100186/187/189 had no map location (neighbourhood only), so automatic assignment never started. After the QA update the attempts find a starting point; they wait only for a driver whose app is open (app seen within 3 minutes).
- **QA:** `ACTION=qa-update` run 49183375931 — success; QA driver APK 1.8.2+41 run 49179514042.
- **Production:** run 49183710199, release **`20261214T001500Z-991d921b0ce9`**; 0 pending migrations; backup `hatly-prod-20261214T001700Z.dump` + uploads backup, restore drill OK; backend and dashboard healthy. Rollback target: `20261213T203240Z-cdbeedef7c08`. Off-site backup: NOT CONFIGURED (backups stay on the server only).
- **Driver app (Production) 1.8.2+41:** run 49183535532, release `driver-app-v1.8.2-b41-run49183535532`, signed with the upload key. No minimum-version switch exists for drivers: drivers install it from the link.
- **Customer app:** unchanged since 1.21.0+64. Android bundle artifact `customer-app-1.21.0+64-aab` (run 49135281715, expires 2027-01-12); iOS provider archive `hatly-ios-provider-1.21.0+64` (run 49148524663, expires 2026-12-20). Owner uploads to Google Play / App Store.
- **Known test debt (unrelated, unchanged on main):** e2e 70/110/111/113 have 7 failures (fee and staff-name expectations), plus 81/148/153.

### 2026-12-13 20:35 UTC — PRODUCTION RELEASE of main `e159e2ae` (PR #115 neighbourhood + driver order zone; PR #114 iOS check) + iOS provider archive, by Claude (owner-authorized)
- **Owner authorization (2026-12-13):** "Release to both QA and production".
- **Change (PR #115, display only, no migration):** admin order page shows "Customer's neighbourhood" (zone | village from the frozen address), also under Hatly/Wasaly routes; Delivery & fleet → Live shows the delivery zone of each driver's current order. Tests: e2e 177 (new) + 124 21/21, dashboard unit 102/102, CI green.
- **QA:** `ACTION=qa-update` run 49158710080 — success.
- **Production:** run 49160246516, release **`20261213T203240Z-cdbeedef7c08`**; health ready 200. Rollback target: `20261213T163811Z-5117a4ffabb7`.
- **iOS provider archive 1.21.0+64:** run 49148524663 (Team ID 83YH99T3ND, push + App Attest verified in the archive), artifact `hatly-ios-provider-1.21.0+64` (expires 2026-12-20; owner to download). PR #114 fixed the App Attest check (plutil read dotted keys as nesting) and added a plain error when the `GOOGLE_SERVICE_INFO_PLIST` secret is not the plist text. Owner replaced that secret with the `dev.hatly.customer` plist. Nothing uploaded to Apple.

### 2026-12-13 16:42 UTC — PRODUCTION RELEASE of main `061f7353` (PD-040 PR #109, download link PR #110, PD-041 PR #112) + Android bundles, by Claude (owner-authorized after QA UAT)
- **Owner authorization (2026-12-13):** "Test on QA, release everything to the production and give me Android AAB / iOS provider package".
- **QA evidence:** QA release `20261213T161358Z-a29a1f42341c` (run 49132683093) + QA customer app 1.21.0+64 (run 49132681470); owner UAT passed.
- **Deployed:** run 49135283806 (ops-request `13c0135` = main `061f7353` + `ops/REQUEST`), release **`20261213T163811Z-5117a4ffabb7`**. Migration `1700013800000` (ZeroPriceReason) applied. Backup `hatly-prod-20261213T164108Z.dump`, restore drill OK; 0 backend errors after deploy. Rollback target: `20261213T151638Z-3b0532382291`.
- **Smoke checks:** API health ok with the new release id; `hatly.dev/login` 200; `hatly.dev/download` 302 to the stores.
- **Android bundles (upload-key signed, not uploaded anywhere):** customer **1.21.0+64** AAB (run 49135281715, artifact `customer-app-1.21.0+64-aab`), driver **1.7.0+37** AAB (run 49135283829, artifact `driver-app-1.7.0+37-aab`). Artifacts expire 2027-01-12.
- **iOS provider archive:** waiting for the provider's Apple Team ID (none recorded; earlier run 48755381956 had none).
- **Pending:** owner uploads the bundles; once the new customer app is published, raise the minimum customer build (`ACTION=app-status`, PD-041 decision); tag `approved-2026-12-13` on `061f7353` (tag push blocked from the session — owner to add).

### 2026-12-13 15:19 UTC — PRODUCTION RELEASE of the app download link only (`/download`, PR #110) on top of the live source `5be8626c`, by Claude (owner-authorized)
- **Owner authorization (2026-12-13):** release only the download link now so the printed QR (`https://hatly.dev/download`) works; everything else waits for QA app UAT.
- **Source:** ops-request `86cfde3` = tree of the previous Production source (ops-request `2a12f67`, main `5be8626c`) + the three files of PR #110 (`apps/dashboard/app/download/route.ts`, `lib/download/store-redirect.ts` + test). **Not** a main SHA: PD-040 (PR #109, main `90f1c10d`) and migration `1700013800000` are NOT on Production.
- **Deployed:** run 49126643308, release **`20261213T151638Z-3b0532382291`**; 0 pending migrations; backup `hatly-prod-20261213T151836Z.dump`, restore drill OK. Rollback target: `20261213T115911Z-5906d49ec835`.
- **Smoke checks:** `hatly.dev/download` → 302 App Store (iPhone UA) / Google Play (Android UA); `hatly.dev/login` 200; API health ok with the new release id.
- **Afterwards:** ops-request `2539ba04` restores the branch code to main `90f1c10d` (+ QA redirect) with `ACTION=status` (read-only, success), so the next QA update keeps PD-040.
- **QA same day:** run 49124737350 (download link, release `20261213T145852Z-b4e70b72de94`) then run 49125159388 (PD-040 + link, release `20261213T150243Z-e425786481da`, migration `1700013800000` applied on QA). QA customer app **1.20.0+63** (run 49125012531); driver QA stays 1.7.0+37.
- **Pending:** owner UAT of customer 1.20.0+63, then Production release of main (PD-040, migration `1700013800000`).

### 2026-12-13 12:01 UTC — PRODUCTION RELEASE of backend + admin panel `5be8626c` (PR #107: PD-038 price flow, PD-039 External & Direct orders, checkout clean-up; also PD-037 from PR #106), by Claude (owner-authorized)
- **Owner authorization (2026-12-13):** "Push the changes to the admin panel prod and the database until I finish the testing for the QA customer and the driver" — to remove the price-acceptance bottleneck now. **Server + database + admin panel only; the customer and driver apps are NOT released** (QA UAT of customer `1.19.0+62` and driver `1.7.0+37` in progress).
- **No approval tag**: the owner released ahead of device UAT; tag `approved-YYYY-MM-DD` after the apps pass (tag push is blocked from the session — owner to add).
- **Deployed:** `ACTION=deploy`, run 49106749841 (ops-request `2a12f67` = main `5be8626c` + `ops/REQUEST`). Production release **`20261213T115911Z-5906d49ec835`**. Rollback target: `20261212T124118Z-e0c80026021b` (`ACTION=rollback RELEASE=20261212T124118Z-e0c80026021b`; the migrations are additive, the old release works with them).
- **Backup:** `hatly-prod-20261213T120109Z.dump` + uploads `hatly-prod-uploads-20261213T120111Z.tar.gz`; restore drill OK (125 tables, 136 migrations, 270 users); migrate took a second backup `hatly-prod-20261213T120119Z.dump`. Off-site copy still NOT CONFIGURED.
- **Migrations applied (136 → 138):** `1700013600000-PriceAcknowledgementOption` (PD-037 switch; default ON = unchanged behaviour until turned off), `1700013700000-ExternalOrdersAndPriceFlow` (system accounts, external order columns, price-confirmed-by). No pending migrations remain.
- **Smoke:** backend and dashboard healthy; readiness `{"database":"up","redis":"up"}`; dashboard `/privacy` 200; 0 recent backend errors.
- **Compatibility with the apps in the field:** additive API only. Older driver apps show the server's two-language "price not accepted / not entered" message at pickup and do not show the External / Direct label (a blank customer name on an External order without a contact name) until driver `1.7.0` is released. Older customer apps keep the earlier pricing wording and do not offer the Wasaly "To" change at checkout.
- **Open owner question:** in a multi-store order with the switch ON, a store with no custom request also waits for the customer's acceptance before Ready (kept, safer).

### 2026-12-12 15:36 UTC — Second super admin on Production (owner-approved), by Claude
- **Why:** the owner and his brother shared one super admin account, and staff accounts allow one sign-in at a time (PD-032 D), so each sign-in signed the other out. Owner chose option 1b: a second super admin with the same powers.
- **How:** new ops action `ACTION=super-admin` (PR #104): `show`, `promote <last4>`, `demote <last4>`. Each change is one transaction with a guard (exactly one match; never leaves zero super admins), a session-version bump and an `admin_audit_logs` row. No password passes through it.
- **Done:** the owner created staff account "Ahmed Superadmin" (…0619, Admin level) in the panel with a temporary password Ahmed must change. `prod promote 0619` (run 48992409500) made it SUPER_ADMIN. Super admins now: Hatly Admin (…9903) and Ahmed Superadmin (…0619).
- **To undo:** `ACTION=super-admin ARG="prod demote 0619"`.

### 2026-12-12 12:45 UTC — PRODUCTION RELEASE of `fe09fd78` (PRs #94–#98: PD-035 address pin check, PD-036 store category view), by Claude (owner-approved)
- **Owner UAT:** accepted QA for main `fe09fd783e03f788008bef5fdd385bac4a2ea058`, customer QA `1.17.0+59` (release `customer-qa-v1.17.0-b59-run48971019491`): PD-035 + PD-036 pass in Arabic and English; PRs #94, #95, #96 accepted in the same source. Production release authorized 2026-12-12.
- **Approval tag** `approved-2026-12-12` on `fe09fd78`: the session proxy refused the push (git and API) — **owner to add it**.
- **Deployed:** `ACTION=deploy` through the ops queue (queue free, nothing running), run 48975423528 (ops-request `5ed984b`, identical to `fe09fd78` except `ops/REQUEST`; log `logs/20261212T124403Z-deploy-48975423528.log` on `ops-log`). Production release **`20261212T124118Z-e0c80026021b`**. Rollback target: `20261211T101348Z-a0ee249ef796` (`6d66663`).
- **Backup:** `hatly-prod-20261212T124315Z.dump` + uploads `hatly-prod-uploads-20261212T124316Z.tar.gz`; restore drill OK (125 tables, 132 migrations, 210 users); migrate took a second backup `hatly-prod-20261212T124323Z.dump`. Off-site copy still NOT CONFIGURED. No Production data refresh or reset.
- **Migrations applied (132 → 136):** `1700013200000-SuperAdminSelfApprovedBroadcast`, `1700013300000-BannerOpensServiceForm`, `1700013412000-AddressPinCheck`, `1700013500000-StoreCategoryView`. No pending migrations remain.
- **Smoke:**
  - Backend and dashboard healthy; 0 recent backend errors; `api.hatly.dev/api/v1/health/ready` 200; `admin.hatly.dev` 307 → `/login` 200.
  - All 13 listed stores return `vendor.categoryView` = `AUTO` from the public store endpoint.
  - The address (`/addresses`), order (`/orders`) and notification endpoints answer 401 without sign-in (up, not erroring).
  - **Owner checked on Production (2026-12-12): PASS** — the "Menu look in the app" card in the admin panel, adding an address with a pin, and placing an order.
- **After the release (not on Production servers; app-only):** PR #99 (`df22d90`): the last store-section tile reads "See All Items" / «عرض كل المنتجات» instead of a blank picture. Customer app **1.17.1+60**. PR #91 (Plan B iOS source package script) merged as `cba21c3`.
- **App files from `df22d90`** (the server above serves them; no server change after `fe09fd78`):
  - Production customer AAB `1.17.1+60`: Customer app build run 48976217063. Not uploaded to Play.
  - QA customer APK `1.17.1+60`: run 48976215592.
  - Driver app unchanged since `95f454b` (`1.6.0+36`), so it was not rebuilt.
- **iOS Plan B package (sent to the owner 2026-12-12):** `hatly-customer-ios-source-1.17.1-b60.zip` from `df22d90`, Team `83YH99T3ND` (the provider's, given by the owner 2026-12-11), SHA-256 `a5df2b148ad11ac1096940cd4dae6b6ad63bc0e0b811dad3740fc9229eee7fbd` (rebuilt with the Plan B provider guide `docs/launch/IOS_PROVIDER_GUIDE_PLAN_B.md`, also sent as a PDF; replaces the first copy `050f4c37…`); scan passed (359 files). Firebase file NOT included: the owner gives the provider the `dev.hatly.customer` `GoogleService-Info.plist` separately.
- **iOS provider archive (Plan A):** not built. Both the provider archive and the Plan B source package need the provider's Apple Team ID. The archive also needs `GOOGLE_SERVICE_INFO_PLIST` replaced with the `dev.hatly.customer` file (the last run, 48773918392, failed on the old `com.hatly.customer` file).
- **Forced update (owner, 2026-12-12 14:55 UTC, after confirming 1.17.1+60 is live on Google Play):**
  - `ACTION=app-status ARG="prod android min 60"` (run 48988269614): `CUSTOMER_ANDROID_MIN_BUILD` unset → **60**. Builds 52–59 now get the "please update" screen; an order in progress can still be finished.
  - `prod android latest 60` (run 48988409756): `CUSTOMER_APP_LATEST_BUILD` 42 → **60**. Builds ≤51 send no version header, so they cannot be blocked; they get "Update now / Remind me later".
  - To undo: `prod android min off`, and `prod android latest 42`.

### 2026-12-11 — iPhone bundle id `com.hatly.customer` → `dev.hatly.customer` (urgent, owner), by Claude
- **Why:** Apple refused to register `com.hatly.customer` ("unavailable") during the meeting with the publishing provider. Owner decision: the iPhone app uses `dev.hatly.customer` (same id as Android). **Android package ids unchanged; no backend change.**
- **Changed:** Xcode project (app + tests), `ios-build.yml` (`BUNDLE_ID`), provider archive script, fallback re-sign script, Plan B source script, provider guide, release track, Firebase/signing docs, PD-033, the config test.
- **"No Team Found in Archive" fixed:** run 48755381956 had an empty `team_id`. The Team ID is now **required**; it is set as `DEVELOPMENT_TEAM` before the build, written into the archive and `ExportOptions.plist`, and checked.
- **SMS codes on iPhone (PD-034) fixed at the same time:** the archive now carries the App Attest entitlement (App Check uses App Attest in release) and Firebase's encoded-app-id URL scheme (reCAPTCHA fallback; Firebase stops the app without it). The App ID needs **Push Notifications + App Attest**.
- **Owner / provider to redo for the new id:** App ID; topic-specific APNs key → Firebase; Firebase iOS app `dev.hatly.customer` → replace secret `GOOGLE_SERVICE_INFO_PLIST`; App Store Connect record; iOS Maps key restriction if used. Then run the provider archive with the provider's Team ID.

### 2026-12-11 10:15 UTC — PRODUCTION RELEASES of `95f454b` (PR #86) and `6d66663` (PR #88), by Claude (owner-approved)
- `95f454b` (SMS codes by Firebase, switches OFF): run 48759878056, release `20261211T100259Z-0a100a652d74`; migration `1700013100000-PhoneVerifiedVia` applied (131 → 132); backup + drill OK.
- `6d66663` (phone numbers accepted without the country code — 010… / 10… / Arabic digits become +20… on the server): QA run 48761004205, Production run 48761613855, release **`20261211T101348Z-a0ee249ef796`**. Rollback target `20261211T100259Z-0a100a652d74`. Drill OK (132 migrations, 191 users). Health 200.
- Owner note: the customer SMS reset switch was seen ON in Production before Firebase is configured; advised OFF until the Firebase console steps and QA test. The old Unifonic "Customer Authentication — OTP" switch stays OFF (the Firebase switch overrides it for sign-up).

### 2026-12-11 09:40 UTC — PRODUCTION RELEASE of `8106113` (PR #85), QA on `95f454b` (PR #86, SMS codes by Firebase, all switches OFF), by Claude
- **Production (owner-approved):** `ACTION=deploy`, run 48755992796 (ops-request `523da561`, identical to `81061135` except `ops/REQUEST`; log `logs/20261211T094109Z-deploy-48755992796.log` on `ops-log`). Release **`20261211T093838Z-da5b41402c2d`**. Rollback target: `20261211T002209Z-cd8e65a46675` (fc9e681). Backup `hatly-prod-20261211T094028Z.dump` + uploads; restore drill OK (125 tables, 131 migrations, 191 users). No pending migrations. Health 200. Off-site backup still NOT CONFIGURED.
- **PR #86 merged** as `95f454b5` (all CI green). Production does NOT have it yet: pending Production migration `1700013100000-PhoneVerifiedVia`.
- **QA:** `ACTION=qa-update` run 48755373155 on `95f454b`. QA APKs run 48755377570: customer QA `1.13.0+54`, driver QA `1.6.0+36`.
- **Production app files from `95f454b`** (work with the Production server above; SMS shows as off): customer `1.13.0+54` AAB run 48755418369, driver `1.6.0+36` AAB run 48755422274. Not uploaded to Play.
- **iOS provider package** customer `1.13.0+54`, run 48755381956 (artifact expires 2026-12-18).
- **Owner answers:** old customer apps are forced to update before SMS sign-up goes on; V1 for existing customers parked; a stopped app keeps wallet, points and support (to build).

### 2026-12-11 00:24 UTC — PRODUCTION RELEASE of `fc9e681` (PRs #73–#82: admin panel, server, customer and driver apps), by Claude
- **Owner authorization:** "implement to the production, for the admin panel, driver, customer" (2026-12-11), after the QA candidate `fc9e681` (qa-update run 48678549655, customer QA APK 1.11.3+51).
- **Deployed:** `ACTION=deploy`, run 48680921262 (ops-request commit `3b75e7a`, identical to `fc9e681` except `ops/REQUEST`; log `logs/20261211T002447Z-deploy-48680921262.log` on `ops-log`). Production release **`20261211T002209Z-cd8e65a46675`**. Rollback target: `20261210T092710Z-8879dc7c3a66` (84ec4fc).
- **Backup:** `hatly-prod-20261211T002406Z.dump` + uploads archive; restore drill OK (123 tables, 129 migrations, 186 users). Off-site copy still NOT CONFIGURED.
- **Migrations applied (129 → 131):** `1700012900000-TransferShortfall`, `1700013000000-WasalyConsentAndPickupPhotos`. No pending migrations remain.
- **Smoke:** backend + dashboard healthy, no recent backend errors, `api.hatly.dev/api/v1/health/ready` 200.
- **App builds from `fc9e681` (upload key required, so signed for Play):** customer `1.11.3+51` AAB — Customer app build run 48680929806; driver `1.5.0+35` AAB — Driver app build run 48680933744. Play upload by the owner (supersedes customer 1.6.0+43 and driver 1.3.0+32).
- **Approval tag** `approved-2026-12-11` on `fc9e681`: refused from the session — owner to add it.

### 2026-12-10 09:30 UTC — PRODUCTION RELEASE of `84ec4fc` (PD-028 staff accountability + one add/edit form), by Claude
- **Owner UAT:** passed on QA release `20261210T085558Z-eb87c0672e58` (`84ec4fc`, qa-update run 48509352470); owner authorized the Production release on 2026-12-10.
- **Deployed:** `ACTION=deploy`, run 48514644143 (log `logs/20261210T093031Z-deploy-48514644143.log` on `ops-log`). Production release **`20261210T092710Z-8879dc7c3a66`**. Rollback target: `20261208T113632Z-3d64129140de` (ca0f362).
- **Backup:** `hatly-prod-20261210T092940Z.dump`, restore drill OK (120 tables, 126 migrations, 137 users).
- **Migrations applied (126 → 129):** `1700012600000-HatlyFundedDiscountsPermission`, `1700012700000-StaffMonitoring`, `1700012800000-StaffShiftTypes`. No pending migrations remain.
- **Smoke:** backend + dashboard healthy, no recent backend errors, `api.hatly.dev/api/v1/health/ready` 200, `admin.hatly.dev` 307 (login redirect). QA untouched.
- **Approval tag** `approved-2026-12-10` on `84ec4fc`: the session proxy refused the tag push again — owner to add it (GitHub → Releases/Tags, or `git tag approved-2026-12-10 84ec4fc && git push origin approved-2026-12-10`).
- No app builds: this release is server + admin panel only.
- Also on 2026-12-10: PR #71 reworded one line in `docs/launch/IOS_RELEASE_TRACK.md` — the release bundle's private-key scan refused a quoted key header and stopped the first qa-update (run 48508127045, nothing reached the servers).

### 2026-12-10 — One form for add and edit on the last five admin screens (PD-028 follow-up item 1), by Claude
- PR #70: stores, sectors, store staff, service areas and menu categories now open the same form for Add and Edit (same fields, same order). Stores: English + Arabic name only — **owner 2026-12-10: no logo address field**, the logo and banner are uploaded on the store page. Sectors: slug shown but fixed on edit. Store staff: password on add only (edit → Reset password); store fixed on edit, branch changeable. Service areas: adding can set the hub and far-store surcharge. Categories: dialog; a new one is suggested after the last.
- Server: `PATCH admin/vendor-staff/:id` accepts `vendorBranchId` — another branch of the SAME store only (`OTHER_STORE_BRANCH`, `ALREADY_ON_BRANCH`); the person is signed out; the phone is checked before any write. No migration.
- Checks: backend tsc; E2E 145 + 94 17/17 locally; dashboard tsc + 93 unit; every form opened EN / AR / phone and saved through the browser on a local copy; `/code-review` low (1 finding, fixed); CI green on the PR.

### 2026-12-09 15:00 UTC — HANDOFF (account switch): staff accountability (PD-028) on QA, NOT on Production, by Claude
**State of `main`:** `4344598` (PR #66). Everything below is merged and on QA (`qa-update`, QA data kept). **Production is still release `20261208T113632Z-3d64129140de` (ca0f362)** — nothing from 2026-12-09 is live yet.

**Merged on 2026-12-09 (owner decisions PD-028 A–G, `docs/PRODUCT_DECISIONS.md`):**
- PR #62 (1b42373) — QA keeps its own data: `ACTION=qa-update` (new version on QA's data); `qa-refresh` (copy of Production) only when the owner asks.
- PR #63 (cd9383d) — staff names by level ("Hatly – Name" only for viewers above; otherwise "Hatly"), permission for Hatly-paid discounts, add/edit forms completed. Migration `1700012600000-HatlyFundedDiscountsPermission`.
- PR #64 (5ddb52e) — Team performance (presence heartbeat, sessions, staff + driver KPIs with green/amber targets, who did what), store Excel sheet = menu template columns (PD-028 G option B), Arabic "هاتلي" labels. Migration `1700012700000-StaffMonitoring` (+ default grants of VIEW_OWN / VIEW_TEAM_PERFORMANCE / MANAGE_STAFF_SCHEDULES).
- PR #65 (8cb1ee9) — owner feedback: **Team performance is its own sidebar group after Customers** (Now / Staff / Drivers / Who did what; `/staff-performance` redirects to `/team-performance`). **Settings › Users › Shift schedules and Performance targets.** Named shifts (EN/AR name, start, end; overnight allowed); weekly schedule view-only (people × days); "Assign shifts" = one shift or Off per day (quick fill every day / Sun–Thu); editing a shift's times moves everyone on it (refused if days would overlap); a shift in use cannot be deleted. Migration `1700012800000-StaffShiftTypes` (existing schedule rows linked to auto-created shifts).
- PR #66 (4344598) — readable audit log: plain wording per entry; a change to one record lists **before → after** (personal/payment details only "changed", secrets never); store accounts' store-panel changes recorded as `vendor.mutation`. Replaces the earlier "field names only" rule (noted in PD-028).
- QA runs: qa-update 48303187681, 48315072849, **48325889751** (4344598; StaffShiftTypes applied; health 200).
- Tests: backend unit (team 19, audit 5) + full CI green on each PR; E2E `94-admin-mutation-audit` and `100-admin-audit-log-viewer` 12/12 locally (two stale expectations fixed); dashboard tsc + 91 unit; screens checked EN / AR / phone.

**Pending Production migrations (apply only on the owner's release go):** `1700012600000-HatlyFundedDiscountsPermission`, `1700012700000-StaffMonitoring`, `1700012800000-StaffShiftTypes` (all additive).

**Remaining work, in order:**
1. **One shared add/edit form** (last item of the PD-028 follow-up). Already shared: products, vehicle types, shifts. Still separate (Edit opens the generic `SimpleEditModal` with fewer fields than Add): stores `app/(admin)/vendors/page.tsx`, sectors `app/(admin)/sectors/page.tsx`, store staff `app/(admin)/vendor-staff/page.tsx`, service areas `app/(admin)/service-areas/page.tsx` (inline edit), product categories (inline add in `app/(admin)/branches/[id]/page.tsx` vs `CategoryEditModal`). Make each one form component used for both add and edit (same fields, same order), check the PATCH DTOs accept every field, EN/AR/phone screenshots, one PR, `qa-update`.
2. **Owner UAT on QA** of PD-028: Settings › Users › Shift schedules (add a shift, assign it), Team performance pages, audit log before → after, store Excel sheet. Record pass/fail against `4344598`.
3. **Approval tag** `approved-YYYY-MM-DD` on the accepted SHA (the session proxy refused tag pushes before — owner may add it).
4. **Production release** only on the owner's go: `ops/REQUEST` `ACTION=deploy` from `main` (backup + drill, the 3 migrations above), then health, smoke, record here.
5. Older open items: Google Maps key still off; UAT fix rounds (tasks 38, 40, 42 in the old list); credit-voucher open questions (PD-024).

**Owner actions outstanding:** return the repository to **private**; upload customer AAB **1.6.0+43** to Play (then Admin → Settings → latest customer build = 43); set up **off-site backups**; UAT + approval as above.

**How to work (new account):** read AGENTS.md + CLAUDE.md, then this §12 (newest first) and PD-028. Branch `iteration/YYYY-MM-DD-topic` from `main`; PRs via `gh api repos/BoyofKay/hatly/pulls` (GraphQL blocked in the cloud session), merge with `gh api -X PUT .../pulls/N/merge -f merge_method=squash`. QA update: `git checkout -B ops-request origin/ops-request`, merge `origin/main`, write `ops/REQUEST` (`ACTION=qa-update`), push; the run log lands on branch `ops-log`. Local checks: Postgres `hatly_dev` (URL in `apps/backend/.env`, never print it), `npm run migration:run`, backend `npx jest`, E2E `npx jest --config test/jest-e2e.json --runInBand <file>`, dashboard `npx tsc --noEmit` + `npm run test:unit`. Before committing, restore `apps/backend/dump.rdb` and `apps/dashboard/tsconfig.tsbuildinfo`.

### 2026-12-08 11:40 UTC — Production + QA: 3 API copies, lighter Operations board (after load test), by Claude
- **Load test (local copy, owner request):** kit in `apps/backend/test/perf` (PR #58). One API process = one CPU core was the limit: ~1,000–1,500 active customers (p95 0.3 s at 1,000, 2.6 s at 1,500). DB_POOL_MAX 30 did not help. Same machine, 3 copies + 80 drivers + 10 Ops: 1,500 customers p95 0.27 s, 0 errors, 431 orders placed / 389 delivered per 2 min; limit ~2,000–2,500 on the 4-core test box (server got <2 cores; Postgres + load generator shared it). Production host has 6 vCPU. Maps were off in the test.
- **Shipped (owner go-ahead 2026-12-08):** PR #58 (02cb9bc) — `BACKEND_WORKERS` Node cluster in one container (Production 3, `mem_limit` 2560m; QA 2; default 1); Operations board driver suggestions shared via Redis 10 s; admin board reloads on the change feed + once a minute (was every 10 s). PR #59 (ca0f362) — fix: multi-copy start crashed (`cluster.default` without esModuleInterop), caught by the first QA refresh (run 48048064182 failed, QA backend unhealthy, Production untouched). PR #60 (5420adf) — `ACTION=status` shows API copies + memory.
- **Runs:** QA refresh 48050918133 ✅ (release 20261208T113339Z-12eeefb67304). Deploy 48051385606 ✅ `DEPLOYED 20261208T113632Z-3d64129140de`, no migrations, backup `hatly-prod-20261208T113900Z.dump` (sha256 cbe26715fa5e…) + uploads (907 files), drill restore OK. Rollback: `ACTION=rollback RELEASE=20261207T170026Z-ba37d531b7eb`. Status 48052154892: `Running 3 API copies`, backend 393 MiB / 2.5 GiB.
- **Multi-copy safety reviewed:** dispatch (Redis lock), transfer expiry + price confirmation (advisory locks), outbox / admin push / ops alerts / marketing / reports / attachment retention (FOR UPDATE SKIP LOCKED), change-feed prune (DB state), metrics (per-process instance id, additive), throttler (Redis). Only per-copy state: 30 s staff-MFA enrolment cache (login check reads the DB).
- **Owner follow-ups:** drivers are the real limit on order volume (10 test drivers fell behind from ~500 active customers); real-world planning ~2–3 deliveries per driver per hour. Off-host backup still NOT configured.
### 2026-12-09 — signed iOS build of the customer app (prepared, not run), by Claude
- Owner requests 2026-12-09: a signed App Store build on GitHub (repo temporarily public), customer app only, signed with another person's approved Apple account; no iOS QA app (no iPhone to test it); same app as the latest Android Production build (customer 1.6.0+43, `75407f5`); in-app map and push on iPhone too. `ios-build.yml` now makes an App Store-signed `.ipa` for `com.hatly.customer` (Codemagic CLI tools 0.73.2 + App Store Connect API key) from `source_ref` (default `75407f5`), with push (Firebase plist secret) and the Google map (iOS key secret) when their secrets exist; optional TestFlight upload.
- Checked: OpenStreetMap picker works on iOS without a key and the Google map is not shown (owner); the voucher app link is retired (PD-022 C: QR scanned in the app). Transfer-app buttons on iPhone now open each app's App Store page (IDs from the owner: InstaPay, Ana Vodafone, Orange Egypt, My Etisalat; WE Pay still a search) — Android unchanged. Because of that app change the iOS build uses `main` (= Android Production 1.6.0+43 + #57 + these links), not `75407f5`.
- Blocked on: the account holder's and owner's steps (docs/launch/IOS_RELEASE_TRACK.md §2a A–E), the exposure-audit cleanup (ops-log branch, Production ops run logs) before going public. No build has run; nothing uploaded.

### 2026-12-07 21:35 UTC — Production app builds: customer 1.6.0+43 (Play bundle), driver 1.3.0+32, first iOS build (unsigned), by Claude
- Owner request 2026-12-07: Production apps + Play bundle + iOS readiness. PR #55 squash 75407f5: versions customer 1.5.0+42 → 1.6.0+43, driver 1.2.7+31 → 1.3.0+32; new manual workflow `ios-build.yml` (unsigned customer iOS archive, no secrets). CI 47921… path-selected: customer + driver app jobs green. Repo public for the window (owner), exposure audit GO earlier the same day.
- Customer run 47921913692: upload-key signed (cert SHA-256 6E:9D:CF:06:…:3D:4E:A8); `hatly-customer-1.6.0+43.aab` sha256 1682b6c1…38ab51 (artifact, 30 days); APK on pre-release `customer-app-v1.6.0-b43-run47921913692`. Push on.
- Driver run 47921919181: upload-key signed; `hatly-driver-1.3.0+32.apk` sha256 d7a892af…5343ec on pre-release `driver-app-v1.3.0-b32-run47921919181` (direct distribution); .aab as artifact.
- iOS run 47921923929: `com.hatly.customer` 1.6.0 (43) archive builds on macOS; UNSIGNED (Apple account under review). Next: Team ID → `DEVELOPMENT_TEAM`, App Store Connect record, sign + upload from Xcode (IOS_RELEASE_TRACK.md P1–P4). The driver app has no iOS project yet.
- Not yet: Play upload (owner) → then `record-upload` in RELEASE_UPLOAD_LOG.tsv and Admin → Settings → Latest customer app build = 43 once installable. Not tagged `approved-*` (no recorded UAT on these builds).

### 2026-12-07 17:05 UTC — Production + QA: who pays a discount, Buy X get Y, pickup per store, driver cash limits, store WhatsApp messages (PD-027), by Claude
- PR #53 squash-merged as 694121f (owner go-ahead 2026-12-07 for the full SDLC). Migration `OfferFundingDriverOps1700012500000` (125 → 126): offer `funded_by` / store %, Buy X get Y fields, segment store parts (`store_paid_discount_minor`, `store_share_owed_minor`, check constraint added NOT VALID then validated), per-store `picked_up_at`, branch phones with a WhatsApp flag.
- Rules recorded in docs/PRODUCT_DECISIONS.md PD-027 (A–G). Existing offers stay Hatly-paid (no backdating); new offers default to store-paid. Driver cash warning/cap = net amount owed to Hatly + cash float out + unpaid closings + expected commission on active cash orders (never order value). Pickup marks are cleared when an order moves to another driver.
- Checks: CI run 47871676595 all green (backend unit + build, integration, dashboard, driver app, customer app). Local full backend E2E: 109/122 files pass; the new suite 182 (8 tests) and the updated 115 pass; the 12 other failing files (70, 81, 84, 90, 105, 107, 110, 111, 116, 129, 134, 136) fail the same way on the previous main c8a26da — older test drift, not this change.
- Deploy run 47873374254: release `20261207T170026Z-ba37d531b7eb`; backup `hatly-prod-20261207T170258Z.dump` + uploads, drill OK (off-site still NOT configured); migration applied; health 200 / admin 307; 0 backend errors. Rollback reference: `20261206T230703Z-e807fae60e01`.
- QA refresh run 47874364537 PASS (release `20261207T170509Z-828c8b4c53e3`, migration 126 applied to QA only).
- QA APKs run 47877298988 (main 694121f, upload-key signed, repo public for the build only): pre-releases `driver-qa-v1.2.7-b31-run47877298988` (hatly-driver-QA-1.2.7+31.apk) and `customer-qa-v1.5.0-b42-run47877298988` (hatly-customer-QA-1.5.0+42.apk), both against QA. Version numbers were not raised in this iteration: the Production driver/customer builds need a version bump before their release. Exposure audit before the window: GO (no secrets or customer data).
- Open for the owner: S10 (store-paid discounts lower the store sales figure used in reports — confirm); whether pickup marks should survive a driver change (default: cleared); "حاتلي" spelling remains on a few other admin pages; driver app texts are inline, not in translation files. Production deploy runs do not wait for an approval (no required reviewer on the `production` environment). Not yet tagged `approved-*` (waits for owner UAT).

### 2026-12-06 23:15 UTC — Production + QA: Hema Crepe and Santorini Cafe menus, new Tarweqa menu, long-distance circle on the Zones map, by Claude
- PR #51 (2e0381a). Data migration `MenusHemaSantoriniTarweqa1700012400000` (124 → 125), no schema change. It uses the house pattern: English + Arabic names; a required Size / Cheese / Flavor / Type group whose first choice is the item price; optional Extras; free "Without …" removables; menu order.
  - Hema Crepe: 8 categories, 59 items.
  - Santorini Cafe: 11 categories, 65 items. Skipped: "New Santorini" (no price) and the three Oreo items (printed price 0).
  - Tarweqa: 76 → 70 items in 9 categories. New prices; crepes gain Small; burgers gain Triple; new "Mixed Pizza" category; 11 new items; 17 items no longer printed are soft-deleted; "Tarweqa Beef/Chicken Burger" renamed "Super Beef/Chicken Burger". Removed choices are dropped from open carts.
  - The migration `down()` restores Tarweqa from a snapshot and removes the two new menus. It would also undo admin edits made to those items afterwards.
- The Zones map draws a dashed purple circle around each hub where the long-distance rate starts: "Full rate up to" (3 km road) ÷ 1.3 ≈ 2.3 km straight line. It has a hover label and a layer toggle, and appears only while the long-distance rate is set.
- Deploy run 47714207854 (release `20261206T230703Z-e807fae60e01`; backup + drill OK; health OK; 0 backend errors). Rollback reference: `20261206T215054Z-3e4df4d39d48`. Verified by `menus` report run 47714685464: 59 / 65 / 70 items.
- QA refresh run 47714743049 PASS (release `20261206T231207Z-4109bc5ed1e0`). Server + admin panel only; no app build.
- Item photos for the three stores are still to be uploaded.

### 2026-12-06 22:05 UTC — Production + QA: lower rate for long distances (PD-026 option A), zones map fee hover, village fees, by Claude
- PR #48 (dd4f0ae): distance fee = first "Full rate up to" km (blank = 3 km) × price per 100 m + the rest × "Long-distance price per 100 m"; at least the minimum; at most an optional maximum (blank = none; refused below the minimum). Admin Settings → Delivery fees: formula box + hints with examples; Zones map hover shows distance from the hub and fee by distance (store at the hub). Server + admin panel only; no app change.
- Migration `LongDistanceRateVillageFees1700012300000` (123 → 124): long-distance price 0.40 EGP / 100 m; the "fee for this area" of the 54 villages beyond 3 km set to the owner's option A table. Deploy run 47706389211 (release `20261206T215054Z-3e4df4d39d48`, backup + drill OK). Verified by run 47707065050: 54 / 54 fees match. Rollback reference: `20261206T184953Z-7e9742d292e8` (migration `down()` restores the previous fees and removes the rate).
- QA refresh run 47707325636 PASS (release `20261206T220019Z-c61310484372`; QA-only set-up needs redoing).
- `service-areas` report now lists every REGISTERED_VENDOR_* pricing setting.

### 2026-12-06 18:55 UTC — Production: admin Zones map + drawn zone outlines, by Claude
- PR #45 (c3a87ca): admin "Zones map" page (button on Delivery Zones) — service area centre + radius, hub + free radius, village centre points and drawn zone outlines, with overlap / self-crossing / village-outside-outline warnings. Outlines are guidance only (fees, serviceability and zone choice unchanged). API: `GET /admin/delivery-zones/outlines`, `PUT /admin/delivery-zones/outline` (MANAGE_SERVICE_AREAS). Code review: 7 findings, all fixed.
- Migration `DeliveryZoneOutlines1700012200000` (additive table, 122 → 123). Deploy run 47687633851, release `20261206T184953Z-7e9742d292e8`, health 200; new endpoint answers 401 without a session. Rollback reference: `20261206T181119Z-008d847c7baa`.
- Next (owner): draw the Belbeis zones on Production. Part 3 (customer guidance map) waits for the next customer app version.

### 2026-12-06 18:15 UTC — Production + QA: every live promotion banner, shuffled ties; Tarweqa removable ingredients, Mama Crepe mozzarella extra, by Claude
- PR #42 (9845864): the customer Home carousel shows every live banner (was capped at 10; safety ceiling 50); banners sharing one order number are shuffled on each load. Server only, no new app. Deploy run 47679707384 (release `20261206T173225Z-966330fcad01`, health 200; 21 live banners returned). QA refresh run 47680293459 PASS (QA reset from Production — QA-only set-up needs redoing).
- PR #43 (1b58127): data migration `TarweqaRemovableMamaCrepeExtras1700012100000` (121 → 122). Tarweqa: "Removable Ingredients" on the 11 items whose description lists ingredients (6 burgers, 5 mixed crepes; main meats not removable). Mama Crepe: "Extras → Mozzarella" at 30 EGP (the store's own extra-mozzarella price) on all 25 Crepes + Mixed Crepes items. Deploy run 47683666615 (release `20261206T181119Z-008d847c7baa`, health 200). Verified live: 11 and 25 items. Rollback reference: previous release `20261206T173225Z-966330fcad01`. QA gets the menus at its next refresh.

### 2026-12-06 00:35 UTC — Production + QA: customer update prompt, option value order, village drag sorting, photo counts (PD-025), by Claude
- PR #39 (3044f63): customer app 1.5.0+42 update prompt + admin settings; deploy run 47585202892 (no migrations). Customer app 1.5.0+42 build run 47585215544: upload-key signed, push yes, AAB `customer-app-1.5.0+42-aab` (sha256 025d4296…), APK release `customer-app-v1.5.0-b42-run47585215544`. Not uploaded to Play (owner).
- PR #40 (a306220): option value order (migration OptionValueOrder1700012000000, 120 → 121), multi-select drag sorting, village grip, photo counts. Deploy run 47586589873 (backup + drill OK, health 200). QA refresh run 47586903399 PASS (QA reset from Production — QA-only set-up needs redoing).
- Verified live: Hawawshi sizes S → M → L; Koshary extras identical on every item (A→Z, because only 4 of that store's 35 items have a description).
- Owner to do: after 1.5.0+42 is live on Play, set Admin → Settings → Latest customer app build = 42.

### 2026-12-05 23:35 UTC — PRODUCTION RELEASE: server + admin panel, phone push on, customer 1.4.9+41 and driver 1.2.7+31, by Claude
- Owner go-live (chat, 2026-12-05). Approved source `6bd74a0a806fd7c136f6e52e5e364f1fec123c52` (main after PR #37). The tag `approved-2026-12-05` could not be pushed (the session's GitHub proxy refuses tag writes) — owner may add it on that SHA.
- Phone push (Production only; QA stays without push, owner decision 2026-12-06): Firebase project `hatly-production-5791a`; `push-check` run 47579356258 PASS, `push-on` run 47579429056 PASS (backup of `.env.production`, health OK, live backend push on). Secrets: `GOOGLE_SERVICES_JSON`, `DRIVER_GOOGLE_SERVICES_JSON`, `PROD_FCM_SERVICE_ACCOUNT_JSON`.
- Deploy run 47581429122: release `20261205T231540Z-33f408598eb2`; backup `hatly-prod-20261205T231810Z.dump` + restore drill OK; 9 migrations applied (111 → 120: InvalidateBlockedSessions … DistanceFeeHubCreditVouchersZoneScope); API ready 200, admin 200. Rollback reference: previous release `20261201T180953Z-293f6f746a21` (migrations are additive; never reverted).
- Customer app 1.4.9+41 (run 47581800628): upload-key signed, push yes, AAB artifact `customer-app-1.4.9+41-aab` (sha256 c53f7abf…), APK release `customer-app-v1.4.9-b41-run47581800628`. Not uploaded to Play — the owner uploads.
- Driver app 1.2.7+31 (run 47581802730): upload-key signed, push yes, APK release `driver-app-v1.2.7-b31-run47581802730` (sha256 8b0b2aaf…).
- Open: owner device smoke test (sign in, order, status push on phone); Google Maps still off; QA needs its test set-up again after the refreshes.

### 2026-12-05 — distance fee with hub, Hatly credit vouchers, zone-limited deals, village list (PD-024): QA candidate ready, by Claude
- Owner decisions 2026-12-05 (PD-024 A–D). PR #28 merged as `2b94e69` (CI green; one fix: the per-km surcharge column is bigint like every money column).
- Changes:
  - **Fee:** one formula for every order — max(minimum, distance × rate) + far-store surcharge (hub, free radius, EGP/km on the service area) + extra-store fees; Hatly/Wasally × multiplier. Customer point: pin → village centre → zone fee (fallback).
  - **Hatly credit vouchers:** separate expiring balance (`hatly_credit_entries`), used across orders before the wallet; not for Hatly/Wasally, pickup or unpriced orders; refunds external → wallet → credit. Amount locked once given; pausing the deal stops its credit.
  - **Zone-limited deals:** whole zones and/or villages.
  - **Customer app 1.4.5+37:** one searchable village list; credit and far-store charge shown at checkout, My vouchers, order details and the success screen.
- Migration (additive): `1700011900000-DistanceFeeHubCreditVouchersZoneScope` — applied on QA by `qa-refresh` run 47555454967 (ops-request `bb5a8e7`). **Pending on Production.**
- QA app: release `customer-qa-v1.4.5-b37-run47555464225` (`hatly-customer-QA-1.4.5+37.apk`, run 47555464225).
- Verified locally: backend unit 2,557, integration 321, e2e 180 (3/3), dashboard tsc + unit, Flutter 1,274 — all pass. Reviews: business-rules-guard + code review, fixes applied.
- Known limits / owner questions: failed-delivery refunds do not return credit automatically; credit spend does not count toward a deal's budget; pausing freezes held credit (owner to confirm).
- Owner to set before UAT: village centre points, hub + free radius + EGP/km per service area, check rate and minimum fee. UAT: pending.

### 2026-12-05 — HOTFIX: restaurants sector looked empty, by Claude
- Owner report: the Restaurants sector showed the "Tell Hatly what you need…" card although it has 8 restaurants (visible in featured / new stores).
- Cause (customer app, since PD-021): "Highest rated" lists only stores with 5+ ratings (confirmed rule) and "Offers" only stores with an active offer. No store qualifies yet, so the list was empty and the app showed the empty-sector invite. The server lists all 8 restaurants (checked on QA and Production, by location and by delivery zone). The same thing hid the items of a store sorted by "Highest rated" behind the "store has no items" card.
- Fix: an empty list under a narrowing sort or filter says "No matches" with a "Show all stores" button; a store with items never shows the no-items card. Customer app 1.4.4+36. Server unchanged.
- Production customers keep the old behaviour until the new app is released (owner's go).

### 2026-12-05 — display orders and Hatly Service from a store with no items (PD-023): QA candidate in progress, by Claude
- Owner request 2026-12-05 (PD-023 A–E). Branch `iteration/2026-12-05-sorting-and-store-hatly` from `61c4fdf`.
- Changes:
  - **Zones:** ↑ / ↓ arrows for the neighborhoods / villages in the zone form; customers see that order.
  - **Option groups:** ↑ / ↓ arrows in the admin item editor (`PUT /admin/products/:id/options/order`); the item page, the admin list and the menu export follow it.
  - **Store item list:** the default is the admin menu, category by category (it used to mix the categories). The customer sort button reads "Store's menu"; "Newest" is now a real newest-first sort.
  - **Empty store → Hatly Service:** From = the store's location, To = the delivery address (changeable at checkout); no From/To step.
- Store list: unchanged (newest first); an admin store order is an open option for the owner.
- Migration (additive, QA first): `1700011800000-ZoneAreaOrderAndOptionGroupOrder` adds `delivery_zones.area_order` and `product_options.sort_order`, both backfilled from today's order.
- Verified locally:
  - backend: 2,543 unit tests, 321 integration tests, e2e 42/82/99/135/146 and the new 179;
  - customer app: full test suite (1,270);
  - dashboard: typecheck and 77 unit tests.
- Apps: customer 1.4.3+35; driver unchanged (1.2.7+31).

### 2026-12-05 — PD-022 results
- PR #25 merged to `main` as `61c4fdf`, after CI passed.
- QA refresh: release `20261204T182050Z-72e886c25d2a`; migration `1700011700000` applied.
- Customer QA APK `customer-qa-v1.4.2-b34-run47396883796` (`hatly-customer-QA-1.4.2+34.apk`). Driver unchanged.
- UAT cases DV-01..DV-11 (UAT sheet v9).

### 2026-12-05 — discounts and vouchers revamp (PD-022): QA candidate in progress, by Claude
- Owner decisions 2026-12-05 (PD-022 A–E). Branch `iteration/2026-12-05-discounts-vouchers-revamp` from `c95c6eb`.
- Changes:
  - **Menu:** a "Discounts" group (Store offers, Codes & deals, Vouchers, Results & alerts) and a "Messages & campaigns" group.
  - **Store discounts:** these are made only in Store offers; existing promotions for chosen stores keep working.
  - **Delivery-fee store offer:** shown disabled. A new branch checkbox "has its own drivers" is off by default and changes nothing yet.
  - **Voucher pools:** each pool has a required size. The automatic channel, "Show next code" and pre-made batches all take from the same pool.
  - **Customer app:** a QR scanner in My vouchers. The QR now holds the plain code.
  - **Results & alerts:** one page, and the old links redirect.
  - **Campaigns:** can switch codes, deals and vouchers on and off on their dates.
- Fixed in passing:
  - Editing a promotion returned a garbled reply. The screen reloads the list, so nobody saw it.
  - A shown voucher code typed straight into checkout skipped the "one per customer and per phone" checks. These were checked only in My vouchers; they now apply at checkout too.
- Rule for the owner to confirm: a welcome-pool code shown on screen goes to new customers only (no delivered order yet).
- Verified locally:
  - backend: 2,543 unit tests, 321 integration tests, e2e 124/157/172–175/178;
  - customer app: full test suite;
  - dashboard: typecheck and 77 unit tests.
- The customer-app camera scanner is checked only by the CI build: there is no Android SDK here.
- Migration (additive, QA first): `1700011700000-BranchOwnDriversAndCampaignPromotions`. It adds `vendor_branches.has_own_drivers` (default false) and campaign item type `PROMOTION`.
- Apps:
  - customer 1.4.2+34 (camera permission added, asked only on "Scan"). The Play Data safety form needs no change: images are not collected or shared.
  - driver unchanged (1.2.7+31).

### 2026-12-04 — PD-021 results
- PR #24 merged to `main` as `c95c6eb`, after CI passed.
- QA refresh: `ccdfd39`, release `20261204T162724Z-26e3de873c7b`, migrations up to `1700011600000`.
- QA APKs (run 47376748147): `customer-qa-v1.4.1-b33-run47376748147` and `driver-qa-v1.2.7-b31-run47376748147`.
- Owner UAT: in progress on the clean UAT sheet (round 2, 4 Dec).

### 2026-12-04 — vouchers on screen, phone per account type, dispatch zone rule (PD-021): QA candidate, by Claude
- Owner request (2026-12-04, round 2) + answers the same day. Branch `iteration/2026-12-04-vouchers-accounts-dispatch`. Decisions recorded in PD-021 A–F.
- Changes: voucher QR shown on screen (one scan, 15-minute timeout, one voucher per customer/phone per deal; print sheet removed); a phone is unique per account type (customer / driver / dashboard); item screen bottom bar; stores with no items and empty sectors invite to Hatly Service (bubble hidden on empty stores); dispatch "one delivery zone per driver" + 1.5 km "on the way" (both settings, OFF by default), Operations "assign anyway" and over-capacity (6/5).
- Migrations (additive, QA first): `1700011500000-VoucherOnScreenQr`, `1700011600000-PhoneUniquePerAccountKind`. The dispatch settings need no migration (unset = off / 1500 m).
- Apps: customer 1.4.1+33, driver 1.2.7+31 (forgot password names the account type; older driver apps still work: an unnamed request covers customer and driver accounts only).
- Analysis for the owner (not built): one job per marketing screen, six decisions — https://claude.ai/artifact/6Gd9vNAqsWtBcjCGrcVEcZ.
- Verified locally: backend 2,543 unit tests; e2e 172–177 and dispatch 140/141/151/152; customer app tests; dashboard typecheck. PR, CI, QA refresh and QA APK results are added when they exist.

### 2026-12-04 — promotions hardened (PD-020), phases 1–3: QA candidate, by Claude
- Owner request: phase 1 (safety), phase 2 (unique codes, QR vouchers, deals at checkout), phase 3 (welcome vouchers, fraud alerts, campaign board), then QA. Branch `iteration/2026-12-04-promotions-hardening` (includes PR #21 CRUD fixes and PR #22 cleanup).
- Migrations (additive, QA first): `1700011100000`, `1700011200000-PromotionsSafety`, `1700011300000`, `1700011400000-PromotionsWelcomeAndAlerts`. Once Voucher promotions exist, rolling back `1700011300000` fails by design — roll back by restoring the backup.
- Apps: customer 1.4.0+32 (deals, My vouchers, `/v/<code>` links, sends a device id → Play Data safety must declare "Device or other IDs" before the Production upload), driver 1.2.6+30.
- Before Production: set `TRUST_PROXY` on QA/Production so the per-network guessing limit sees real addresses; owner questions open in PD-020.
- Verified locally: backend 2,537 unit tests, promotions/checkout/authorization e2e 109/109, customer app 1,250 tests, driver app 126, dashboard typecheck + 77 unit tests. PR, CI, QA refresh and QA APK results are added below when done.

### 2026-11-30 — Backend ESLint (owner: "go"), by Claude
- `apps/backend/eslint.config.mjs`: ESLint 9 + typescript-eslint with type information. **Errors only for real bugs** (floating or misused promises, awaiting non-promises, unreachable code, duplicate keys, self-assignment); everything else is a warning. CI backend job gains "Lint (bugs only)" (`--quiet`); Claude's turn-end check runs it too.
- First run on 1,029 files: no floating promises; 244 redundant type assertions removed automatically (type-only, no runtime change); the unreachable block in `ad-hoc-purchase-record.service.ts` is intentional (VN-09) and is now marked as such; test-only patterns allowed in tests. Result: 0 errors, 27,802 warnings (mostly untyped `any` data) to reduce over time.
- Verified locally: backend typecheck, 176 suites / 2,515 unit tests passed, `nest build` OK.

### 2026-11-30 — dart format of the customer and driver apps (PR #11), by Claude
- Owner approved: one formatting pass with `dart format` using Flutter 3.47.3 (the version in ci.yml) plus `dart fix` braces; no behaviour change. Analyzer 0 errors (infos customer 45 → 34, driver 15 → 12).
- PR #11 CI: customer app and driver app jobs (analyze + tests) passed; merged to `main` (`6621041`). Nothing built, deployed or published.
- `.git-blame-ignore-revs` lists the formatting commit; `.claude/` format-on-edit hook uses Flutter 3.47.3; turn-end checks now match CI (backend + dashboard `tsc`, dashboard unit tests, app analyzer). The backend has no ESLint configuration (noted; CI does not lint it).
- Environment for Claude sessions: "BoyofKay projects" (allows `cdn.sheetjs.com` for the `xlsx` package; setup script installs npm packages, Flutter 3.47.3 and the app packages).

### 2026-11-30 — Claude Code automation (`.claude/`), by Claude
- Owner request: apply Claude Code hooks, skills, reviewers per project. Branch `iteration/2026-11-30-claude-automation` (config only; nothing built, deployed or published).
- **Guard hook** (`.claude/hooks/guard.py`, runs before every tool call): visibility changes blocked; pushes to `app-build`, `driver-app-build`, `ops-request`, dispatch of `production-ops` / app-build / QA-APK workflows, `migration:run|revert`, remote branch deletion, edits of `ops/REQUEST`, `deploy/production/`, existing migrations and the finance/payments/wallet/driver-cash-remainder/delivery-fee/business-config modules ask the owner first; force-push blocked.
- **Turn-end checks** (`.claude/hooks/stop_checks.py`): related backend Jest tests + ESLint for changed backend files, dashboard `tsc`, `dart analyze` for changed customer/driver app files; they skip until `npm ci` / `flutter pub get` have been run.
- **Skill** `/hatly-iteration` (the 8-step SDLC above) and read-only reviewers `business-rules-guard` (docs/PRODUCT_DECISIONS.md), `bilingual-ux-reviewer` (Arabic RTL / English) and `exposure-auditor` (before a public window).
### 2026-12-01 18:12 UTC — admin menu drag to sort + option Edit: QA then Production, by Claude
- Owner request: drag to sort menu categories and products (grip ⠿ + ▲/▼), option "Price" → "Edit" (English + Arabic name + price). PR #17 (CI green incl. real-PostgreSQL tests), with PR #16 (manual app builds) merged in the same window.
- QA: run 46710470769, release `20261201T180432Z-69bd9b1d6ada`, migration `1700011000000-ProductSortOrder` applied, new endpoints answer 401 unauthenticated, a real store menu loads.
- **Production**: run 46711500213, release `20261201T180953Z-293f6f746a21` from `main` 3b0ab8a. Backup `hatly-prod-20261201T181218Z.dump` + restore drill OK; migration `1700011000000` applied (additive `products.sort_order` default 0 — menus unchanged until reordered); `/health/ready` 200, admin 307, 0 backend errors, menu endpoint 200. **Rollback:** `ACTION=rollback RELEASE=20261129T233823Z-fd4477bc4aca` (the extra column is harmless to the old release).
- Owner UAT pending: reorder a menu and edit an option on admin.hatly.dev / QA.

### 2026-11-30 — CI/CD standardised: app builds by hand only, upload key required, by Claude
- `customer-app-build`, `driver-app-build`, `hatly-qa-apks`: started only by **Run workflow** (no push trigger); each fails unless signed with the upload key (input on by default). `app-build` / `driver-app-build` branches are no longer used — owner may delete them. docs/launch/CICD_AND_BRANCHES_2026-11-30.md updated: launch brief §5–§6 done except archive tags for the five review branches (owner's choice).
- Launch brief status: §2 QA environment + QA apps **done**; §4 Customer Play bundle **done** (1.3.5+30, upload-signed; Play upload = owner); §5–§6 **done**.

### 2026-11-30 18:02 UTC — first builds signed with the upload key, by Claude
- Source `main` 0fa4cc9d7af43a8300481f0ea7c1ac56637dbfcf. Every file verified by the agent: signing certificate SHA-256 `6E:9D:CF:06:…:3C:3D:4E:A8` (CN=amr rezk, O=hatly) = the upload key.
- **Customer Play bundle** `hatly-customer-1.3.5+30.aab` (run 46477946544, artifact `customer-app-1.3.5+30-aab`, expires 2026-12-30), sha256 `1c3da99a…09ba50`; package `dev.hatly.customer`, version code 30 (> Play's highest, 12 = 1.0.0 in production + closed testing "alpha"). In-app map: ON. Push notifications: off (no google-services secret; Production push is not configured either). **Not uploaded to Play** — owner's step (Internal testing draft first).
- Customer APK `customer-app-v1.3.5-b30-run46477946544`; driver APK `driver-app-v1.2.5-b29-run46477954162` (driver not on Play; same key); QA APKs `customer-qa-…`/`driver-qa-…-run46477960983`. One-time uninstall needed on phones holding earlier debug-signed builds; later updates install over.

### 2026-11-30 — Android upload key moved into GitHub, by Claude (owner + family performed the steps)
- Owner added the repository secrets `ANDROID_UPLOAD_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD` (values never left the owner's devices / GitHub; not seen by the agent). Source keystore: `hatly-upload.jks`, 2756 bytes, created 2026-10-19 on the Mac.
- Upload certificate SHA-256 (public; read on the Mac with openssl): `6E:9D:CF:06:3C:51:F2:BA:39:3E:29:55:4F:6F:43:2A:58:16:00:42:13:73:DD:BA:B4:BF:72:5C:3C:3D:4E:A8`.
- Play **app-signing** (deployment) certificate, from the owner's Play Console download (2026-11-30): SHA-256 `C3:E7:B4:BF:18:3E:A6:51:B3:C7:84:71:9D:73:F4:85:D2:F5:22:B8:D1:C8:21:EC:D6:1E:FF:A6:B2:FA:AE:DC` (Google-held, valid to 2056). Play-installed apps carry this one → add it to the Google Maps Android key restriction and Firebase (package `dev.hatly.customer`). The download had no upload certificate; the first Play upload verifies the upload key (a wrong key is rejected at upload).
- Open: (1) compare with Play Console → App integrity → Upload key certificate (customer app); (2) highest uploaded version code; (3) driver app: NOT on Play (owner, 2026-11-30) → driver builds use this same upload key (no `DRIVER_*` secrets needed); (4) first signed build must report this fingerprint; (5) offline backups of the keystore + its four lines.

### 2026-11-30 — branches consolidated on `main`; QA look (banner + icons), by Claude
- Owner set the GitHub default branch to `main` and deleted 23 branches fully contained in `main` (verified by ancestry before and after). Remaining: `main`, `ops-request`, `ops-log`, `app-build`, `driver-app-build` + five "review" branches with older unique work, kept on purpose: `feature/register-release-1` (1 old commit: Zone → Neighborhood/Village, customer 1.1.0+7, later redone in `main`), `feature/profile-shift-brand-20261123`, `feature/ux-polish-shift-favorites-20261123`, `fix/delivery-zones-neighborhoods-20261123`, `wip/customer-app-settings-locale`. Archive tags could not be created from the Claude session (proxy policy).
- QA look (owner request): the dashboard on `sales.hatly.dev` shows a purple bilingual QA bar on every page (login included), a purple screen frame and "[QA]" in the tab title; Production shows nothing (decided by the address). QA app builds get a purple launcher icon with a yellow "QA" strip (`tools/make_qa_icons.py`); real builds keep the real icon. Takes effect on QA at the next `qa-refresh` and the next QA APK build.

### 2026-11-29 23:38 UTC — Production DEPLOYED (owner "go"); QA refreshed; QA apps built, by Claude
- **Production**: release `20261129T233823Z-fd4477bc4aca` from `main` 94fcfb94442800514adc7cf9d0fd06620d365e1a (run 46324394011). Migrations: none pending (110 applied). Backup before switch `hatly-prod-20261129T233838Z.dump` + uploads tar, restore drill OK (113 tables, 23 users). Smoke: `/health` → `release` + `environment: production`, `/health/ready` 200, admin 307, `/privacy` 200, 0 backend errors. **Rollback:** `ACTION=rollback` `RELEASE=20261129T210424Z-f0020e702508`.
- **QA** (run 46321804619, `main` 3fe6a2a): release `20261129T231013Z-6740aacec4ee`, `environment: qa`; Sales snapshot `/opt/hatly-staging/backups/sales-20261129T231022Z.*`; Production backup `hatly-prod-20261129T231235Z.dump` restored + isolated (5 browser push subscriptions + 17 pending messages removed, 0 real staff phones left); Production unaffected.
- **QA APKs** (run 46322606091, `main` 94fcfb9): `dev.hatly.customer.qa` 1.3.5+30 and `com.hatly.driver.qa` 1.2.5+29 (GitHub pre-releases `customer-qa-v1.3.5-b30-run46322606091`, `driver-qa-v1.2.5-b29-run46322606091`). **Debug-signed** (upload key not in GitHub yet). Device UAT: pending (owner).
- Fixed on the way: Android `buildFeatures.resValues` (PR #7) — the QA app name broke Gradle configuration for every build, Production included.
- Branches: owner approved the cutover. This session cannot change repository settings, push tags or delete branches (proxy policy) → owner steps in docs/launch/CICD_AND_BRANCHES_2026-11-30.md §3. The 4 "review" branches stay until an `archive/*` tag exists.
- Off-site backups: still NOT CONFIGURED.

### 2026-11-30 01:00 (Cairo) — launch decision table (brief §7), by Claude
| Area | Status | Evidence | Remaining action | Owner |
|---|---|---|---|---|
| OVH capacity & health | Ready | inspect run 46312390661: 6 vCPU, 11 GiB (9.7 free), 78 GB free, load ≈0.1, no swap | optional: add 2–4 GB swap | Claude (on approval) |
| Edge / routing | Ready | edge-move run 46316065454: `hatly-edge` owns 80/443; prod via Cloudflare 200/307; origin 403 | `/health` release label goes live with the next deploy | Claude |
| Off-host backup & restore | **Not ready** | backups on-host only; `off-site: NOT CONFIGURED` | owner OK for OVH Object Storage + access key → nightly encrypted copy + restore test | Owner, then Claude |
| Clean Production data | **Done** | rehearsal 46319226233, dry run 46319787951, apply 46319883309; restore point `hatly-prod-20261129T224925Z.dump` | owner spot-check (done: "looks good"); stock count where tracked | Owner |
| QA isolation | Ready to run | `iteration/2026-11-30-qa-environment` (qa-refresh, qa-isolate.sql tested) | one public window: `ACTION=qa-refresh` | Claude (window from owner) |
| Four-app side-by-side test | Pending | QA package ids `.qa`, manual QA workflow | build QA APKs (after keys, for a stable signature) and run the brief's acceptance test | Owner + Claude |
| Customer Play AAB | **Blocked** | all CI builds debug-signed | upload-key secrets in GitHub + highest Play version code → `play_bundle` build, fingerprint check | Owner (keys), Claude (build) |
| Driver readiness | Pending | 1.2.5+29 debug-signed APK | rebuild signed once keys exist (direct APK distribution) | Claude |
| Play track eligibility | Unknown | Closed Testing track exists (handoff §5) | owner checks Console: production access, reviewer login (Google Play Reviewer account kept), declarations | Owner |
| Rollback | Ready | 3 releases on disk; `ACTION=rollback`; edge-rollback; pre-cleanup dump | — | — |
| CI/CD | Improved (in PR) | one run per change, path-selected jobs | merge the iteration PR in the next window; owner approves default branch → `main` and branch deletions (docs/launch/CICD_AND_BRANCHES_2026-11-30.md) | Owner + Claude |

States: **ready for QA** after qa-refresh · **AAB ready for upload** after keys + signed build · **ready to open live ordering** after off-host backup + owner go · **available on Google Play** after the owner's Console rollout.
First post-launch checks (Claude, first 48 h, on request): orders placed/accepted/delivered, dispatch alerts, uploads, notifications (once FCM is configured), settlement balances; owner monitors the admin alarm banner.
### 2026-11-29 22:49 UTC — Production cleanup APPLIED (owner approved), by Claude
- Dry run 46319787951 matched the rehearsal exactly (no drift); apply run 46319883309 committed. Backup taken first: `hatly-prod-20261129T224925Z.dump` (sha256 5faf3e663d4c…) + `hatly-prod-uploads-20261129T224926Z.tar.gz` (198 files) — on-host only (off-host NOT configured): this is the restore point.
- Removed: 93 test orders, 1 unlisted driver, 154 financial events, 35 loyalty movements, 14 shifts, all test settlement periods, and (owner decision) the 6 unlisted customers (…1249, …2505, …2688, …3390, …4170, …8401: sign-in off, phone freed, rows kept as deleted). Kept: Super Admin, 2 test drivers (off duty), 13 test customers. 25 protected tables (catalog, media, banners, sectors, zones incl. centre points, branch locations, settings incl. route default points, offers) verified unchanged before commit. API ready 200, admin 307 after.
- Owner to verify: Admin (orders empty, 2 drivers, stores/menus), Customer app with a kept account; stock count in the dashboard where stock is tracked.
### 2026-11-29 22:42 UTC — Production cleanup REHEARSAL passed (disposable restore), by Claude
- Run 46319226233 (`ACTION=rehearsal`, PR #4 merged as e8e3678). Fresh verified Production backup `hatly-prod-20261129T224206Z.dump` (sha256 0bf14d04a860…, 113 table sections) + uploads `hatly-prod-uploads-20261129T224207Z.tar.gz` (198 files), restored into `hatly_rehearsal` on the STAGING database server, cleaned, re-run (safe retry), checked, dropped. Production only read.
- Result on the copy: orders 93→0; drivers 3→2 (the owner's two kept); driver shifts 14→0; settlement periods 6→0; financial events 154→0 (ledger receivable 126,674 / payable 343,750 minor → 0; all were test-order/driver related); loyalty movements 35→0; customers 19→19. 25 protected tables unchanged (vendors 43, branches 42, products 669, options/values, media, banners 7, sectors 14, zones 87, settings 29, offers); kept accounts unchanged; product media references intact (16/16).
- Keep list (16 entries, role + last 4 digits) resolved 1:1. NEEDS OWNER DECISION: 6 customers not on the list (…1249, …3390 [1 order], …2505, …8401, …2688, …4170) — kept by the script.
- Old script would have failed today on the newer shift/promotion tables; fixed and covered by E2E 147.
- Pending for the real cleanup: owner approval, maintenance window with ordering paused, fresh backup, same script with the approved keep list, then stock count in the dashboard. Off-host backup still NOT configured.
### 2026-11-29 22:14 UTC — edge moved out of staging (owner approved), by Claude
- `hatly-edge` (deploy/edge, container `hatly-edge-caddy-1`) now owns 80/443; same sites, same certificate volumes, same Cloudflare-only rule. Run 46316065454 (attempt 2; attempt 1 never started — private-repo Actions budget). Checks after ~1 s switch: api 200, admin 307, api-sales 200, sales 307, direct-to-origin 403. `hatly-staging-caddy-1` is stopped (restart=no) and kept: `ACTION=edge-rollback` switches back. Staging compose keeps its Caddy only behind the `legacy-edge` profile.
- Owner decisions: QA = repurpose Sales staging (option a, snapshot its data first). Keep list received (13 test customers, Super Admin, 2 test drivers) — stored outside the repository. Backups: owner asked for laptop copies; recommendation = nightly encrypted off-host (OVH Object Storage) + laptop download from the OVH console (pending owner OK + access key). Upload keystore: owner's brother will move it from the Mac into GitHub secrets (steps given in chat).
- Constraint learned: while private, this repo's Actions budget blocks every run (ops and CI) — production ops need a public window or an Actions budget.
### 2026-11-29 — launch brief §1 baseline (read-only), by Claude
- **Refs:** GitHub default branch is still `feature/register-release-1` (d9837a1, docs-only; its AGENTS.md/CLAUDE.md equal `main`'s). `main` = `feature/uat-fixes-20261127` = `ops-request` = deployed source; `app-build` 6ee3ec3 (customer 1.3.5+30), `driver-app-build` 92524e8 (driver 1.2.5+29). Production release `20261129T210424Z-f0020e702508` (source 92524e8). UAT rounds 5–9 are on Production; owner acceptance is recorded per case in the UAT sheet (claude.ai artifact), not yet tagged `approved-*`.
- **Branches with work not in `main`** (no patch-equivalent there; branched before 2026-11-15, features later redone on another line — need review before any deletion): `feature/profile-shift-brand-20261123` (44), `feature/ux-polish-shift-favorites-20261123` (59), `fix/delivery-zones-neighborhoods-20261123` (49), `wip/customer-app-settings-locale` (7). Every other feature/fix/release branch and `master` is fully contained in `main`. `ops-log` holds the operations logs.
- **OVH host (inspect run 46312390661, redacted log on `ops-log`):** Ubuntu 24.04, 6 vCPU, 11 GiB RAM (≈9.7 GiB free), **no swap**, 96 GB disk 20 % used, inodes 5 %, load ≈0.1. Compose projects: `hatly-prod` (backend, dashboard, postgres 56 MB / 93 orders / 23 users, redis) and `hatly-staging` = Sales (backend, dashboard, postgres 12 MB / 13 orders / 14 users, last order 2026-10-25, redis, **caddy**).
- **Edge risk:** ports 80/443 are owned by `hatly-staging-caddy-1`, which also routes `hatly.dev, www, admin.hatly.dev, api.hatly.dev` to the Production containers over the `hatly-edge` network. Stopping or recreating the staging project takes Production offline. `/opt/hatly-git/Caddyfile` is an unused older edge config.
- **Backups:** local only (`/opt/hatly-prod/backups`, taken at each deploy/migration); **no off-host copy and no off-host tooling installed; no scheduled backup** (only OS timers). Off-host restore: **not available**.
- **Routing proof:** all four hostnames answered, but `/health` was identical for Production and Sales, so the answering backend could not be proven. Fix on `iteration/2026-11-29-launch-readiness`: `/health` reports `release` + `environment`.
- **Android signing:** every CI build so far is **debug-signed** (no upload-key secrets in GitHub) → no CI artifact is Play-eligible, and each APK has a different signature (updates need uninstall). Fix on the iteration branch: the Play bundle now fails closed (`play_bundle` input) and is published only when upload-signed, with its certificate SHA-256 recorded.
- **Public exposure note:** while the repo is public, `ops-log` is public. Logs were scanned: no secrets; one older status log prints the server's egress IPv4 (the host IP is already in repo docs).
