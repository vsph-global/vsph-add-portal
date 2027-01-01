"""Session UX regression against the built portal in a real Chromium browser.

All API/asset requests are fulfilled locally with synthetic users and grants.
No database, credentials, or remote website is used. A synthetic *persisted*
pageshow deliberately exercises the BFCache callback; this is not a claim that
Chromium cached a real navigation. Tab switches use visibility/focus events
with explicit hidden/visible state because headless tabs may stay visible.
"""
if not __debug__:
    raise SystemExit("Run with Python assertions enabled")

import mimetypes
import os
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import Error, expect, sync_playwright

DIST = Path(__file__).resolve().parents[1] / "dist"
ORIGIN = "http://portal.test"
SESSION = "/portal-api/session"
CRM = {"key": "crm", "name": "VSPH CRM", "description": "Client management"}
LMS = {"key": "lms", "name": "VSPH LMS", "description": "Learning management"}
OTHER = {"key": "other-app", "name": "Other account only", "description": ""}
MEMBER = {"id": 12, "email": "member@example.invalid", "display_name": "Member",
          "role": "user", "must_change_password": False}
SECOND = {"id": 13, "email": "second@example.invalid", "display_name": "Second",
          "role": "user", "must_change_password": False}
SYNTHETIC_APPS = [CRM, LMS] + [
    {"key": f"sample-{i}", "name": f"VSPH Sample {i}", "description": "Example app"}
    for i in range(18)
]
HISTORY = [
    {**app, "visit_count": 1, "last_visited_at": "2026-12-31T00:00:00Z"}
    for app in (CRM, LMS)
]
OBSERVE_LOGIN = '''
    (() => {
        const containsLogin = el => el instanceof Element &&
            (el.matches('input#password') || !!el.querySelector('input#password'));
        window.loginFormMounted = false;
        new MutationObserver(records => {
            if (document.querySelector('input#password') ||
                records.some(record => [...record.addedNodes].some(containsLogin))) {
                window.loginFormMounted = true;
            }
        }).observe(document, {childList: true, subtree: true});
    })()
'''
TAB_SWITCH = '''
    async () => {
        const setVisibility = value => {
            Object.defineProperty(document, 'visibilityState', {configurable: true, value});
            Object.defineProperty(document, 'hidden', {configurable: true, value: value === 'hidden'});
            document.dispatchEvent(new Event('visibilitychange'));
        };
        setVisibility('hidden');
        window.dispatchEvent(new Event('blur'));
        await new Promise(resolve => setTimeout(resolve, 0));
        setVisibility('visible');
        window.dispatchEvent(new Event('focus'));
        await new Promise(resolve => requestAnimationFrame(resolve));
        await new Promise(resolve => requestAnimationFrame(resolve));
        delete document.visibilityState;
        delete document.hidden;
    }
'''
PERSISTED_RESTORE = "window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}))"


