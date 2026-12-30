# Decisions and open questions

| ID | State | Decision / question |
| --- | --- | --- |
| D-001 | Confirmed | Portal presents CRM/LMS links; independent product authorization unchanged. |
| D-002 | Confirmed | Shared /login, supplied composition and official brand/design system remain. |
| D-003 | Alignment | React/Vite/TS frontend; exact package manifests authoritative. |
| D-004 | Authorized | Real centralized portal-owned identity/session. Node.js/Express/Prisma/MariaDB sessions and CSRF with owner-agreed /portal-api contract, no assumed Google/SSO. |
| D-005 | Confirmed | Superadmin all active registered apps; admin reserved, no implicit elevation; ordinary user explicitly assigned apps only, zero valid. Deny by default. |
| D-006 | Deferred | Live deployment/routing, real account provisioning, product SSO, costs; approval and release gate needed. |
| D-007 | Confirmed implementation direction | Dedicated MySQL-compatible portal database, Prisma migrations, Prisma/adapter 7.10.1 and MariaDB connector 3.5.4 (security-patched vs CRM's baseline); operator CLI, server-side 8h non-remember / 14d remember caps; exact configuration/manifests and DTOs in contract/implementation. |
| D-008 | Deferred | Reserved admin role semantics beyond no implicit rights, self-service login/reset and cross-product entitlement integration. |

Framework decision: the owner chose the same backend stack as CRM, rather than the initially proposed alternate backend. No previous framework implementation is a deliverable or deployable artifact.

Record open decision resolution with owner, context, tradeoff and verification. No future privilege or production permission inferred.
