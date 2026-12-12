# iOS release track

## 0. Current plan — iPhone app through a publishing provider (owner decisions 2026-12-11)

> **Bundle ID change (owner, 2026-12-11):** Apple refused to register `com.hatly.customer` ("unavailable"), so the iPhone app is
> **`dev.hatly.customer`**, the same id as the Android app. Android package ids are unchanged. Redo with the new id: the App ID
> (Push Notifications + App Attest), the topic-specific APNs key and its upload to Firebase, the Firebase iOS app and the secret
> `GOOGLE_SERVICE_INFO_PLIST`, the App Store Connect record, and the iOS Google Maps key restriction if that key is used.
> The provider's Team ID is now **required** for every archive (it caused "No Team Found in Archive" on run 48755381956).

**This section overrides everything below where they differ.** Hatly cannot enrol in the Apple Developer Program yet, so a publishing
provider publishes the customer app `dev.hatly.customer` from **his** Apple account. He receives a **compiled archive, never source
code**, and signs, uploads and submits it on his Mac.

| Decision (2026-12-11) | Consequence |
|---|---|
| One iPhone app only: Production `dev.hatly.customer`, one App Store Connect record. No iOS QA app, no iOS QA bundle ID. | QA stays Android + admin panel. iPhone checks: CI compile, automated tests, the archive checks below, then App Review. |
| **No TestFlight**, no testers, no beta period. | Overrides §1.4 and §2a G–H. Main → GitHub Actions → archive + checks → provider signs → upload → App Review → manual public release. |
| The main repository stays the only source. | The archive and the Plan B snapshot are throw-away release outputs; a fix is made on `main` and a new archive is built. |
| The provider is a publisher only. | No access to GitHub, Firebase administration, the server or any Hatly key. He gets the package + `IOS_PROVIDER_GUIDE.md`. |

### A. Plan A — compiled archive (preferred, done)

**Build:** GitHub → Actions → **Customer app iOS build** → Run workflow → `output` = **provider-archive**, `team_id` = the provider's
Team ID (**required**, 10 characters, not a secret; the run stops without it), commit empty (= `main`). About 20 minutes on a
macOS runner (free only while the repository is public).

**What the run does** (`scripts/launch/ios-provider-archive.sh`):
1. Builds the Production app (API `https://api.hatly.dev/api/v1`, channel `customer-ios`) as an Xcode archive **without any Apple
   key**: `flutter build ipa --no-codesign`. Fails unless it uses the iOS 26 SDK or newer.
2. Checks bundle ID, home-screen name, version, `ITSAppUsesNonExemptEncryption = NO`, the privacy manifest, and the Firebase file
   (`GoogleService-Info.plist` for `dev.hatly.customer`).
3. Removes framework headers, then signs the app **to run locally only** (ad-hoc, no Apple identity) **with the push entitlement**
   `aps-environment = production` and the App Attest entitlement (App Check for SMS codes), plus Firebase's URL scheme. Why: an unsigned archive carries no entitlements, so after the provider's re-signing the app would
   have no push. Xcode keeps an archive's entitlements when it re-signs it with the provider's distribution certificate.
4. Moves debug symbols (dSYMs) into a separate **INTERNAL** artifact (kept 30 days). They never go to the provider.
5. Scans the package (`scripts/launch/scan-release-artifact.sh`). The run fails on source files, keys, environment files, dumps, cloud
   tokens, database URLs or the server address. Tested by `scripts/launch/test/scan-release-artifact.test.sh`.
6. Writes `MANIFEST.json` (version, build, commit, entitlements, toolchain, run link, content fingerprint), the zip and its SHA-256.

**Artifacts:** `hatly-ios-provider-<version>` (the zip for the provider, kept 7 days) and `hatly-ios-INTERNAL-dsyms-<version>`
(dSYMs, MANIFEST and the content fingerprint, kept 30 days). Download both and keep them. While the repository is public, any
signed-in GitHub user can download artifacts. The app itself becomes public on the App Store anyway, and the package holds no secret,
but delete the run's artifacts after the handover (run page → Artifacts → delete).

**Handover (owner):** send the zip to the provider, and send its SHA-256 by a **different** channel. The provider follows
`IOS_PROVIDER_GUIDE.md` (also inside the zip).

