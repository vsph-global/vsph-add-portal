# Technical Requirements — Portal

Frontend React + Vite + TypeScript, existing design and local lockfile preserved. Owner-selected stack matches VSPH CRM: Node.js ESM JavaScript, Express 5.2.1, Prisma 7.10.1 and @prisma/adapter-mariadb 7.10.1 (MariaDB connector 3.5.4) with MySQL-compatible datasource, Node built-in test runner. Portal has its own database/schema and migration history, never CRM/LMS records. Node scrypt, database-backed opaque sessions and CSRF protect authentication. Exact lockfile/manifests govern commands; no unnecessary cloud services. Portal owns independent identity, session, registry and grants.

- Trust belongs to portal server, not browser. Server-side token identifiers and secure scoped session cookies; password hashing, CSRF, rate limiting, session lifecycle. Do not share product credentials or bypass separate auth.
- Authorize with current account/role, active registered app and explicit per-user grant (superadmin all; reserved admin no implicit power). List and launch share policy. Launch destinations fixed and allowlisted.
- Boundary DTOs never expose password hashes/session tokens/internal role assignment inputs. Generic login failure, protected requests denied; exception handling fails closed.
- Follow agreed HTTP endpoints/DTOs in the contract; record exact implemented schema/config and tested commands including negative cases. See [contract](08_AUTH_ACCESS_CONTRACT.md), [data](10_DATA.md), [security](12_SECURITY.md), [evaluation](11_EVALUATION.md).

No deployment or production permissions change under this development scope.

CRM evidence: [backend/package.json](https://github.com/vsph-global/crm-vsph/blob/main/backend/package.json), [Prisma schema](https://github.com/vsph-global/crm-vsph/blob/main/backend/prisma/schema.prisma), [MariaDB adapter](https://github.com/vsph-global/crm-vsph/blob/main/backend/src/lib/prisma.js). CRM's actual locked baseline is Prisma/adapter 7.8.0, connector 3.4.5. Owner approved patched portal dependencies following security advisories; final lockfile audit and regression suite remain gates, not implied by version alone. Matching stack is not permission to reuse weak TLS options, CRM credentials, schema or session implementation.
