# Release versioning policy (1.0.0)

Applies to both Flutter apps (`apps/customer-app`, `apps/driver-app`). Decision recorded 2026-10-17; reversible (it is two lines in each `pubspec.yaml`).

| Item | Rule |
|---|---|
| Marketing version | `MAJOR.MINOR.PATCH`. First public store release = **1.0.0**. Bug-fix release = `1.0.1`; backwards-compatible features = `1.1.0`; a change that needs a new backend contract the old app cannot speak = `2.0.0`. Customer and driver apps version **independently**. |
| Build number | The integer after `+` in `pubspec.yaml` (`1.0.0+1`). It feeds Android `versionCode` and iOS `CFBundleVersion`. **Every binary uploaded to either store — including TestFlight, Play internal/closed testing and rejected submissions — needs a build number higher than any earlier upload of that app.** Never reuse one, never decrease it. Simplest rule: increment by 1 on every upload. |
| Where it is set | Only `pubspec.yaml`. Android reads `flutter.versionCode/versionName`, iOS reads `FLUTTER_BUILD_NAME/NUMBER` — verified: the 2026-10-16 build showed the pubspec version in `Info.plist`. (Both apps are now `1.0.0+1`.) |
| Tagging | After a store submission is **approved by the owner and sent**, tag the exact commit `customer-v1.0.0+N` / `driver-v1.0.0+N` (git tag only; no tag is created automatically). |
| Release notes | One line per user-visible change, Arabic first, English second (`store/` folder). |
| API compatibility | The backend must keep serving the **previous** app version for at least 30 days after a release (stores roll out gradually and people do not update at once). From customer app 1.12.0+52 there is a per-platform minimum build (operations command `ACTION=app-status`, PD-033; not in Admin); older Android builds are never gated. If a breaking API change is ever needed, raise the minimum build only once most customers have 1.12+. |
| Environment per build | `--dart-define=API_BASE_URL=<https production URL>` is required (release builds refuse to start with a localhost/emulator URL — `apiBaseUrlProblem`). The Maps keys are build-time inputs (`GOOGLE_MAPS_API_KEY`), never committed. |

**Android: use the wrapper, not the raw command** — `scripts/launch/build-android-release.sh <app> --api-url <URL>` builds and verifies, and `… record-upload <app> <track>` writes `RELEASE_UPLOAD_LOG.tsv` after you upload, after which it refuses any build whose versionCode is not higher than the last recorded one for that app. The shapes below are what it runs underneath.

Release command shapes (run only after the preflight passes — `scripts/launch/release-preflight.sh`):

```bash
# Android (uploadable to Play only when android/key.properties exists — the preflight checks that)
flutter build appbundle --release --dart-define=API_BASE_URL=https://api.hatly.dev/api/v1
# iOS (signed archive is produced in Xcode / `flutter build ipa` once the Apple team is configured)
flutter build ipa --release --dart-define=API_BASE_URL=https://api.hatly.dev/api/v1
```

## Version shown in the apps (owner request 2026-12-08)

Every app shows its version in small grey text, so anyone can tell which build is in their hand:

| App | Where | Shows | Where the number comes from |
|---|---|---|---|
| Customer | Profile, under **Logout**; sign-in, under **Continue** | `Version 1.6.0 (43)` / `الإصدار 1.6.0 (43)` | `version:` in `apps/customer-app/pubspec.yaml`, read from the installed app (`package_info_plus`) |
| Driver | Profile, under the **Sign out** card; bottom of the login screen | `Version 1.3.0 (32)` | `version:` in `apps/driver-app/pubspec.yaml`, read from the installed app |
| Admin panel (and store panel) | Sidebar, under the Hatly logo; sign-in page, under "Passwords are never saved…" | `Version 2026.12.07 · ba37d53` | The deploy's release id (`NEXT_PUBLIC_APP_RELEASE` ← `PROD_RELEASE` / `STAGING_RELEASE`, set by `prod.sh` / `remote-ops.sh`): release date + commit |

QA apps add `· QA` (package id ends in `.qa`). Local builds of the admin panel show `dev`.

**Part of every release:** nothing is typed by hand. Raising `version:` in `pubspec.yaml` (above) is the only step; the Customer, Driver and
QA app workflows and the Production/QA deploys stamp the number automatically. After each release, check it once:
1. Install the new APK (or open the admin panel) and confirm the version line shows the number just built / deployed.
2. Record that number with the build in HATLY_MASTER_PROJECT_HANDOFF.md §12.
3. When a user reports a problem, ask them for the version line first.

## Customer app "new version" prompt (owner decisions 2026-12-06 and 2026-12-11)

**From 1.12.0+53 (PD-033 amendment, 2026-12-11): nothing to do per release.** The app asks the store it came from — Google Play's
in-app update on Android, Apple's public lookup on iPhone — and, when a newer version is waiting there, shows "A new version of Hatly
is here — Update now / Remind me later" (Arabic and English). "Remind me later" waits 24 hours for that version; a newer version asks
again at once. "Update now" opens Google Play's own update screen (Android) or the App Store page (iPhone). Side-loaded QA apps never
see it. The prompt itself never blocks the app (blocking on purpose: PD-033).

*Older apps (1.5.0+42 – 1.11.x, Android):* they ask the server for `CUSTOMER_APP_LATEST_BUILD`. It is no longer in Admin; when a
release is live on Google Play the agent sets it once with `ACTION=app-status`, `ARG=prod android latest <build>`, so those customers
are nudged to update.
Builds older than 1.5.0+42 do not contain the prompt.
