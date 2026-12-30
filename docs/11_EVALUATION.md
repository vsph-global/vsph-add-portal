# Verification and release gates

| Area | Required evidence |
| --- | --- |
| Docs | Links, truthful statuses, scope/provenance |
| UI | Locked install, actual typecheck/lint/build, desktop/mobile, keyboard/failure handling |
| Preview | No successful login, credentials persisted, token or unauthorized network requests |
| Identity | Shared /login for all roles; synthetic success, generic bad credentials, disabled identity, 8h/14d session expiry, logout replay, CSRF/Origin, attempt bound |
| Grants | Superadmin active registry; reserved admin/user explicit assignment/zero; no implicit privileges; list and launch share policy; revoke/disabled/unknown; direct unauthorized endpoint and cross-user isolation |
| Routing | Fixed /crm/v2/login and /lms/login; no open redirects, no SSO or product credentials; independent CRM/LMS auth |
| Config/audit | Synthetic isolated DB + migrations, documented operator commands, strict DB TLS/CA and verified proxy ingress, secret-free config template, production fail-fast and no credential logging |
| Dependencies | Locked npm install, patched Prisma/MariaDB versions, fresh npm audit and applicable regression checks |
| Release | Owner approval, exact CI/review, controlled deploy, rollback/integration checks |

Use synthetic data unless specific integration authorized. Report PASS/FAIL/BLOCKED/NOT RUN separately. Build success does not establish identity or production acceptance. High-risk changes require human review or explicit documented narrow risk acceptance.
