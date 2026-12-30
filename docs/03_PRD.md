# Product Requirements — VSPH App Portal

One branded shared /login serves superadmin, reserved admin and ordinary users. Existing VSPH composition, marks, accessibility and responsive behavior remain intact.

## Signed out
- Show work email, password, local visibility toggle, remember-me control and sign-in. Use actual authentication status; generic failure, meaningful retry, no simulated success or leaked account existence.
- Session expiry returns to sign-in, logout revokes session. Do not offer identity/reset/registration mechanisms that are not implemented.

## Signed in
- Welcome and Your apps cards based only on current server-side authorization. Superadmin sees all active registered apps; normal user sees exclusively explicitly granted apps. Admin is reserved and receives no implicit privileges or administrative rights.
- Zero-grants is valid; show contact administrator. Failure/unavailable policy denies access, not an empty success masquerading as authorization.
- Fixed CRM/LMS entry destinations and independent product authentication. Portal access is not SSO or a grant of product-level privileges.

Metrics: real successful/failed sign-in and authorized/denied launch observed through tested behavior, not screenshots alone. See [auth/access contract](08_AUTH_ACCESS_CONTRACT.md).