class Fixture:
    def __init__(self, browser, *, fallback=False):
        self.context = browser.new_context(viewport={"width": 1150, "height": 470},
                                           reduced_motion="reduce")
        self.context.add_init_script(OBSERVE_LOGIN)
        if fallback:
            self.context.add_init_script("Object.defineProperty(window,'BroadcastChannel',{value:undefined})")
        self.actor = None
        self.member_apps = SYNTHETIC_APPS.copy()
        self.lease = 1
        self.hold = None
        self.held = []
        self.fail = None
        self.fail_catalog = None
        self.errors = []
        self.unexpected = []
        self.context.route("**/*", self.serve)

    def new_page(self):
        page = self.context.new_page()
        page.set_default_timeout(10000)
        page.on("pageerror", lambda error: self.errors.append(str(error)))
        page.on("request", lambda request: self.unexpected.append(request.url)
                if urlsplit(request.url).netloc != "portal.test" else None)
        return page

    def session(self):
        return {"authenticated": self.actor is not None, "user": self.actor,
                "csrf_token": f"fixture{self.lease}", "email_enabled": False}

    def catalog(self):
        return self.member_apps if self.actor == MEMBER else [OTHER] if self.actor == SECOND else []

    def serve(self, route):
        request = route.request
        url = urlsplit(request.url)
        assert url.netloc == "portal.test", url.netloc
        path = url.path
        if not path.startswith("/portal-api/"):
            asset = DIST / path.lstrip("/")
            if asset.is_file():
                route.fulfill(body=asset.read_bytes(), content_type=mimetypes.guess_type(asset.name)[0])
            else:
                # The only allowed navigations are portal routes.
                assert path in ("/", "/login", "/dashboard", "/apps"), path
                route.fulfill(path=str(DIST / "index.html"))
            return
        if path == SESSION:
            if self.hold is request.frame.page:
                self.hold = None
                self.held.append((route, self.session()))
            elif self.fail is request.frame.page:
                self.fail = None
                route.abort("internetdisconnected")
            else:
                route.fulfill(json=self.session())
            return
        if path == "/portal-api/auth/logout" and request.method == "POST":
            assert request.headers["x-csrftoken"] == self.session()["csrf_token"]
            self.actor = None
            self.lease += 1
            route.fulfill(status=204)
            return
        if path == "/portal-api/auth/login" and request.method == "POST":
            assert request.headers["x-csrftoken"] == self.session()["csrf_token"]
            assert request.post_data_json["email"] == SECOND["email"]
            self.actor = SECOND
            self.lease += 1
            route.fulfill(json=self.session())
            return
        if not self.actor:
            route.fulfill(status=401, json={"code": "unauthenticated"})
            return
        if path == "/portal-api/apps" and self.fail_catalog is request.frame.page:
            self.fail_catalog = None
            route.abort("internetdisconnected")
            return
        if path in ("/portal-api/apps", "/portal-api/apps/frequent"):
            apps = self.catalog() if path.endswith("/apps") else [
                item for item in HISTORY if item["key"] in {app["key"] for app in self.catalog()}
            ]
            route.fulfill(json={"user_id": self.actor["id"], "apps": apps})
        elif path == "/portal-api/apps/crm/launch-contexts":
            # Synthetic revoked grant: ensure the actual backend 404 contract,
            # not a generic authentication failure, is handled.
            assert CRM not in self.catalog()
            route.fulfill(status=404, json={"code": "not_found"})
        else:
            raise AssertionError((request.method, path))

    def wait_for_hold(self, page):
        for _ in range(50):
            if self.held:
                break
            page.wait_for_timeout(20)
        assert len(self.held) == 1

    def hold_bootstrap(self, page, path):
        self.hold = page
        page.goto(ORIGIN + path, wait_until="domcontentloaded")
        expect(page.get_by_role("heading", name="Opening your portal")).to_be_visible()
        self.wait_for_hold(page)
        expect(page.locator("input#password")).to_have_count(0)
        expect(page.locator(".dashboard-shell")).to_have_count(0)
        assert not page.evaluate("window.loginFormMounted")
        self.release()

    def release(self, *, aborted_ok=False):
        route, payload = self.held.pop(0)
        try:
            route.fulfill(json=payload)
        except Error:
            if not aborted_ok:
                raise

    def close(self):
        assert not self.errors, self.errors
        assert not self.unexpected, self.unexpected
        self.context.close()


def app(page, name):
    return page.locator("#dashboard-main").get_by_role("button", name=f"Open {name}", exact=True).first


def expect_signed_out(page):
    expect(page.get_by_role("heading", name="Sign in to VSPH")).to_be_visible()
    expect(page.locator(".dashboard-shell")).to_have_count(0)
    expect(page).to_have_url(ORIGIN + "/login")


def api_requests(page):
    requests = []
    page.on("request", lambda request: requests.append((request.method, urlsplit(request.url).path))
            if urlsplit(request.url).path.startswith("/portal-api/") else None)
    return requests


