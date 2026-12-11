# Hatly iOS — publishing guide for the publishing provider

You receive **`hatly-ios-<version>-b<build>-provider.zip`** from Hatly. It contains:

| File | What it is |
|---|---|
| `Hatly.xcarchive` | The compiled Hatly customer app (Production). It is signed only "to run locally", so **you sign it** with your Apple Distribution certificate. No source code is included. |
| `ExportOptions.plist` | Export settings for Xcode (your Team ID is already in it; check it). |
| `resign-and-package.sh` | Fallback signing script, used only if Xcode will not export the archive (step 4c). |
| `MANIFEST.json` | Version, build, bundle ID, required capability, Git commit and build reference. |
| `PROVIDER_GUIDE.md` | This guide. |

Check the zip before you open it: `shasum -a 256 hatly-ios-*-provider.zip` must match the checksum Hatly sends you separately.

**Ground rules**
- Do not change the app, its name, its version or its build number. If something must change, tell Hatly. Hatly rebuilds and sends a new archive.
- Do not upload to TestFlight testers. Hatly goes straight to App Review.
- Submit for review, and release publicly, only when Hatly says so.
- Hatly never needs your account-wide keys. Hatly does need **one APNs key** for push notifications (step 2).

## The app

| Item | Value |
|---|---|
| App Store name | Hatly – Order & Delivery |
| Subtitle | Local stores, to your door |
| Home-screen name | Hatly |
| Bundle ID | `dev.hatly.customer` |
| Version / build | see `MANIFEST.json` (the first upload is 1.11.3, build 51) |
| Capabilities | **Push Notifications** and **App Attest**. No App Groups, no Sign in with Apple, no Associated Domains. |
| Encryption | Standard HTTPS only. `ITSAppUsesNonExemptEncryption = NO` is already in the app. |
| Minimum iOS | 15.0 |
| Xcode | 26 or newer (the archive was built with Xcode 26 and the iOS 26 SDK; see `MANIFEST.json`) |

## Step 1 — App ID (developer.apple.com → Certificates, Identifiers & Profiles)
1. **Identifiers → +** → App IDs → App. Description `Hatly`, Bundle ID **Explicit** `dev.hatly.customer`.
2. Capabilities: tick **Push Notifications** and **App Attest**. Save.
3. If the App ID already exists, check that both are ticked.

(`com.hatly.customer` was refused by Apple as unavailable on 2026-12-11. Use `dev.hatly.customer` everywhere.)

## Step 2 — Push notification key for Hatly (developer.apple.com → Keys)
Hatly's notifications go through Google Firebase, which needs an APNs key from the account that signs the app.
1. **Keys → +**. Name `Hatly APNs`. Tick **Apple Push Notifications service (APNs)** → Configure.
   - **Environment: Production**.
   - **Key restriction: Topic specific**. Choose the topic `dev.hatly.customer`.
   - (If your account only offers "Team scoped (all topics)", tell Hatly before you create it.)
2. Download the `.p8` file (Apple allows this only once). Note the **Key ID** and your **Team ID**.
3. Give the `.p8`, the Key ID and the Team ID **to the Hatly owner only**, screen to screen. Do not send them by chat or e-mail. The owner uploads them into Hatly's Firebase. You never need access to Firebase.
4. Delete your local copy of the `.p8` after the owner has confirmed the upload. You can revoke this one key at any time without affecting your other clients.

## Step 3 — App Store Connect record
1. **Apps → + → New App**: platform iOS, name **Hatly – Order & Delivery**, primary language **Arabic** (or as agreed with Hatly), bundle ID `dev.hatly.customer`, SKU `hatly-customer`.
2. **Users and Access**: invite the Hatly owner with the **App Manager** role, limited to this app only, so the owner can fill in the listing and see review status.

## Step 4 — Sign and export the archive
Unzip the package. Double-click `Hatly.xcarchive`, and Xcode opens it in **Window → Organizer → Archives**.

Hatly now builds every archive with **your Team ID** inside (`MANIFEST.json` → `team_id_in_archive`), so Organizer should not say
"No Team Found in Archive". Check the Team ID in `MANIFEST.json` is yours. **Only if Organizer still says it** (or the Team ID is wrong:
use `Set` instead of `Add`), run this once and then reopen the archive:
```bash
/usr/libexec/PlistBuddy -c "Add :ApplicationProperties:Team string YOUR_TEAM_ID" Hatly.xcarchive/Info.plist
```
(The `MANIFEST.json` line `team_id_in_archive` tells you whether Hatly already added it.)

