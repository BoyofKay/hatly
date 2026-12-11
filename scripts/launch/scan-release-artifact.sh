#!/usr/bin/env bash
# Fails (exit 1) when a release folder that will leave our hands contains something that must not: source code, key/credential
# files, environment files, database dumps, or text that looks like a private key, cloud token or server credential.
# Public client configuration is allowed (API base URL, Firebase client config GoogleService-Info.plist, bundle-restricted map key).
# Usage: scan-release-artifact.sh <folder> [binary|source]
#   binary (default): a compiled app/archive — no source files of any kind allowed.
#   source: the sanitized customer source package (IOS_RELEASE_TRACK.md §B) — Dart/Swift source allowed, the rest the same.
set -euo pipefail
DIR="${1:?folder}"; MODE="${2:-binary}"
fail=0
say() { echo "SCAN FAIL: $*"; fail=1; }

# 1. File names that never belong in a release.
while IFS= read -r -d '' f; do say "forbidden file: ${f#$DIR/}"; done < <(find "$DIR" -type f \( \
  -name '*.p8' -o -name '*.p12' -o -name '*.pfx' -o -name '*.pem' -o -name '*.key' -o -name '*.jks' -o -name '*.keystore' \
  -o -name '*.mobileprovision' -o -name 'id_rsa*' -o -name 'id_ed25519*' -o -name '.env' -o -name '.env.*' -o -name '*.env' \
  -o -name '*.sql' -o -name '*.dump' -o -name '*.sqlite' -o -name '*.db' -o -name 'service-account*.json' \
  -o -name 'google-services.json' -o -name 'key.properties' -o -name 'Local.xcconfig' -o -name '*.tfstate' -o -name '.npmrc' \
  -o -name 'wrangler.toml' -o -name 'docker-compose*.yml' \) -print0)
while IFS= read -r -d '' d; do say "forbidden folder: ${d#$DIR/}"; done < <(find "$DIR" -type d \( -name .git -o -name node_modules \
  -o -name backend -o -name dashboard -o -name driver-app -o -name migrations -o -name .github \) -print0)
if [ "$MODE" = binary ]; then
  while IFS= read -r -d '' f; do say "source file in a binary release: ${f#$DIR/}"; done < <(find "$DIR" -type f \( \
    -name '*.dart' -o -name '*.swift' -o -name '*.m' -o -name '*.h' -o -name '*.ts' -o -name '*.kt' -o -name '*.java' \
    -o -name 'pubspec.yaml' -o -name 'pubspec.lock' -o -name 'Podfile*' \) -print0)
fi

# 2. Content that looks like a secret, anywhere (binary-safe).
PATTERNS=(
  'BEGIN ([A-Z]+ )?PRIVATE KEY'
  '"private_key"[[:space:]]*:'
  'AKIA[0-9A-Z]{16}'
  'gh[pousr]_[A-Za-z0-9]{36}'
  'github_pat_[A-Za-z0-9_]{20,}'
  'sk_live_[A-Za-z0-9]{10,}'
  'xox[abpr]-[A-Za-z0-9-]{10,}'
  'postgres(ql)?://[^[:space:]"]+:[^[:space:]"@]+@'
  'redis://[^[:space:]"]*:[^[:space:]"@]+@'
  '(JWT|SESSION|DB|DATABASE|REDIS|POSTGRES)_(SECRET|PASSWORD|URL)[[:space:]]*='
  'PROD_SSH_KEY|ANDROID_KEYSTORE_PASSWORD|APP_STORE_CONNECT_PRIVATE_KEY|CERTIFICATE_PRIVATE_KEY'
  '152\.228\.240\.4'
)
for p in "${PATTERNS[@]}"; do
  while IFS= read -r f; do say "secret-like content /$p/ in ${f#$DIR/}"; done < <(grep -rlaE "$p" "$DIR" 2>/dev/null || true)
done

if [ "$fail" = 1 ]; then echo "Release scan FAILED for $DIR"; exit 1; fi
echo "Release scan passed for $DIR ($MODE): $(find "$DIR" -type f | wc -l | tr -d ' ') files, no forbidden files or secret-like content."
