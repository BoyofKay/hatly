# Hatly iPhone app: guide for the publishing provider

Thank you for publishing the Hatly customer app from your Apple account. This guide covers everything from receiving the package to
the public release. It takes about one hour the first time.

## What you receive from Hatly

| File | What it is |
|---|---|
| `hatly-customer-ios-source-<version>-b<build>.zip` | The Hatly customer app, ready to build on your Mac. Your Team ID is already set inside it. |
| `GoogleService-Info.plist` | Hatly's Firebase file (notifications and SMS codes). Sent separately by the Hatly owner. |
| A checksum code | Sent separately, so you can check that the zip arrived complete. |

## Ground rules

- **Do not change** the app, its name, version or build number. If something must change, tell Hatly. Hatly fixes it and sends a
  new package.
- **Keep the package private.** Use it only to publish Hatly, and delete it when Hatly asks.
- **No TestFlight testers.** The app goes straight to Apple's review.
- **Submit for review and release only when Hatly tells you to.**

## The app

| Item | Value |
|---|---|
| App Store name | Hatly – Order & Delivery |
| Subtitle | Local stores, to your door |
| Name on the phone | Hatly |
| Bundle ID | `dev.hatly.customer` |
| Version and build | Shown in the zip name and in `MANIFEST.json` |
| Capabilities | **Push Notifications** and **App Attest** (nothing else) |
| Encryption | Standard HTTPS only (already declared in the app) |
| Minimum iOS | 15.0 |

## Step 1. What you need on your Mac (once)

1. **Xcode 26 or newer**, signed in to your Apple account (Xcode → Settings → Accounts), with your **Apple Distribution**
   certificate.
2. **Flutter 3.47.3**: https://docs.flutter.dev/install/archive
3. **CocoaPods**: in Terminal, `brew install cocoapods`
4. **Transporter** (free, from the Mac App Store), to upload the app.

## Step 2. Set up the app in your Apple account (once)

On **developer.apple.com → Certificates, Identifiers & Profiles**:

1. **Identifiers → +** → App IDs → App.
   Description `Hatly`, Bundle ID **Explicit** `dev.hatly.customer`.
2. Tick **Push Notifications** and **App Attest**, then Save. If the App ID already exists, check that both are ticked.

## Step 3. Notification key for Hatly (once, together with the Hatly owner)

Customers get order updates by notification, so Hatly needs one notification key from your account. It covers only push
notifications, and you can revoke it at any time without affecting your other clients.

1. **Keys → +**. Name it `Hatly APNs` and tick **Apple Push Notifications service (APNs)**.
2. Download the `.p8` file (Apple allows this only once). Note the **Key ID** and your **Team ID**.
3. Give the `.p8` file, the Key ID and the Team ID **to the Hatly owner only, in person or on a shared screen**. Never send them by
   chat or email. The owner uploads them to Hatly's Firebase. You never need access to Firebase.
4. Delete your copy of the `.p8` once the owner confirms the upload.

## Step 4. App Store Connect record (once)

1. **Apps → + → New App**: platform iOS, name **Hatly – Order & Delivery**, primary language **Arabic** (or as agreed with Hatly),
   bundle ID `dev.hatly.customer`, SKU `hatly-customer`.
2. **Users and Access**: invite the Hatly owner with the **App Manager** role, for this app only. The owner then fills in the
   description, screenshots and privacy answers, and can follow the review.

## Step 5. Build the app (each new version)

Open Terminal and run, from the folder where you saved the files:

```bash
shasum -a 256 hatly-customer-ios-source-*.zip      # the code must match the one Hatly sent you
unzip hatly-customer-ios-source-*.zip
cd hatly-customer-ios-source-*
cp ../GoogleService-Info.plist .                   # the Firebase file from the Hatly owner
./build-ios.sh
```

`build-ios.sh` does everything: it checks your tools and the Firebase file, builds the app, signs it with your team, and checks the
result. It should end with:

```
OK: signed/Hatly.ipa
```

and a long code just above it. **Send that code to the Hatly owner before you upload.**

If it stops, it prints `STOP:` and the reason. The common ones are in the table at the end of this guide. If it is not there, send
the full message to the Hatly owner.

**If automatic signing does not work** (manual way, same result):

1. In the package folder: `cp GoogleService-Info.plist ios/Runner/` then `flutter pub get`, then
   `flutter build ios --release --config-only --dart-define=API_BASE_URL=https://api.hatly.dev/api/v1 --dart-define=HATLY_APP_ID=customer-ios`
2. Open `ios/Runner.xcworkspace` in Xcode → Runner → **Signing & Capabilities** → choose your team.
3. **Product → Archive**, then **Distribute App → App Store Connect**.

## Step 6. Upload

Open **Transporter**, sign in, drag in `signed/Hatly.ipa`, press **Verify**, then **Deliver**. After 5 to 30 minutes the build
appears in App Store Connect, under the app's **Distribution** tab.

## Step 7. Submit for review (only when Hatly says so)

1. On the version page (**Prepare for Submission**), choose the uploaded build.
2. Check that the Hatly owner has completed the description, screenshots, privacy answers, age rating, and the review notes with a
   demo account.
3. **Version Release**: choose **Manually release this version**.
4. **Add for Review → Submit**.

## Step 8. Public release (only when Hatly says so)

When the app shows **Pending Developer Release**, press **Release This Version** after the Hatly owner confirms.

## If something goes wrong

| Message | What to do |
|---|---|
| `STOP: Flutter is not installed` / `CocoaPods is not installed` / `Xcode ... is too old` | Install or update the tool (step 1), then run `./build-ios.sh` again. |
| `STOP: GoogleService-Info.plist missing` or `is for ..., expected dev.hatly.customer` | Ask the Hatly owner for the Firebase file for `dev.hatly.customer` and put it next to `build-ios.sh`. |
| `No profiles for 'dev.hatly.customer' were found` | Step 2 is not done, or Xcode is not signed in to your account (Xcode → Settings → Accounts). |
| `STOP: push entitlement missing` or `App Attest entitlement missing` | Tick Push Notifications and App Attest on the App ID (step 2), then run `./build-ios.sh` again. |
| `STOP: not signed for the App Store` | Your Mac needs an **Apple Distribution** certificate (not Development). |
| `CFBundleVersion already used` (on upload) | That build number was already uploaded. Do not change it: ask Hatly for a new package. |
| Apple email "Missing Push Notification Entitlement" | Push Notifications is not ticked on the App ID. Tick it and build again. |

## Moving the app to Hatly's own Apple account (later)

When Hatly asks, transfer the app with **App Store Connect → App → App Information → Transfer App** (account holder). Apple requires
that both accounts have accepted the latest agreements, the app has had one approved version, and no build is in review. Before the
transfer, revoke the Hatly APNs key (step 3).
