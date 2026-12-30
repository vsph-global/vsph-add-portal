# App Portal backend

The backend follows the official CRM runtime: Node.js ES modules, Express 5.2.1, Prisma 7.10.1, MariaDB adapter 7.10.1 and MySQL-compatible SQL. The portal uses the same stack with newer security-patched Prisma releases rather than CRM’s 7.8.0 pin. Targeted same-major overrides pin effect 3.22.6 and mysql2 3.27.0 in the Prisma CLI dependency tree. The portal is a separate service and database. It never imports CRM or LMS backend code or reuses their sessions or credentials.

## Run locally (Windows PowerShell)

Install Node.js 24 LTS and a local MySQL-compatible database (MariaDB or MySQL). In your local DB tool, create a new database named `vsph_portal_local` and a separate database account with permissions limited to that database. Do not use the CRM database or its account.

From the portal backend folder, install the locked dependencies first:

```powershell
npm ci
```

If Docker Desktop is already available, this optional PowerShell sequence creates an isolated loopback-only MariaDB container instead of using a locally installed DB server. Run it only once; use a new container name if the name already exists.

```powershell
$dbPassword = (node -e "console.log(require('node:crypto').randomBytes(24).toString('hex'))")
docker run -d --name vsph-portal-local -p 127.0.0.1:3307:3306 -e MARIADB_RANDOM_ROOT_PASSWORD=1 -e MARIADB_DATABASE=vsph_portal_local -e MARIADB_USER=portal_local -e "MARIADB_PASSWORD=$dbPassword" --health-cmd="healthcheck.sh --connect --innodb_initialized" mariadb:11.8
$env:PORTAL_MODE = 'local'
$env:PORTAL_DATABASE_URL = "mysql://portal_local:${dbPassword}@127.0.0.1:3307/vsph_portal_local"
$env:PORTAL_SECRET_KEY = (node -e "console.log(require('node:crypto').randomBytes(48).toString('hex'))")
docker inspect --format '{{.State.Health.Status}}' vsph-portal-local
```

Wait for the local container to report healthy. Keep this shell for the build, migration, operator and server steps (or save the private generated values in the ignored .env). No production DB or port is used. If not using Docker, configure the local database as follows.

In the portal's backend folder:
```powershell
Copy-Item .env.example .env
notepad .env
```
Set `PORTAL_DATABASE_URL=mysql://YOUR_LOCAL_USER:YOUR_LOCAL_PASSWORD@127.0.0.1:3306/vsph_portal_local` using your new local DB credentials (percent-encode URL characters in the username/password). Generate a random application secret:
```powershell
node -e "console.log(require('node:crypto').randomBytes(48).toString('hex'))"
```
Put its output in `PORTAL_SECRET_KEY` in your ignored local .env. Keep `PORTAL_MODE=local`. Never commit or share .env.

```powershell
npm run build
npm run migrate
npm run operator -- create owner@example.test superadmin
npm start
```

The operator command prompts twice for a private password (minimum 15 characters, at least 8 distinct characters, and no part of the account email before @). Input is intentionally hidden. Wait for each prompt and type the same password twice. Verify the command prints `Portal operator action completed.` before attempting login. If account creation is refused, use the displayed local validation reason; an existing account can be updated with `node scripts/operator.js change-password owner@example.test` rather than creating it again. The password is not a command-line argument. There are no automatic accounts or default passwords. In a separate terminal from the frontend folder, run `npm ci` and `npm run dev`; open **http://localhost:5173/login**.

To add a normal user, open another terminal in backend with the same private PORTAL_* environment values (re-export them, or save them in the ignored backend/.env). The Docker shell variables are not automatically inherited by other terminals:
```powershell
npm run operator -- create learner@example.test user
npm run operator -- grant learner@example.test lms
```
Admins have no inherent app access. Assign apps explicitly if appropriate; an unassigned user gets an empty app list. Superadmins see all enabled, registered apps. Operator actions are local/trusted-admin only; no public user-management endpoint. See `npm run operator -- --help` for grant/revoke, enable/disable, revoke-sessions, change-password, enable-app/disable-app and cleanup commands.

## HTTP contract

Same-origin `/portal-api/`: GET session returns authenticated, user (id, email, role or null), csrf_token. POST auth/login accepts only email, password, remember_me; POST auth/logout returns 204. Both require exact allowed Origin, matching CSRF cookie/token and session-bound HMAC. Login rotates opaque session and CSRF; use the new CSRF for future mutations. GET apps returns the ordered authorized key/name pairs under apps. GET apps/{key}/launch returns the fixed root-relative product login under url; all missing, disabled and unauthorized targets return 404, anonymous requests 401. Each launch decision rechecks live role/grant/activity. No SSO, impersonation, embedded product credentials or product access bypass.

Session cookies are HTTP-only, Strict same-site, narrowly path scoped and Secure in production. DB stores only digests of cryptographically random session IDs. Default session is browser-close with maximum 8h server lifetime; Remember me lasts 14d. Fresh password/disable/revoke operation revokes existing sessions. Native scrypt password hashing, generic wrong/inactive/unknown response, atomic DB-backed rate windows (60 attempts/peer and 10/normalized identity per 5 min), bounded JSON and no secrets in log output. Clean expired sessions/rate counters periodically with `npm run operator -- cleanup`.

## Automated tests

Provision a fresh disposable loopback MySQL-compatible database named `vsph_portal_test_*` and a dedicated credential. Set `PORTAL_DATABASE_URL` and `PORTAL_TEST_DATABASE_URL` to that same disposable URL; keep `PORTAL_MODE=local`.
```powershell
npm run build
npm run migrate
npm test
```
Tests intentionally reject non-loopback or non-test DB names. They reset only their synthetic account/session/grant data and exercise actual Express HTTP and migrated MariaDB, including concurrent throttling. Never run the suite against real customer data. Browser fixtures require the same disposable database and a generated `PORTAL_TEST_PASSWORD` (at least 15 characters); use `node tests/browser-fixtures.js`, then start backend and run frontend browser acceptance.

## Before release

No deployment or live DB operation is part of this feature. Production startup requires PORTAL_MODE=production (default), exact HTTPS PORTAL_PUBLIC_ORIGIN, high-entropy PORTAL_SECRET_KEY, new portal-only MySQL-compatible DB named vsph_portal_*, verified TLS and CA (PORTAL_DB_CA), matching strict URL query options sslaccept=strict and sslcert=<encoded CA path>, and PORTAL_TRUST_PROXY_IP naming the single trusted HTTPS ingress peer. The runtime driver verifies the server certificate; never use accept_invalid_certs or rejectUnauthorized:false. Migrations are a separate, explicit release operation. The gateway must constrain direct access to the backend, scrub forwarded origin/scheme/IP headers, preserve host, mount /portal-api only, enforce HTTPS/HSTS/rate bounds, and avoid logging request bodies/cookies/tokens. The app's exact-trust proxy configuration and peer rate limits are part of production acceptance. CRM/LMS maintain their own authentication and authorization.
