"""Real-browser acceptance for the isolated portal backend, login and dashboard.

Build first, then run against the local Node/Express server on port 8000 with a
DISPOSABLE database containing synthetic example.invalid fixture users:
portal-owner (superadmin), portal-reserved (admin, no grant), portal-member
(user, LMS grant), portal-zero (user, no grants). Set PORTAL_TEST_PASSWORD to
those fixture users' generated password. Never run this test against real data.
Vite preview binds 5173 to match the backend's exact allowed local origins.
Optional: PLAYWRIGHT_CHROMIUM_EXECUTABLE and PORTAL_SCREENSHOTS_DIR.
"""
if not __debug__:
    raise SystemExit("This verification requires Python assertions; run without -O or PYTHONOPTIMIZE.")

import hashlib
import os
from pathlib import Path
import subprocess
import time
import urllib.error
import urllib.request

from playwright.sync_api import expect, sync_playwright
from browser_process import preview_command, stop_process

FRONTEND = Path(__file__).resolve().parents[1]


def install_breakpoint_race_fixture(page):
    """Delay delivery (not the actual viewport change) to exercise Ctrl+K during resize."""
    page.add_init_script("""
        (() => {
            const original = window.matchMedia.bind(window);
            const pending = new Set();
            let held = false;
            window.portalBreakpointFixture = {
                hold() { held = true; },
                release() {
                    held = false;
                    for (const media of pending) media.dispatchEvent(new Event('change'));
                    pending.clear();
                },
                count() { return pending.size; }
            };
            window.matchMedia = query => {
                const media = original(query);
                if (query === '(max-width: 760px)') media.addEventListener('change', event => {
                    if (held) {
                        pending.add(media);
                        event.stopImmediatePropagation();
                    }
                }, { capture: true });
                return media;
            };
        })();
    """)


def email_pending_labels(browser, origin):
    """Exercise four different privileged email flows without sending any email."""
    for route, idle, pending in (
        ("forgot-password", "Request reset link", "Requesting reset link…"),
        ("invite", "Set password", "Setting password…"),
        ("reset-password", "Reset password", "Resetting password…"),
        ("confirm-email", "Confirm email", "Confirming email…"),
    ):
        page = browser.new_page(viewport={"width":1440,"height":900}, color_scheme="dark")
        held = []
        writes = []
        page.on("request", lambda request: writes.append(request.url) if request.method == "POST" else None)

        def intercept(request):
            if not request.request.url.startswith(origin + "/"):
                request.abort()
            elif request.request.method == "POST":
                held.append(request)  # Keep the operation pending; never forward it.
            elif request.request.url == origin + "/portal-api/session":
                request.fulfill(json={"authenticated": False, "user": None,
                                      "csrf_token": "synthetic", "email_enabled": True})
            else:
                request.continue_()

        page.route("**/*", intercept)
        fragment = "" if route == "forgot-password" else "#token=" + "a" * 64
        url=f"{origin}/auth/{route}{fragment}"
        page.goto(url)
        if route in ("invite","reset-password"):
            page.get_by_role("button",name=idle,exact=True).wait_for()
            assert page.locator(".portal-intro").bounding_box()["x"] < page.locator(".signin-panel").bounding_box()["x"]
            page.wait_for_function("document.querySelector('.intro-artwork img').naturalWidth>0")
            assert page.evaluate("document.documentElement.dataset.theme")== "light"
            assert "#token=" not in page.url
            new_field=page.get_by_label("New password",exact=True)
            confirm=page.get_by_label("Confirm new password",exact=True)
            assert new_field.get_attribute("type")=="password"
            assert new_field.get_attribute("autocomplete")==confirm.get_attribute("autocomplete")=="new-password"
            new_field.fill("short")
            assert page.locator('[data-rule="length"]').get_attribute("data-met")=="false"
            chosen="ab"*8
            new_field.fill(chosen);confirm.fill("ab"*7)
            assert page.locator('[data-rule="length"]').get_attribute("data-met")=="true"
            assert page.locator('[data-rule="match"]').get_attribute("data-met")=="false"
            assert page.locator(".password-requirements-meter [data-active=true]").count()==2
            confirm.fill(chosen)
            assert page.locator('[data-rule="match"]').get_attribute("data-met")=="true"
            assert page.locator(".password-requirements-meter [data-active=true]").count()==4
            page.get_by_role("button",name="Show password",exact=True).click()
            assert new_field.get_attribute("type")=="text"
            page.get_by_role("button",name="Hide password",exact=True).click()
            assert new_field.get_attribute("type")=="password"
            assert not writes
            assert page.evaluate("(p)=>!JSON.stringify([localStorage,sessionStorage]).includes(p)",chosen)
            # Capture the actual shared auth layout with synthetic masked data.
            shots=os.environ.get("PORTAL_SCREENSHOTS_DIR")
            if shots and route=="invite":
                path=Path(shots);path.mkdir(exist_ok=True)
                page.screenshot(path=str(path/"invite-password-desktop.png"),animations="disabled",full_page=True)
            page.set_viewport_size({"width":390,"height":844})
            assert page.evaluate("document.documentElement.scrollWidth<=window.innerWidth+1")
            assert not page.locator(".intro-artwork").is_visible()
            if shots and route=="invite":page.screenshot(path=str(Path(shots)/"invite-password-mobile.png"),animations="disabled",full_page=True)
            page.set_viewport_size({"width":1440,"height":900})
            # Actual visibility handler clears typed secrets; neither navigation
            # nor reveal submits.
            page.evaluate("""()=>{Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'});document.dispatchEvent(new Event('visibilitychange'));}""")
            assert new_field.input_value()==confirm.input_value()==""
            assert page.locator(".password-requirements-meter [data-active=true]").count()==0
            page.evaluate("""()=>{delete document.visibilityState;document.dispatchEvent(new Event('visibilitychange'));}""")
            page.get_by_role("button",name=idle,exact=True).wait_for()
            assert not writes
            page.get_by_role("button",name="Back to sign-in").click()
            page.wait_for_url(origin+"/login")
            assert not writes
            page.goto(url)
        if route == "forgot-password":
            page.get_by_label("Email").fill("fixture@example.invalid")
        else:
            label = "Current password" if route == "confirm-email" else "New password"
            page.get_by_label(label, exact=True).fill("DemoFixtureUnlisted123!")
            if route != "confirm-email":
                page.get_by_label("Confirm new password").fill("DemoFixtureUnlisted123!")
        # A pending render can precede Playwright dispatching the network event.
        # Await the actual POST rather than reading the asynchronous route list.
        with page.expect_request(lambda request: request.method == "POST" and request.url.startswith(origin + "/")):
            page.get_by_role("button", name=idle, exact=True).click()
        assert page.get_by_role("button", name=pending, exact=True).is_disabled()
        assert page.locator("form").get_attribute("aria-busy") == "true"
        assert len(writes)==1, f"Expected one explicit POST for {route}"
        for request in held:
            request.abort()
        page.close()


