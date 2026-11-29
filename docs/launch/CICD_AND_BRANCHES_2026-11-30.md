# CI/CD and branches — inventory and plan (launch brief §5–§6), 2026-11-30

Status: CI selection implemented on `iteration/2026-11-30-qa-environment`; branch cutover **proposed** (remote deletions need the owner's
approval of the exact list below). Nothing here deploys or publishes anything.

## 1. Workflows — before → after

| Workflow | Before | After (this iteration) |
|---|---|---|
| `ci.yml` | every push to any branch (except the two app-build branches) **and** every pull request → two full runs per commit on PR branches; full runs on `ops-request` pushes; all jobs whatever changed; E2E tied to `master` (never ran) | pull requests + `main` after merge + manual. A `changes` job selects jobs by path: backend (unit, build, integration), dashboard, customer app, driver app, ops scripts. `ci.yml` / root package files widen to everything. Manual run = everything. E2E: manual only, **advisory** (10 older suites fail — see handoff §12). |
| `customer-app-build.yml` | push to `app-build`; builds AAB + APK; debug-signed fallback | unchanged trigger for now; Play bundle fails closed (`play_bundle` input), `.aab` published only when upload-signed, certificate SHA-256 recorded (PR #3) |
| `driver-app-build.yml` | push to `driver-app-build` | unchanged for now |
| `hatly-qa-apks.yml` | push to a dated feature branch + manual; same package id as production | manual only, app = customer / driver / both; QA identity (`.qa` package, "… QA" name), QA API, package id verified inside the APK, plain APK download |
| `production-ops.yml` | push of `ops/REQUEST` to `ops-request`; `production` environment | unchanged entry; new read-only `inspect`, `edge-move/rollback`, `rehearsal`, `qa-refresh`; reset uses the reviewed script + keep list |

Measured cost driver (2026-11-29): while private, the Actions budget blocks every run, including production operations — every build or
operation needs a public window or an Actions budget (owner decision). Before this change a typical iteration commit ran CI twice
(push + PR, ~6 jobs each); now once, and only the affected jobs.

## 2. Remote branches (2026-11-29, compared with `main` by ancestry and patch-equivalence)

| Branch | Tip | Relationship to `main` | Disposition (proposed) |
|---|---|---|---|
| `main` | current | the development + release line | keep — make it the GitHub default |
| `feature/register-release-1` (current default) | d9837a1 | docs commit equal in content to `main`'s AGENTS.md/CLAUDE.md | retire after the default moves to `main` |
| `feature/uat-fixes-20261127` | = main lineage | fully in `main` | retire |
| `master`, `release/admin-vendor-20261101` | 0f704e0 | fully in `main` (old release line) | retire (keep a tag `archive/master-0f704e0`) |
| `admin-panel-review`, `feature/customer-driver-profile-shift-brand-20261123`, `feature/customer-ui-safe-recovery-service-entry-20261123`, `feature/delivery-zones-grouped-editor-20261123`, `feature/driver-operations-finance-20261124`, `feature/driver-profile-admin-polish-20261124`, `feature/owner-round-20261127`, `feature/ui-artwork-compact-20261124`, `feature/ux-polish-current-release-20261123`, `feature/ux-polish-validation-20261123`, `feature/visual-hero-favorites-driver-20261124`, `fix/admin-arabic-localization-20261125`, `fix/neighborhoods-current-release-20261123`, `fix/recover-two-column-sectors-hero-banners-20261123` | various | fully contained in `main` | retire |
| `feature/profile-shift-brand-20261123` | 6afd2dc | 44 commits not in `main` (branched 2026-11-15; features later redone on another line) | **review**: tag `archive/…` then retire, unless the owner wants something from it |
| `feature/ux-polish-shift-favorites-20261123` | 3c90784 | 59 commits not in `main` (same) | **review**, as above |
| `fix/delivery-zones-neighborhoods-20261123` | fee8bcf | 49 commits not in `main` (same) | **review**, as above |
| `wip/customer-app-settings-locale` | fc782e1 | 7 commits not in `main` (WIP, 2026-11-20) | **review**, as above |
| `app-build`, `driver-app-build` | build triggers | point at released sources | keep until §3 step 3 replaces them with manual dispatch |
| `ops-request` | operations trigger | requests + their source | keep (protected production operations path) |
| `ops-log` | operation logs | audit trail (redacted) | keep until a durable private audit store replaces it (it is public whenever the repo is) |
| `iteration/*` | current work | open PRs | merge once each, then delete |

## 3. Cutover to `main` only (needs the owner's approval for steps 4–5)

1. Every change: `iteration/YYYY-MM-DD-topic` from `main` → one PR → affected checks → merge once (in place since 2026-11-29: PR #3, #4).
2. Tag recoverable refs for the four "review" branches (`archive/<name>`), so nothing unique is lost.
3. Replace the build-branch pushes (`app-build`, `driver-app-build`) with manual dispatch inputs (app, environment, artifact) on the
   pinned SHA — a merge never builds or deploys by itself.
4. Set the GitHub default branch to `main` (owner: Settings → General → Default branch) after checking branch protections.
5. Delete the retired remote branches — only the exact list approved by the owner; never by pattern, never a force-push.

Finished means: a new Claude or Codex session starts from `main`, reads AGENTS.md + the handoff §12, sees the deployed release
(`/api/v1/health` → `release`) and the QA release (`https://api-sales.hatly.dev/api/v1/health`), and makes one iteration PR.
