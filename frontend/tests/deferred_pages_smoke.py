"""Production bundle smoke: role-gated chunks, delayed navigation, and recovery.
Run after npm run build. Uses synthetic sessions only; no database or network.
"""
import mimetypes
import os
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

DIST = Path(__file__).resolve().parents[1] / "dist"
ORIGIN = "http://portal.test"


def main():
    options = {"executable_path": os.getenv("PLAYWRIGHT_CHROMIUM_EXECUTABLE")} if os.getenv("PLAYWRIGHT_CHROMIUM_EXECUTABLE") else {}
    with sync_playwright() as pw:
        browser = pw.chromium.launch(**options)
        page = browser.new_page()
        role = None
        deferred, requests = [], []
        stall = False

        def serve(route):
            url = urlsplit(route.request.url)
            assert url.netloc == "portal.test"
            path = url.path
            if path.startswith("/portal-api/"):
                user = {"id": 12, "email": "owner@example.invalid", "display_name": "Example", "role": role, "must_change_password": False}
                session = {"authenticated": role is not None, "user": user if role else None, "csrf_token": "fixture", "email_enabled": False}
                if path.startswith("/portal-api/manage"):
                    assert role == "superadmin"
                if path == "/portal-api/session":
                    payload = session
                elif path == "/portal-api/manage":
                    payload = dict(user_id=12, organizations=[], apps=[], users=[], memberships=[], organization_apps=[], grants=[])
                elif path == "/portal-api/manage/audit":
                    payload = dict(user_id=12, as_of_id=0, next_before_id=None, events=[])
                else:
                    assert path in ("/portal-api/apps", "/portal-api/apps/frequent")
                    payload = {"user_id": 12, "apps": []}
                route.fulfill(json=payload)
                return
            asset = DIST / path.lstrip("/")
            if asset.is_file():
                if asset.suffix == ".js" and asset.name.startswith(("AuditLog-", "Administration-")):
                    requests.append(asset.name)
                    if stall:
                        deferred.append((route, asset))
                        return
                route.fulfill(body=asset.read_bytes(), content_type=mimetypes.guess_type(asset.name)[0])
                return
            route.fulfill(path=str(DIST / "index.html"))

        page.route("**/*", serve)
        for role, path, expected in [(None, "/admin", "/login"), ("user", "/audit-log", "/dashboard"), ("admin", "/admin", "/dashboard"), ("superadmin", "/dashboard", "/dashboard")]:
            page.goto(ORIGIN + path, wait_until="networkidle")
            expect(page).to_have_url(ORIGIN + expected)
            assert not requests

        stall = True
        audit_link = page.get_by_role("link", name="Audit log")
        audit_link.click()
        expect(page.get_by_role("status").filter(has_text="Loading audit log")).to_be_visible()
        assert len(deferred) == 1 and deferred[0][1].name.startswith("AuditLog-")
        expect(page.locator("#dashboard-main")).to_be_focused()

        # Demote the principal while the route's code is in flight.
        role = "user"
        page.evaluate("window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}))")
        expect(page).to_have_url(ORIGIN + "/dashboard")
        request, asset = deferred.pop()
        request.fulfill(path=str(asset), content_type="application/javascript")
        expect(audit_link).to_have_count(0)
        expect(page.get_by_role("heading", name="Audit log")).to_have_count(0)

        role = "superadmin"
        page.goto(ORIGIN + "/admin", wait_until="domcontentloaded")
        expect(page.get_by_role("status").filter(has_text="Loading administration")).to_be_visible()
        assert len(deferred) == 1
        request, asset = deferred.pop()
        assert asset.name.startswith("Administration-")
        request.abort()
        expect(page.get_by_role("alert").filter(has_text="Couldn’t load administration")).to_be_visible()
        stall = False
        page.get_by_role("button", name="Reload page").click()
        expect(page.get_by_role("heading", name="Organizations", exact=True)).to_be_visible()
        audit_link.click()
        expect(page.get_by_role("heading", name="Audit log", exact=True)).to_be_visible()
        browser.close()
        print("PASS: no privileged route chunks on login/ordinary roles/dashboard; delayed route, focus, demotion, failed load, recovery and authorized admin/audit navigation.")


if __name__ == "__main__":
    main()
