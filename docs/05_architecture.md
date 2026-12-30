# Architecture — Portal boundaries

The portal is a separately hosted application: Vite React frontend and portal-owned authentication/authorization backend (Node.js/Express/Prisma/MySQL-compatible MariaDB; implementation in progress).

~~~text
Browser -> shared /login -> Portal identity verification
                           -> scoped server-side session
           authenticated -> trusted active role/app-grant evaluator
                           -> authorized display-safe app metadata
                           -> portal launch endpoint (same policy)
                           -> fixed CRM/LMS entry URL
                           -> product independently enforces auth and resource access
~~~

The portal central authority owns its accounts, roles, registered apps, assignments and session state. Product users, tokens, databases, and direct route access remain separate. No role decision on client; superadmin access to portal links is not product superadmin access. Admin reserved; no implicit elevation. Default deny with zero grants supported. Unknown/disabled products are not launchable; known active products use registered destinations only. Browser preview remains non-authenticating until connected to verified backend. No production changes without approval.

See [contract](08_AUTH_ACCESS_CONTRACT.md), [Security](12_SECURITY.md), [Decisions](14_DECISIONS.md).
