#!/usr/bin/env bash
# PLAN B (IOS_RELEASE_TRACK.md §B; owner decision 2026-12-11 after the archive hand-over failed at the provider): a standalone,
# sanitized snapshot of the customer app's iOS source that the publishing provider builds, signs and uploads on his own Mac.
# Built from ONE commit with an explicit ALLOWLIST (never "copy everything, then delete"): customer app code, iOS project, assets,
# fonts, translations, dependency manifest + lockfile. No backend, admin panel, driver app, Android project, tests, CI, docs, Git
# history or secrets. The iOS project is pre-wired for push + App Attest + his Team ID; the owner hands over the Firebase file
# GoogleService-Info.plist (public client configuration) separately, or it is embedded when GOOGLE_SERVICE_INFO_PLIST is set.
# Fails when the scan finds anything forbidden. Never developed further: fixes go to the main repository and a new snapshot.
#
# Usage (from the repository root): scripts/launch/customer-source-package.sh <commit> <out-dir> <provider Team ID>
set -euo pipefail
SHA="${1:?commit}"; OUT="${2:?out dir}"; TEAM_ID="${3:?Team ID of the provider (10 characters)}"
[[ "$TEAM_ID" =~ ^[A-Z0-9]{10}$ ]] || { echo "Team ID must be 10 capital letters/digits"; exit 1; }
BUNDLE_ID="dev.hatly.customer"   # owner 2026-12-11: Apple refused com.hatly.customer
API_BASE_URL="https://api.hatly.dev/api/v1"
FLUTTER_VERSION="3.47.3"
ROOT="$(git rev-parse --show-toplevel)"
SHA="$(git rev-parse --verify "$SHA^{commit}")"
V="$(git show "$SHA:apps/customer-app/pubspec.yaml" | sed -n 's/^version: //p')"
PKG="hatly-customer-ios-source-${V%+*}-b${V#*+}"
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
mkdir -p "$OUT"

ALLOW=(lib assets ios pubspec.yaml pubspec.lock l10n.yaml analysis_options.yaml .metadata)
paths=(); for a in "${ALLOW[@]}"; do paths+=("apps/customer-app/$a"); done
git -C "$ROOT" archive --format=tar "$SHA" -- "${paths[@]}" | tar -x -C "$WORK"
mv "$WORK/apps/customer-app" "$WORK/$PKG"; rm -rf "$WORK/apps"
P="$WORK/$PKG"
# Local-only files that must never travel, even if someone commits one by mistake.
rm -f "$P/ios/Flutter/Local.xcconfig" "$P/ios/Runner/GoogleService-Info.plist"
grep -q "PRODUCT_BUNDLE_IDENTIFIER = $BUNDLE_ID;" "$P/ios/Runner.xcodeproj/project.pbxproj" || { echo "commit $SHA is not on $BUNDLE_ID"; exit 1; }

# --- Pre-wire the iOS project (same result as the CI archive build) ---------------------------------------------------------
cat > "$P/ios/Runner/Runner.entitlements" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>aps-environment</key>
	<string>production</string>
	<key>com.apple.developer.devicecheck.appattest-environment</key>
	<string>production</string>
</dict>
</plist>
EOF
python3 - "$P/ios/Runner/Info.plist" <<'EOF'
import plistlib, sys
p = sys.argv[1]
d = plistlib.load(open(p, 'rb'))
d['UIBackgroundModes'] = ['remote-notification']
plistlib.dump(d, open(p, 'wb'))
EOF
TEAM_ID="$TEAM_ID" ruby -e '
  require "xcodeproj"
  p = Xcodeproj::Project.open(ARGV[0])
  t = p.targets.find { |x| x.name == "Runner" }
  g = p.main_group["Runner"]
  ref = g.files.find { |f| f.path == "GoogleService-Info.plist" } || g.new_reference("GoogleService-Info.plist")
  t.resources_build_phase.add_file_reference(ref, true)
  t.build_configurations.each do |c|
    c.build_settings["CODE_SIGN_ENTITLEMENTS"] = "Runner/Runner.entitlements"
    c.build_settings["DEVELOPMENT_TEAM"] = ENV["TEAM_ID"]
    c.build_settings["CODE_SIGN_STYLE"] = "Automatic"
  end
  p.save' "$P/ios/Runner.xcodeproj"

if [ -n "${GOOGLE_SERVICE_INFO_PLIST:-}" ]; then
  printf '%s' "$GOOGLE_SERVICE_INFO_PLIST" > "$P/GoogleService-Info.plist"
  FIREBASE="included in this package"
else
  FIREBASE="NOT included: Hatly gives you GoogleService-Info.plist separately; put it next to build-ios.sh"
fi

sed "s/YOUR_TEAM_ID/$TEAM_ID/" "$ROOT/deploy/ios/ExportOptions.plist" > "$P/ExportOptions.plist"

