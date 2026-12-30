# TCT-002 — Real identity and session contract

- Milestone / track: Authentication
- Status: REVIEW_READY (isolated runtime checks passed; human review and integration pending)
- Owner: Coordinated portal backend/frontend
- Blocked by: None for isolated synthetic/local work
- Shared-file writer: Slot required

## Outcome
All roles authenticate through shared /login and approved local portal user store. Real server-backed session lifecycle, password and CSRF protection; no fake success.

## Write boundary
Portal auth backend, login integration, migrations, config, tests; no real account creation, product auth change, SSO or live routes. See [owner-agreed contract](../08_AUTH_ACCESS_CONTRACT.md).

## Acceptance and verification
- [ ] Synthetic superadmin/admin/user all use same login with valid identity; invalid credentials generic, disabled account denied, malicious extras cannot set role.
- [ ] Login/session endpoints use exact JSON/status/cookie contract; login rotates session and CSRF; destructive methods reject invalid/missing CSRF/origin.
- [ ] Session max eight hours/browser-close when non-remembered; remembered max 14 days. Expiry, tamper, logout/replay, disabled user, revocation tests.
- [ ] Passwords hashed with Node scrypt, never plaintext or browser JS storage; bounded attempts and no sensitive error/log output.
- [ ] Patched Prisma and MariaDB connector pinned; fresh dependency audit and integrated tests on disposable MySQL-compatible schema. Production rejects invalid TLS/CA/origin/proxy settings.
- [ ] Offline operator creates test identity with securely prompted password; no defaults or embedded production credentials. Exact migrations/locked dependency/config commands recorded.
- [ ] Browser login/loading/failure/expiry/logout tested in isolated real backend; same agreed design. No unsupported options or misleading success.
- [ ] Tested revision, human review and documented handoff.

See [security](../12_SECURITY.md), [decisions](../14_DECISIONS.md), [workflow](README.md).

## Implementation evidence (local, not production)

- Node 24.24.0, Express 5.2.1, Prisma/adapter 7.10.1; MariaDB connector 3.5.4; disposable native MariaDB 11.8.9. Two migrations applied; schema matches declared model.
- Native Node HTTP/operator suite: 12/12 passed; dependency audit: 0 findings. Independent actual browser tests covered all four synthetic accounts, five viewports, sign-in, role filtering, CSRF/session lifecycle, launch checks, cross-tab refresh and sign-out. Independent interactive operator bootstrap verified password input not echoed.
- Human review, target branch merge, production TLS/proxy/database acceptance and deployment remain separate gates. No SSO or product auth change.
