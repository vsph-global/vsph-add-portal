# MVP — Scope and release stages

**Current directed deliverables:** real portal identity and session, shared /login and permission-aware app launcher. Retain the branded and responsive VSPH login composition from the reviewed UI. No fake successful login.

1. Prove sign-in, sign-out, bounded session expiry/revocation with synthetic portal identities.
2. Server grants: superadmin all active registered apps; admin reserved with no implicit privileges; ordinary user only explicitly granted active apps, including zero.
3. Link to fixed canonical product entry URLs; each product independently enforces its existing login and permissions. No shared credentials or implied SSO.
4. Establish scoped negative tests, mobile/keyboard interaction, protected paths/failures, and operator provisioning/configuration checks. Release needs independent review and separately authorized deploy.

Out of scope: changing CRM/LMS auth, real-account creation, unapproved Google login, replacing live root routes/DNS, shared SSO claims, paid services, real user data in test/preview and speculative role delegation. See [auth/access contract](08_AUTH_ACCESS_CONTRACT.md).
