"""Real-browser acceptance for the isolated portal backend and approved login.

Build first, then run against the local Node/Express server on port 8000 with a
DISPOSABLE database containing synthetic example.invalid fixture users:
portal-owner (superadmin), portal-reserved (admin, no grant), portal-member
(user, LMS grant), portal-zero (user, no grants). Set PORTAL_TEST_PASSWORD to
those fixture users' generated password. Never run this test against real data.
Vite preview binds 5173 to match the backend's exact allowed local origins.
Optional: PLAYWRIGHT_CHROMIUM_EXECUTABLE and PORTAL_SCREENSHOTS_DIR.
"""
import os
from pathlib import Path
import subprocess
import time
import urllib.error
import urllib.request

from playwright.sync_api import sync_playwright

FRONTEND = Path(__file__).resolve().parents[1]


def main():
    fixture_password = os.environ["PORTAL_TEST_PASSWORD"]
    port = 5173
    origin = f"http://127.0.0.1:{port}"
    server = subprocess.Popen(
        ["npm", "run", "preview", "--", "--host", "127.0.0.1", "--port", str(port), "--strictPort"],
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
            context = browser.new_context(viewport={"width": 1600, "height": 1066})
            page = context.new_page()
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
                elif request.method == "POST" and request.url in (origin + "/portal-api/auth/login", origin + "/portal-api/auth/logout"):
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

            def login_as(name, *, retain=False):
                page.get_by_label("Email").fill(name + "@example.invalid")
                page.get_by_label("Password", exact=True).fill(fixture_password)
                if retain:
                    page.get_by_role("checkbox", name="Remember me").check()
                page.get_by_role("button", name="Sign in", exact=True).click()
                page.wait_for_url(origin + "/apps")
                page.get_by_role("heading", name="Your apps").wait_for()
                page.get_by_text(f"Signed in as {name}@example.invalid", exact=True).wait_for()
                assert not page.get_by_label("Password", exact=True).count()
                assert page.evaluate("localStorage.length===0 && sessionStorage.length===0")
                session_cookie = next(c for c in context.cookies() if c["name"] == "local-vsph-portal-session")
                assert session_cookie["httpOnly"] and session_cookie["sameSite"] == "Strict" and session_cookie["path"] == "/portal-api/"
                assert (session_cookie["expires"] > time.time()) if retain else (session_cookie["expires"] == -1)

            def logout():
                page.get_by_role("button", name="Sign out", exact=True).click()
                page.wait_for_url(origin + "/login")
                page.get_by_role("heading", name="Sign in to VSPH").wait_for()
                assert not page.get_by_role("heading", name="Your apps").count()
                assert context.request.get(origin + "/portal-api/session").json()["authenticated"] is False
                assert not any(c["name"] == "local-vsph-portal-session" for c in context.cookies())
                assert page.evaluate("localStorage.length===0 && sessionStorage.length===0")

            login_as("portal-zero")
            page.get_by_text("No applications assigned. Contact your organization’s administrator.").wait_for()
            assert context.request.get(origin + "/portal-api/apps/lms/launch").status == 404
            page.reload(wait_until="networkidle")
            page.get_by_text("No applications assigned. Contact your organization’s administrator.").wait_for()
            logout()
            login_as("portal-reserved")
            page.get_by_text("No applications assigned. Contact your organization’s administrator.").wait_for()
            assert context.request.get(origin + "/portal-api/apps/crm/launch").status == 404
            logout()
            login_as("portal-member", retain=True)
            page.get_by_role("button", name="VSPH LMS", exact=True).wait_for()
            assert not page.get_by_role("button", name="VSPH CRM", exact=True).count()
            assert context.request.get(origin + "/portal-api/apps/crm/launch").status == 404
            page.get_by_role("button", name="VSPH LMS", exact=True).click()
            page.wait_for_url(origin + "/lms/login")
            assert launches == [origin + "/lms/login"]
            page.goto(origin + "/login", wait_until="networkidle")
            page.wait_for_url(origin + "/apps")
            page.get_by_role("button", name="VSPH LMS", exact=True).wait_for()

            # Simulate another same-origin tab changing the authenticated cookie
            # via the real backend, then revalidate principal on reactivation.
            token = context.request.get(origin + "/portal-api/session").json()["csrf_token"]
            switched = context.request.post(origin + "/portal-api/auth/login", headers={"Origin": origin, "X-CSRFToken": token}, data={"email": "portal-owner@example.invalid", "password": fixture_password, "remember_me": False})
            assert switched.status == 200
            page.bring_to_front()
            page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
            page.get_by_text("Signed in as portal-owner@example.invalid", exact=True).wait_for()
            page.get_by_role("button", name="VSPH LMS", exact=True).wait_for()
            page.get_by_role("button", name="VSPH CRM", exact=True).wait_for()
            assert not page.get_by_text("Signed in as portal-member@example.invalid", exact=True).count()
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
            assert not errors, errors
            assert not external, external
            assert not writes, writes
            browser.close()
        print("PASS: real Node/Express login, reject wrong credentials, zero-app user and reserved admin, LMS-only user, superadmin all apps, server-vetted launch, session/remember cookies, cross-tab principal refresh, real logout, anonymous /apps gate; approved login artwork, five viewports, password reveal, native bounce checkbox, inline validation, keyboard, reduced motion; no external requests, unexpected writes or browser storage.")
    finally:
        server.terminate()
        server.wait(timeout=10)


if __name__ == "__main__":
    main()
