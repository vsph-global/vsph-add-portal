# VSPH App Portal — Milestone State

**Updated:** 2026-12-30
**Working repository:** [ThunderKhan/vsph-app-portal](https://github.com/ThunderKhan/vsph-app-portal). Auth review baseline: 86fb1c6cad7ef120c1f7e155e04059d2b11c17db.

- Direction authorized: branded portal login UI using the supplied reference; reuse VSPH Leads design system and brand assets. Use familiar engineering/agent/ticket docs.
- Combined review branch contains the documentation foundation and branded login preview (TCT-001). Exact reviewed frontend source 55352b5557caeb496de264f212b168d4367b7b8d; local locked install, strict typecheck, build and independent browser acceptance passed. Human acceptance/merge and any production launch remain pending.
- Real portal identity/session and app grants (TCT-002/003) implemented on isolated `feat/portal-auth-crm`, following CRM’s Node.js/Express/Prisma/MySQL-compatible stack with a separate portal DB and security-patched Prisma dependencies. Native MariaDB 11.8.9 migrations, 12/12 real HTTP/operator tests, schema drift check, independent browser acceptance and interactive operator bootstrap passed; dependency audit reported zero findings. Human review, upstream integration and production release still pending. CRM and LMS authentication remain separate; no existing product routes or live data changed. See [auth/access contract](docs/08_AUTH_ACCESS_CONTRACT.md).
- [TCT tracker](docs/tickets/README.md) enumerates proposed slices. Login UI review is baseline. Auth/access work authorized; release remains gated on actual tests and human approval.
- Source skill library pinned to official VSPH Leads 99335d1b76e7858c6a74bdfff9a53316806a286d. The noncommercial motion-web subset is excluded; Better Microcopy is a separate licensed portal addition; import evidence in [Agent infrastructure](docs/AGENT_INFRASTRUCTURE.md).

Record routine progress in ticket/PR, not STATE. See [START](START.md) and [decisions](docs/14_DECISIONS.md).
