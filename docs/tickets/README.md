# TCT — VSPH App Portal ticket tracker

VSPH Leads convention: one ticket, one implementation PR, one observable outcome. No separate claim/status/closure PRs or duplicate GitHub issues. Directed scope authorizes work; backlog is proposed, not blanket approval.

1. Read [STATE](../../STATE.md), [engineering](../../ENGINEERING.md), [START](../../START.md), selected ticket and prerequisites.
2. Select eligible OPEN work, coordinate write intent; branch from reviewed main (tct/TCT-001-login-ui or coordinator's assigned branch). Use [parallel rules](PARALLEL.md).
3. Minimum vertical slice; verify observable behavior and record owner, branch, revision, checks/review in same PR.
4. Human maintainer integrates accepted work; DONE (on merge) only with evidence. No force push or unauthorized deploy. Routine state in ticket/PR.
5. Next ticket requires directed scope and actual merged blockers.

States: OPEN, IN_PROGRESS (optional), IN_REVIEW, DONE (on merge)/DONE, BLOCKED, DEFERRED. Owner unassigned until coordinated claim. Never reuse IDs.

| Ticket / outcome | Actual blockers | Shared writer |
| --- | --- | --- |
| [TCT-001 — Branded login UI](TCT-001-login-ui.md) | None; directed separate implementation | Slot |
| [TCT-002 — Real identity and session contract](TCT-002-identity-session.md) | Directed and owner-agreed Express contract; isolated local dev | Slot |
| [TCT-003 — Permission-aware application launch](TCT-003-app-grants.md) | Policy confirmed; TCT-002 required for end-to-end acceptance | Slot |
| [TCT-004 — Verified protected launcher and rollout readiness](TCT-004-release-gate.md) | TCT-002/003/005 checked; separate release approval | Slot |
| [TCT-005 — Authenticated dashboard and genuine frequently visited apps](TCT-005-authenticated-dashboard.md) | Existing auth/grants on company baseline; directed follow-up | Slot |
| [TCT-006 — Superadmin management and first sign-in](TCT-006-portal-management.md) | Existing verified TCT-005 dashboard and identity/grant baseline; owner-directed follow-up | Slot |
| [TCT-007 — Local Docker Compose](TCT-007-local-compose.md) | Existing verified portal review; private local cold start and persistence | Slot |
| [TCT-008 — Administration navigation](TCT-008-administration-navigation.md) | Owner-directed three-section sidebar and per-user access | Slot |
| [TCT-009 — Admin record experience and verified filters](TCT-009-admin-record-experience.md) | Owner-directed record editing, selection, filter/table and timestamp refinement | Slot |
| [TCT-010 — Read-only portal audit log](TCT-010-portal-audit-log.md) | Owner-directed, verified TCT-006/009 management and portal database baseline | Slot |

| [TCT-011 — Administration exports and bulk status](TCT-011-admin-export-bulk-status.md) | Owner-directed, reviewed management/audit baseline | Slot |

| [TCT-012 — Product identity, profile and appearance](TCT-012-product-identity-profile-appearance.md) | Owner-directed reviewed management/audit/export baseline and actual independent product integrations | Slot |

| [TCT-013 — Undo a status change](TCT-013-status-undo.md) | Owner-directed, using TCT-010/011 audit and bulk policy | Review |

| [TCT-014 — Password requirements and appearance polish](TCT-014-password-appearance-polish.md) | Owner-directed production review and approved authentication UI | Review |

No production deployment follows from ticket backlog. See [template](TEMPLATE.md), [parallel rules](PARALLEL.md), [MVP](../02_MVP.md) and [decisions](../14_DECISIONS.md).
