#!/usr/bin/env bash
# PLAN B ONLY (IOS_RELEASE_TRACK.md §B): a disposable snapshot of the customer app's source, for a publishing provider who cannot
# use the compiled archive. Built from ONE commit with an explicit ALLOWLIST (never "copy everything, then delete"): customer app
# code, iOS project, assets, fonts, translations, dependency manifest + lockfile. No backend, admin panel, driver app, Android
# project, tests, CI, docs, Git history or secrets. The Firebase iOS client file (public client configuration) and the push
# entitlement are added when GOOGLE_SERVICE_INFO_PLIST is given. Fails when the scan finds anything forbidden.
# Never shared automatically: the owner decides. Never developed further: fixes go to the main repository and a new snapshot.
#
# Usage (from the repository root): scripts/launch/customer-source-package.sh <commit> <out-dir>
set -euo pipefail
SHA="${1:?commit}"; OUT="${2:?out dir}"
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

if [ -n "${GOOGLE_SERVICE_INFO_PLIST:-}" ]; then
  printf '%s' "$GOOGLE_SERVICE_INFO_PLIST" > "$P/ios/Runner/GoogleService-Info.plist"
  cat > "$P/ios/Runner/Runner.entitlements" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>aps-environment</key><string>production</string></dict></plist>
EOF
  PUSH="on (add GoogleService-Info.plist to the Runner target and set CODE_SIGN_ENTITLEMENTS = Runner/Runner.entitlements; BUILD.md)"
else
  PUSH="off (no GoogleService-Info.plist given)"
fi

cat > "$P/BUILD.md" <<EOF
# Hatly customer app (iOS) — build snapshot ${V}

Snapshot of commit \`${SHA}\`. Do not change the code: report problems to Hatly, who fixes them at the source and sends a new snapshot.

1. Xcode 26 or newer, Flutter 3.47.3 (\`flutter --version\`).
2. \`flutter pub get\`
3. Push notifications: ${PUSH}.
4. \`flutter build ipa --release --dart-define=API_BASE_URL=https://api.hatly.dev/api/v1 --dart-define=HATLY_APP_ID=customer-ios\`
   (sign with your Apple Distribution certificate; bundle ID \`dev.hatly.customer\`, version ${V}).
5. Continue with PROVIDER_GUIDE.md from step 5 (check, upload, submit only when Hatly says so).
EOF
cp "$ROOT/docs/launch/IOS_PROVIDER_GUIDE.md" "$P/PROVIDER_GUIDE.md"

bash "$ROOT/scripts/launch/scan-release-artifact.sh" "$P" source
NOW="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
cat > "$P/MANIFEST.json" <<EOF
{ "application": "Hatly customer app — source snapshot (Plan B)", "environment": "production", "bundle_id": "dev.hatly.customer",
  "version": "${V%+*}", "build": "${V#*+}", "git_commit": "$SHA", "generated_utc": "$NOW",
  "contents_allowlist": "$(IFS=,; echo "${ALLOW[*]}")", "push": "$PUSH",
  "required_entitlements": { "aps-environment": "production", "com.apple.developer.devicecheck.appattest-environment": "production" } }
EOF
(cd "$WORK" && zip -qry "$OUT/$PKG.zip" "$PKG")
(cd "$OUT" && shasum -a 256 "$PKG.zip" | tee "$PKG.zip.sha256")
echo "Plan B snapshot: $OUT/$PKG.zip ($(find "$P" -type f | wc -l | tr -d ' ') files)"
