# Portal authentication and access contract

**Scope:** Owner-authorized portal auth and application access development. These are required behaviors for a reviewable implementation, not proof they already work. Login remains at the shared canonical /login. All roles use the same credential verification path; no user-selected role can affect privileges.

## Roles and authorization

| Server-stored role | Sign-in | App entitlement | Other privileges |
| --- | --- | --- | --- |
| superadmin | Normal portal sign-in | All currently active registered apps | No assumed CRM/LMS privileges; portal administration only where a separate explicit endpoint is authorized |
| admin | Normal portal sign-in | Only explicitly granted active registered apps, including zero | Reserved; do not invent hierarchy or delegation |
| user | Normal portal sign-in | Only currently active explicitly granted registered apps; zero grants valid | None |
| Unrecognized/disabled | Refuse authentication/authorization | None | None |

Role resolution and grants are server-side. Explicit app assignments never widen role powers. Reserved admin has the same explicit-app access policy as normal user and cannot assign/change any grants or users. Normal user cannot grant itself or inspect administrative data. No static client role check, grant count or hidden cards substitutes for server enforcement. Registry includes stable keys for CRM and LMS; default unknown, disabled, deleted or inaccessible app is denied.

A superadmin may launch every currently active registered portal app. “Launch” means portal permits navigation to the configured entry URL. It does not create/transfer a product session or override CRM/LMS's independent login, roles or resource checks. Direct product URLs are protected by those products; portal-only restrictions are not a cross-product security guarantee. To enforce unified end-to-end entitlement later, a separately approved product/gateway integration is required.

## Authentication/session rules

- Match normalized email to a portal-owned enabled identity; verify secret using Node's scrypt password hashing with unique random salt, configured work factor and constant-time comparison. No plaintext, reversible passwords, browser localStorage/sessionStorage, logs or URL tokens. Generic bad credentials, atomic database-backed rate windows (60 attempts/peer and 10/normalized identity per five minutes), and explicit session expiry/revocation.
- Use cryptographically random database-backed opaque sessions, token digest server-side, no token logging or response-body delivery. Cookie is HttpOnly, scoped host-only, SameSite=Strict, Secure in deployed HTTPS. A local testing exception must never be production default.
- Every protected action validates current account enabled/role and current app registry/grants, not stale session-time claims. Role/grant change and disabled accounts take effect promptly; logout revokes server session and clears cookie. Remember me changes only bounded session lifespan, never access: non-remembered cookie expires at browser close with an eight-hour server-side cap; remembered session maximum 14 days.
- Server protects credential-bearing/state-mutating requests with a validated same-origin and CSRF design; no wildcard credentialed CORS. Login rotates the session, logout idempotent, no open redirect or leakage of credential/authorization internals.
- Unknown/unauthenticated actor gets 401 on protected apps endpoints; authenticated but unentitled, unavailable or unknown app gets the same 404. Invalid parameters rejected; DB/policy errors fail closed. No fallback to all apps.

## Application policy and central authority

Registry holds stable app key, display metadata and fixed allowlisted same-origin login paths (/lms/login and /crm/v2/login). Grant relationship is unique per principal/app; check both active. Listing apps and launch authorization use the same policy evaluator. Output only safe metadata and authorized link. Do not accept arbitrary client destination URLs. Grants are written only through authorized offline operator CLI provisioning, with validation; no public management endpoints in this initial scope. No public registration, privilege-selection, email reset, hardcoded master passwords, production superadmin seeding or existing data import required by initial scope.

## HTTP interface

The backend and frontend owners agreed the same-origin JSON contract. Protected endpoints resolve the current server-side identity and role per request. No product API collision.

| Method and route | Request | Success |
| --- | --- | --- |
| GET /portal-api/session | No credentials except browser cookie | 200 {authenticated:boolean,user:{id:number,email:string,role:"superadmin"/"admin"/"user"} or null,csrf_token:string} |
| POST /portal-api/auth/login | JSON {email,password,remember_me:boolean}; exact Origin and X-CSRFToken from current session response, matching token/cookie and session-bound HMAC | 200 same session shape, authenticated=true, new server session and rotated CSRF token |
| POST /portal-api/auth/logout | Exact Origin and X-CSRFToken, matching token/cookie and session-bound HMAC | 204; revoke and clear session |
| GET /portal-api/apps | Authorized session | 200 {apps:[{key:string,name:string}]} from current active app policy |
| GET /portal-api/apps/{key}/launch | Authorized session, registry key | 200 {url:"/lms/login" or "/crm/v2/login"} if allowed; anonymous 401; unavailable/unknown/ungranted identical 404 |

Errors have JSON {code:string}; never disclose account existence or internals. Session GET is available signed out to establish CSRF token. Do not accept identity/role in client input. Browser uses shared /login for every role; after login, /apps is the protected launcher. Navigation to launch url does not automatically sign into target product.

Node.js ESM JavaScript, Express 5.2.1, Prisma 7.10.1 and MariaDB adapter 7.10.1 (connector 3.5.4) with MySQL-compatible datasource, matching the CRM backend's implementation stack with owner-approved security-patched versions. CRM source baseline is Prisma/adapter 7.8.0, MariaDB connector 3.4.5; portal lock uses updated versions to address connector TLS advisories. Use a dedicated portal database locally and in production; never point portal migrations or user records at the CRM or LMS database. Implement secure scrypt credential verification, opaque server-side sessions and same-origin CSRF. Operator CLI provisions users and explicit grants interactively with no defaults or public account-registration/management endpoints. Exact command names and environment keys in [operations](13_OPERATIONS.md) and backend README; no credentials committed.

## Acceptance

Use synthetic portal DB/accounts only. Required negative cases: invalid/disabled user, wrong credentials generic, repeated attempts bounded, no user enumeration, session tamper/expiry/logout/replay, role change, app grant revocation, zero grants, no implicit admin privileges, superadmin sees active registered apps without individual grants, ordinary user sees only assigned active app, direct forbidden launch, unknown app, cross-user access, arbitrary/open redirect, and no credentials/identity leaked to product URLs. Independently verify product routes remain unchanged. No external live deployment in this scope.

See [TCT-002](tickets/TCT-002-identity-session.md), [TCT-003](tickets/TCT-003-app-grants.md), [security](12_SECURITY.md), [data](10_DATA.md), [release gate](tickets/TCT-004-release-gate.md).
