#!/usr/bin/env bash
# Builds the Production customer app as an Xcode archive for the publishing provider (IOS_RELEASE_TRACK.md §A). Runs on the macOS
# runner from apps/customer-app (called by .github/workflows/ios-build.yml, output provider-archive). Needs NO Apple keys.
#
#  1. flutter build ipa --no-codesign  → Runner.xcarchive (Production API, compiled Dart, no source code inside).
#  2. Sign every framework and the app "to run locally" (ad-hoc, identity "-"), the app WITH Runner.entitlements, so the archive
#     carries aps-environment=production. Xcode keeps an archive's entitlements when the provider re-signs it with his
#     distribution certificate; an unsigned archive would lose push.
#  3. The provider's Team ID (non-secret, 10 characters) is REQUIRED (owner 2026-12-11): it is set as DEVELOPMENT_TEAM before the
#     build and written into the archive (ApplicationProperties:Team), then checked, so Xcode's Organizer never stops at
#     "No Team Found in Archive" (the cause of the 2026-12-11 failure: run 48755381956 had no Team ID).
#  4. Debug symbols (dSYMs) moved out to an INTERNAL artifact; they never go to the provider.
#  5. Scan, release manifest, zip, SHA-256.
# Env: BUNDLE_ID APP_NAME API_BASE_URL PUSH(on|off…) SRC(commit) MAPS_FLAG TEAM_ID(required) RUNNER_TEMP GITHUB_*.
set -euo pipefail
[[ "${TEAM_ID:-}" =~ ^[A-Z0-9]{10}$ ]] || { echo "::error::team_id is required: the provider's 10-character Apple Team ID (Membership page). Without it Xcode says \"No Team Found in Archive\"."; exit 1; }
ROOT="$(cd ../.. && pwd)"
V="$(sed -n 's/^version: //p' pubspec.yaml)"; NAME="${V%+*}"; BUILD="${V#*+}"
PKG="hatly-ios-${NAME}-b${BUILD}"
OUT="$RUNNER_TEMP/provider"; INT="$RUNNER_TEMP/internal"; STAGE="$RUNNER_TEMP/stage/$PKG"
rm -rf "$OUT" "$INT" "$RUNNER_TEMP/stage"; mkdir -p "$OUT" "$INT" "$STAGE"
echo "version=$V" >> "$GITHUB_OUTPUT"

# 0. The provider's team on the app target, so the archive records it the way Xcode itself would.
gem list -i xcodeproj >/dev/null || gem install xcodeproj --no-document --user-install
TEAM_ID="$TEAM_ID" ruby -e '
  require "xcodeproj"
  p = Xcodeproj::Project.open("ios/Runner.xcodeproj")
  t = p.targets.find { |x| x.name == "Runner" }
  t.build_configurations.each { |c| c.build_settings["DEVELOPMENT_TEAM"] = ENV["TEAM_ID"] }
  p.save'

# 1. Build (unsigned archive).
# shellcheck disable=SC2086
flutter build ipa --release --no-codesign \
  --dart-define=API_BASE_URL="$API_BASE_URL" --dart-define=HATLY_APP_ID=customer-ios $MAPS_FLAG
SRC_ARCH="build/ios/archive/Runner.xcarchive"
[ -d "$SRC_ARCH" ] || { echo "::error::flutter did not produce $SRC_ARCH"; exit 1; }
ARCH="$STAGE/Hatly.xcarchive"
ditto "$SRC_ARCH" "$ARCH"
APP="$(ls -d "$ARCH"/Products/Applications/*.app | head -1)"