def ordinary_tab_switches(browser):
    fixture = Fixture(browser)
    anonymous = fixture.new_page()
    fixture.hold_bootstrap(anonymous, "/")
    expect_signed_out(anonymous)
    assert anonymous.evaluate("window.loginFormMounted")
    anonymous.close()

    fixture.actor = MEMBER
    page = fixture.new_page()
    requests = api_requests(page)
    fixture.hold_bootstrap(page, "/")
    expect(app(page, CRM["name"])).to_be_enabled()
    expect(page).to_have_url(ORIGIN + "/dashboard")
    assert not page.evaluate("window.loginFormMounted"), "login flashed before authenticated dashboard"

    page.get_by_role("link", name="Show all", exact=True).click()
    expect(page).to_have_url(ORIGIN + "/apps")
    page.keyboard.press("Control+k")
    search = page.get_by_role("searchbox", name="Search apps")
    search.fill("VSPH")
    expect(app(page, CRM["name"])).to_be_enabled()
    page.evaluate("""
        () => {
            window.savedShell = document.querySelector('.dashboard-shell');
            window.savedCard = document.querySelector('#dashboard-main .dashboard-app-card');
            window.savedSearch = document.querySelector('input[type=search]');
            window.scrollTo(0, 180);
            window.savedScroll = window.scrollY;
            window.removals = 0;
            new MutationObserver(records => {
                for (const record of records) for (const node of record.removedNodes)
                    if (node === window.savedShell || node === window.savedCard ||
                        node.contains?.(window.savedShell) || node.contains?.(window.savedCard))
                        window.removals++;
            }).observe(document.body, {childList: true, subtree: true});
        }
    """)
    assert page.evaluate("window.savedScroll > 0"), "scroll fixture must be nontrivial"
    expect(search).to_be_focused()
    before = len(requests)
    for _ in range(10):
        page.evaluate(TAB_SWITCH)
        assert page.evaluate("""
            window.savedShell === document.querySelector('.dashboard-shell') &&
            window.savedCard === document.querySelector('#dashboard-main .dashboard-app-card') &&
            window.savedSearch === document.querySelector('input[type=search]') &&
            window.scrollY === window.savedScroll && window.removals === 0
        """)
        expect(search).to_have_value("VSPH")
        expect(search).to_be_focused()
    # Observe requests across the event-loop boundary. A focus handler
    # must not defer a redundant session request by a small debounce.
    page.wait_for_timeout(250)
    assert len(requests) == before, requests[before:]
    assert not page.evaluate("window.loginFormMounted")
    print("PASS ten tab switches: zero API requests, same shell/card/search nodes, focus/query/scroll retained", flush=True)

    # An offline tab switch is not sign-out and does not clear known data.
    fixture.context.set_offline(True)
    page.evaluate(TAB_SWITCH)
    expect(app(page, LMS["name"])).to_be_visible()
    assert len(requests) == before
    fixture.context.set_offline(False)

    search.press("Escape")
    page.get_by_role("link", name="For you", exact=True).click()
    stale = app(page, CRM["name"])
    expect(stale).to_be_enabled()
    fixture.member_apps.remove(CRM)
    fixture.fail_catalog = page
    assert stale.is_visible(), "fixture must exercise a stale card"
    before = len(requests)
    with page.expect_response(lambda r: r.url.endswith("/apps/crm/launch-contexts")) as denied:
        stale.click()
    assert denied.value.status == 404
    expect(stale).to_have_count(0)
    expect(app(page, LMS["name"])).to_be_visible()
    expect(app(page, LMS["name"])).to_be_disabled()
    expect(page.get_by_text("This app is no longer available to your account.", exact=True)).to_be_visible()
    expect(page.get_by_text("Couldn’t refresh your apps.", exact=False)).to_be_visible()
    page.get_by_role("button", name="Reload apps", exact=True).first.click()
    expect(app(page, LMS["name"])).to_be_enabled()
    expect(stale).to_have_count(0)
    expect(page).to_have_url(ORIGIN + "/dashboard")
    assert not any(method == "POST" for method, _ in requests[before:]), requests[before:]
    assert not page.evaluate("window.loginFormMounted")
    print("PASS revoked launch: backend denied, card/history removed while other apps and session survive", flush=True)

    # Deliberate browser-history restore revalidates; a transport error is
    # unresolved, not anonymous, so it presents recovery rather than login.
    fixture.fail = page
    before = len(requests)
    page.evaluate("window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}))")
    expect(page.locator(".dashboard-shell")).to_have_count(0)
    assert len(requests) == before
    with page.expect_event("requestfailed", predicate=lambda r: r.url == ORIGIN + SESSION):
        page.evaluate(PERSISTED_RESTORE)
    expect(page.get_by_role("heading", name="Couldn’t open the portal")).to_be_visible()
    expect(page.locator("input#password")).to_have_count(0)
    assert not page.evaluate("window.loginFormMounted")
    page.get_by_role("button", name="Try again", exact=True).click()
    expect(app(page, LMS["name"])).to_be_enabled()
    expect(stale).to_have_count(0)
    print("PASS persisted-pageshow handler rechecks and transport failure recovers without false logout", flush=True)
    fixture.close()