def main():
    fixture_password = os.environ["PORTAL_TEST_PASSWORD"]
    port = 5173
    origin = f"http://127.0.0.1:{port}"
    server = subprocess.Popen(
        preview_command(FRONTEND, port),
        cwd=FRONTEND,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        for _ in range(60):
            try:
                urllib.request.urlopen(origin, timeout=1).close()
                break
            except (urllib.error.URLError, TimeoutError):
                time.sleep(0.25)
        else:
            raise RuntimeError("Static preview server did not start")

        options = {"headless": True}
        if os.environ.get("PLAYWRIGHT_CHROMIUM_EXECUTABLE"):
            options["executable_path"] = os.environ["PLAYWRIGHT_CHROMIUM_EXECUTABLE"]
        screenshots = os.environ.get("PORTAL_SCREENSHOTS_DIR")
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(**options)
            email_pending_labels(browser, origin)
            context = browser.new_context(viewport={"width": 1600, "height": 1066})
            page = context.new_page()
            install_breakpoint_race_fixture(page)
            external = []
            writes = []
            allowed_writes = []
            launches = []
            errors = []
            document_requests = []
            page.on("request", lambda request: document_requests.append(request.url) if request.is_navigation_request() else None)
            page.on("pageerror", lambda error: errors.append(str(error)))

            def intercept(route):
                request = route.request
                if not request.url.startswith(origin + "/"):
                    external.append(request.url)
                    route.abort()
                elif request.method == "POST" and request.url in (origin + "/portal-api/auth/login", origin + "/portal-api/auth/logout", origin + "/portal-api/apps/lms/launch", origin + "/portal-api/apps/crm/launch"):
                    allowed_writes.append(request.url)
                    route.continue_()
                elif request.method not in ("GET", "HEAD"):
                    writes.append(request.method)
                    route.abort()
                elif request.is_navigation_request() and request.url in (origin + "/lms/login", origin + "/crm/v2/login"):
                    # Navigation proof only; never reach real LMS or CRM.
                    launches.append(request.url)
                    route.fulfill(status=200, content_type="text/plain", body="Local launch destination verified")
                else:
                    route.continue_()

            page.route("**/*", intercept)
            page.goto(origin + "/apps", wait_until="networkidle")
            page.wait_for_url(origin + "/login")
            assert not page.get_by_role("heading", name="Your apps").count()
            assert context.request.get(origin + "/portal-api/apps").status == 401
            # Root replaces to the canonical route; unsupported return-to/query
            # and hash data are discarded rather than becoming a redirect.
            page.goto(origin + "/?returnTo=https%3A%2F%2Fexample.invalid#unsupported", wait_until="networkidle")
            page.wait_for_url(origin + "/login")
            page.get_by_role("heading", name="Sign in to VSPH").wait_for()
            assert page.url == origin + "/login"
            page.goto(origin + "/login/", wait_until="networkidle")
            page.wait_for_url(origin + "/login")
            page.goto(origin + "/login", wait_until="networkidle")
            page.get_by_role("heading", name="Sign in to VSPH").wait_for()
            page.reload(wait_until="networkidle")
            assert page.url == origin + "/login"
            assert page.get_by_role("heading", name="Sign in to VSPH").is_visible()
            assert page.title() == "Sign in | VSPH App Portal"
            assert page.get_by_role("img", name="VSPH").evaluate("(image) => image.naturalWidth > 0")
            assert page.locator("link[rel=icon]").get_attribute("href") == "/branding/vsph-mark.svg"
            page.wait_for_function("document.querySelector('.intro-artwork img')?.complete && document.querySelector('.intro-artwork img')?.naturalWidth > 0")
            assert page.locator(".intro-artwork img").get_attribute("alt") == ""
            assert page.locator(".intro-artwork img").get_attribute("src").startswith("/branding/")
            def assert_artwork_layout():
                art = page.locator(".intro-artwork img")
                if page.viewport_size["width"] <= 660:
                    assert not art.is_visible()
                    return
                art_box = art.bounding_box()
                frame_box = page.locator(".intro-artwork").bounding_box()
                copy_box = page.locator(".intro-copy").bounding_box()
                intro_box = page.locator(".portal-intro").bounding_box()
                panel_box = page.locator(".signin-panel").bounding_box()
                assert abs(art_box["width"] - (intro_box["width"] - 18)) <= 1
                assert abs(art_box["x"] - intro_box["x"] - 9) <= 1
                assert abs(art_box["height"] / art_box["width"] - 380 / 800) < .01
                # Significant artwork starts at y65 of the original asset.
                assert art_box["y"] + art_box["height"] * 65 / 380 - (copy_box["y"] + copy_box["height"]) >= 30
                assert art_box["x"] + art_box["width"] <= panel_box["x"]
                # Meaningful base ends at pixel 325 of a 380px transparent asset;
                # only the empty trailing margin is clipped, not the doorway.
                assert abs(frame_box["height"] / art_box["width"] - 332 / 800) < .01
                base_y = art_box["y"] + art_box["height"] * 325 / 380
                panel_bottom = panel_box["y"] + panel_box["height"]
                assert abs(frame_box["y"] + frame_box["height"] - panel_bottom) <= 1
                assert 0 <= panel_bottom - base_y <= 6
            assert_artwork_layout()
            art = page.locator(".intro-artwork img").bounding_box()
            # Visible doorway bounds are x43..757 in the 800px asset.
            assert 570 <= art["width"] * (757 - 43) / 800 <= 580
            assert 40 <= art["x"] + art["width"] * 43 / 800 <= 50
            assert not page.get_by_text("Preview only. Use fictional credentials.").count()
            assert not page.get_by_text("UI preview", exact=True).count()
            assert not page.get_by_text("App Portal", exact=True).count()
            intro_text = page.locator("aside").inner_text()
            assert "assigned to your account" in intro_text
            assert "CRM" not in intro_text and "LMS" not in intro_text
            assert page.get_by_role("heading", name="Sign in to VSPH").evaluate("el=>getComputedStyle(el).color") == "rgb(0, 0, 0)"
            assert page.get_by_text("Copyright © 2027 VSPH Global, all rights reserved.", exact=True).is_visible()
            assert page.get_by_text("Terms of Use", exact=True).is_visible()
            assert page.get_by_text("Privacy Policy", exact=True).is_visible()
            assert not page.locator("footer a").count()
            assert not page.locator(".primary-action svg").count()
            assert page.locator("aside").bounding_box()["x"] < page.locator(".signin-panel").bounding_box()["x"]
            assert page.evaluate("document.documentElement.scrollWidth<=window.innerWidth")
            assert page.get_by_role("button", name="Sign in", exact=True).is_visible()
            contrast = page.get_by_label("Email").evaluate("""input => {
              const canvas=document.createElement('canvas');
              canvas.width=canvas.height=1;
              const ctx=canvas.getContext('2d');
              ctx.fillStyle=getComputedStyle(input).borderTopColor;
              ctx.fillRect(0,0,1,1);
              const channels=Array.from(ctx.getImageData(0,0,1,1).data).slice(0,3).map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
              const luminance=.2126*channels[0]+.7152*channels[1]+.0722*channels[2];
              return 1.05/(luminance+.05);
            }""")
            assert contrast >= 3, contrast
            page.keyboard.press("Tab")
            assert page.evaluate("document.activeElement.id==='email'")
            assert page.get_by_label("Email").evaluate("input => getComputedStyle(input).outlineStyle !== 'none'")
            page.get_by_label("Email").fill("motion-check@example.invalid")
            shape_supported = page.evaluate("CSS.supports('corner-shape: squircle') && CSS.supports('border-radius: calc(1px * 1.840896415)')")
            radius_factor = 1.840896415 if shape_supported else 1
            for selector, baseline in ((".signin-panel", 28), ("#email", 10), (".primary-action", 10), (".password-toggle", 8)):
                radius = page.locator(selector).evaluate("el => parseFloat(getComputedStyle(el).borderTopLeftRadius)")
                assert abs(radius - baseline * radius_factor) < 0.1, (selector, radius)
                box = page.locator(selector).bounding_box()
                assert radius * 2 <= min(box["width"], box["height"]), (selector, radius, box)
            page.locator(".signin-panel").hover(position={"x": 10, "y": 100})
            assert page.locator(".signin-panel").evaluate("el => getComputedStyle(el).transform") == "none"
            if page.evaluate("matchMedia('(hover: hover) and (pointer: fine)').matches"):
                page.get_by_role("button", name="Sign in").hover()
                page.wait_for_timeout(350)
                assert page.locator(".primary-action").evaluate("el => Math.abs(new DOMMatrix(getComputedStyle(el).transform).a - 1.01) < .005")
                page.mouse.down()
                page.wait_for_timeout(350)
                assert page.locator(".primary-action").evaluate("el => Math.abs(new DOMMatrix(getComputedStyle(el).transform).a - .99) < .005")
                page.mouse.move(1, 1)
                page.mouse.up()
                page.get_by_role("button", name="Sign in").hover()
                page.emulate_media(reduced_motion="reduce")
                page.wait_for_function("getComputedStyle(document.querySelector('.primary-action')).transform === 'none'")
                assert page.locator(".primary-action").evaluate("el => getComputedStyle(el).transitionDuration") == "0s"
                page.emulate_media(reduced_motion="no-preference")
            if shape_supported:
                # Simulate an engine selecting the round fallback by omitting
                # the feature-gated rule. Reload restores the enhanced shape.
                page.evaluate("""() => {
                  for (const sheet of document.styleSheets) {
                    for (let i=sheet.cssRules.length-1;i>=0;i--) {
                      const rule=sheet.cssRules[i];
                      if (rule.conditionText?.includes('corner-shape')) sheet.deleteRule(i);
                    }
                  }
                }""")
                assert page.locator(".signin-panel").evaluate("el => parseFloat(getComputedStyle(el).borderTopLeftRadius)") == 28
            page.reload(wait_until="networkidle")
            page.mouse.move(1, 1)
            page.evaluate("document.activeElement?.blur()")
            if screenshots:
                output = Path(screenshots)
                output.mkdir(parents=True, exist_ok=True)
                page.screenshot(path=str(output / "portal-login-desktop.png"), animations="disabled", full_page=True)

            # Validation is quiet until focus leaves the field; the message
            # is associated, remains while invalid, and clears only when valid.
            remember = page.get_by_role("checkbox", name="Remember me")
            assert not remember.is_checked()
            assert remember.get_attribute("name") is None
            frame = page.locator(".bounce-checkbox__frame")
            checkmark = frame.locator(".bounce-checkbox__tick path")
            box = frame.locator(".bounce-checkbox__box")
            fill = frame.locator(".bounce-checkbox__fill")
            label = page.locator(".remember-option > span").last
            assert frame.bounding_box()["width"] == 16 and frame.bounding_box()["height"] == 16
            assert frame.get_attribute("aria-hidden") == "true"
            assert frame.evaluate("el=>parseFloat(getComputedStyle(el).borderRadius)") == 2
            assert label.evaluate("el=>parseFloat(getComputedStyle(el).fontSize)") == 16
            assert label.evaluate("el=>getComputedStyle(el).textDecorationLine") == "none"
            assert checkmark.get_attribute("d") == "M5 14L8.5 17.5L19 6.5"
            assert checkmark.get_attribute("pathLength") == "1"
            assert checkmark.evaluate("el=>parseFloat(getComputedStyle(el).strokeDashoffset)") == 1
            assert box.evaluate("el=>getComputedStyle(el).backgroundColor") == "rgb(255, 255, 255)"
            assert "rgb(0, 37, 90)" in box.evaluate("el=>getComputedStyle(el).boxShadow")
            assert fill.evaluate("el=>new DOMMatrix(getComputedStyle(el).transform).a") == 0
            # Navy outline on white and white check on VSPH blue exceed AA non-text contrast.
            for color in ([0, 37, 90], [0, 105, 200]):
                contrast = page.evaluate("""color => {
                  const channels=color.map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
                  return 1.05/(.2126*channels[0]+.7152*channels[1]+.0722*channels[2]+.05);
                }""", color)
                assert contrast >= 3, (color, contrast)
            remember.focus()
            assert frame.evaluate("el=>getComputedStyle(el).outlineStyle !== 'none'")
            page.evaluate("document.activeElement?.blur()")
            if page.evaluate("matchMedia('(hover: hover) and (pointer: fine)').matches"):
                idle_border = box.evaluate("el=> getComputedStyle(el).boxShadow")
                remember.hover()
                page.wait_for_function("baseline => getComputedStyle(document.querySelector('.bounce-checkbox__box')).boxShadow !== baseline", arg=idle_border)
                page.mouse.down()
                page.wait_for_function("Math.abs(new DOMMatrix(getComputedStyle(document.querySelector('.bounce-checkbox__frame')).transform).a - .95) < .005")
                page.mouse.up()
            else:
                remember.check()
            assert remember.is_checked()
            page.wait_for_function("parseFloat(getComputedStyle(document.querySelector('.bounce-checkbox__tick path')).strokeDashoffset) === 0")
            page.wait_for_function("new DOMMatrix(getComputedStyle(document.querySelector('.bounce-checkbox__fill')).transform).a === 1")
            assert fill.evaluate("el=>getComputedStyle(el).backgroundColor") == "rgb(0, 105, 200)"
            assert checkmark.evaluate("el=>getComputedStyle(el).stroke") == "rgb(255, 255, 255)"
            assert label.evaluate("el=>getComputedStyle(el).opacity") == "1"
            assert label.evaluate("el=>getComputedStyle(el).textDecorationLine") == "none"
            if screenshots:
                page.evaluate("document.activeElement?.blur()")
                page.screenshot(path=str(output / "portal-login-checkbox-checked.png"), full_page=True)
            page.emulate_media(reduced_motion="reduce")
            assert box.evaluate("el=>getComputedStyle(el).animationName") == "none"
            assert fill.evaluate("el=>getComputedStyle(el).transitionDuration") == "0s"
            assert checkmark.evaluate("el=>parseFloat(getComputedStyle(el).strokeDashoffset)") == 0
            page.emulate_media(reduced_motion="no-preference")
            assert page.evaluate("localStorage.length===0 && sessionStorage.length===0")
            remember.uncheck()
            page.wait_for_function("new DOMMatrix(getComputedStyle(document.querySelector('.bounce-checkbox__fill')).transform).a === 0")
            assert box.evaluate("el=>getComputedStyle(el).backgroundColor") == "rgb(255, 255, 255)"
            remember.focus()
            page.keyboard.press("Space")
            assert remember.is_checked()
            page.keyboard.press("Space")
            assert not remember.is_checked()
            remember.check()
            page.reload(wait_until="networkidle")
            assert not remember.is_checked()  # no persistence across reload
            assert min(page.locator(".remember-option").bounding_box()["height"], page.locator(".remember-option").bounding_box()["width"]) >= 44
            email = page.get_by_label("Email")
            password = page.get_by_label("Password", exact=True)
            assert email.get_attribute("name") is None
            assert password.get_attribute("name") is None
            assert email.get_attribute("autocomplete") == "username"
            assert password.get_attribute("autocomplete") == "current-password"
            assert password.get_attribute("spellcheck") == "false"
            assert password.get_attribute("autocapitalize") == "none"
            email.fill("invalid-email")
            assert not page.locator("#email-error").count()
            password.focus()
            assert page.locator("#email-error").is_visible()
            assert email.get_attribute("aria-invalid") == "true"
            assert email.get_attribute("aria-describedby") == "email-error"
            email.fill("still-invalid")
            assert page.locator("#email-error").is_visible()
            email.fill("preview@example.invalid")
            assert not page.locator("#email-error").count()
            assert email.get_attribute("aria-invalid") == "false"
            assert email.get_attribute("aria-describedby") is None

            # Blank submit surfaces both inline errors, focuses the first,
            # and never simulates a server request or authentication result.
            page.reload(wait_until="networkidle")
            before_submit = len(document_requests)
            before_writes = len(allowed_writes)
            page.get_by_role("button", name="Sign in", exact=True).click()
            assert email.evaluate("input=>input.validity.valueMissing")
            assert page.evaluate("document.activeElement.id==='email'")
            assert page.locator("#email-error").is_visible()
            assert page.locator("#password-error").is_visible()
            assert not page.get_by_role("status").count()
            email.fill("invalid-email")
            page.get_by_role("button", name="Sign in", exact=True).click()
            assert email.evaluate("input=>input.validity.typeMismatch")
            assert page.locator("#email-error").is_visible()
            assert not page.get_by_role("status").count()
            email.fill("preview@example.invalid")
            password.fill("fictional-test-value")
            assert not page.locator(".field-error").count()
            password.focus()
            page.keyboard.press("Tab")
            show = page.get_by_role("button", name="Show password")
            mail_icon = page.locator(".input-wrap > svg").bounding_box()
            eye_icon = show.locator("svg").bounding_box()
            assert abs((mail_icon["x"] + mail_icon["width"] / 2) - (eye_icon["x"] + eye_icon["width"] / 2)) < 1

            assert show.get_attribute("aria-controls") == "password"
            assert show.evaluate("el=>el===document.activeElement")
            page.keyboard.press("Space")
            assert password.get_attribute("type") == "text"
            hide = page.get_by_role("button", name="Hide password")
            assert hide.get_attribute("aria-pressed") == "true"
            assert hide.get_attribute("aria-controls") == "password"
            page.keyboard.press("Space")
            assert password.get_attribute("type") == "password"
            # Local invalid submissions never call the server. A real rejected
            # password leaves the email available for retry, but clears password.
            assert len(allowed_writes) == before_writes
            email.fill("portal-zero@example.invalid")
            password.fill("fixture-wrong-password")
            password.press("Enter")
            page.get_by_text("Email or password is incorrect. Try again.", exact=True).wait_for()
            assert email.input_value() == "portal-zero@example.invalid"
            assert password.input_value() == ""
            assert not page.get_by_role("heading", name="Your apps").count()
            assert len(allowed_writes) == before_writes + 1
            assert len(document_requests) == before_submit
            assert not any(c["name"] == "local-vsph-portal-session" for c in context.cookies())

            def assert_no_auth_storage():
                assert page.evaluate("localStorage.length===0 && sessionStorage.length===0")

            def login_as(name, *, retain=False):
                page.get_by_label("Email").fill(name + "@example.invalid")
                page.get_by_label("Password", exact=True).fill(fixture_password)
                if retain:
                    page.get_by_role("checkbox", name="Remember me").check()
                page.get_by_role("button", name="Sign in", exact=True).click()
                page.wait_for_url(origin + "/dashboard")
                page.get_by_role("heading", name="Your apps").wait_for()
                assert page.locator(".dashboard-shell").get_attribute("data-collapsed") == "true"
                assert not page.locator(".dashboard-header").count()
                assert context.request.get(origin + "/portal-api/session").json()["user"]["email"] == f"{name}@example.invalid"
                assert not page.get_by_label("Password", exact=True).count()
                assert_no_auth_storage()
                session_cookie = next(c for c in context.cookies() if c["name"] == "local-vsph-portal-session")
                assert session_cookie["httpOnly"] and session_cookie["sameSite"] == "Strict" and session_cookie["path"] == "/portal-api/"
                assert (session_cookie["expires"] > time.time()) if retain else (session_cookie["expires"] == -1)

            def logout():
                page.get_by_role("button", name="Account menu").click()
                page.get_by_role("menuitem", name="Logout", exact=True).click()
                page.wait_for_url(origin + "/login")
                page.get_by_role("heading", name="Sign in to VSPH").wait_for()
                assert not page.get_by_role("heading", name="Your apps").count()
                assert context.request.get(origin + "/portal-api/session").json()["authenticated"] is False
                assert not any(c["name"] == "local-vsph-portal-session" for c in context.cookies())
                assert_no_auth_storage()

            login_as("portal-zero")
            page.get_by_text("No apps are available to this account. Contact your organization’s administrator if you need access.").wait_for()
            assert context.request.get(origin + "/portal-api/apps/lms/launch").status == 404
            page.reload(wait_until="networkidle")
            page.get_by_text("No apps are available to this account. Contact your organization’s administrator if you need access.").wait_for()
            logout()
            login_as("portal-reserved")
            page.get_by_text("No apps are available to this account. Contact your organization’s administrator if you need access.").wait_for()
            assert context.request.get(origin + "/portal-api/apps/crm/launch").status == 404
            logout()
            def avatar_hash():
                avatar = page.locator(".dashboard-avatar-button img.account-avatar")
                avatar.wait_for()
                page.wait_for_function("document.querySelector('.dashboard-avatar-button img.account-avatar')?.complete && document.querySelector('.dashboard-avatar-button img.account-avatar')?.naturalWidth > 0")
                src = avatar.get_attribute("src")
                assert src.startswith("data:image/svg+xml")
                assert avatar.get_attribute("alt") == ""
                return hashlib.sha256(src.encode()).hexdigest()
            login_as("portal-member", retain=True)
            member_avatar = avatar_hash()
            member_identity = context.request.get(origin + "/portal-api/session").json()["user"]
            assert member_identity["display_name"] is None
            assert page.get_by_role("button", name="Account menu").get_attribute("title") == member_identity["email"]
            assert page.locator(".dashboard-account-name").evaluate("el=>getComputedStyle(el).opacity") == "0"
            assert not page.get_by_role("navigation", name="Main navigation").get_by_role("button", name="Open VSPH LMS").count()
            active_svg = page.get_by_role("link",name="For you",exact=True).locator("svg")
            assert active_svg.get_attribute("viewBox") == "0 0 256 256" and active_svg.get_attribute("data-icon-weight") == "fill" and active_svg.get_attribute("aria-hidden") == "true"
            assert page.get_by_role("link",name="Recent",exact=True).locator("svg").get_attribute("data-icon-weight") == "regular"
            assert page.locator(".dashboard-nav-applications").evaluate("el=>el.inert && el.getAttribute('aria-hidden')==='true'")
            apps = page.get_by_role("region", name="Your apps")
            activity = page.get_by_role("region", name="Frequently visited")
            apps.get_by_role("button", name="Open VSPH LMS", exact=True).wait_for()
            assert not page.get_by_role("button", name="Open VSPH CRM", exact=True).count()
            activity.get_by_text("Apps you open through this portal will appear here.").wait_for()
            assert context.request.get(origin + "/portal-api/apps/crm/launch").status == 404
            assert context.request.get(origin + "/portal-api/apps/lms/launch").status == 200
            assert context.request.get(origin + "/portal-api/apps/frequent").json() == {"user_id": context.request.get(origin + "/portal-api/session").json()["user"]["id"], "apps": []}
            page.get_by_role("link", name="Show all", exact=True).click()
            page.wait_for_url(origin + "/apps")
            page.get_by_role("heading", name="All apps").wait_for()
            page.keyboard.press("Control+k")
            search = page.get_by_role("searchbox", name="Search apps")
            search.wait_for()
            assert search.evaluate("el=>document.activeElement===el")
            page.get_by_role("navigation", name="Main navigation").get_by_role("button", name="Open VSPH LMS").wait_for()
            assert not page.locator(".dashboard-nav-applications").evaluate("el=>el.inert")
            assert page.locator(".dashboard-account-name").inner_text() == member_identity["email"]
            assert page.get_by_role("button", name="Account menu").get_attribute("aria-label") == "Account menu for " + member_identity["email"]
            # Ordinary visibility changes preserve the rendered UI. A persisted
            # page restore is a different lifecycle event and must revalidate
            # session, catalog and history under the same verified lease.
            def restore_cached_page():
                with page.expect_response(lambda r: r.url == origin + "/portal-api/apps/frequent" and r.request.method == "GET"):
                    page.evaluate("window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}))")
                page.locator(".dashboard-content").wait_for()
                page.locator(".dashboard-app-card").and_(page.get_by_role("button", name="Open VSPH LMS", exact=True)).wait_for()

            def switch_tab():
                page.evaluate("""
                    () => {
                        Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'});
                        document.dispatchEvent(new Event('visibilitychange'));
                        Object.defineProperty(document,'visibilityState',{configurable:true,value:'visible'});
                        document.dispatchEvent(new Event('visibilitychange'));
                        delete document.visibilityState;
                    }
                """)
            switch_tab()
            page.get_by_role("button", name="Collapse sidebar").wait_for()
            assert page.locator(".dashboard-shell").get_attribute("data-collapsed") == "false"
            restore_cached_page()
            page.get_by_role("button", name="Collapse sidebar").wait_for()
            page.get_by_role("button", name="Collapse sidebar").click()
            switch_tab()
            page.get_by_role("button", name="Expand sidebar").wait_for()
            page.keyboard.press("Control+k")
            search = page.get_by_role("searchbox", name="Search apps")
            search.wait_for()
            assert search.evaluate("el=>el===document.activeElement")
            hint = page.locator(".dashboard-search-shortcut")
            assert hint.is_visible() and hint.inner_text() == page.evaluate("/Mac|iPad|iPhone|iPod/i.test(navigator.platform) ? '⌘ K' : 'Ctrl K'") and hint.get_attribute("aria-hidden") == "true"
            trailing = page.locator(".dashboard-search-trailing")
            trailing_width = trailing.bounding_box()["width"]
            search.fill("CRM")
            clear = page.locator(".dashboard-search").get_by_role("button", name="Clear search", exact=True)
            clear.wait_for()
            hint.wait_for(state="hidden")
            assert abs(trailing.bounding_box()["width"] - trailing_width) < .5
            clear.focus()
            clear.press("Space")
            assert search.input_value() == "" and search.evaluate("el=>el===document.activeElement")
            hint.wait_for()
            assert not clear.count()
            page.emulate_media(reduced_motion="reduce")
            search.fill("LMS")
            assert page.locator(".dashboard-search-clear").evaluate("el=>getComputedStyle(el).transitionDuration") == "0s"
            page.locator(".dashboard-search").get_by_role("button", name="Clear search", exact=True).click()
            assert search.input_value() == ""
            page.emulate_media(reduced_motion="no-preference")
            search.fill("CRM")
            page.get_by_text("No matching apps.", exact=True).first.wait_for()
            assert page.locator(".dashboard-search [role=status]").inner_text() == "No matching apps."
            search.press("Enter")
            assert not page.locator(".dashboard-content").get_by_role("button", name="Open VSPH CRM").count()
            page.locator(".dashboard-filter-bar").get_by_role("button", name="Clear search", exact=True).click()
            page.locator(".dashboard-content").get_by_role("button", name="Open VSPH LMS", exact=True).wait_for()
            for width in (320,390,1600):
                shell = page.locator(".dashboard-shell")
                narrow = "true" if width <= 760 else "false"
                crossing_breakpoint = shell.get_attribute("data-narrow") != narrow
                if crossing_breakpoint:
                    page.evaluate("window.portalBreakpointFixture.hold()")
                page.set_viewport_size({"width":width,"height":844 if width<760 else 1066})
                if crossing_breakpoint:
                    # The physical viewport is already changed, but React still has
                    # the previous breakpoint. Exercise a single shortcut in that gap.
                    page.wait_for_function("window.portalBreakpointFixture.count() > 0")
                    assert shell.get_attribute("data-narrow") != narrow
                page.keyboard.press("Control+k")
                if crossing_breakpoint:
                    page.evaluate("window.portalBreakpointFixture.release()")
                page.locator(f'.dashboard-shell[data-narrow="{narrow}"][data-collapsed="false"]').wait_for()
                field = page.get_by_role("searchbox", name="Search apps")
                field.wait_for()
                assert field.evaluate("el=>document.activeElement===el")
                field.fill("x"*160)
                field.press("Enter")
                page.get_by_role("heading", name="All apps").wait_for()
                assert page.evaluate("document.documentElement.scrollWidth<=window.innerWidth"), width
                page.locator(".dashboard-filter-bar").get_by_role("button", name="Clear search", exact=True).click()
            page.keyboard.press("Control+k")
            search = page.get_by_role("searchbox", name="Search apps")
            search.fill("LMS")
            assert page.locator(".dashboard-search [role=status]").inner_text() == "1 matching app."
            page.locator(".dashboard-search-shortcut").wait_for(state="hidden")
            if screenshots:
                page.screenshot(path=str(output / "portal-dashboard-search-clear.png"), animations="disabled", full_page=True)
            search.press("Enter")
            page.locator(".dashboard-content").get_by_role("button", name="Open VSPH LMS", exact=True).wait_for()
            search.fill("")
            page.get_by_role("link", name="For you", exact=True).click()
            page.wait_for_url(origin + "/dashboard")
            card = apps.get_by_role("button", name="Open VSPH LMS", exact=True)
            assert card.evaluate("el => document.getElementById(el.getAttribute('aria-describedby')).textContent") == "Learning management"
            # Hold only this local POST long enough to confirm a truthful live announcement.
            launch_holds = []
            def hold_launch(route):
                launch_holds.append(route)
            page.route("**/portal-api/apps/lms/launch", hold_launch)
            with page.expect_request(lambda request: request.url == origin + "/portal-api/apps/lms/launch" and request.method == "POST"):
                card.click()
            page.locator(".dashboard-shell > [role=status]").get_by_text("Opening VSPH LMS…", exact=True).wait_for()
            assert page.locator(".dashboard-shell > [role=status]").get_attribute("aria-live") == "polite"
            for _ in range(100):
                if launch_holds: break
                page.wait_for_timeout(20)
            assert len(launch_holds) == 1
            launch_holds[0].continue_()
            page.unroute("**/portal-api/apps/lms/launch", hold_launch)
            page.wait_for_url(origin + "/lms/login")
            assert launches == [origin + "/lms/login"]
            frequent = context.request.get(origin + "/portal-api/apps/frequent").json()["apps"]
            assert len(frequent) == 1 and frequent[0]["key"] == "lms" and frequent[0]["visit_count"] == 1
            page.goto(origin + "/login", wait_until="networkidle")
            page.wait_for_url(origin + "/dashboard")
            history_card = activity.get_by_role("button", name="Open VSPH LMS", exact=True)
            history_card.wait_for()
            assert history_card.evaluate("el => el.getAttribute('aria-describedby').split(' ').map(id => document.getElementById(id).textContent).join(' ')").startswith("Opened 1 time through this portal")
            page.get_by_role("link", name="Recent", exact=True).click()
            page.wait_for_url(origin + "/recent")
            page.get_by_role("heading", name="Recent", exact=True).wait_for()
            page.locator(".dashboard-content").get_by_role("button", name="Open VSPH LMS", exact=True).wait_for()
            page.get_by_role("link", name="For you", exact=True).click()
            page.wait_for_url(origin + "/dashboard")

            # A newly issued session lease for the same account resets width,
            # then a different account also resets after expanded prior state.
            page.get_by_role("button", name="Expand sidebar").click()
            token = context.request.get(origin + "/portal-api/session").json()["csrf_token"]
            renewed = context.request.post(origin + "/portal-api/auth/login", headers={"Origin": origin, "X-CSRFToken": token}, data={"email": "portal-member@example.invalid", "password": fixture_password, "remember_me": False})
            assert renewed.status == 200 and renewed.json()["csrf_token"] != token
            # A raw fixture API login does not publish a browser event. Use a
            # persisted restore to force verification of the server-issued lease.
            restore_cached_page()
            page.get_by_role("button", name="Expand sidebar").wait_for()
            page.get_by_role("button", name="Expand sidebar").click()
            # Simulate a different principal in another same-origin tab.
            token = context.request.get(origin + "/portal-api/session").json()["csrf_token"]
            switched = context.request.post(origin + "/portal-api/auth/login", headers={"Origin": origin, "X-CSRFToken": token}, data={"email": "portal-owner@example.invalid", "password": fixture_password, "remember_me": False})
            assert switched.status == 200
            page.bring_to_front()
            page.evaluate("window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}))")
            apps.get_by_role("button", name="Open VSPH CRM", exact=True).wait_for()
            activity.get_by_text("Apps you open through this portal will appear here.").wait_for()
            assert page.locator(".dashboard-shell").get_attribute("data-collapsed") == "true"
            owner_avatar = avatar_hash()
            assert owner_avatar != member_avatar
            page.reload(wait_until="networkidle")
            assert avatar_hash() == owner_avatar
            assert page.get_by_role("button", name="Expand sidebar").is_visible()
            assert not page.get_by_role("link", name="VSPH home", exact=True).count()
            page.keyboard.press("Control+Shift+s")
            page.get_by_role("button", name="Collapse sidebar").wait_for()
            logo_link = page.get_by_role("link", name="VSPH home", exact=True)
            # The control's label commits before the width/opacity transition
            # finishes; prove the displayed brand is fully visible, not clipped.
            logo_link.wait_for()
            page.wait_for_function("""() => {
                const brand = document.querySelector('.dashboard-brand');
                const image = brand?.querySelector('img');
                return image && getComputedStyle(brand).opacity === '1'
                    && brand.getBoundingClientRect().width >= image.getBoundingClientRect().width;
            }""")
            assert logo_link.is_visible() and not logo_link.inner_text().strip()
            owner_identity = context.request.get(origin + "/portal-api/session").json()["user"]
            expected_name = owner_identity["display_name"] or owner_identity["email"]
            assert page.locator(".dashboard-account-name").inner_text() == expected_name
            assert page.get_by_role("button", name="Account menu").get_attribute("title") == expected_name
            assert page.get_by_role("button", name="Account menu").get_attribute("aria-label") == "Account menu for " + expected_name
            assert page.locator(".dashboard-avatar-mark").bounding_box()["width"] == 32
            page.get_by_role("link", name="Settings", exact=True).click()
            page.wait_for_url(origin + "/settings")
            page.get_by_role("heading", name="Settings", exact=True).wait_for()
            assert page.get_by_role("heading", name="Keyboard shortcuts").is_visible()
            assert not page.get_by_role("checkbox").count() and not page.get_by_role("switch").count()
            page.get_by_role("link", name="For you", exact=True).click()
            page.wait_for_url(origin + "/dashboard")
            account = page.get_by_role("button", name="Account menu")
            account.focus()
            account.press("ArrowDown")
            menu = page.get_by_role("menu", name="Account")
            menu.wait_for()
            assert menu.get_by_role("menuitem").all_text_contents() == ["Profile", "Logout"]
            assert menu.evaluate("el => parseFloat(getComputedStyle(el).getPropertyValue('--popover-entry-y')) > 0")  # footer menu opens upward from its button
            page.keyboard.press("Escape")
            assert not menu.count() and account.evaluate("el=>document.activeElement===el")
            account.click()
            menu.get_by_role("menuitem", name="Profile").click()
            page.wait_for_url(origin + "/profile")
            page.get_by_role("heading", name="Profile", exact=True).wait_for()
            page.get_by_text("portal-owner@example.invalid", exact=True).wait_for()
            assert not page.get_by_text("portal-member@example.invalid", exact=True).count()
            page.get_by_role("link", name="For you", exact=True).click()
            page.wait_for_url(origin + "/dashboard")
            # Actual recorded owner activity, not fictional dashboard rows.
            for app_name, dest in (("VSPH CRM", "/crm/v2/login"), ("VSPH LMS", "/lms/login")):
                apps.get_by_role("button", name="Open " + app_name, exact=True).click()
                page.wait_for_url(origin + dest)
                page.goto(origin + "/dashboard", wait_until="networkidle")
                activity.get_by_role("button", name="Open " + app_name, exact=True).wait_for()
            frequent_response = context.request.get(origin + "/portal-api/apps/frequent").json()
            actor_id = context.request.get(origin + "/portal-api/session").json()["user"]["id"]
            assert frequent_response["user_id"] == actor_id and len(frequent_response["apps"]) == 2
            assert context.request.get(origin + "/portal-api/apps").json()["user_id"] == actor_id
            # Wrong/missing actor in either response must withhold all catalog
            # and history, even while the real session recheck still returns A.
            for endpoint, missing in (("apps", False), ("apps/frequent", False), ("apps/frequent", True)):
                def wrong_actor(route):
                    actual = route.fetch()
                    payload = actual.json()
                    if missing:
                        del payload["user_id"]
                    else:
                        payload["user_id"] += 999999
                    route.fulfill(response=actual, json=payload)
                pattern = "**/portal-api/" + endpoint
                page.route(pattern, wrong_actor)
                page.reload(wait_until="networkidle")
                apps.get_by_text("Couldn’t load your apps.", exact=False).wait_for()
                activity.get_by_text("Couldn’t load your activity.", exact=False).wait_for()
                activity.get_by_role("button", name="Reload activity", exact=True).wait_for()
                assert not page.get_by_role("button", name="Open VSPH CRM", exact=True).count()
                assert not page.get_by_role("button", name="Open VSPH LMS", exact=True).count()
                page.unroute(pattern, wrong_actor)
                apps.get_by_role("button", name="Reload apps", exact=True).click()
                apps.get_by_role("button", name="Open VSPH CRM", exact=True).wait_for()
                activity.get_by_role("button", name="Open VSPH LMS", exact=True).wait_for()
            # Apple recipe: exact one neutral shadow, small hover enlargement,
            # normal adjacent geometry, preserved circle avatar and support-gated
            # squircle compensation with the normal radius when disabled.
            app_card = apps.get_by_role("button", name="Open VSPH CRM", exact=True)
            adjacent = apps.get_by_role("button", name="Open VSPH LMS", exact=True)
            page.mouse.move(4,page.viewport_size["height"]-4)
            page.wait_for_timeout(350)
            before = app_card.bounding_box()
            neighbor = adjacent.bounding_box()
            assert app_card.evaluate("el=>getComputedStyle(el).boxShadow.includes('2px 4px 12px 0px') && getComputedStyle(el).boxShadow.includes('0.08')")
            app_card.hover()
            page.wait_for_timeout(350)
            hover = app_card.bounding_box()
            assert 1.006 < hover["width"]/before["width"] < 1.014, (before,hover)
            assert adjacent.bounding_box() == neighbor
            assert app_card.evaluate("el=>getComputedStyle(el).boxShadow.includes('2px 4px 16px 0px') && getComputedStyle(el).boxShadow.includes('0.16')")
            page.mouse.move(4, page.viewport_size["height"]-4)
            page.wait_for_timeout(350)
            assert page.locator(".account-avatar").first.evaluate("el=>getComputedStyle(el).borderRadius==='50%'")
            corner = app_card.evaluate("""el => {
              const supported=CSS.supports('corner-shape','squircle') && CSS.supports('border-radius','calc(1px * 1.840896415)');
              const actual=parseFloat(getComputedStyle(el).borderTopLeftRadius);
              let fallback=actual;
              if(supported){
                for(const sheet of document.styleSheets){
                  const rules=Array.from(sheet.cssRules);
                  const i=rules.findIndex(rule=>rule instanceof CSSSupportsRule && rule.conditionText.includes('corner-shape: squircle') && rule.cssText.includes('.dashboard-interactive-card'));
                  if(i>=0){const rule=rules[i].cssText;sheet.deleteRule(i);fallback=parseFloat(getComputedStyle(el).borderTopLeftRadius);sheet.insertRule(rule,i);break;}
                }
              }
              return {supported,actual,fallback};
            }""")
            assert abs(corner["fallback"]-12)<.1, corner
            assert abs(corner["actual"]-(12*1.840896415 if corner["supported"] else 12))<.1, corner
            if screenshots:
                page.mouse.move(4, page.viewport_size["height"]-4)
                page.screenshot(path=str(output / "portal-dashboard-collapsed.png"), animations="disabled", full_page=True)
                page.get_by_role("button", name="Expand sidebar").click()
                page.wait_for_timeout(230)
                page.screenshot(path=str(output / "portal-dashboard-desktop.png"), animations="disabled", full_page=True)
            # Skip link is first tab stop, shown on focus, without moving the
            # ordinary layout or creating a hash route.
            page.reload(wait_until="networkidle")
            skip = page.get_by_role("link", name="Skip to content")
            page.keyboard.press("Tab")
            assert skip.evaluate("el=>document.activeElement===el")
            assert skip.bounding_box()["height"] >= 44
            page.keyboard.press("Enter")
            assert page.locator("#dashboard-main").evaluate("el=>document.activeElement===el")
            assert page.url == origin + "/dashboard"
            # Search distinguishes delayed catalog from failed catalog and can
            # retry without inserting fake grants into the UI.
            pending_catalog = []
            def hold_catalog(route):
                pending_catalog.append(route)
            page.route("**/portal-api/apps", hold_catalog)
            page.reload(wait_until="domcontentloaded")
            page.get_by_role("button", name="Search apps", exact=True).click()
            search = page.get_by_role("searchbox", name="Search apps")
            search.fill("CRM")
            page.locator("#app-search-results").get_by_text("Loading your apps…", exact=True).wait_for()
            assert page.locator(".dashboard-search [role=status]").inner_text() == "Loading your apps…"
            assert len(pending_catalog) == 1
            pending_catalog[0].fulfill(status=503, content_type="application/json", body='{"code":"temporarily_unavailable"}')
            page.locator("#app-search-results").get_by_text("Couldn’t load your apps.", exact=True).wait_for()
            assert page.locator(".dashboard-search [role=status]").inner_text() == "Couldn’t load your apps."
            page.unroute("**/portal-api/apps", hold_catalog)
            apps.get_by_role("button", name="Reload apps", exact=True).click()
            apps.get_by_role("button", name="Open VSPH CRM", exact=True).wait_for()
            search.fill("")
            # 200% desktop zoom-equivalent browser device metrics: same
            # 1600x1066 physical canvas, 800x533 CSS viewport, 2x DPR. Unlike
            # pinch scaling this actually checks responsive reflow.
            cdp = context.new_cdp_session(page)
            cdp.send("Emulation.setDeviceMetricsOverride", {"width":800,"height":533,"deviceScaleFactor":2,"mobile":False})
            assert page.evaluate("devicePixelRatio===2 && innerWidth===800")
            assert page.evaluate("document.documentElement.scrollWidth<=window.innerWidth")
            assert page.get_by_role("heading", name="Your apps").is_visible()
            cdp.send("Emulation.clearDeviceMetricsOverride")
            page.set_viewport_size({"width":1600,"height":1066})
            page.emulate_media(reduced_motion="reduce")
            assert page.locator(".dashboard-shell").evaluate("el=>getComputedStyle(el).transitionDuration") == "0s"
            page.emulate_media(reduced_motion="no-preference")
            # A touch laptop/tablet is not necessarily narrow: its hit targets
            # remain at least 44 CSS pixels without affecting fine-pointer CSS.
            touch = browser.new_context(viewport={"width":1024,"height":768}, has_touch=True, storage_state=context.storage_state())
            touch_page = touch.new_page()
            touch_page.goto(origin + "/dashboard", wait_until="networkidle")
            touch_page.get_by_role("heading", name="Your apps").wait_for()
            assert touch_page.evaluate("matchMedia('(pointer: coarse)').matches")
            for target in ("Expand sidebar", "Account menu", "View all apps", "Search apps"):
                box = touch_page.get_by_role("button", name=target, exact=target != "Account menu").bounding_box()
                assert min(box["width"],box["height"]) >= 44, (target,box)
            touch_page.get_by_role("button", name="Expand sidebar").tap()
            touch_page.get_by_role("button", name="Collapse sidebar").wait_for()
            assert not touch_page.locator(".dashboard-search-shortcut").is_visible()
            touch_field = touch_page.get_by_role("searchbox", name="Search apps")
            touch_field.fill("CRM")
            touch_clear = touch_page.locator(".dashboard-search").get_by_role("button", name="Clear search")
            touch_clear.wait_for()
            touch_box = touch_clear.bounding_box()
            assert min(touch_box["width"],touch_box["height"]) >= 44
            touch_clear.tap()
            assert touch_field.input_value() == "" and touch_field.evaluate("el=>el===document.activeElement")
            touch.close()
            # Local platform override verifies real browser-dispatched Mac
            # Command+K and the matching keycap; no external device is required.
            mac = browser.new_context(viewport={"width":1024,"height":768}, storage_state=context.storage_state())
            mac.add_init_script("Object.defineProperty(navigator, 'platform', {get:()=> 'MacIntel'})")
            mac_page = mac.new_page()
            mac_page.goto(origin + "/dashboard", wait_until="networkidle")
            mac_page.get_by_role("button", name="Expand sidebar").wait_for()
            mac_page.keyboard.press("Meta+k")
            mac_field = mac_page.get_by_role("searchbox", name="Search apps")
            mac_field.wait_for()
            assert mac_field.evaluate("el=>document.activeElement===el")
            assert mac_page.locator(".dashboard-search-shortcut").inner_text() == "⌘ K"
            mac.close()
            # Optional locally bundled avatar must not take the authenticated
            # dashboard or real account actions down on a stale chunk failure.
            fallback = browser.new_context(viewport={"width":1024,"height":768}, storage_state=context.storage_state())
            fallback_page = fallback.new_page()
            fallback_page.route("**/assets/AccountAvatar-*.js", lambda route: route.abort())
            fallback_page.goto(origin + "/dashboard", wait_until="networkidle")
            fallback_page.get_by_role("region", name="Your apps").get_by_role("button", name="Open VSPH CRM").wait_for()
            fallback_page.locator(".dashboard-avatar-button .account-avatar-loading").wait_for()
            fallback_page.get_by_role("button", name="Account menu").click()
            expect(fallback_page.get_by_role("menuitem", name="Profile")).to_be_visible()
            expect(fallback_page.get_by_role("menuitem", name="Logout")).to_be_visible()
            fallback.close()
            row = page.get_by_role("link", name="For you", exact=True)
            old_icon = row.locator("svg").bounding_box()
            page.get_by_role("button", name="Collapse sidebar").click()
            page.locator('.dashboard-shell[data-collapsed="true"]').wait_for()
            page.wait_for_function("""() => {
                const shell = document.querySelector('.dashboard-shell');
                getComputedStyle(shell).gridTemplateColumns;
                return shell.getAnimations().every(animation => animation.playState === 'finished');
            }""")
            new_icon = row.locator("svg").bounding_box()
            assert abs(old_icon["x"] - new_icon["x"]) < 1 and abs(old_icon["y"] - new_icon["y"]) < 1, (old_icon, new_icon)
            toggle = page.get_by_role("button", name="Expand sidebar")
            mark = toggle.locator(".dashboard-toggle-mark")
            panel = toggle.locator(".dashboard-toggle-panel")
            page.mouse.move(4,page.viewport_size["height"]-4)
            expect(mark).to_have_css("opacity", "1")
            expect(panel).to_have_css("opacity", "0")
            toggle.hover()
            expect(panel).to_have_css("opacity", "1")
            expect(mark).to_have_css("opacity", "0")
            page.mouse.move(4,page.viewport_size["height"]-4)
            page.keyboard.press("Tab")
            toggle.focus()
            expect(panel).to_have_css("opacity", "1")
            toggle.press("Enter")
            assert page.locator(".dashboard-nav-scroll").evaluate("el=>getComputedStyle(el).overscrollBehaviorY") == "contain"
            # Five-knob geometry override in actual DOM, not just formula math.
            page.emulate_media(reduced_motion="reduce")
            for knob in (28,32,40):
                page.locator(".dashboard-shell").evaluate("(el,h)=>el.style.setProperty('--sb-row', h+'px')", knob)
                def metrics():
                    return page.locator(".dashboard-shell").evaluate("""shell=>{
                      const box=el=>el.getBoundingClientRect();
                      const side=box(shell.querySelector('.dashboard-sidebar'));
                      const scroll=shell.querySelector('.dashboard-nav-scroll');
                      const pad=parseFloat(getComputedStyle(scroll).paddingLeft);
                      const rows=Array.from(scroll.querySelectorAll('.dashboard-general-group > .dashboard-nav-group > li > .dashboard-nav-row'));
                      const leading=rows.map(row=>box(row.querySelector('svg,.dashboard-app-mark')));
                      const labels=rows.map(row=>box(row.querySelector('.dashboard-nav-label')));
                      const trailing=Array.from(scroll.querySelectorAll('.dashboard-nav-trailing')).map(box);
                      const button=box(shell.querySelector('.dashboard-sidebar-toggle'));
                      const header=box(shell.querySelector('.dashboard-brand-band')); const footer=box(shell.querySelector('.dashboard-sidebar-footer')); const avatar=box(shell.querySelector('.dashboard-avatar-button .account-avatar')); const search=box(shell.querySelector('.dashboard-search-slot svg'));
                      const groups=Array.from(scroll.querySelectorAll('.dashboard-nav-group'));
                      return {side:side.width,pad,lead:leading.map(r=>r.x+r.width/2),label:labels.map(r=>r.x),
                        trail:trailing.map(r=>r.x+r.width/2),row:rows.map(row=>{const r=box(row);return [r.x,r.y,r.width,r.height]}),
                        gaps:groups.flatMap(group=>Array.from(group.children).slice(1).map((li,i)=>box(li).top-box(group.children[i]).bottom)),
                        band:header.height,footer:footer.height,avatarX:avatar.x+avatar.width/2,avatarWidth:avatar.width,searchX:search.x+search.width/2,toggleX:button.x+button.width/2,toggleY:button.y+button.height/2,headerY:header.y+header.height/2};
                    }""")
                opened = metrics()
                spine = opened["pad"] + knob/2
                assert all(abs(x-spine)<.51 for x in opened["lead"]), opened
                assert max(opened["label"]) - min(opened["label"]) < .51, opened
                assert all(abs(x-(opened["side"]-spine))<.51 for x in opened["trail"]), opened
                assert all(abs(gap)<.51 for gap in opened["gaps"]), opened
                assert abs(opened["band"]-(knob+2*opened["pad"]))<.51, opened
                assert abs(opened["toggleY"]-opened["headerY"])<.51, opened
                assert abs(opened["toggleX"]-(opened["side"]-spine))<.51, opened
                assert abs(opened["footer"]-opened["band"])<.51 and abs(opened["avatarX"]-spine)<.51 and abs(opened["searchX"]-spine)<.51 and abs(opened["avatarWidth"]-min(32,knob))<.51, opened
                assert page.get_by_role("navigation", name="Main navigation").get_by_role("button", name="Open VSPH CRM").is_visible()
                page.get_by_role("button", name="Collapse sidebar").click()
                closed = metrics()
                assert abs(closed["side"]-(knob+2*closed["pad"]))<.51, closed
                assert abs(closed["toggleX"]-spine)<.51 and abs(closed["avatarX"]-spine)<.51 and abs(closed["searchX"]-spine)<.51 and abs(closed["avatarWidth"]-min(32,knob))<.51, closed
                assert page.locator(".dashboard-nav-applications").evaluate("el=>el.inert && getComputedStyle(el).visibility==='hidden' && getComputedStyle(el).transitionDuration==='0s'")
                assert not page.get_by_role("navigation", name="Main navigation").get_by_role("button", name="Open VSPH CRM").count()
                assert page.locator(".dashboard-general-divider").evaluate("el=>getComputedStyle(el).opacity") == "1"
                assert all(abs(x-spine)<.51 for x in closed["lead"]), closed
                assert all(abs(o[1]-c[1])<.51 and abs(c[2]-knob)<.51 and abs(c[3]-knob)<.51 for o,c in zip(opened["row"],closed["row"])), (opened,closed)
                page.get_by_role("button", name="Expand sidebar").click()
            page.locator(".dashboard-shell").evaluate("el=>el.style.removeProperty('--sb-row')")
            page.emulate_media(reduced_motion="no-preference")
            for width, height in ((1366,768), (1024,768), (768,1024), (390,844), (320,640)):
                page.set_viewport_size({"width": width,"height":height})
                narrow = "true" if width <= 760 else "false"
                page.locator(f'.dashboard-shell[data-narrow="{narrow}"]').wait_for()
                page.wait_for_function("document.documentElement.scrollWidth<=window.innerWidth")
                if width <= 760:
                    page.get_by_role("button", name="Expand sidebar").wait_for()
                    page.get_by_role("button", name="Expand sidebar").click()
                    page.get_by_role("dialog", name="Portal navigation").wait_for()
                    assert page.locator("#dashboard-main").evaluate("el=>el.inert")
                    switch_tab()
                    assert page.get_by_role("dialog", name="Portal navigation").is_visible()
                    assert page.locator("#dashboard-main").evaluate("el=>el.inert")
                    page.get_by_role("link", name="Recent", exact=True).click()
                    page.wait_for_url(origin + "/recent")
                    page.get_by_role("button", name="Expand sidebar").wait_for()
                    assert not page.get_by_role("dialog", name="Portal navigation").count()
                    page.get_by_role("button", name="Search apps", exact=True).click()
                    page.get_by_role("searchbox", name="Search apps").wait_for()
                    assert page.get_by_role("searchbox", name="Search apps").evaluate("el=>document.activeElement===el")
                    page.get_by_role("searchbox", name="Search apps").press("Escape")
                    page.get_by_role("button", name="Expand sidebar").wait_for()
                    page.get_by_role("button", name="Expand sidebar").click()
                    page.get_by_role("link", name="For you", exact=True).click()
                    page.wait_for_url(origin + "/dashboard")
                    if screenshots and width == 390:
                        page.screenshot(path=str(output / "portal-dashboard-mobile.png"), animations="disabled", full_page=True)
                        page.get_by_role("button", name="Expand sidebar").click()
                        page.get_by_role("dialog", name="Portal navigation").wait_for()
                        page.screenshot(path=str(output / "portal-dashboard-mobile-expanded.png"), animations="disabled", full_page=True)
                        for key in ("Tab","Shift+Tab"):
                            page.get_by_role("button", name="Account menu").click()
                            page.get_by_role("menuitem", name="Profile").wait_for()
                            page.keyboard.press(key)
                            assert page.get_by_role("dialog", name="Portal navigation").evaluate("el=>el.contains(document.activeElement)")
                            assert not page.get_by_role("menu", name="Account").count()
                        page.get_by_role("button", name="Collapse sidebar").click()
            page.set_viewport_size({"width":1600,"height":1066})
            logout()
            assert not writes, writes
            assert not external, external
            assert not errors, errors

            # Unsupported paths expose a recovery surface, never the login
            # page or a fabricated successful authentication state.
            page.goto(origin + "/unknown-portal-page", wait_until="networkidle")
            assert page.get_by_role("heading", name="Page not found").is_visible()
            assert not page.get_by_role("heading", name="Sign in to VSPH").count()
            page.reload(wait_until="networkidle")
            assert page.get_by_role("heading", name="Page not found").is_visible()
            page.get_by_role("link", name="Go to sign-in").click()
            page.wait_for_url(origin + "/login")
            page.get_by_role("heading", name="Sign in to VSPH").wait_for()
            page.wait_for_function("!document.querySelector('.primary-action')?.disabled")
            for width, height in ((1366, 768), (768, 1024), (390, 844), (320, 640)):
                page.set_viewport_size({"width": width, "height": height})
                page.get_by_role("heading", name="Sign in to VSPH").wait_for()
                assert_artwork_layout()
                assert page.evaluate("document.documentElement.scrollWidth<=window.innerWidth"), width
                assert page.get_by_role("button", name="Sign in", exact=True).is_visible(), width
                for selector in ("#email", "#password"):
                    assert page.locator(selector).evaluate("el=>parseFloat(getComputedStyle(el).fontSize)>=16"), (width, selector)
                assert page.locator(".remember-option").bounding_box()["height"] >= 44
                toggle_box = page.locator(".password-toggle").bounding_box()
                assert min(toggle_box["width"], toggle_box["height"]) >= 44, (width, toggle_box)
                for selector in (".signin-panel", "#email", ".primary-action", ".password-toggle"):
                    radius = page.locator(selector).evaluate("el => parseFloat(getComputedStyle(el).borderTopLeftRadius)")
                    box = page.locator(selector).bounding_box()
                    assert radius * 2 <= min(box["width"], box["height"]), (width, selector, radius, box)
                if width <= 660:
                    assert page.locator("aside").bounding_box()["y"] < page.locator(".signin-panel").bounding_box()["y"]
                if screenshots and width == 390:
                    page.screenshot(path=str(output / "portal-login-mobile.png"), animations="disabled", full_page=True)
            # A new user defaults to Light even on an OS in dark mode.
            # Explicit saved System continues to follow that OS preference.
            dark = browser.new_context(viewport={"width":1600,"height":1066}, color_scheme="dark", reduced_motion="reduce")
            dark_page = dark.new_page()
            dark_page.on("pageerror", lambda error: errors.append(str(error)))
            dark_page.route("**/*", intercept)
            dark_page.goto(origin+"/login",wait_until="networkidle")
            dark_page.get_by_role("button",name="Sign in",exact=True).wait_for()
            assert dark_page.evaluate("document.documentElement.dataset.theme")=="light"
            assert dark_page.evaluate("localStorage.getItem('vsph-portal-theme')") is None
            dark_page.evaluate("localStorage.setItem('vsph-portal-theme','system')")
            dark_page.reload(wait_until="networkidle")
            dark_page.get_by_role("button",name="Sign in",exact=True).wait_for()
            assert dark_page.evaluate("document.documentElement.dataset.theme")=="dark"
            assert dark_page.evaluate("document.documentElement.dataset.themeMode")=="system"
            assert dark_page.locator("#email").evaluate("e=>getComputedStyle(e,'::placeholder').color")=="rgb(169, 189, 212)"
            assert "vsph-logo-dark.svg" in dark_page.locator('img[src="/branding/vsph-logo.svg"]').first.evaluate("e=>getComputedStyle(e).content")
            if screenshots:
                dark_page.screenshot(path=str(output/"portal-login-dark.png"),animations="disabled",full_page=True)
            dark.close()
            assert not errors, errors
            assert not external, external
            assert not writes, writes
            browser.close()
        print("PASS: real Node/Express login, reject wrong credentials, zero-app user and reserved admin, LMS-only user, superadmin all apps, server-vetted launch, session/remember cookies, cross-tab principal refresh, real logout, anonymous /apps gate, actual registered launch history, authorized search, sidebar, profile and responsive dashboard, actor-bound catalog and history, deterministic local Notionists avatar, Apple hover/shadow/corners and five-knob sidebar DOM geometry; stable screen-reader statuses/descriptions, skip link, 200% desktop zoom-equivalent reflow and coarse-pointer controls; approved login artwork, five viewports, password reveal, native bounce checkbox, inline validation, keyboard, reduced motion; no external requests, unexpected writes or browser storage.")
    finally:
        stop_process(server)


if __name__ == "__main__":
    main()