**Why not "unsigned → his Organizer just works":** Xcode can stop at "No Team Found in Archive" without a Team ID. That is covered
three ways:
- the `team_id` input;
- a one-line PlistBuddy fix in the guide;
- a fallback script, `resign-and-package.sh` (inside the zip), that signs with his certificate and App Store profile using only
  `codesign`, then he uploads with Transporter.

**Checking what he uploads (§16 of the brief):** ask him for the signed `.ipa` before upload. Unzip it, then:
```bash
cd Payload/Hatly.app && find . -type f ! -path '*/_CodeSignature/*' ! -name embedded.mobileprovision -print0 | sort -z | xargs -0 shasum -a 256 > /tmp/ipa.txt
```
Compare with `<pkg>-content-fingerprint.txt` from the INTERNAL artifact. Executables and frameworks change when they are re-signed
(the signature is inside the file); every resource, `Info.plist` and the Flutter `App.framework` assets must match. Check the
entitlements with `codesign -d --entitlements :- Hatly.app` (must be `aps-environment = production` and his Team ID). The SHA-256 of
the whole `.ipa` will **not** match our zip; that is expected.

**Limits (honest):** a compiled app can still be taken apart and studied. The archive keeps our source code private; it does not stop
a determined person from studying or altering the binary. The provider could in theory upload a modified build: the content check
above and the server's own rules are the protection. Every price, wallet, voucher, refund and order step is decided on the server.

### B. Plan B — customer-only source snapshot (fallback only)
**Used 2026-12-11 (owner decision, after the archive hand-over failed at the provider):** package
`hatly-customer-ios-source-1.13.0-b54.zip` from `f975754`, Team `83YH99T3ND`. Run as
`scripts/launch/customer-source-package.sh <commit> <out> <Team ID>`: the iOS project is pre-wired (Team ID, push + App Attest
entitlements, Firebase file reference, background push) and `build-ios.sh` builds, signs and checks `signed/Hatly.ipa` on his Mac.
The owner hands over `GoogleService-Info.plist` for `dev.hatly.customer` separately. The provider keeps the source: confidential, for
publishing Hatly only, deleted on request.

`scripts/launch/customer-source-package.sh <commit> <out>` copies only the files on an **allow-list** from one commit:
- customer `lib/`, `assets/`, `ios/`;
- `pubspec.yaml` and `pubspec.lock`, `l10n.yaml`, `analysis_options.yaml`, `.metadata`.

It leaves out the server, the admin panel, the driver app, the Android project, tests, CI, docs, Git history and keys. It scans the
result (source mode), adds `BUILD.md`, `MANIFEST.json` and the SHA-256, and zips it. Tested 2026-12-11: 348 files, scan clean. The app
needs no other folder of the repository. Use it only if Plan A fails. It is a snapshot: never developed further, never kept.

### C. Remote control of each customer app (in the first iPhone version)
Later iPhone updates depend on the provider, so the first iPhone version (1.12.0+53) already contains the screens and the server
check. **Owner decision 2026-12-11: these are NOT in the admin panel** (a mistaken click must never switch an app off). The owner asks
the engineering agent, who runs the operations command `ACTION=app-status` (`deploy/production/remote-ops.sh`); the admin API refuses
these keys (403 `BUSINESS_CONFIG_OPS_ONLY`). Production needs the owner's explicit request each time; QA first when there is time.

