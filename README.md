# VSPH App Portal

A standalone VSPH-branded application portal: one sign-in, server-checked access to assigned applications, and a permission-aware launcher. Its frontend preserves the reviewed VSPH Leads design system and local brand assets. The backend follows the CRM stack (Node.js/Express, Prisma and MySQL-compatible persistence), with a separate portal database.

## Run locally

Set up an isolated local MySQL-compatible portal database and start the backend using the [backend setup guide](backend/README.md). Create a portal account using the operator command; there is no default account or password.

In a second terminal:

```powershell
cd frontend
npm ci
npm run dev
```

Open **http://localhost:5173/login**. The root and /login/ redirect to the canonical sign-in; the authenticated /apps route lists only the applications the server authorizes. Vite proxies /portal-api to the backend on loopback port 8000. No production ingress is configured by this branch.

```powershell
npm run typecheck
npm run build
```

## Access model

Every role uses the same sign-in. Super admins have access to all enabled registered applications. The admin role is reserved, with no automatic access. Normal users and admins see only explicitly assigned enabled apps; an account can have no assignments. Each launch is rechecked by the backend. CRM and LMS keep their existing authentication and independently enforce their own access rules. This is not SSO, a CRM/LMS rewrite, or a production deployment.

The frontend does not persist passwords or session tokens in browser storage. Remember me uses a server-enforced expiry. VSPH Terms and Privacy Policy remain unlinked footer text until their approved destinations are available.

## Verification

Follow the isolated backend migration/HTTP test instructions in [backend/README.md](backend/README.md). The browser acceptance test uses that backend and four disposable example.invalid fixture accounts with a generated password; never point it at real customer data. Install Python Playwright and Chromium, build the frontend, and run `python tests/portal_browser.py` from frontend after starting the synthetic backend. It verifies the real shared login, role filtering, launch policy, logout, keyboard and responsive signed-out UI. The GitHub workflow repeats the isolated MariaDB/backend/frontend/browser checks and dependency audit.

## Engineering

See [AGENTS.md](AGENTS.md), [ENGINEERING.md](ENGINEERING.md), [state](STATE.md), the [auth/access contract](docs/08_AUTH_ACCESS_CONTRACT.md) and [ticket tracker](docs/tickets/README.md).