def sibling_invalidation(browser, *, fallback=False):
    fixture = Fixture(browser, fallback=fallback)
    fixture.actor = MEMBER
    first = fixture.new_page()
    first.goto(ORIGIN + "/", wait_until="domcontentloaded")
    expect(app(first, LMS["name"])).to_be_enabled()
    second = fixture.new_page()
    second.goto(ORIGIN + "/", wait_until="domcontentloaded")
    expect(app(second, LMS["name"])).to_be_enabled()

    # Capture an old authenticated response before the shared session changes.
    # It must not resurrect the old actor after an actual sibling logout.
    fixture.hold = first
    first.evaluate(PERSISTED_RESTORE)
    expect(first.get_by_role("heading", name="Opening your portal")).to_be_visible()
    fixture.wait_for_hold(first)
    second.bring_to_front()
    second.get_by_role("button", name="Account menu").click()
    second.get_by_role("menuitem", name="Logout", exact=True).click()
    expect_signed_out(second)
    expect_signed_out(first)  # must supersede the outstanding stale response
    fixture.release(aborted_ok=True)
    expect_signed_out(first)
    assert first.evaluate("document.querySelector('#password') !== null")

    # Then log in to a different account in the same origin and browser. The
    # other open tab must not retain the prior actor's apps or search state.
    second.get_by_label("Email", exact=True).fill(SECOND["email"])
    second.get_by_label("Password", exact=True).fill("synthetic-fixture-only")
    second.get_by_role("button", name="Sign in", exact=True).click()
    expect(app(second, OTHER["name"])).to_be_enabled()
    expect(app(first, OTHER["name"])).to_be_enabled()
    expect(app(first, LMS["name"])).to_have_count(0)
    expect(first.get_by_role("button", name="Account menu for Second")).to_be_visible()
    assert first.evaluate("localStorage.length === 0 && sessionStorage.length === 0"), (
        "session signaling must leave no persistent data in browser storage")
    print(f"PASS sibling logout/login and in-flight stale response ({'storage fallback' if fallback else 'BroadcastChannel'})", flush=True)
    fixture.close()


def main():
    options = {"executable_path": os.getenv("PLAYWRIGHT_CHROMIUM_EXECUTABLE")} if os.getenv("PLAYWRIGHT_CHROMIUM_EXECUTABLE") else {}
    with sync_playwright() as pw:
        browser = pw.chromium.launch(**options)
        ordinary_tab_switches(browser)
        sibling_invalidation(browser)
        sibling_invalidation(browser, fallback=True)
        browser.close()


if __name__ == "__main__":
    main()