| Command (`ARG=`) | Effect (only that app; drivers, stores, the admin panel and the other phone app are never affected) |
|---|---|
| `prod ios MAINTENANCE` · `prod ios ACTIVE` (same for `android`, and `qa …`) | ACTIVE · MAINTENANCE (full screen "under maintenance") · MIGRATION_RECOMMENDED ("Hatly has a new app", can postpone 24 h) · MIGRATION_REQUIRED (only the new-app link) · REVOKED (switched off). Applies within 30 s; the log keeps the value before. |
| `prod ios min 53` · `prod ios min off` | Older builds must update first (full screen with "Update now" → the phone's store). |
| `prod ios replace <App Store number>` · `prod android replace <Play package>` · `… replace off` | The new app's link (built by the command: `apps.apple.com/app/id…` / `play.google.com/…?id=…` only). |
| `prod android latest 53` · `… latest off` | Update prompt for Android apps up to build 51 only (newer apps ask the phone's store). |
| `prod show` | Shows the current switches; changes nothing. |

**Option A (owner decision 2026-12-11):** a switched-off app can still finish orders already placed. A signed-in customer sees
"My orders" on the full screen and can follow an order, answer the price and item questions, pay by transfer, cancel and rate. The
server lets only those calls through (`isFinishExistingOrderCall` in `customer-app-channel.guard.ts`); cart, checkout, new orders and
browsing stay refused. Operations therefore never has to check orders by hand before switching an app off.

**Update prompt (owner decision 2026-12-11):** from build 53 the app asks the phone's own store — Google Play's in-app update on
Android, Apple's public lookup on iPhone — and shows "A new version of Hatly is here — Update now / Remind me later" (24 h, per
version). Nothing is set per release. Side-loaded QA apps never see it. Android apps up to build 51 still read
`CUSTOMER_APP_LATEST_BUILD` (ops-only now).

The app sends `x-hatly-app: customer-ios/53`. The server (`CustomerAppChannelGuard`) refuses every other request from a blocked
channel with 426 or 503, including signed-in sessions (except the Option A order calls above). The status call
`/app-updates/customer?platform=ios&build=53` always answers, with public information only. Accounts, orders, wallets and points are
never touched.

**Limit:** the header is sent by the app, so this stops genuine copies of an app, not a deliberately modified one. Proof of which app
is calling needs App Attest (iPhone) and Play Integrity (Android). That is a post-launch item: it needs an App Attest capability from
the provider and a new build, and a mistake there would lock real customers out. Android builds before 1.12.0 send no header, so they
are never blocked by these settings (old installs keep working). Ask for `prod android min 53` once most customers are on 1.12+.

### D. Moving the app to Hatly's own Apple account (preferred future)
1. Hatly enrols; the provider transfers the app (App Store Connect → App Information → Transfer App). Apple requires:
   - at least one approved version;
   - no version in review;
   - both accounts in good standing with the latest agreements accepted.
2. What moves with the app: the listing, the bundle ID, reviews, ratings and installed users. Existing users keep getting normal
   updates.
3. What does not move:
   - Certificates and profiles. We make our own; the `signed-ipa` output of the same workflow uses our App Store Connect key.
   - The APNs key. Create our own topic key for `dev.hatly.customer`, upload it in Firebase, then ask the provider to revoke his.
4. **Team ID change.** Keychain items belong to the old Team ID, so after the first update from our account customers are signed out
   **once** and sign in again with the same phone. Nothing on the server changes.
5. Not used by Hatly (nothing to migrate): App Groups, Sign in with Apple, Associated Domains, iCloud, App Attest.
6. After the transfer: the provider archive and Plan B are retired. Build with `output = signed-ipa` from `main`.

### E. Emergency: a replacement app if the transfer is impossible
1. Our own account: a new bundle ID (e.g. `dev.hatly.customer.app`; `dev.hatly.customer` stays with the provider's app). It is a **new app**: no listing, reviews or installs carry over.
2. Build from `main` with `--dart-define=HATLY_APP_ID=customer-ios` (same backend, same accounts) and our own push key. Publish it
   after App Review.
3. Set `CUSTOMER_IOS_REPLACEMENT_URL` to its App Store link, then `CUSTOMER_IOS_APP_STATUS = MIGRATION_RECOMMENDED`. After a
   transition period set **MIGRATION_REQUIRED**, then **REVOKED**.
   - In an emergency (the provider's app is compromised), go straight to REVOKED.
   - Announce it on hatly.dev and WhatsApp, not only by push: the provider can revoke his push key.
4. Customers install the new app and sign in with the same phone. Profile, orders, active orders, wallet, points, addresses and
   favourites are on the server and appear at once. Only the theme, the language choice and "remind me later" choices are stored on
   the phone; the cart is on the server.
5. Before a replacement can be managed separately from the old app, give it its own channel. That is a small server change when
   needed (the header pattern accepts only `customer-ios` and `customer-android` today).

### F. Notifications on the iPhone (Firebase + APNs)

| Item | Status 2026-12-11 |
|---|---|
| Firebase iOS app for `dev.hatly.customer` + `GoogleService-Info.plist` | **To redo (owner, 2026-12-11).** The earlier iOS app was registered for `com.hatly.customer`, which Apple refused. Add a new iOS app `dev.hatly.customer` in the same Firebase project, download its plist and replace the secret `GOOGLE_SERVICE_INFO_PLIST` (never paste it in chat). The run refuses a plist for any other bundle id. |
| Code: Firebase start, permission prompt, token, token refresh, background handler, tap to open the order | In the app. **Fixed today:** on an iPhone the token request could fail before Apple's token arrived, which skipped the registration. It now waits up to 10 s and never skips the listeners. |
| Server registers iPhone tokens (`platform = ios`) and sends through FCM | Yes. Alerts now also play the default sound on iPhone. |
| Push entitlement `aps-environment = production` in the archive | Yes, checked by the build. |
| Push Notifications capability on the App ID | **Provider**, guide step 1. |
| APNs key in Firebase | **Missing.** The provider makes a **topic-specific** key for `dev.hatly.customer` (guide step 2) and gives the `.p8` file, its Key ID and his Team ID to the owner only. The owner uploads it: Firebase → Project settings → Cloud Messaging → Apple app configuration → APNs Authentication Key → Upload. |
| End-to-end delivery | **Not verified.** It needs the App Store build on a real iPhone. Check after release: sign in → allow notifications → place an order → the "order confirmed" alert arrives with the app closed. |

### G. Meeting checklist (Friday 2026-12-11, after Friday prayers, screen sharing)
The provider never needs remote control of the owner's computer.

**Before the meeting (Claude: done):**
- the archive from the merged `main` (1.12.0+52), its zip, SHA-256 and manifest;
- the provider guide;
- this checklist.

**Owner, before the meeting:**
- download both artifacts;
- have the reviewer demo account ready (§H; never written here);
- have the listing texts ready (readiness audit §6) and 6.9" iPhone screenshots (`scripts/launch/capture-store-screenshots.sh` makes
  them from the app).

| # | Who | Where | Step | Check now? |
|---|---|---|---|---|
| 1 | Provider | developer.apple.com | App ID `dev.hatly.customer` with **Push Notifications** and **App Attest** (guide 1) | yes, on screen |
| 2 | Provider | developer.apple.com → Keys | Topic-specific APNs key for `dev.hatly.customer`, Production (guide 2). He shows the owner the `.p8`, the Key ID and the Team ID | yes |
| 3 | Owner | Firebase console | Upload that `.p8` with its Key ID and Team ID (§F). The provider then deletes his copy | yes (Firebase shows the key) |
| 4 | Provider | App Store Connect | New app "Hatly – Order & Delivery", bundle `dev.hatly.customer`, SKU `hatly-customer`; invite the owner as **App Manager for this app only** (guide 3) | yes |
| 5 | Owner | email / file share | Send the zip; read out the SHA-256 on the call. The provider runs `shasum -a 256` | yes |
| 6 | Provider | his Mac / Xcode 26 | Open `Hatly.xcarchive` → Distribute App → App Store Connect → **Export** (guide 4a; 4b or 4c if it fails) | yes |
| 7 | Provider | his Mac | Guide step 5: Team ID, Apple Distribution, aps-environment = production. Send the owner the `.ipa` or its SHA-256 | yes |
| 8 | Owner / Claude | — | Optional: compare with the fingerprint (§A) | after the meeting |
| 9 | Provider | Transporter | Verify → Deliver. Wait 5–30 min for "processing" to finish | yes |
| 10 | Owner | App Store Connect (App Manager) | Listing: subtitle "Local stores, to your door"; description; keywords; support and privacy URLs; category Food & Drink (or Shopping); price free; availability **Egypt**; age rating; privacy answers (readiness audit §6; add Audio Data, Location, Photos, Contact info, Purchases); export compliance: no non-exempt encryption (already in the app); screenshots; App Review notes + demo account | partly |
| 11 | Provider | App Store Connect | Choose the build; **Manually release this version**; **Add for Review → Submit** — only on the owner's word | yes |
| 12 | Provider | App Store Connect | After approval: **Release This Version** only on the owner's word | later |

Needs a signed app or a real iPhone, so not checkable in the meeting:
- push delivery;
- the wallet-app links (§2a table);
- camera and voice permission texts on a device;
- App Review itself.

### H. App Review account
- Use a dedicated ordinary **customer** account. It has a customer token only: it is refused by every admin, store and driver route
  (checked by the route permission tests, e2e 99), and it sees only its own orders.
- Give it a saved address inside an active zone, and keep one store open during review.
- Its password is given only in App Store Connect's review section: never in the repository, artifacts or CI.
- Activity: Admin → Customers shows its orders. To change the password, use the owner's normal customer password reset, and only
  **after** review ends (changing it during review causes a rejection).

### I. Security summary (2026-12-11)
- **The app holds no server secret.** It contains only public client configuration: the API URL, the Firebase client file (and a
  bundle-restricted maps key, if ever used). The scan enforces this on every package.
- **No hidden environment switch.** The server address is fixed at build time; release builds refuse an unsafe URL.
- **Business rules are server-side.** Prices, fees, vouchers, wallet, points, payment confirmation, refunds, order steps, blocking,
  driver assignment and access to orders are decided by the server; the e2e suites cover them, and a modified app cannot change them.
- **Tokens** are kept in the iPhone keychain or Android encrypted storage, as 180-day per-device sessions (PD-032) that can be
  revoked from Admin.
- **Repository visibility:** `BoyofKay/hatly` is **public** right now (verified 2026-12-11). It was made public on purpose for the
  free iOS and Android build runners (owner, §2a.F, after an exposure audit on 2026-12-09).
  - The `ops-log` branch (180 production operation logs, including tonight's deploy) is readable while the repository is public. A
    spot check of tonight's log found no password, key or token, but §2a.F asked for these logs to be removed before going public.
  - **Recommendation:** make the repository private as soon as the iPhone archive is downloaded.
  - Nothing found requires rotating a key. Rotating keys needs the owner's approval anyway.
- **Builds while private:** macOS minutes are billed on private repositories. Build the iPhone archive in the short public window, or
  later on our own Mac with `flutter build ipa --no-codesign` and the same script.

### J. Test record (2026-12-11)

| ID | Result |
|---|---|
| AC-01, 02, 27, 29 | iOS archive run on GitHub: see the iOS build run linked in HATLY_MASTER_PROJECT_HANDOFF.md §12 (archive built with Xcode 26, push entitlement in it, Firebase file in it, scan clean). No TestFlight step exists. |
| AC-03 | Plan B snapshot generated and scanned (348 files). Not yet compiled on a clean Mac. |
| AC-04 | `scripts/launch/test/scan-release-artifact.test.sh`: 12 kinds of forbidden content caught. |
| AC-09, 11, 12, 13, 16, 17, 19, 20, 21, 22, 23 | e2e `188-customer-app-channels` (5 tests, real HTTP + PostgreSQL). AC-09 is met **only in the limited sense of §C**. |
| AC-18, 19 (app side) | Flutter tests `test/core/update/app_status_test.dart` (CI). |
| AC-05, 07, 08, 26 | Existing Android, driver and admin suites and CI on the PR. |
| AC-10, 14, 15 (with attestation), 24 | AC-10 and AC-24 (with attestation): **not implemented**; attestation is post-launch. QA and Production already use different servers, databases and signing keys. AC-14 and AC-15: documented (§E); data is server-side; not executed. |
| AC-06, 28 | **Need the signed app on a real iPhone** (after App Review). |
| AC-30 | Documented (§D). |

---

## Earlier procedure (2026-11-27 – 2026-12-09)

### iOS follows every tested Android release

**Owner decision 2026-11-27 (item 6):** after each Android release has passed the owner's testing, the same code goes to iOS. This page is the
standing procedure. It builds on `HATLY_APPLE_APP_STORE_READINESS_AUDIT.md` (2026-11-13), which has the full App Store checklist, review risks and
privacy notes, and on `RELEASE_VERSIONING.md`. Where they differ, this page is newer.

**Evidence labels:** **[Repo]** = checked in this repository today · **[Owner]** = only the owner can do or confirm it · **[Unverified]** = not
checked against Apple or GitHub today.

---

## 1. The rule

1. **Android first, then iOS, from the same commit.** An iOS build is made only from a commit whose Android build the owner has tested and
   accepted. iOS never carries code that Android testers have not seen.
2. **Same version and build number.** Both platforms read `version:` in each app's `pubspec.yaml` (`1.1.0+22` means version 1.1.0, build 22).
   No separate iOS number is kept. Every upload to TestFlight or Play needs a build number higher than any earlier upload of that app, so the
   build number is raised once per release, before the Android build **[Repo: RELEASE_VERSIONING.md]**.
3. **Apps stay independent.** The customer app (`dev.hatly.customer` on both iOS and Android since 2026-12-11) and the driver app (`com.hatly.driver`)
   keep their own versions. Only the app that changed is built for iOS **[Repo]**.
4. ~~**TestFlight before the App Store.**~~ **OVERRIDDEN by §0 (2026-12-11): no TestFlight.** Every iOS build goes to internal TestFlight testers first. App Store submission is a separate owner
   decision, like Play production.
5. **Nothing here is a release by itself.** An `.ipa` file or a TestFlight build is not an App Store publication, and passing CI is not device testing.

## 2. One-time prerequisites (blocking; all owner actions)

| # | Item | Status today | Who |
|---|---|---|---|
| P1 | Apple Developer Program, Individual enrolment (US$99/year) | **Pending** in the last handoff. Not confirmed since. | **[Owner]** |
| P2 | Team ID set as `DEVELOPMENT_TEAM` for both iOS projects (automatic signing) | Not set; projects have no team **[Repo]** | Owner gives the Team ID, which is not a secret; agent sets it |
| P3 | App Store Connect records: Hatly (`dev.hatly.customer`) and Hatly Driver (`com.hatly.driver`) | Not created | **[Owner]** |
| P4 | Internal TestFlight testers (owner, Operations, 1–2 drivers) | Not created | **[Owner]** |
| P5 | iOS Google Maps key restricted to the bundle id `dev.hatly.customer`, only if the in-app map is wanted on iOS (`HATLY_MAPS_ENABLED`) | Not created; the map stays off without it, and map-link paste works without a key | **[Owner]** |
| P6 | Push on iOS (APNs key in Firebase): **deferred** with item 3 (notifications, Google sign-in and password saving, before go-live) | Off | Later |
| P7 | Driver app on iOS: TestFlight only (recommended in `APPLE_INDIVIDUAL_ENROLLMENT_CHECKLIST.md` §6), with no public listing | Decision stands unless the owner changes it | **[Owner]** |

Until P1–P4 exist, the per-release steps below stop at step 3, an unsigned build that proves the code compiles for iPhone.

## 2a. Signed builds on GitHub (owner decisions 2026-12-09) — overrides the "option A" default in §3

Option C (GitHub macOS runner while the repository is temporarily public), **customer app only**, one app: **Hatly**
(`dev.hatly.customer`, Production API). Signed with **another person's approved Apple Developer account** (the account holder).
**No iOS QA app** (owner, 2026-12-09: no iPhone to test it on). Driver iOS out of scope.

**App code:** `main` (input `source_ref` can pick an older commit on `main`). For the first build that is Android Production
customer 1.6.0+43 (`75407f5`, run 47921913692) plus #57 (app version shown in profile and sign-in) plus the iPhone App Store links
for the transfer apps (owner 2026-12-09). Same version number, screens, rules, API and permissions (with Arabic texts).

| Feature | Android Production | iOS build |
|---|---|---|
| "Select a location on the map" (OpenStreetMap, full screen) | On | On, no key needed |
| Small Google map in the address picker | Not shown (owner, 2026-12-09: replaced by OpenStreetMap) | Not shown. The workflow can turn it on with secret `CUSTOMER_IOS_MAPS_API_KEY`; not wanted now |
| Push notifications (Firebase) | On | On when secret `GOOGLE_SERVICE_INFO_PLIST` is set and steps A3 + C are done |
| Transfer-app buttons at checkout | Open the installed app, else its Play page | Owner 2026-12-09: must open the installed app itself. The app tries each wallet's iPhone link address (`iosScheme`), then its App Store page (InstaPay `id1592108795`, Ana Vodafone `id437564823`, Orange Egypt `id942568333`, My e& `id558287646`, WE Pay `id1485158275`). e& cash opens My e& (`com.etisalat`) on Android too (owner 2026-12-10). **No link address is filled in yet**: Apple does not publish them, so each must be confirmed on an iPhone (type `name://` in Safari: it offers to open the app). Until then the App Store page opens |
| Voucher QR | Scanned inside the app (PD-022 C) | Same. The old `https://…/v/CODE` app link is retired, so no iPhone universal link is needed |

### Step by step

**A. Account holder (Apple account), once**
1. developer.apple.com → Certificates, Identifiers & Profiles → Identifiers → **+** → App IDs → App → description "Hatly", Bundle
   ID *Explicit* `dev.hatly.customer`, tick **Push Notifications** and **App Attest** → Register. (If it already exists: open it, tick Push
   Notifications, Save.)
2. App Store Connect → Apps → **+ New App**: iOS, name "Hatly" (or the store name), primary language Arabic or English, bundle id
   `dev.hatly.customer`, SKU `hatly-customer`, Full Access.
3. developer.apple.com → Keys → **+** → name "Hatly push", tick **Apple Push Notifications service (APNs)** → Continue → Register
   → **Download** the `.p8` (only once). Note its **Key ID** and the account's **Team ID** (top right / Membership).
4. App Store Connect → Users and Access → Integrations → App Store Connect API → **Team Keys → +**, name "Hatly GitHub",
   access **Admin** → Download the `.p8` (only once). Note the **Key ID** and the **Issuer ID** shown above the list.
5. Send the owner, privately (not by e-mail in plain text if avoidable): both `.p8` files, both Key IDs, the Issuer ID, the Team ID.

**B. Owner, certificate key, once (Windows):** Start → "PowerShell" → run `cd $HOME\Desktop`, then
`ssh-keygen -t rsa -b 2048 -m PEM -f hatly_ios_cert_key` and press Enter twice (no passphrase). Two files appear on the Desktop; the
one without an extension is the key (its first line starts with five dashes and the words "BEGIN RSA PRIVATE KEY"). Open it with `notepad hatly_ios_cert_key`
to copy it into the secret (step E). Keep the file offline as a backup; never send it to anyone.

**C. Owner, Firebase (the same project as Android push), once**
1. console.firebase.google.com → the Hatly project → Project settings → **Add app → iOS**: bundle id `dev.hatly.customer`,
   nickname "Hatly iOS" → Register → **Download GoogleService-Info.plist** → skip the remaining steps (the build does them).
2. Firebase console → gear icon next to "Project Overview" → **Project settings** → **Cloud Messaging** tab → scroll to **Apple app
   configuration** (shown once the iOS app exists) → **APNs Authentication Key → Upload**: the push `.p8` from A3, its Key ID and the
   Team ID. Possible only once the account holder has sent the A3 file.

**D. Google Maps key for iOS: not needed** (no Google map shown, owner 2026-12-09).

**E. Owner, GitHub secrets** (repo → Settings → Secrets and variables → Actions → New repository secret). Never in chat.

| Secret | Value |
|---|---|
| `APP_STORE_CONNECT_ISSUER_ID` | Issuer ID (A4) |
| `APP_STORE_CONNECT_KEY_IDENTIFIER` | Key ID of the API key (A4) |
| `APP_STORE_CONNECT_PRIVATE_KEY` | the whole text of the API key `.p8` (A4), BEGIN/END lines included |
| `CERTIFICATE_PRIVATE_KEY` | the whole text of `hatly_ios_cert_key` (B), not the `.pub` |
| `GOOGLE_SERVICE_INFO_PLIST` | the whole text of `GoogleService-Info.plist` (C1) — turns push on |

**F. Before going public (exposure audit 2026-12-09):** the `ops-log` branch (Production operations logs) and the 34 "Production
ops" run logs must be removed first (copy kept privately); old APK/AAB downloads and pre-releases become public unless deleted.
Then the owner makes the repository public (Settings → General → Danger Zone → Change visibility).

**G. Build (OVERRIDDEN by §0 A, 2026-12-11: output provider-archive, no TestFlight):** Actions → **Customer app iOS build** → Run workflow on `main` (leave the commit empty; TestFlight upload on).
About 20–30 minutes. The run fails unless the `.ipa` has the right bundle id, name, version, an Apple Distribution signature and,
when push is on, the push entitlement. Then the owner makes the repository **private again**, right after the run ends.

**H. App Store (OVERRIDDEN by §0, 2026-12-11: no TestFlight; straight to App Review):** the build appears in App Store Connect → TestFlight after Apple's processing. Submitting it for App Store review
(screenshots, privacy answers, reviewer demo account: readiness audit §6–§7) is a separate owner decision. Owner's plan: the owner's
brother tests it on his iPhone through TestFlight (the account holder adds him under TestFlight → Internal or External testers)
before the app is submitted and shared with the public.

**Risks the owner accepted by using another person's account:** the App Store shows that person's name as the seller; they can see,
change or remove the app and revoke the keys at any time; moving the app to Hatly's own account later uses Apple's app transfer (both
accounts in good standing; the bundle id moves with the app). Revoke the Team Key when it is no longer needed.

## 3. Where the iOS build runs (cost policy, AGENTS.md)

| Option | Cost | Notes |
|---|---|---|
| **A. The owner's Mac (recommended)** | Free | Xcode 26 and the iOS 26 SDK were already verified there on 2026-11-13 **[Audit §4]**. Signing stays on the Mac, so no certificate or App Store Connect key has to be stored in GitHub. |
| B. GitHub-hosted macOS runner, repo private | Billed: private-repo macOS minutes cost more than Linux minutes **[Unverified: check GitHub's current billing page before use]** | Needs signing material as repository secrets (distribution certificate, App Store Connect API key). That is a **credential change**, so it needs explicit owner approval. |
| C. GitHub macOS runner while the repo is temporarily public | Standard runners are generally free for public repos | Same secrets as B. Under AGENTS.md the owner switches visibility; an agent never does. A security review of source and history comes first, and the owner switches it back once the run is terminal. Only trusted refs. |

**Default: option A.** OVERRIDDEN 2026-12-09 for the customer app by §2a (option C, signed on GitHub). Option A stays the fallback.

## 4. Per-release checklist (each tested Android release)

Run from the released commit on `main` (the merged release branch), never from an unmerged branch.

1. **Confirm Android acceptance.** Record the commit, the Android build (version and build number, workflow run, APK/AAB) and that the owner
   accepted it.
2. **Check iOS-specific changes in that release.** Compare against the last iOS build:
   - new permissions: each needs an `Info.plist` usage text **and** an Arabic text in `ios/Runner/ar.lproj/InfoPlist.strings`;
   - new data collected: `ios/Runner/PrivacyInfo.xcprivacy` and the App Store privacy answers;
   - new plugins: `cd ios && pod install` on the Mac;
   - anything platform-specific (Apple Maps, push, sign-in).
3. **Build on the Mac:**
   ```bash
   cd apps/customer-app && flutter build ipa --release --dart-define=API_BASE_URL=<production API URL>
   ```
   Add `--dart-define=HATLY_MAPS_ENABLED=true` only once P5 exists. Without P1–P2 use
   `flutter build ios --release --no-codesign` as a compile check only.
4. **Upload** the `.ipa` with Xcode Organizer or Transporter → it appears in TestFlight after Apple's processing.
5. **Internal TestFlight test**, using the same scenarios the Android build passed, plus the iOS-only points listed for that release (§5).
6. **Record it** in `RELEASE_UPLOAD_LOG.tsv` with the file's existing columns (`app`, `version_name`, `version_code`, `sha256`, `date_utc`, `track`),
   with track `ios-testflight-internal`. Put the commit in the release notes.
7. **App Store submission** only on the owner's explicit decision; follow the readiness audit §6–§7 (demo account and address for the reviewer,
   pharmacy wording, privacy policy).

## 5. iOS points in the current round (owner round 2026-11-27)

Already done in the code **[Repo]**:

| Change | iOS item | Status |
|---|---|---|
| Voice notes on Hatly / Wasaly (item 4) | `NSMicrophoneUsageDescription` in `Info.plist` (English) and `ar.lproj/InfoPlist.strings` (Arabic) | Added |
| | `PrivacyInfo.xcprivacy`: Audio Data, linked to the user, App Functionality, no tracking | Added (10 data types) |
| | New plugins `record`, `audioplayers`, `path_provider` → `pod install` on the Mac | **To do on the Mac** |
| | App Store privacy answers: add **Audio Data** | **[Owner]** in App Store Connect |
| Map-link picking (item 10) | "Open the maps app" opens **Apple Maps** on iOS; the customer shares the place and pastes the link (Apple Maps links are on the server's allow-list) | Added; test on a real iPhone |
| Promotions, delivery-fee campaigns, store logos (items 7, 8, 11) | No iOS-specific work | — |

TestFlight test points for this round: record a voice note (prompt in Arabic and English, stops at 5:00, playback, delete); a voice-only request
reaches the driver; Apple Maps → share → paste link sets the point; a promo code and a delivery-fee campaign show the same totals as on Android.

## 6. What this page does not cover

- **Not done:** no Apple account, App Store Connect record, certificate, TestFlight build or iOS CI workflow was created. Nothing was uploaded.
- **Not verified today:** Apple's processing and review times, current GitHub macOS pricing, whether a TestFlight build expires after 90 days
  (see the readiness audit §9), and whether the `record` plugin needs extra iOS audio-session settings beyond its defaults. Check on the first
  device run.
