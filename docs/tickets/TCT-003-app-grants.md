# TCT-003 — Permission-aware application launch

- Milestone / track: Authorized app launcher
- Status: REVIEW_READY (isolated runtime checks passed; human review and integration pending)
- Owner: Coordinated portal backend/frontend
- Blocked by: TCT-002 for end-to-end acceptance; approved access policy is confirmed
- Shared-file writer: Slot required

## Outcome
Current authenticated actor sees/launches only active registered apps permitted by server policy. Superadmin all active; reserved admin/user explicit assignments, including none. Reserved admin has no implicit privileged endpoint.

## Write boundary
Portal registry, grants, offline operator commands, authorization evaluator and launcher UI/tests. No product authentication bypass, token transfer, new production routes, real credentials or public management endpoints.

## Acceptance and verification
- [ ] Registered active CRM/LMS and approved fixed local launch paths. Superadmin sees every active registry app incl new eligible registration without explicit grant; disabled/unknown forbidden.
- [ ] Normal user with no grant sees zero; partial and full grant cases exact; admin cannot auto-elevate/assign and uses explicit only. Grant revocation visible at next protected request.
- [ ] Server policy for both list and direct launch lookup, anonymous 401, missing/unavailable/ungranted uniform 404, invalid role/disabled account and database/policy failure deny.
- [ ] Explicit operator assignment unique/validated; invalid principal/app refused. No arbitrary redirects or URL injection, no credentials/product session propagation.
- [ ] Authorized responsive cards; empty state contact administrator; loading/failed auth not shown as zero entitlement. No client-based authorization.
- [ ] Cross-user and direct request adversarial checks, exact tested revision and human review.

See [contract](../08_AUTH_ACCESS_CONTRACT.md), [security](../12_SECURITY.md), [workflow](README.md).

## Implementation evidence (local, not production)

- Node 24.24.0, Express 5.2.1, Prisma/adapter 7.10.1; MariaDB connector 3.5.4; disposable native MariaDB 11.8.9. Two migrations applied; schema matches declared model.
- Native Node HTTP/operator suite: 12/12 passed; dependency audit: 0 findings. Independent actual browser tests covered all four synthetic accounts, five viewports, sign-in, role filtering, CSRF/session lifecycle, launch checks, cross-tab refresh and sign-out. Independent interactive operator bootstrap verified password input not echoed.
- Human review, target branch merge, production TLS/proxy/database acceptance and deployment remain separate gates. No SSO or product auth change.