### 4a — Xcode Organizer (normal way)
1. Select the Hatly archive (version and build as in `MANIFEST.json`) → **Distribute App**.
2. **App Store Connect** → **Distribute** (or **Custom → App Store Connect → Export**, if you want to send Hatly the signed `.ipa` first; that is recommended).
3. Signing: **Automatically manage signing**, your team. Xcode creates or uses your Apple Distribution certificate and an App Store profile for `dev.hatly.customer`.
4. Leave "Upload your app's symbols" off (symbols are not included). Leave "Manage version and build number" **off**.
5. On the summary screen check: bundle ID `dev.hatly.customer`, the entitlements **aps-environment = production** and **App Attest = production**, and the version and build from `MANIFEST.json`.
6. Export (or upload).

### 4b — Command line (same result)
```bash
# ExportOptions.plist already holds your Team ID (check it)
xcodebuild -exportArchive -archivePath Hatly.xcarchive -exportOptionsPlist ExportOptions.plist \
  -exportPath signed -allowProvisioningUpdates
```
This writes `signed/Hatly.ipa`.

### 4c — Fallback script (only if 4a and 4b fail)
1. Download your **App Store** distribution profile for `dev.hatly.customer` (Profiles → + → App Store Connect → `dev.hatly.customer` → your Apple Distribution certificate).
2. Run:
```bash
security find-identity -v -p codesigning        # copy the "Apple Distribution: …" name
./resign-and-package.sh "Apple Distribution: NAME (TEAMID)" ~/Downloads/Hatly_AppStore.mobileprovision
```
This writes `signed/Hatly.ipa`.

## Step 5 — Check the signed app
```bash
unzip -q signed/Hatly.ipa -d /tmp/hatly-check
codesign -dv --verbose=2 /tmp/hatly-check/Payload/*.app 2>&1 | grep -E "Identifier|Authority|TeamIdentifier"
codesign -d --entitlements :- /tmp/hatly-check/Payload/*.app | plutil -p -    # must show aps-environment => production and appattest-environment => production
```
Send Hatly the `signed/Hatly.ipa` (or at least its `shasum -a 256`) **before** you upload it. Hatly compares the app's contents with what it built.

## Step 6 — Upload
Use **Transporter** (Mac App Store): sign in → drag `Hatly.ipa` in → **Verify** → **Deliver**. You can also upload with Organizer **Distribute App → App Store Connect → Upload**. After about 5–30 minutes the build appears in App Store Connect under the app's **Distribution** tab, in the build section.

## Step 7 — Submit for review (only when Hatly says so)
1. In the **1.x Prepare for Submission** version page, choose the uploaded build.
2. Hatly (with App Manager access) fills in the listing, screenshots, privacy answers, age rating and the review notes and demo account. Check that all of these are complete.
3. **Version Release**: choose **Manually release this version**.
4. **Add for Review → Submit**. No TestFlight testers are needed.

## Step 8 — Public release (only when Hatly says so)
When the app is **Pending Developer Release**, press **Release This Version** only after Hatly confirms.

## Troubleshooting

| Message | What to do |
|---|---|
| No profiles for 'dev.hatly.customer' were found | Step 1 is not done, or the App ID lacks Push Notifications. Fix that, then retry with "Automatically manage signing" or download the profile (4c). |
| Provisioning profile doesn't include the aps-environment entitlement | Tick Push Notifications on the App ID, then regenerate or download the profile again. |
| Provisioning profile doesn't include the com.apple.developer.devicecheck.appattest-environment entitlement | Tick App Attest on the App ID, then regenerate or download the profile again. |
| No Team Found in Archive | Check `team_id_in_archive` in `MANIFEST.json`. If it is missing or not yours, run the PlistBuddy line in step 4 and reopen the archive, and tell Hatly. |
| Missing Push Notification Entitlement (Apple e-mail after upload) | The app was signed without push. Re-export with a profile that has Push Notifications (step 5 must show aps-environment). |
| Invalid Bundle / CFBundleVersion already used | That build number was already uploaded. Do not edit the archive. Ask Hatly for a new build. |
| SDK version issue / ITMS-90725 | Your Xcode is older than the archive. Update Xcode to 26 or newer. |
| Invalid Code Signing / ITMS-90035 | Use an **Apple Distribution** certificate (not Development) and an **App Store** profile (not Ad Hoc). |
| The archive is not listed in Organizer | Copy `Hatly.xcarchive` into `~/Library/Developer/Xcode/Archives/<today's date>/` and reopen Organizer. You can also use 4b. |

## Transfer to Hatly's own Apple account
When Hatly asks, transfer the app with **App Store Connect → App → App Information → Transfer App** (account holder). Apple requires that:
- both accounts have accepted the latest agreements;
- the app has had at least one approved version;
- no build is in review or pending;
- no TestFlight or Game Center items block the transfer.

Before the transfer, revoke the Hatly APNs key (step 2). Hatly will then use its own key.
