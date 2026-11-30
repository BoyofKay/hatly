---
name: hatly-iteration
description: Run one Hatly iteration through the owner's standing SDLC (intake → develop → integrate once → QA candidate → UAT → approval → go live → close).
disable-model-invocation: true
argument-hint: "[outcome and topic]"
---
Follow AGENTS.md "Standing SDLC" and docs/launch/CICD_AND_BRANCHES_2026-11-30.md. Topic: `$ARGUMENTS`.

1. **Intake.** Map affected roles (customer, driver, vendor, admin), apps (customer-app, driver-app, dashboard, backend), data and migrations. Run the `business-rules-guard` agent on the plan; bring back only unresolved business choices.
2. **Develop.** One branch `iteration/YYYY-MM-DD-topic` from the latest `main`. Tests and timestamped migrations with the change. Run `bilingual-ux-reviewer` on changed screens.
3. **Integrate once.** One PR to `main`; CI picks jobs by changed paths. While the repo is private the Actions budget blocks runs - follow the visibility procedure (exposure-auditor first). Merge once; merging never deploys.
4. **QA candidate.** Pin the merged SHA; `ACTION=qa-refresh`; build only the affected QA app(s) with `Hatly QA Android APKs` (`.qa` identity).
5. **UAT.** Verify the technical flow yourself; the owner accepts on devices/dashboard; record pass/fail against the SHA and artifacts.
6. **Approval.** The accepted SHA is tagged `approved-YYYY-MM-DD` (suffix if taken); record UAT evidence and pending Production migrations.
7. **Go live** only on the owner's release authorization: verify backup, migrations and deploy in dependency order (`ACTION=deploy`), build each Production artifact once from the approved source.
8. **Close.** Record deployed SHA, migrations, downloads, smoke checks and rollback reference in `HATLY_MASTER_PROJECT_HANDOFF.md` §12 (newest first).
