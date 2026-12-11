#!/usr/bin/env bash
# Fallback for the publishing provider (PROVIDER_GUIDE.md step 4c) when Xcode's Organizer / xcodebuild -exportArchive will not
# export Hatly.xcarchive. Signs the compiled app with YOUR Apple Distribution certificate and YOUR App Store provisioning profile
# for dev.hatly.customer, and writes Hatly.ipa for Transporter. Needs only the archive, never source code.
#
# Usage:  ./resign-and-package.sh "Apple Distribution: Your Name (TEAMID1234)" /path/to/Hatly_AppStore.mobileprovision
#   - certificate name: run  security find-identity -v -p codesigning  and copy the "Apple Distribution: …" text.
#   - profile: App Store distribution profile for dev.hatly.customer, with Push Notifications and App Attest (download it from
#     developer.apple.com → Profiles).
set -euo pipefail
IDENTITY="${1:?Apple Distribution certificate name}"; PROFILE="${2:?path to the .mobileprovision}"
BUNDLE_ID="dev.hatly.customer"  # owner 2026-12-11: Apple refused com.hatly.customer
HERE="$(cd "$(dirname "$0")" && pwd)"
ARCH="$HERE/Hatly.xcarchive"; WORK="$(mktemp -d)"; OUT="$HERE/signed"
APP_SRC="$(ls -d "$ARCH"/Products/Applications/*.app | head -1)"
security find-identity -v -p codesigning | grep -F "$IDENTITY" >/dev/null || { echo "certificate '$IDENTITY' not found in your keychain"; exit 1; }

security cms -D -i "$PROFILE" > "$WORK/profile.plist"
PB() { /usr/libexec/PlistBuddy -c "Print :$1" "$2"; }
APPID="$(PB Entitlements:application-identifier "$WORK/profile.plist")"
TEAM="$(PB Entitlements:com.apple.developer.team-identifier "$WORK/profile.plist")"
[ "$APPID" = "$TEAM.$BUNDLE_ID" ] || { echo "profile is for $APPID, expected $TEAM.$BUNDLE_ID"; exit 1; }
PB Entitlements:aps-environment "$WORK/profile.plist" >/dev/null 2>&1 || { echo "profile has no Push Notifications: enable it on the App ID and regenerate the profile"; exit 1; }
PB Entitlements:com.apple.developer.devicecheck.appattest-environment "$WORK/profile.plist" >/dev/null 2>&1 || { echo "profile has no App Attest: enable it on the App ID and regenerate the profile"; exit 1; }
if PB ProvisionedDevices "$WORK/profile.plist" >/dev/null 2>&1; then echo "this is a development/ad-hoc profile; use an App Store profile"; exit 1; fi

# Entitlements: only what Hatly needs (identity + push + App Attest), nothing broader than the profile allows.
cat > "$WORK/ent.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>application-identifier</key><string>$APPID</string>
  <key>com.apple.developer.team-identifier</key><string>$TEAM</string>
  <key>aps-environment</key><string>production</string>
  <key>com.apple.developer.devicecheck.appattest-environment</key><string>production</string>
  <key>get-task-allow</key><false/>
  <key>keychain-access-groups</key><array><string>$APPID</string></array>
</dict></plist>
EOF

mkdir -p "$WORK/Payload"; ditto "$APP_SRC" "$WORK/Payload/Hatly.app"; APP="$WORK/Payload/Hatly.app"
cp "$PROFILE" "$APP/embedded.mobileprovision"
find "$APP" -name '_CodeSignature' -type d -prune -exec rm -rf {} +
while IFS= read -r -d '' f; do codesign --force --sign "$IDENTITY" --timestamp "$f"; done < <(find "$APP/Frameworks" -maxdepth 1 \( -name '*.framework' -o -name '*.dylib' \) -print0 2>/dev/null)
codesign --force --sign "$IDENTITY" --timestamp --entitlements "$WORK/ent.plist" "$APP"
codesign --verify --deep --strict --verbose=2 "$APP"
# Swift runtime support folder Apple expects in App Store uploads, when the archive has one.
[ -d "$ARCH/SwiftSupport" ] && ditto "$ARCH/SwiftSupport" "$WORK/SwiftSupport"
mkdir -p "$OUT"; (cd "$WORK" && zip -qry "$OUT/Hatly.ipa" Payload $( [ -d SwiftSupport ] && echo SwiftSupport ))
codesign -d --entitlements :- "$APP" 2>/dev/null | plutil -p - || true
shasum -a 256 "$OUT/Hatly.ipa"
echo "Done: $OUT/Hatly.ipa — check it with Transporter (Verify), then Deliver. Send the .ipa (or its sha256) back to Hatly."
rm -rf "$WORK"
