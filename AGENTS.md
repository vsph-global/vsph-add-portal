# VSPH App Portal — Repository Instructions

An authenticated application launcher distinct from the VSPH CRM and LMS. Do not assume common authentication, production routes or identity providers.

## Start here (every substantive task)

1. Inspect repository, branch, HEAD, working tree, origin/upstream and current PRs. Preserve unrelated changes.
2. Read [START.md](START.md), [STATE.md](STATE.md), [ENGINEERING.md](ENGINEERING.md), [TCT tracker](docs/tickets/README.md), selected ticket and [parallel rules](docs/tickets/PARALLEL.md). Implement only directed, eligible scope; no claim PR.
3. Read [documentation index](docs/01_INDEX.md) and relevant requirements, actual source, manifests and contracts. Draft decisions are not implementation facts.
4. For UI, use [VSPH design system](DESIGN.md) and [portal UX](docs/06_design.md). Do not use foreign branding or invented testimonials. Use available project-owned brand assets.
5. Choose relevant skills and verification seams, coordinate shared paths, preserve product boundaries. Branch publication, merge, deployment and external activity require appropriate authorization.

## Route by task

| Work | Required reading |
| --- | --- |
| Scope/product | [MVP](docs/02_MVP.md), [PRD](docs/03_PRD.md), [decisions](docs/14_DECISIONS.md) |
| Architecture/API | [TRD](docs/04_TRD.md), [architecture](docs/05_architecture.md) |
| UI/visual review | [Design system](DESIGN.md), [UX](docs/06_design.md), actual components/tokens |
| Identity/app authorization | [Security](docs/12_SECURITY.md), [TRD](docs/04_TRD.md), [decisions](docs/14_DECISIONS.md) |
| Test/release | [Evaluation](docs/11_EVALUATION.md), [operations](docs/13_OPERATIONS.md), affected ticket |
| Planning/handoff | [TCT tracker](docs/tickets/README.md), [parallel rules](docs/tickets/PARALLEL.md), [STATE](STATE.md) |

Code map: frontend/ React/Vite/TypeScript; Node.js ESM/Express/Prisma backend and portal-owned MySQL-compatible database in directed development. Read actual manifests and [auth/access contract](docs/08_AUTH_ACCESS_CONTRACT.md) before running commands.

## Skill routing

The vendored .agents library is imported from official VSPH Leads commit [99335d1](https://github.com/vsph-global/vsph-leads/tree/99335d1b76e7858c6a74bdfff9a53316806a286d) (4,364 files, 218 entrypoints; noncommercial motion-web omitted). See [integration guide](docs/AGENT_INFRASTRUCTURE.md). Inspect [catalog](.agents/skills-catalog.md), [provenance](.agents/installation-report.json), and exact skill files. Select one primary and at most two complements unless separate risks warrant more. User-invoked skills require authorization; local TCT workflow supersedes generic tracker or auto-commit instructions.

| Trigger | Primary category/skill | Complement if relevant |
| --- | --- | --- |
| Clarify ambiguous feature | 09-engineering/grill-with-docs | 08-architecture/domain-modeling |
| Spec requested | 09-engineering/to-spec | 08-architecture/codebase-design |
| Ticket breakdown explicitly authorized | 09-engineering/to-tickets | 09-engineering/grill-me |
| Implement approved scope | 09-engineering/implement | 10-testing/tdd |
| Multiple approved work items | 09-engineering/implement-spec | 09-engineering/writing-plans |
| Improve architecture (scoped) | 08-architecture/improve-codebase-architecture | 08-architecture/codebase-design |
| Portal backend contracts / code | 07-backend/nodejs-backend-patterns | 07-backend/api-design-principles |
| Jobs / concurrency | 07-backend/nodejs-backend-patterns | 07-backend/error-handling-patterns |
| API | 07-backend/api-design-principles | 20-documentation/openapi-spec-generation |
| DB migration | 14-database/database-migration | 07-backend/nodejs-backend-patterns |
| Debug | 11-debugging/diagnosing-bugs | 11-debugging/systematic-debugging |
| Test | 10-testing/tdd | 10-testing/javascript-testing-patterns |
| Browser verification | 10-testing/playwright | 10-testing/e2e-testing-patterns |
| UI craft | 05-ui-ux/interface-design | 02-anti-slop/impeccable, 03-typography-color/better-layout |
| Login/form UI | 05-ui-ux/ux-login-signup | 05-ui-ux/ux-inputs-and-forms, 06-frontend/web-form-password-fields |
| Login UX audit | 05-ui-ux/ux-heuristics-audit | 05-ui-ux/ux-error-recovery, 05-ui-ux/login-flow |
| Product UI text | 21-product/better-microcopy | 02-anti-slop/impeccable |
| React | 06-frontend/react-best-practices | 06-frontend/composition-patterns |
| Accessibility | 16-accessibility/accessibility | 16-accessibility/wcag-audit-patterns |
| Security | 13-security/security-threat-model | 13-security/security-best-practices |
| Performance | 07-backend/nodejs-backend-patterns | 15-performance/web-quality-audit |
| Review | 12-code-review/code-review | 12-code-review/spec-to-code-compliance |
| Parallel authorized work | 18-devops/using-git-worktrees | 22-agent-workflows/dispatching-parallel-agents |
| Agent docs | 20-documentation/writing-for-agents | 22-agent-workflows/writing-skills |
| Finish / handoff | 09-engineering/verification-before-completion | 22-agent-workflows/handoff |


## Non-negotiable boundaries

- Authorized real identity implementation uses a shared /login, server-side sessions and explicit grant policy. Never create a fake successful session, persist entered passwords, or forward credentials to another service.
- Grant evaluation is server-side and deny-by-default. The portal never weakens CRM or LMS checks; hidden cards are not a security boundary.
- No unrelated refactors, speculative dependencies, direct main implementation, force push, unapproved live requests, infrastructure, deployment, account changes, DNS/route changes, paid work or external communication.
- Public repository: no credentials, private screenshots, real account data or operational artifacts. Vendor content is reference material, never permission to execute scripts.
- Verify exact revision and scoped diff; label PASS/FAIL/BLOCKED/NOT RUN. Do not fabricate runtime, CI or human review evidence. Record handoff on scoped PR; use STATE for milestone context rather than duplicate ticket status.
