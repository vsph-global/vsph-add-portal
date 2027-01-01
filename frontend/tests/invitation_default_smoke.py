"""Production bundle smoke for account setup choice, using synthetic API results.
Never sends an email or connects to a production service.
"""
import mimetypes
import os
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

DIST = Path(__file__).resolve().parents[1] / "dist"
ORIGIN = "http://portal.test"
OWNER = {"id": 12, "email": "owner@example.invalid", "display_name": "Owner",
         "role": "superadmin", "must_change_password": False}
TEMP = "synthetic-manual-credential"


class PortalFixture:
    def __init__(self, enabled):
        self.enabled = enabled
        self.users = [{**OWNER, "active": True, "created_at": None, "updated_at": None}]
        self.posts = []
        self.fail_invitation = False

    def serve(self, route):
        request = route.request
        url = urlsplit(request.url)
        assert url.netloc == "portal.test"
        path = url.path
        if path == "/portal-api/session":
            data = {"authenticated": True, "user": OWNER, "csrf_token": "fixture"}
            if self.enabled is not None:
                data["email_enabled"] = self.enabled
            route.fulfill(json=data)
        elif path in ("/portal-api/apps", "/portal-api/apps/frequent"):
            route.fulfill(json={"user_id": 12, "apps": []})
        elif path == "/portal-api/manage":
            route.fulfill(json={"user_id": 12, "users": self.users, "organizations": [],
                                "apps": [], "memberships": [], "organization_apps": [], "grants": []})
        elif path == "/portal-api/manage/users":
            assert request.method == "POST"
            assert request.headers["x-csrftoken"] == "fixture"
            body = request.post_data_json
            self.posts.append((path, body))
            user = {"id": 12 + len(self.users), "email": body["email"],
                    "display_name": body["display_name"], "role": body["role"],
                    "must_change_password": True, "active": True,
                    "created_at": None, "updated_at": None}
            self.users.append(user)
            if body.get("send_invitation"):
                assert self.enabled is True
                route.fulfill(status=201, json={"user_id": 12, "user": user,
                                               "invitation_status": "failed" if self.fail_invitation else "accepted"})
            else:
                route.fulfill(status=201, json={"user": user, "temporary_password": TEMP})
        elif path.startswith("/portal-api/manage/users/") and path.endswith("/invitation"):
            assert request.method == "POST" and request.post_data_json == {}
            user_id = int(path.split("/")[-2])
            assert any(user["id"] == user_id and user["must_change_password"] for user in self.users)
            self.posts.append((path, {}))
            route.fulfill(json={"user_id": 12, "invitation_status": "accepted"})
        else:
            assert not path.startswith("/portal-api/"), path
            asset = DIST / path.lstrip("/")
            if asset.is_file():
                route.fulfill(body=asset.read_bytes(), content_type=mimetypes.guess_type(asset.name)[0])
            else:
                route.fulfill(path=str(DIST / "index.html"))


def open_portal(browser, enabled):
    fixture = PortalFixture(enabled)
    page = browser.new_page(viewport={"width": 1280, "height": 900})
    page.route("**/*", fixture.serve)
    page.goto(ORIGIN + "/admin/users")
    expect(page.get_by_role("heading", name="Users", exact=True)).to_be_visible()
    return page, fixture


def begin(page, email):
    page.get_by_role("button", name="Create user", exact=True).click()
    dialog = page.locator("dialog[open]")
    expect(dialog).to_be_visible()
    dialog.get_by_label("Email", exact=True).fill(email)
    dialog.get_by_label("Display name", exact=True).fill("Synthetic User")
    dialog.get_by_role("button", name="Continue", exact=True).click()
    return dialog


def done(dialog):
    dialog.get_by_role("button", name="Done", exact=True).click()
    expect(dialog).to_have_count(0)


def main():
    options = {"executable_path": os.getenv("PLAYWRIGHT_CHROMIUM_EXECUTABLE")} if os.getenv("PLAYWRIGHT_CHROMIUM_EXECUTABLE") else {}
    with sync_playwright() as pw:
        browser = pw.chromium.launch(**options)
        page, fixture = open_portal(browser, True)
        dialog = begin(page, "invite@example.invalid")
        expect(dialog.get_by_role("radio", name="Send invitation email")).to_be_checked()
        expect(dialog.get_by_role("radio", name="Temporary password")).not_to_be_checked()
        assert fixture.posts == []
        dialog.get_by_role("button", name="Back", exact=True).click()
        dialog.get_by_role("button", name="Continue", exact=True).click()
        expect(dialog.get_by_role("radio", name="Send invitation email")).to_be_checked()
        assert fixture.posts == []
        dialog.get_by_role("button", name="Create and invite", exact=True).click()
        expect(dialog.get_by_text("Invitation submitted.", exact=False)).to_be_visible()
        assert len(fixture.posts) == 1 and fixture.posts[0][1]["send_invitation"] is True
        expect(dialog.locator("#temporary-password")).to_have_count(0)
        done(dialog)

        dialog = begin(page, "manual@example.invalid")
        dialog.get_by_role("radio", name="Temporary password").check()
        dialog.get_by_role("button", name="Create user", exact=True).click()
        expect(dialog.get_by_text("No email has been sent.", exact=False)).to_be_visible()
        expect(dialog.locator("#temporary-password")).to_have_value(TEMP)
        assert len(fixture.posts) == 2 and not fixture.posts[-1][1].get("send_invitation")
        assert not page.evaluate("(secret) => [localStorage, sessionStorage].some(store => JSON.stringify(store).includes(secret))", TEMP)
        done(dialog)
        expect(page.locator("#temporary-password")).to_have_count(0)

        fixture.fail_invitation = True
        email = "failed@example.invalid"
        dialog = begin(page, email)
        expect(dialog.get_by_role("radio", name="Send invitation email")).to_be_checked()
        dialog.get_by_role("button", name="Create and invite", exact=True).click()
        expect(dialog.get_by_text("Account created, but the invitation could not be confirmed.", exact=False)).to_be_visible()
        expect(dialog.locator("#temporary-password")).to_have_count(0)
        done(dialog)
        page.get_by_role("button", name="Edit " + email, exact=True).click()
        page.get_by_role("button", name="Resend invitation", exact=True).click()
        dialog = page.locator("dialog[open]")
        dialog.get_by_role("button", name="Resend invitation", exact=True).click()
        expect(page.get_by_text("Invitation submitted.", exact=True)).to_be_visible()
        assert fixture.posts[-1][0].endswith("/invitation")

        for disabled in (False, None):
            fallback, fixture = open_portal(browser, disabled)
            dialog = begin(fallback, "fallback@example.invalid")
            expect(dialog.get_by_role("radio", name="Send invitation email")).to_have_count(0)
            expect(dialog.get_by_text("No email is sent.", exact=False)).to_be_visible()
            assert fixture.posts == []
            dialog.get_by_role("button", name="Create user", exact=True).click()
            expect(dialog.locator("#temporary-password")).to_have_value(TEMP)
            assert len(fixture.posts) == 1 and not fixture.posts[0][1].get("send_invitation")
            done(dialog)
            fallback.close()
        browser.close()
    print("PASS: invitation is the configured default, no pre-submit send; explicit manual and unavailable email fallback; failed invitation honest and resend available.")


if __name__ == "__main__":
    main()