pl() { /usr/libexec/PlistBuddy -c "Print :$1" "$2" 2>/dev/null || true; }
GOT_ID="$(pl CFBundleIdentifier "$APP/Info.plist")"
GOT_NAME="$(pl CFBundleDisplayName "$APP/Info.plist")"
GOT_V="$(pl CFBundleShortVersionString "$APP/Info.plist")+$(pl CFBundleVersion "$APP/Info.plist")"
[ "$GOT_ID" = "$BUNDLE_ID" ] || { echo "::error::bundle id is $GOT_ID, expected $BUNDLE_ID"; exit 1; }
[ "$GOT_NAME" = "$APP_NAME" ] || { echo "::error::app name is $GOT_NAME, expected $APP_NAME"; exit 1; }
[ "$GOT_V" = "$V" ] || { echo "::error::version is $GOT_V, expected $V"; exit 1; }
[ "$(pl ITSAppUsesNonExemptEncryption "$APP/Info.plist")" = false ] || { echo "::error::ITSAppUsesNonExemptEncryption must be false"; exit 1; }
[ -f "$APP/PrivacyInfo.xcprivacy" ] || { echo "::error::PrivacyInfo.xcprivacy missing from the app"; exit 1; }
if [ "$PUSH" = on ]; then
  [ -f "$APP/GoogleService-Info.plist" ] || { echo "::error::GoogleService-Info.plist missing from the app"; exit 1; }
  [ "$(pl BUNDLE_ID "$APP/GoogleService-Info.plist")" = "$BUNDLE_ID" ] || { echo "::error::Firebase plist is for another bundle"; exit 1; }
  ENT="ios/Runner/Runner.entitlements"
else
  ENT=""
fi

# 1b. Framework headers and module maps are only needed to compile against a framework, never at run time (they are Flutter's
#     own open-source headers): leave them out of what we hand over.
find "$APP/Frameworks" -maxdepth 2 -type d \( -name Headers -o -name PrivateHeaders -o -name Modules \) -prune -exec rm -rf {} +
# 2. Ad-hoc signature (no Apple identity), inside-out, the app with its entitlements.
while IFS= read -r -d '' f; do codesign --force --sign - --timestamp=none "$f"; done < <(find "$APP/Frameworks" -maxdepth 1 \( -name '*.framework' -o -name '*.dylib' \) -print0 2>/dev/null)
while IFS= read -r -d '' f; do codesign --force --sign - --timestamp=none "$f"; done < <(find "$APP/PlugIns" -maxdepth 1 -name '*.appex' -print0 2>/dev/null)
if [ -n "$ENT" ]; then codesign --force --sign - --timestamp=none --entitlements "$ENT" "$APP"; else codesign --force --sign - --timestamp=none "$APP"; fi
codesign --verify --deep --strict "$APP"
APS="$(codesign -d --entitlements :- "$APP" 2>/dev/null | plutil -extract aps-environment raw -o - - 2>/dev/null || echo none)"
if [ "$PUSH" = on ] && [ "$APS" != production ]; then echo "::error::aps-environment is $APS inside the archive"; exit 1; fi
echo "entitlements in the archive: aps-environment=$APS"

# 3. Archive metadata Xcode's Organizer reads.
/usr/libexec/PlistBuddy -c "Set :Name Hatly" "$ARCH/Info.plist" 2>/dev/null || /usr/libexec/PlistBuddy -c "Add :Name string Hatly" "$ARCH/Info.plist"
/usr/libexec/PlistBuddy -c "Delete :ApplicationProperties:Team" "$ARCH/Info.plist" 2>/dev/null || true
/usr/libexec/PlistBuddy -c "Add :ApplicationProperties:Team string $TEAM_ID" "$ARCH/Info.plist"
plutil -lint "$ARCH/Info.plist"
[ "$(pl ApplicationProperties:Team "$ARCH/Info.plist")" = "$TEAM_ID" ] || { echo "::error::Team ID not recorded in the archive"; exit 1; }
[ "$(pl ApplicationProperties:CFBundleIdentifier "$ARCH/Info.plist")" = "$BUNDLE_ID" ] || { echo "::error::archive metadata names another bundle id"; exit 1; }
if [ "$PUSH" = on ]; then
  # plutil -extract reads dots as nesting ("com" → "apple" → …), so it can never find this dotted key: read it with PlistBuddy.
  SIGNED_ENT="$(mktemp)"
  codesign -d --entitlements :- "$APP" > "$SIGNED_ENT" 2>/dev/null || true
  ATT="$(/usr/libexec/PlistBuddy -c 'Print :com.apple.developer.devicecheck.appattest-environment' "$SIGNED_ENT" 2>/dev/null || echo none)"
  rm -f "$SIGNED_ENT"
  echo "entitlements in the archive: appattest-environment=$ATT"
  [ "$ATT" = production ] || { echo "::error::App Attest entitlement missing (App Check for SMS codes)"; exit 1; }
  [ -n "$(pl CFBundleURLTypes:0:CFBundleURLSchemes:0 "$APP/Info.plist")" ] || { echo "::error::Firebase URL scheme missing (SMS codes)"; exit 1; }
