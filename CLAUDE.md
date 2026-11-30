# Claude project instructions

@AGENTS.md

Read and follow AGENTS.md and the referenced project runbooks before making changes. AGENTS.md is the shared source of truth; do not maintain a conflicting duplicate policy.

## Expert reviews (Claude Code tools, owner decision 30 Nov 2026)

AGENTS.md stays the source of truth for rules. This section only says which Claude Code tools to use, so that solutions are the best fit for their purpose (scalable, secure, cheap to run), not just the quickest to build. A hook (`.claude/hooks/review_nudge.py`) reminds Claude when a change needs one of them; use them without waiting for the reminder too.

| When | Use |
|---|---|
| Before building a new feature, screen flow, endpoint, job or integration | `backend-design:design` skill (or the `backend-design:component-architect` agent) for the design; `backend-design:incident-thinker` agent for failure modes |
| Choosing a library, service, database feature or pattern | `backend-design:boring-tech-advisor` agent: compare with the simpler option, include running cost |
| Any table, column, index, policy or migration | `backend-design:schema-reviewer` agent and `/backend-design:review-migration` |
| Data access, lists, search, pagination, slow screens | `/backend-design:hunt-n-plus-one`, `/backend-design:explain-this-query`, `backend-design:performance-and-scaling` skill |
| Login, permissions, personal data, payments, secrets, uploads | `backend-design:security-reviewer` agent and `/security-review`; for a full audit, the `claude-security:claude-security` skill |
| Every finished iteration, before the PR or merge | `/code-review` on the diff |
| Pricing, orders, settlement or finance | `business-rules-guard` agent (docs/PRODUCT_DECISIONS.md) as well |
| Running costs, plans and sizing (the owner pays for everything) | `founderos:runway-and-unit-economics` skill with the real bills; always prefer the free or cheapest reliable option and say what it costs |

Report findings to the owner in plain, non-technical words: what the problem is, what it costs or risks, and what you recommend.