# --- One-command build on the provider's Mac ----------------------------------------------------------------------------------
cat > "$P/build-ios.sh" <<'EOF'
#!/usr/bin/env bash
# Builds, signs (your Apple Distribution certificate, Team __TEAM_ID__) and checks Hatly.ipa. Run from this folder: ./build-ios.sh
set -euo pipefail
cd "$(dirname "$0")"
BUNDLE_ID="__BUNDLE_ID__"; TEAM_ID="__TEAM_ID__"; WANT_VERSION="__V__"
die() { echo "STOP: $*"; exit 1; }
PB() { /usr/libexec/PlistBuddy -c "Print :$1" "$2" 2>/dev/null || true; }

# 1. Tools
command -v flutter >/dev/null || die "Flutter is not installed (need __FLUTTER_VERSION__: https://docs.flutter.dev/install/archive)"
command -v pod >/dev/null || die "CocoaPods is not installed (brew install cocoapods)"
XC="$(xcodebuild -version | head -1 | awk '{print $2}')"; [ "${XC%%.*}" -ge 26 ] || die "Xcode $XC is too old: Xcode 26 or newer is required"
FV="$(flutter --version --machine | plutil -extract frameworkVersion raw -o - - 2>/dev/null || flutter --version | head -1)"
case "$FV" in *__FLUTTER_VERSION__*) ;; *) echo "WARNING: Flutter $FV, Hatly builds with __FLUTTER_VERSION__ (flutter version __FLUTTER_VERSION__ is safest)";; esac

# 2. Firebase file (push notifications + SMS codes)
if [ -f GoogleService-Info.plist ]; then cp GoogleService-Info.plist ios/Runner/GoogleService-Info.plist; fi
[ -f ios/Runner/GoogleService-Info.plist ] || die "GoogleService-Info.plist missing: put the file Hatly gave you next to build-ios.sh"
[ "$(PB BUNDLE_ID ios/Runner/GoogleService-Info.plist)" = "$BUNDLE_ID" ] || die "GoogleService-Info.plist is for $(PB BUNDLE_ID ios/Runner/GoogleService-Info.plist), expected $BUNDLE_ID: ask Hatly for the right file"
GAPP="$(PB GOOGLE_APP_ID ios/Runner/GoogleService-Info.plist)"
[[ "$GAPP" =~ ^1:[0-9]+:ios:[0-9a-f]+$ ]] || die "GoogleService-Info.plist has no iOS GOOGLE_APP_ID"
SCHEME="app-${GAPP//:/-}"
plutil -replace CFBundleURLTypes -json "[{\"CFBundleTypeRole\":\"Editor\",\"CFBundleURLSchemes\":[\"$SCHEME\"]}]" ios/Runner/Info.plist

# 3. Build + sign (automatic signing with your team; Xcode must be signed in to your Apple account: Xcode → Settings → Accounts)
flutter clean >/dev/null
flutter pub get
flutter build ipa --release --export-options-plist=ExportOptions.plist \
  --dart-define=API_BASE_URL=__API_BASE_URL__ --dart-define=HATLY_APP_ID=customer-ios

# 4. Check what was built
IPA="$(ls build/ios/ipa/*.ipa | head -1)"; [ -f "$IPA" ] || die "no .ipa produced"
CHK="$(mktemp -d)"; unzip -q "$IPA" -d "$CHK"; APP="$(ls -d "$CHK"/Payload/*.app)"
GOT_ID="$(PB CFBundleIdentifier "$APP/Info.plist")"
GOT_V="$(PB CFBundleShortVersionString "$APP/Info.plist")+$(PB CFBundleVersion "$APP/Info.plist")"
ENT="$(codesign -d --entitlements :- "$APP" 2>/dev/null)"
APS="$(echo "$ENT" | plutil -extract aps-environment raw -o - - 2>/dev/null || echo none)"
# plutil -extract reads dots as nesting, so it can never find this dotted key: read it with PlistBuddy from a file.
ENT_FILE="$(mktemp)"; printf '%s' "$ENT" > "$ENT_FILE"
ATT="$(/usr/libexec/PlistBuddy -c 'Print :com.apple.developer.devicecheck.appattest-environment' "$ENT_FILE" 2>/dev/null || echo none)"
rm -f "$ENT_FILE"
TEAM="$(codesign -dv "$APP" 2>&1 | sed -n 's/^TeamIdentifier=//p')"
AUTH="$(codesign -dvv "$APP" 2>&1 | sed -n 's/^Authority=//p' | head -1)"
echo "bundle=$GOT_ID version=$GOT_V team=$TEAM signed_by=$AUTH aps-environment=$APS app-attest=$ATT"
[ "$GOT_ID" = "$BUNDLE_ID" ] || die "bundle id is $GOT_ID"
[ "$GOT_V" = "$WANT_VERSION" ] || die "version is $GOT_V, expected $WANT_VERSION"
[ "$TEAM" = "$TEAM_ID" ] || die "signed by team $TEAM, expected $TEAM_ID"
case "$AUTH" in "Apple Distribution"*|"iPhone Distribution"*) ;; *) die "not signed for the App Store ($AUTH)";; esac
[ "$APS" = production ] || die "push entitlement missing: tick Push Notifications on the App ID $BUNDLE_ID"
[ "$ATT" = production ] || die "App Attest entitlement missing: tick App Attest on the App ID $BUNDLE_ID"
[ -f "$APP/GoogleService-Info.plist" ] || die "GoogleService-Info.plist not inside the app"
mkdir -p signed; cp "$IPA" signed/Hatly.ipa; rm -rf "$CHK"
shasum -a 256 signed/Hatly.ipa
echo "OK: signed/Hatly.ipa — send Hatly its SHA-256, then upload with Transporter (PROVIDER_GUIDE.md step 6)."
EOF
sed -i.bak -e "s|__TEAM_ID__|$TEAM_ID|g" -e "s|__BUNDLE_ID__|$BUNDLE_ID|g" -e "s|__V__|$V|g" -e "s|__FLUTTER_VERSION__|$FLUTTER_VERSION|g" -e "s|__API_BASE_URL__|$API_BASE_URL|g" "$P/build-ios.sh" && rm -f "$P/build-ios.sh.bak"
! grep -q "__[A-Z_]*__" "$P/build-ios.sh" || { echo "unfilled placeholder in build-ios.sh"; exit 1; }
chmod +x "$P/build-ios.sh"