fi

# 4. Debug symbols stay with us.
if [ -d "$ARCH/dSYMs" ] && [ -n "$(ls -A "$ARCH/dSYMs")" ]; then
  ditto -c -k --keepParent "$ARCH/dSYMs" "$INT/$PKG-dSYMs-INTERNAL.zip"
  rm -rf "$ARCH/dSYMs"; mkdir "$ARCH/dSYMs"
else
  echo "no dSYMs produced" > "$INT/$PKG-no-dsyms.txt"
fi
rm -rf "$ARCH/BCSymbolMaps" "$ARCH/SwiftSupport/.DS_Store" 2>/dev/null || true

# 5. What the provider needs, and nothing else.
sed "s/YOUR_TEAM_ID/$TEAM_ID/" "$ROOT/deploy/ios/ExportOptions.plist" > "$STAGE/ExportOptions.plist"
plutil -lint "$STAGE/ExportOptions.plist"
[ "$(pl teamID "$STAGE/ExportOptions.plist")" = "$TEAM_ID" ] || { echo "::error::ExportOptions.plist has no Team ID"; exit 1; }
cp "$ROOT/deploy/ios/resign-and-package.sh" "$STAGE/resign-and-package.sh"; chmod +x "$STAGE/resign-and-package.sh"
cp "$ROOT/docs/launch/IOS_PROVIDER_GUIDE.md" "$STAGE/PROVIDER_GUIDE.md"
bash "$ROOT/scripts/launch/scan-release-artifact.sh" "$STAGE" binary

# Fingerprint of what we built (to compare with the provider's signed .ipa: IOS_RELEASE_TRACK.md §A.6).
(cd "$APP" && find . -type f ! -path './_CodeSignature/*' ! -name 'embedded.mobileprovision' ! -path '*/_CodeSignature/*' -print0 \
  | sort -z | xargs -0 shasum -a 256) > "$INT/$PKG-content-fingerprint.txt"
FP="$(shasum -a 256 "$INT/$PKG-content-fingerprint.txt" | cut -d' ' -f1)"

NOW="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
cat > "$STAGE/MANIFEST.json" <<EOF
{
  "application": "Hatly – Order & Delivery (home-screen name: $APP_NAME)",
  "environment": "production",
  "bundle_id": "$BUNDLE_ID",
  "version": "$NAME",
  "build": "$BUILD",
  "git_commit": "$SRC",
  "generated_utc": "$NOW",
  "archive": "Hatly.xcarchive (signed to run locally only; re-sign with your Apple Distribution certificate)",
  "required_capabilities": $( [ "$PUSH" = on ] && echo '["Push Notifications", "App Attest"]' || echo '[]' ),
  "entitlements": { "aps-environment": "$APS"$( [ "$PUSH" = on ] && echo ', "com.apple.developer.devicecheck.appattest-environment": "production"' ) },
  "team_id_in_archive": "$TEAM_ID",
  "uses_non_exempt_encryption": false,
  "toolchain": "$(tr '\n' ' ' < "$RUNNER_TEMP/xcode-version.txt" | sed 's/  */ /g') · Flutter $(flutter --version --machine 2>/dev/null | plutil -extract frameworkVersion raw -o - - 2>/dev/null || echo 3.47.3)",
  "content_fingerprint_sha256": "$FP"
}
EOF
plutil -lint "$STAGE/MANIFEST.json" >/dev/null 2>&1 || python3 -m json.tool "$STAGE/MANIFEST.json" >/dev/null

ZIP="$OUT/$PKG-provider.zip"
(cd "$RUNNER_TEMP/stage" && ditto -c -k --sequesterRsrc --keepParent "$PKG" "$ZIP")
SUM="$(shasum -a 256 "$ZIP" | cut -d' ' -f1)"
echo "$SUM  $(basename "$ZIP")" > "$OUT/$PKG-provider.zip.sha256"
cp "$STAGE/MANIFEST.json" "$OUT/MANIFEST.json"
cp "$STAGE/MANIFEST.json" "$INT/MANIFEST.json"
echo "sha256=$SUM" >> "$GITHUB_OUTPUT"
echo "Provider package: $(basename "$ZIP") sha256 $SUM ($(du -h "$ZIP" | cut -f1))"
