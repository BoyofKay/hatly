# iOS release track: iOS follows every tested Android release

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
3. **Apps stay independent.** The customer app (`com.hatly.customer` on iOS, `dev.hatly.customer` on Android) and the driver app (`com.hatly.driver`)
   keep their own versions. Only the app that changed is built for iOS **[Repo]**.
4. **TestFlight before the App Store.** Every iOS build goes to internal TestFlight testers first. App Store submission is a separate owner
   decision, like Play production.
5. **Nothing here is a release by itself.** An `.ipa` file or a TestFlight build is not an App Store publication, and passing CI is not device testing.

## 2. One-time prerequisites (blocking; all owner actions)

| # | Item | Status today | Who |
|---|---|---|---|
| P1 | Apple Developer Program, Individual enrolment (US$99/year) | **Pending** in the last handoff. Not confirmed since. | **[Owner]** |
| P2 | Team ID set as `DEVELOPMENT_TEAM` for both iOS projects (automatic signing) | Not set; projects have no team **[Repo]** | Owner gives the Team ID, which is not a secret; agent sets it |
| P3 | App Store Connect records: Hatly (`com.hatly.customer`) and Hatly Driver (`com.hatly.driver`) | Not created | **[Owner]** |
| P4 | Internal TestFlight testers (owner, Operations, 1–2 drivers) | Not created | **[Owner]** |
| P5 | iOS Google Maps key restricted to the bundle id `com.hatly.customer`, only if the in-app map is wanted on iOS (`HATLY_MAPS_ENABLED`) | Not created; the map stays off without it, and map-link paste works without a key | **[Owner]** |
| P6 | Push on iOS (APNs key in Firebase): **deferred** with item 3 (notifications, Google sign-in and password saving, before go-live) | Off | Later |
| P7 | Driver app on iOS: TestFlight only (recommended in `APPLE_INDIVIDUAL_ENROLLMENT_CHECKLIST.md` §6), with no public listing | Decision stands unless the owner changes it | **[Owner]** |

Until P1–P4 exist, the per-release steps below stop at step 3, an unsigned build that proves the code compiles for iPhone.

## 2a. Signed builds on GitHub (owner decisions 2026-12-09) — overrides the "option A" default in §3

Option C (GitHub macOS runner while the repository is temporarily public), **customer app only**, one app: **Hatly**
(`com.hatly.customer`, Production API). Signed with **another person's approved Apple Developer account** (the account holder).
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
   ID *Explicit* `com.hatly.customer`, tick **Push Notifications** → Register. (If it already exists: open it, tick Push
   Notifications, Save.)
2. App Store Connect → Apps → **+ New App**: iOS, name "Hatly" (or the store name), primary language Arabic or English, bundle id
   `com.hatly.customer`, SKU `hatly-customer`, Full Access.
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
1. console.firebase.google.com → the Hatly project → Project settings → **Add app → iOS**: bundle id `com.hatly.customer`,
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

**G. Build:** Actions → **Customer app iOS build** → Run workflow on `main` (leave the commit empty; TestFlight upload on).
About 20–30 minutes. The run fails unless the `.ipa` has the right bundle id, name, version, an Apple Distribution signature and,
when push is on, the push entitlement. Then the owner makes the repository **private again**, right after the run ends.

**H. App Store:** the build appears in App Store Connect → TestFlight after Apple's processing. Submitting it for App Store review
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
