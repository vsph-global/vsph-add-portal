"""Actual browser profile/theme/default registry smoke on disposable fixtures."""

import os
from pathlib import Path

def profile_setup_smoke(context, page, origin, owner_id, restore_name=True):
    api=origin+"/portal-api"
    original=context.request.get(api+"/session").json()
    assert original["user"]["id"]==owner_id and original["email_enabled"] is False
    email=original["user"]["email"]
    name=original["user"]["display_name"]
    target="Verified Portal Owner"
    if name==target: target="Updated Portal Owner"
    page.goto(origin+"/profile",wait_until="domcontentloaded")
    page.get_by_role("heading",name="Profile",exact=True).wait_for()
    assert page.get_by_role("region",name="Email address",exact=True).get_by_text(email,exact=True).is_visible()
    identity = page.get_by_role("region",name="Email address",exact=True).get_by_text(email,exact=True)
    assert identity.evaluate("el => getComputedStyle(el).fontSize === '16px'")
    assert identity.evaluate("el => getComputedStyle(el).color === getComputedStyle(document.querySelector('.account-photo-copy h3')).color")
    assert page.get_by_role("button",name="Upload photo",exact=True).is_disabled()
    assert page.get_by_role("button",name="Change email",exact=True).is_disabled()
    # Checks use transient booleans, and cancel / reveal must not submit.
    writes=[]
    def note(request):
        if request.method=="POST" and request.url.endswith("/auth/change-password"):writes.append(request.url)
    page.on("request",note)
    page.get_by_role("button",name="Change password",exact=True).click()
    form_password=page.locator("#password-edit-section")
    form_password.get_by_label("Current password",exact=True).fill("synthetic-current-password")
    new_password=form_password.get_by_label("New password",exact=True)
    confirm_password=form_password.get_by_label("Confirm new password",exact=True)
    new_password.fill("ab"*8);confirm_password.fill("ab"*7)
    assert form_password.locator('[data-rule="length"]').get_attribute("data-met")=="true"
    assert form_password.locator('[data-rule="match"]').get_attribute("data-met")=="false"
    confirm_password.fill("ab"*8)
    assert form_password.locator(".password-requirements-meter [data-active=true]").count()==4
    form_password.get_by_role("button",name="Show new password").click()
    assert new_password.get_attribute("type")=="text"
    form_password.get_by_role("button",name="Hide new password").click()
    form_password.get_by_role("button",name="Cancel",exact=True).click()
    assert not writes
    page.remove_listener("request",note)
    # Exercise local validation only. Override discovery, never send mail.
    def enabled_mail_session(route):
        route.fulfill(json={**original, "email_enabled": True})
    page.route("**/portal-api/session", enabled_mail_session)
    try:
        page.reload(wait_until="domcontentloaded")
        page.get_by_role("button",name="Change email",exact=True).click()
        form = page.locator("#email-edit-section")
        new_email = form.get_by_label("New email address")
        current = form.get_by_label("Current password")
        submit_email = form.get_by_role("button",name="Request email change")
        for field in (new_email, current):
            submit_email.click()
            assert field.get_attribute("aria-invalid") == "true"
            error_id = field.get_attribute("aria-describedby")
            assert error_id and form.locator("#"+error_id).get_attribute("role") == "alert"
            assert field.evaluate("el=>el===document.activeElement")
            if field is new_email: new_email.fill("new-address@example.invalid")
    finally:
        page.unroute("**/portal-api/session", enabled_mail_session)
        page.reload(wait_until="domcontentloaded")
    def set_name(next_name):
        page.get_by_label("Display name",exact=True).fill(next_name)
        page.get_by_role("button",name="Save changes",exact=True).click()
        page.get_by_text("Display name updated.",exact=True).wait_for()
        assert context.request.get(api+"/session").json()["user"]["display_name"]==next_name
        assert page.get_by_role("button",name="Account menu for "+next_name,exact=True).count()==1
    set_name(target)
    if restore_name and name is not None: set_name(name)
    else: name=target
    page.goto(origin+"/settings",wait_until="domcontentloaded")
    page.get_by_role("heading",name="Appearance",exact=True).wait_for()
    shortcuts=page.get_by_role("heading",name="Keyboard shortcuts",exact=True)
    before_theme=shortcuts.bounding_box()["y"]
    page.get_by_role("radio",name="Dark",exact=True).check()
    assert page.get_by_text("Dark theme saved.",exact=True).is_visible()
    assert abs(shortcuts.bounding_box()["y"]-before_theme)<1
    page.wait_for_function("document.documentElement.dataset.theme==='dark'&&document.documentElement.style.colorScheme==='dark'")
    assert page.evaluate("localStorage.getItem('vsph-portal-theme')")=="dark"
    page.reload(wait_until="domcontentloaded")
    page.get_by_role("radio",name="Dark",exact=True).wait_for()
    assert page.get_by_role("radio",name="Dark",exact=True).is_checked()
    assert page.evaluate("document.documentElement.dataset.theme")=="dark"
    # Shell accents, borders and typography must follow the selected theme.
    def check_shell_tokens():
        assert page.locator('.dashboard-shell').evaluate("""el => {
            const css = getComputedStyle(el), value = token => css.getPropertyValue(token).trim();
            return [['--dashboard-text','--ink'],['--dashboard-active','--tint'],
                    ['--dashboard-border','--line'],['--dashboard-secondary','--muted']]
                .every(([component, semantic]) => value(semantic) && value(component) === value(semantic));
        }""")
    check_shell_tokens()
    # Actual dark placeholder colors, including the admin filter search that
    # would otherwise inherit a low-contrast browser default.
    page.goto(origin+"/admin",wait_until="domcontentloaded")
    search=page.locator('.admin-toolbar-search input')
    search.wait_for()
    assert search.evaluate("e=>getComputedStyle(e,'::placeholder').color")=="rgb(169, 189, 212)"
    if os.environ.get('PORTAL_SCREENSHOTS_DIR'):
        page.screenshot(path=str(Path(os.environ['PORTAL_SCREENSHOTS_DIR'])/'organizations-dark-final.png'),animations='disabled')
    page.goto(origin+"/settings",wait_until="domcontentloaded")
    # Read in the same event turn so short color transitions cannot finish
    # before the assertion. Hover and focus feedback still work after the swap.
    assert page.get_by_role("radio",name="Light",exact=True).evaluate("""el => {
        el.click();
        return document.getAnimations().filter(a => a instanceof CSSTransition &&
            /color/.test(a.transitionProperty)).length;
    }""") == 0
    assert page.evaluate("document.documentElement.dataset.theme")=="light"
    check_shell_tokens()
    page.get_by_role("radio",name="System",exact=True).check()
    page.emulate_media(color_scheme="dark")
    page.wait_for_function("document.documentElement.dataset.theme==='dark'")
    page.emulate_media(color_scheme="light")
    page.wait_for_function("document.documentElement.dataset.theme==='light'")
    assert page.evaluate("localStorage.getItem('vsph-portal-theme')") == "system"
    page.emulate_media(color_scheme="dark")
    page.reload(wait_until="domcontentloaded")
    page.get_by_role("radio",name="System",exact=True).wait_for()
    assert page.get_by_role("radio",name="System",exact=True).is_checked()
    assert page.evaluate("document.documentElement.dataset.theme")=="dark"
    page.get_by_role("radio",name="Light",exact=True).check()
    page.reload(wait_until="domcontentloaded")
    page.get_by_role("radio",name="Light",exact=True).wait_for()
    assert page.get_by_role("radio",name="Light",exact=True).is_checked()
    assert page.evaluate("document.documentElement.dataset.theme")=="light"
    assert page.evaluate("localStorage.getItem('vsph-portal-theme')")=="light"
    page.emulate_media(color_scheme="light")
    for key in ("crm","lms"):
        response=context.request.get(api+"/apps/"+key+"/launch-contexts")
        assert response.status==200
        assert response.json()=={"user_id":owner_id,"app_key":key,"mode":"native","contexts":[]}
    snapshot=context.request.get(api+"/manage").json()
    default=next(o for o in snapshot["organizations"] if o["key"]=="vsph")
    assert default["name"]=="VSPH Global" and default["brand_mark"]=="vsph"
    assert not any(item["organization_id"]==default["id"] for item in snapshot["memberships"])
    assert {item["app_key"] for item in snapshot["organization_apps"] if item["organization_id"]==default["id"]}=={"crm","lms"}
    page.goto(origin+"/admin",wait_until="domcontentloaded")
    mark=page.locator('.admin-organization-mark[data-brand-mark=vsph]')
    mark.wait_for()
    assert mark.get_attribute("src")=="/branding/vsph-mark.svg" and mark.get_attribute("aria-hidden")=="true"
    page.goto(origin+"/admin/organizations/"+str(default["id"]),wait_until="domcontentloaded")
    detail_mark=page.locator(".admin-detail-heading img[data-brand-mark=vsph]")
    detail_mark.wait_for()
    assert detail_mark.get_attribute("src")=="/branding/vsph-mark.svg"
    page.goto(origin+"/admin",wait_until="domcontentloaded")
    print("PASS actual self-service profile name, local System/Light/Dark persistence and live media, disabled upload/email, native SSO fallback and durable VSPH branding without implicit grants",flush=True)
    return name
