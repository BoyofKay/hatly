#!/usr/bin/env bash
# AC-02 / AC-04: the release scan passes a clean package and FAILS on each kind of forbidden content.
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"; SCAN="$HERE/scan-release-artifact.sh"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
clean() { rm -rf "$T/p"; mkdir -p "$T/p/Hatly.app"; echo ok > "$T/p/Hatly.app/App"; echo '<plist/>' > "$T/p/ExportOptions.plist"; }
clean; bash "$SCAN" "$T/p" binary >/dev/null || { echo "FAIL: clean package refused"; exit 1; }
expect_fail() { # $1 label, $2 mode, then a command that plants the content
  local label="$1" mode="$2"; shift 2; clean; "$@"
  if bash "$SCAN" "$T/p" "$mode" >/dev/null 2>&1; then echo "FAIL: not caught: $label"; exit 1; fi
  echo "caught: $label"
}
expect_fail "private key" binary sh -c "printf -- '-----BEGIN PRIVATE KEY-----\nMIIE\n' > '$T/p/Hatly.app/x'"
expect_fail "service account json" binary sh -c "echo '{\"private_key\": \"x\"}' > '$T/p/a.json'"
expect_fail ".env file" binary touch "$T/p/.env"
expect_fail "APNs .p8 key" binary touch "$T/p/AuthKey_ABC.p8"
expect_fail "keystore" binary touch "$T/p/upload.jks"
expect_fail "database dump" source touch "$T/p/prod.dump"
expect_fail "dart source in a binary" binary touch "$T/p/main.dart"
expect_fail "backend folder" source mkdir -p "$T/p/backend"
expect_fail "git history" source mkdir -p "$T/p/.git"
expect_fail "github token" source sh -c "echo 'ghp_abcdefghijklmnopqrstuvwxyz0123456789' > '$T/p/c.txt'"
expect_fail "database url with password" source sh -c "echo 'postgres://u:secret@db:5432/x' > '$T/p/c.txt'"
expect_fail "server address" source sh -c "echo '152.228.240.4' > '$T/p/c.txt'"
clean; touch "$T/p/main.dart"; bash "$SCAN" "$T/p" source >/dev/null || { echo "FAIL: source mode refused Dart source"; exit 1; }
echo "scan-release-artifact: all checks passed"