cat > "$P/BUILD.md" <<EOF
# Hatly customer app (iOS) — Plan B build package ${V}

Production source snapshot of commit \`${SHA}\` (bundle ID \`${BUNDLE_ID}\`, Team \`${TEAM_ID}\`, API \`${API_BASE_URL}\`).
**Do not change the code, name, version or build number.** Report any problem to Hatly; Hatly fixes it at the source and sends a new
package. Keep this package confidential, use it only to publish Hatly, and delete it when Hatly asks.

Firebase file: ${FIREBASE}.

## Before you build (once) — your Apple account
1. App ID **Explicit** \`${BUNDLE_ID}\` with **Push Notifications** and **App Attest** ticked (PROVIDER_GUIDE.md step 2).
2. Push key for Hatly (PROVIDER_GUIDE.md step 3), App Store Connect record (step 4).
3. Xcode 26 or newer, signed in to your Apple account (Xcode → Settings → Accounts), with your **Apple Distribution** certificate.
4. Flutter ${FLUTTER_VERSION} and CocoaPods (\`brew install cocoapods\`).

## Build (one command)
\`\`\`bash
unzip ${PKG}.zip && cd ${PKG}
cp ~/Downloads/GoogleService-Info.plist .     # only if Hatly gave it to you separately
./build-ios.sh
\`\`\`
It checks your tools and the Firebase file, builds the Production app, signs it with your team (automatic signing), and checks the
result: bundle ID, version ${V}, your Team ID, Apple Distribution signature, Push and App Attest. It writes \`signed/Hatly.ipa\`.

**If automatic signing fails** (manual way, same result): \`flutter pub get\`, then
\`flutter build ios --release --config-only --dart-define=API_BASE_URL=${API_BASE_URL} --dart-define=HATLY_APP_ID=customer-ios\`
(after running steps 1–2 of build-ios.sh, or copying GoogleService-Info.plist into ios/Runner/), open \`ios/Runner.xcworkspace\`,
Runner → Signing & Capabilities → Team ${TEAM_ID}, then **Product → Archive → Distribute App → App Store Connect**.

## After the build
Continue with PROVIDER_GUIDE.md **step 6** (upload with Transporter), **steps 7–8** only when Hatly says so.
No TestFlight testers. Send Hatly the SHA-256 that build-ios.sh prints before you upload.
EOF
cp "$ROOT/docs/launch/IOS_PROVIDER_GUIDE_PLAN_B.md" "$P/PROVIDER_GUIDE.md"   # the Plan B guide (IOS_PROVIDER_GUIDE.md is for the archive)

bash "$ROOT/scripts/launch/scan-release-artifact.sh" "$P" source
NOW="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
cat > "$P/MANIFEST.json" <<EOF
{ "application": "Hatly customer app — iOS source package (Plan B)", "environment": "production", "bundle_id": "$BUNDLE_ID",
  "team_id": "$TEAM_ID", "version": "${V%+*}", "build": "${V#*+}", "git_commit": "$SHA", "generated_utc": "$NOW",
  "api_base_url": "$API_BASE_URL", "flutter": "$FLUTTER_VERSION", "minimum_xcode": "26",
  "contents_allowlist": "$(IFS=,; echo "${ALLOW[*]}")", "firebase_plist": "$FIREBASE",
  "required_capabilities": ["Push Notifications", "App Attest"],
  "required_entitlements": { "aps-environment": "production", "com.apple.developer.devicecheck.appattest-environment": "production" } }
EOF
python3 -m json.tool "$P/MANIFEST.json" >/dev/null
(cd "$WORK" && zip -qry "$OUT/$PKG.zip" "$PKG")
(cd "$OUT" && shasum -a 256 "$PKG.zip" | tee "$PKG.zip.sha256")
echo "Plan B package: $OUT/$PKG.zip ($(find "$P" -type f | wc -l | tr -d ' ') files)"
