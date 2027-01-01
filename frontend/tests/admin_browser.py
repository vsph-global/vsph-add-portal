"""Real management UI acceptance against a NEW disposable synthetic MariaDB.
Build frontend/ and backend/ first. Set PORTAL_MODE=local and identical
PORTAL_DATABASE_URL/PORTAL_TEST_DATABASE_URL targeting a disposable loopback
vsph_portal_test_* database. This script migrates and seeds its own synthetic
fixtures, starts local listeners, and generates transient passwords. Never
point it at existing accounts or real data. Optional PORTAL_SCREENSHOTS_DIR
and PLAYWRIGHT_CHROMIUM_EXECUTABLE; all captures exclude credentials.
"""
if not __debug__:
    raise SystemExit("This verification requires Python assertions; run without -O or PYTHONOPTIMIZE.")

import http.client
import os
import pathlib
import re
import secrets
import subprocess
import tempfile
import time
import urllib.parse
import urllib.request
from playwright.sync_api import sync_playwright
from browser_process import preview_command, stop_process
from audit_smoke import audit_browser_smoke
from profile_setup_smoke import profile_setup_smoke
from admin_bulk_smoke import admin_bulk_smoke
from record_export_smoke import record_export_browser_smoke
def wait_for_listener(url: str) -> None:
    """Wait for a local fixture server; surface unexpected errors immediately."""
    for attempt in range(100):
        try:
            with urllib.request.urlopen(url, timeout=1):
                return
        except (OSError, http.client.HTTPException) as exc:
            if attempt == 99:
                raise RuntimeError(f"Fixture listener unavailable: {url}") from exc
            time.sleep(0.2)


F=pathlib.Path(__file__).resolve().parents[1]
B=F.parent/'backend'
origin='http://127.0.0.1:5173'; api=origin+'/portal-api'
db_url = os.environ.get('PORTAL_DATABASE_URL', '')
try:
    target = urllib.parse.urlsplit(db_url)
    valid_target = (target.scheme == 'postgresql' and target.hostname in ('127.0.0.1','localhost','::1')
                    and re.fullmatch(r'/vsph_portal_test_[a-z0-9_]+', target.path))
except ValueError:
    valid_target = False
if not (os.environ.get('PORTAL_MODE') == 'local' and os.environ.get('PORTAL_PORT','8000') == '8000'
        and db_url == os.environ.get('PORTAL_TEST_DATABASE_URL') and valid_target):
    raise SystemExit('Use only an isolated local disposable DB.')
pw=secrets.token_urlsafe(30); new=secrets.token_urlsafe(30)
env={**os.environ,'PORTAL_TEST_PASSWORD':pw}; secret_values=[pw,new]
shots=pathlib.Path(os.environ['PORTAL_SCREENSHOTS_DIR']) if os.environ.get('PORTAL_SCREENSHOTS_DIR') else pathlib.Path(tempfile.mkdtemp(prefix='vsph-synthetic-admin-'))
shots.mkdir(exist_ok=True)
subprocess.run(['npm','run','migrate'],cwd=B,env=env,check=True,stdout=subprocess.DEVNULL)
subprocess.run(['node','tests/browser-fixtures.js'],cwd=B,env=env,check=True)
with tempfile.TemporaryDirectory() as tmp:
    log=pathlib.Path(tmp)/'api.log'
    with log.open('wb') as file:
        a=subprocess.Popen(['node','src/server.js'],cwd=B,env=env,stdout=file,stderr=file)
        v=None
        try:
            v=subprocess.Popen(preview_command(F,5173),cwd=F,env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
            for url in ('http://127.0.0.1:8000/portal-api/session',origin):
                wait_for_listener(url)
            with sync_playwright() as p:
                b=p.chromium.launch(headless=True, **({'executable_path':os.environ['PLAYWRIGHT_CHROMIUM_EXECUTABLE']} if os.environ.get('PLAYWRIGHT_CHROMIUM_EXECUTABLE') else {}))
                def context(**kwargs):
                    c=b.new_context(**kwargs); return c
                owner=context(viewport={'width':1600,'height':1066})
                q=owner.new_page(); q.set_default_timeout(12000)
                errors=[]; console=[]
                q.on('pageerror',lambda e:errors.append(str(e)));q.on('console',lambda m:console.append(m.text))
                def login(c,email,password):
                    current=c.request.get(api+'/session').json()
                    r=c.request.post(api+'/auth/login',headers={'Origin':origin,'X-CSRFToken':current['csrf_token']},data={'email':email,'password':password,'remember_me':False})
                    assert r.status==200
                    return r.json()
                logins=login(owner,'portal-owner@example.invalid',pw)
                def open_page(path,title):
                    q.goto(origin+path,wait_until='domcontentloaded');q.get_by_role('heading',name=title,exact=True).wait_for(); print('PAGE',title,flush=True)
                def dialog():
                    d=q.locator('dialog[open]');d.wait_for();return d
                def submit(d,name):
                    d.get_by_role('button',name=name,exact=True).click();print('CLICK',name,flush=True)
                def snap():
                    r=owner.request.get(api+'/manage');assert r.status==200
                    data=r.json();assert data['user_id']==logins['user']['id'];return data
                def secret_absent(page):
                    for value in secret_values:
                        assert not page.evaluate('s=>[...document.querySelectorAll("input")].some(e=>e.value===s)||document.documentElement.outerHTML.includes(s)||location.href.includes(s)||JSON.stringify(localStorage).includes(s)||JSON.stringify(sessionStorage).includes(s)',value)
                def shot(page,name):
                    secret_absent(page);page.screenshot(path=str(shots/name),full_page=True,animations='disabled')
                def avatar_src(container):
                    avatar=container.locator('img.account-avatar')
                    avatar.wait_for()
                    assert avatar.get_attribute('alt')=='' and avatar.get_attribute('aria-hidden')=='true'
                    src=avatar.get_attribute('src')
                    assert src and src.startswith('data:image/svg+xml')
                    return src
                def mark_signature(container):
                    mark=container.locator('svg.admin-organization-mark')
                    mark.wait_for()
                    assert mark.get_attribute('aria-hidden')=='true' and mark.get_attribute('focusable')=='false'
                    return mark.get_attribute('data-mark-variant'),mark.inner_html()
                profile_setup_smoke(owner,q,origin,logins['user']['id'])
                open_page('/admin','Organizations')
                nav=q.get_by_role('navigation',name='Main navigation')
                disclosure=nav.get_by_role('button',name='Administration',exact=True)
                assert disclosure.get_attribute('aria-expanded')=='false'
                disclosure.click();assert disclosure.get_attribute('aria-expanded')=='true'
                assert nav.locator('#dashboard-admin-links a').all_text_contents()==['Organizations','Applications','Users']
                assert nav.get_by_role('link',name='Organizations',exact=True).get_attribute('aria-current')=='page'
                assert not q.locator('.admin-tabs').count()
                assert q.get_by_role('button',name='Add organization',exact=True).count()==1
                default_org=next(o for o in snap()['organizations'] if o['key']=='vsph')
                assert default_org['name']=='VSPH Global' and default_org['brand_mark']=='vsph'
                assert not any(m['organization_id']==default_org['id'] for m in snap()['memberships'])
                default_mark=q.get_by_role('row',name=re.compile('VSPH')).locator('img[data-brand-mark=vsph]')
                default_mark.wait_for();assert default_mark.get_attribute('src')=='/branding/vsph-mark.svg'
                assert not q.locator('.admin-list-empty').count()
                assert not q.get_by_text('Groups for portal membership and application availability.',exact=True).count()
                shot(q,'default-vsph-organization.png')
                q.get_by_role('button',name='Add organization',exact=True).click();d=dialog()
                d.get_by_label('Organization key').fill('synthetic-team');d.get_by_label('Organization name').fill('Synthetic Learning Team')
                submit(d,'Add organization');d.wait_for(state='hidden');q.get_by_role('row',name=re.compile('Synthetic Learning Team')).wait_for()
                counts=q.locator('table[data-record-table=organizations] :is(th,td):is(:nth-child(3),:nth-child(4))')
                assert counts.count()>=4 and counts.evaluate_all('els=>els.every(e=>getComputedStyle(e).textAlign==="end" && getComputedStyle(e).fontVariantNumeric==="tabular-nums")')
                org=next(x for x in snap()['organizations'] if x['key']=='synthetic-team')
                org_mark=mark_signature(q.get_by_role('row',name=re.compile('Synthetic Learning Team')))
                assert org_mark[0]==str((org['id']-1)%4)
                assert org['created_at'] and org['updated_at']
                q.get_by_role('link',name=re.compile('Synthetic Learning Team')).click()
                q.wait_for_url(origin+'/admin/organizations/'+str(org['id']))
                q.get_by_role('heading',name='Edit organization',exact=True).wait_for()
                details=q.get_by_role('region',name='Synthetic Learning Team organization resources');details.wait_for()
                assert details.locator('time').evaluate_all('els=>els.map(e=>e.dateTime)')==[org['created_at'],org['updated_at']]
                shot(q,'organization-detail-empty.png')
                q.get_by_role('link',name='Back to organizations',exact=True).click();q.wait_for_url(origin+'/admin');q.get_by_role('row',name=re.compile('Synthetic Learning Team')).wait_for()
                shot(q,'organizations.png');print('PASS organization',flush=True)
                open_page('/admin/applications','Applications')
                original=next(a for a in snap()['apps'] if a['key']=='crm')
                assert original['launch_path']=='/crm/v2/login'
                def edit_builtin(old_name,name,description):
                    q.get_by_role('button',name='Edit '+old_name,exact=True).click();q.wait_for_url(origin+'/admin/applications/crm')
                    d=q.locator('.admin-user-page');d.wait_for()
                    assert not q.locator('dialog[open]').count()
                    assert d.get_by_label('App key',exact=True).evaluate('el=>el.readOnly&&el.value==="crm"')
                    assert d.get_by_label('Portal entry path',exact=True).evaluate('el=>el.readOnly&&el.value==="/crm/v2/login"')
                    d.get_by_label('App name',exact=True).fill(name)
                    d.get_by_label('Description (optional)',exact=True).fill(description)
                    submit(d,'Save changes');d.get_by_role('heading',name=name,exact=True).wait_for()
                    assert not q.locator('dialog[open]').count()
                    q.get_by_role('link',name='Back to applications',exact=True).click();q.wait_for_url(origin+'/admin/applications')
                    row=q.get_by_role('row',name=re.compile(re.escape(name)));row.wait_for()
                    assert '/crm/v2/login' in row.inner_text() and not row.locator('.admin-status span').count()
                    assert row.locator('.admin-app-cell small').all_text_contents()==([description] if description else [])
                    stored=next(a for a in snap()['apps'] if a['key']=='crm')
                    assert (stored['name'],stored['description'],stored['launch_path'],stored['builtin'])==(name,description,'/crm/v2/login',True)
                edit_builtin(original['name'],'Synthetic CRM title','Synthetic CRM description')
                edit_builtin('Synthetic CRM title',original['name'],original['description'])
                print('PASS built-in editable display metadata and immutable entry path; text-only status',flush=True)
                q.get_by_role('button',name='Add app',exact=True).click();d=dialog()
                d.get_by_label('App key').fill('synthetic-reports');print('FIELD app key',flush=True)
                d.get_by_label('App name').fill('Synthetic Reporting');d.get_by_label('Description (optional)').fill('Internal reporting example')
                progress=d.get_by_role('progressbar',name='Form progress')
                def check_progress(expected):
                    ratio=float(progress.get_attribute('aria-valuenow'))/float(progress.get_attribute('aria-valuemax'))
                    assert ratio == expected
                    # Check resulting geometry, including reduced-motion zero-duration mode.
                    q.wait_for_function('(ratio)=>{const track=document.querySelector("dialog[open] [role=progressbar]");return track && Math.abs(track.firstElementChild.getBoundingClientRect().width/track.getBoundingClientRect().width-ratio)<.002}',arg=ratio)
                check_progress(.5)
                shot(q,'create-app-step-one.png')
                submit(d,'Continue');d.get_by_label('Portal entry path').wait_for();assert not any(x['key']=='synthetic-reports' for x in snap()['apps'])
                check_progress(1)
                d.get_by_label('Portal entry path').fill('//unsafe.invalid/login')
                submit(d,'Add app');d.get_by_text('Use a safe portal path',exact=False).wait_for()
                d.get_by_role('button',name='Back',exact=True).click();assert d.get_by_label('App name').input_value()=='Synthetic Reporting'
                d.get_by_role('button',name='Continue',exact=True).click();assert d.get_by_label('Portal entry path').input_value()=='//unsafe.invalid/login'
                d.get_by_label('Portal entry path').fill('/synthetic-reports/login');submit(d,'Add app');d.wait_for(state='hidden')
                row=q.get_by_role('row',name=re.compile('Synthetic Reporting'));row.wait_for();assert next(x for x in snap()['apps'] if x['key']=='synthetic-reports')['enabled'] is False
                row.get_by_role('button',name='Edit Synthetic Reporting',exact=True).click();q.wait_for_url(origin+'/admin/applications/synthetic-reports')
                q.get_by_role('heading',name='Edit app',exact=True).wait_for()
                app_detail=q.get_by_role('region',name='Synthetic Reporting application details')
                app_detail.get_by_role('button',name='Enable app',exact=True).click();d=dialog();submit(d,'Enable');d.wait_for(state='hidden')
                app_detail.get_by_role('button',name='Disable app',exact=True).wait_for()
                app=next(x for x in snap()['apps'] if x['key']=='synthetic-reports')
                assert app_detail.locator('time').evaluate_all('els=>els.map(e=>e.dateTime)')==[app['created_at'],app['updated_at']]
                assert '/synthetic-reports/login' in app_detail.inner_text()
                shot(q,'application-detail.png')
                q.get_by_role('link',name='Back to applications',exact=True).click();q.wait_for_url(origin+'/admin/applications');q.get_by_role('row',name=re.compile('Synthetic Reporting')).wait_for()
                shot(q,'applications.png');print('PASS app validation + disabled/enable',flush=True)
                q.get_by_role('link',name='For you',exact=True).click();q.get_by_role('region',name='Your apps').get_by_role('button',name='Open Synthetic Reporting').wait_for();print('PASS immediate catalog refresh',flush=True)
                open_page('/admin/users','Users')
                actor=avatar_src(q.locator('.dashboard-avatar-mark'))
                assert avatar_src(q.get_by_role('row',name=re.compile('Portal Owner')))==actor
                assert len({avatar_src(row) for row in q.locator('.admin-table-wrap tbody tr').all()})==4
                assert all(row.locator('.admin-row-actions button').all_text_contents()==['Edit'] for row in q.locator('.admin-table-wrap tbody tr').all())
                assert not q.locator('.admin-status span').count()
                assert not q.get_by_text('Create portal login credentials and manage account roles.',exact=True).count()
                before_selection=snap()
                result_count=q.locator('.admin-filter-count')
                assert result_count.inner_text()=='4 users'
                all_users=q.get_by_role('checkbox',name='Select all users',exact=True)
                owner_checkbox=q.get_by_role('checkbox',name='Select portal-owner@example.invalid',exact=True)
                owner_checkbox.check();assert all_users.evaluate('el=>el.indeterminate')
                assert q.url==origin+'/admin/users'
                all_users.check();assert all(q.locator('.admin-table-wrap tbody input[type=checkbox]').evaluate_all('els=>els.map(e=>e.checked)'))
                all_users.uncheck();assert not any(q.locator('.admin-table-wrap tbody input[type=checkbox]').evaluate_all('els=>els.map(e=>e.checked)'))
                assert before_selection==snap()
                q.get_by_role('searchbox',name='Search users').fill('portal-member')
                assert q.locator('.admin-table-wrap tbody tr').count()==1
                assert result_count.inner_text()=='1 of 4 users'
                q.get_by_role('checkbox',name='Select all matching users').check()
                assert q.get_by_role('checkbox',name='Select portal-member@example.invalid').is_checked()
                q.get_by_role('button',name='Clear table search',exact=True).click()
                assert not any(q.locator('.admin-table-wrap tbody input[type=checkbox]').evaluate_all('els=>els.map(e=>e.checked)'))
                def add_filter(field,value):
                    q.get_by_role('button',name='Filter',exact=True).click()
                    q.get_by_role('dialog',name='Add filter').get_by_role('button',name=field,exact=True).click()
                    filter_editor=q.get_by_role('dialog',name='Edit '+field)
                    filter_editor.get_by_role('button',name=value,exact=True).click()
                    filter_editor.get_by_role('button',name='Apply',exact=True).click()
                add_filter('Role','User')
                assert q.locator('.admin-table-wrap tbody tr').count()==2
                add_filter('Status','Active')
                assert q.locator('.admin-table-wrap tbody tr').count()==2
                q.get_by_role('button',name=re.compile('Match all filters')).click()
                assert q.locator('.admin-table-wrap tbody tr').count()==4
                q.get_by_role('button',name='Clear all',exact=True).click()
                q.get_by_role('searchbox',name='Search users').fill('fictional-no-match')
                q.get_by_role('heading',name='No matching results',exact=True).wait_for()
                assert result_count.inner_text()=='0 of 4 users'
                assert q.get_by_role('checkbox',name='Select all matching users').is_disabled()
                assert not q.locator('.admin-list-empty').count()
                q.get_by_role('button',name='Clear filters',exact=True).click()
                assert q.locator('.admin-table-wrap tbody tr').count()==4 and before_selection==snap()
                print('PASS real local search/facets, AND/OR, filtered selection reset and no-match recovery',flush=True)
                q.get_by_role('button',name='Edit portal-owner@example.invalid',exact=True).click()
                q.wait_for_url(origin+'/admin/users/'+str(logins['user']['id']))
                own=q.get_by_role('region',name='Account access');own.wait_for()
                assert own.get_by_label('Portal role').is_disabled() and not own.get_by_role('button',name='Disable user',exact=True).count()
                q.get_by_role('link',name='Back to users',exact=True).click();q.wait_for_url(origin+'/admin/users')
                q.get_by_role('button',name='Create user',exact=True).click();d=dialog()
                email='synthetic-reader@example.invalid';d.get_by_label('Email',exact=True).fill(email);d.get_by_label('Display name',exact=True).fill('Synthetic Reader')
                submit(d,'Continue')
                roles=d.get_by_role('radiogroup',name='Portal role');roles.wait_for()
                assert roles.get_by_role('radio',name='User',exact=True).get_attribute('aria-checked')=='true'
                assert not any(x['email']==email for x in snap()['users'])
                roles.get_by_role('button',name='Remove User role selection').click()
                submit(d,'Create user');d.get_by_text('Choose a portal role.',exact=True).wait_for()
                roles.get_by_role('radio',name='Admin',exact=True).click()
                roles.get_by_role('radio',name='User',exact=True).click()
                shot(q,'create-user-role-step.png')
                submit(d,'Create user');q.get_by_role('dialog',name='User created').wait_for();d=dialog()
                field=d.locator('#temporary-password');assert field.get_attribute('type')=='password'
                temp=field.input_value();assert len(temp)>=15;secret_values.append(temp);d.get_by_role('button',name='Done').click();d.wait_for(state='hidden')
                q.get_by_role('row',name=re.compile('Synthetic Reader')).get_by_text('Password change required').wait_for()
                usr=next(x for x in snap()['users'] if x['email']==email);shot(q,'users.png');print('PASS create pending user + ephemeral secret',flush=True)
                reader_avatar=avatar_src(q.get_by_role('row',name=re.compile('Synthetic Reader')))
                assert reader_avatar!=actor
                open_page('/admin','Organizations')
                q.get_by_role('button',name='Edit Synthetic Learning Team').click()
                details=q.get_by_role('region',name='Synthetic Learning Team organization resources')
                assert mark_signature(details.locator('.admin-detail-heading'))==org_mark
                details.get_by_label('Add a member').select_option(str(usr['id']))
                details.get_by_role('button',name='Add member',exact=True).click();q.get_by_text('Member added.',exact=True).wait_for()
                assert avatar_src(details.locator('.admin-account-identity'))==reader_avatar
                details.get_by_label('Make an app available').select_option('synthetic-reports')
                details.get_by_role('button',name='Add app',exact=True).click();q.get_by_text('App made available. No access granted yet.',exact=True).wait_for()
                open_page('/admin/users','Users')
                q.get_by_role('button',name='Edit '+email,exact=True).click()
                q.wait_for_url(origin+'/admin/users/'+str(usr['id']))
                access=q.get_by_role('region',name='Account access');access.wait_for()
                assert q.get_by_role('heading',name='Edit user',exact=True).count()==1 and not q.locator('dialog[open]').count()
                assert access.get_by_label('Email',exact=True).evaluate('el=>el.readOnly')
                assert access.locator('time').evaluate_all('els=>els.map(e=>e.dateTime)')==[usr['created_at'],usr['updated_at']]
                access.get_by_label('Display name (optional)').fill('Uncommitted Name')
                access.get_by_label('Portal role').select_option('admin')
                assert access.get_by_role('button',name='Disable user',exact=True).is_disabled()
                access.get_by_role('button',name='Cancel',exact=True).click();q.wait_for_url(origin+'/admin/users')
                assert next(x for x in snap()['users'] if x['id']==usr['id'])['display_name']=='Synthetic Reader'
                assert next(x for x in snap()['users'] if x['id']==usr['id'])['role']=='user'
                q.get_by_role('button',name='Edit '+email,exact=True).click();q.wait_for_url(origin+'/admin/users/'+str(usr['id']));access.wait_for()
                access.get_by_label('Display name (optional)').fill('Revised Reader')
                access.get_by_label('Portal role').select_option('admin')
                access.get_by_role('button',name='Save changes',exact=True).click()
                access.get_by_role('heading',name='Revised Reader',exact=True).wait_for()
                updated=next(x for x in snap()['users'] if x['id']==usr['id'])
                assert updated['role']=='admin' and updated['display_name']=='Revised Reader' and updated['must_change_password']
                access.get_by_label('Display name (optional)').fill('Synthetic Reader')
                access.get_by_label('Portal role').select_option('user')
                access.get_by_role('button',name='Save changes',exact=True).click()
                access.get_by_role('heading',name='Synthetic Reader',exact=True).wait_for()
                access.get_by_role('button',name='Disable user',exact=True).click();d=dialog();submit(d,'Disable');d.wait_for(state='hidden')
                access.get_by_role('button',name='Enable user',exact=True).wait_for()
                assert next(x for x in snap()['users'] if x['id']==usr['id'])['active'] is False
                q.get_by_role('button',name='Undo',exact=True).click();q.get_by_text('Previous account status restored. Revoked sessions stay signed out.',exact=True).wait_for()
                access.get_by_role('button',name='Disable user',exact=True).wait_for()
                assert next(x for x in snap()['users'] if x['id']==usr['id'])['active'] is True
                print('PASS standalone user edit save/cancel, role and confirmed status changes, own-account protection',flush=True)
                assert avatar_src(q.locator('.admin-detail-heading .admin-account-identity'))==reader_avatar
                assert mark_signature(q.locator('.admin-association-list .admin-organization-identity'))==org_mark
                print('PASS stable shared decorative identity marks across table, detail, roster and membership',flush=True)
                q.get_by_text('No organization-scoped app grants.',exact=True).wait_for()
                q.get_by_label('Organization and app').select_option(str(org['id'])+':synthetic-reports')
                q.get_by_role('button',name='Grant app access',exact=True).click();q.get_by_text('Organization app access granted.',exact=True).wait_for()
                q.get_by_role('button',name='Revoke Synthetic Reporting through Synthetic Learning Team').wait_for()
                shot(q,'access.png');print('PASS actual explicit scoped grant',flush=True)
                # Direct SPA back/forward route transitions must not carry
                # an unsaved association selection to a different account.
                zero=next(x for x in snap()['users'] if x['email']=='portal-zero@example.invalid')
                q.get_by_label('App',exact=True).select_option('crm')
                assert q.get_by_label('App',exact=True).input_value()=='crm'
                q.evaluate("path=>{history.pushState(null,'',path);window.dispatchEvent(new PopStateEvent('popstate'))}",'/admin/users/'+str(zero['id']))
                q.get_by_role('heading',name=zero['email'],exact=True).wait_for()
                assert q.get_by_label('App',exact=True).input_value()==''
                assert q.get_by_text('No organization-scoped app grants.',exact=True).count()==1
                q.evaluate("history.back()")
                q.get_by_role('heading',name='Synthetic Reader',exact=True).wait_for()
                assert q.get_by_label('App',exact=True).input_value()==''
                q.get_by_role('button',name='Revoke Synthetic Reporting through Synthetic Learning Team').wait_for()
                print('PASS direct A→B→A user route resets unsaved selections and preserves actual grants',flush=True)
                # Separate account and route guard; no admin or launcher requests before activation.
                user=context(viewport={'width':390,'height':844},has_touch=True);u=user.new_page();u.set_default_timeout(12000)
                pending=login(user,email,temp);assert pending['user']['must_change_password']
                u.goto(origin+'/admin/users',wait_until='domcontentloaded');u.wait_for_url(origin+'/change-password');u.get_by_role('heading',name='Change your password').wait_for()
                assert user.request.get(api+'/apps').status==403 and user.request.get(api+'/manage').status==403
                shot(u,'forced-change.png')
                def change(current,password):
                    u.get_by_label('Current password',exact=True).fill(current)
                    u.get_by_label('New password',exact=True).fill(password)
                    u.get_by_label('Confirm new password',exact=True).fill(password)
                    u.get_by_role('button',name='Change password',exact=True).click()
                change(temp,'weak');u.get_by_text('Use at least 15 characters.',exact=True).wait_for()
                change('wrong-synthetic-current',new);u.get_by_text('That current password is incorrect. Try again.',exact=True).wait_for()
                change(temp,new);u.wait_for_url(origin+'/login');u.get_by_text('Password changed. Sign in with your new password.',exact=True).wait_for();secret_absent(u)
                # Fresh login in visible UI; old password denied then real new one accepted.
                u.get_by_label('Email',exact=True).fill(email);u.get_by_label('Password',exact=True).fill(temp);u.get_by_role('button',name='Sign in',exact=True).click();u.get_by_text('Email or password is incorrect. Try again.',exact=True).wait_for()
                u.get_by_label('Password',exact=True).fill(new);u.get_by_role('button',name='Sign in',exact=True).click();u.wait_for_url(origin+'/dashboard')
                u.get_by_role('region',name='Your apps').get_by_role('button',name='Open Synthetic Reporting').wait_for()
                assert u.get_by_role('region',name='Your apps').get_by_role('button').count()==1
                u.goto(origin+'/admin/users/'+str(usr['id']),wait_until='domcontentloaded');u.wait_for_url(origin+'/dashboard');assert not u.get_by_role('button',name='Administration').count()
                u.goto(origin+'/admin/access',wait_until='domcontentloaded');u.wait_for_url(origin+'/dashboard')
                print('PASS actual force-change, invalid old credentials, valid new login, normal admin denial',flush=True)
                # Revoke/disable: a stale card is not an access grant. No tab
                # refresh is required to enforce authorization on the next launch.
                stale_card=u.get_by_role('region',name='Your apps').get_by_role('button',name='Open Synthetic Reporting')
                stale_card.wait_for()
                open_page('/admin/users','Users')
                q.get_by_role('button',name='Edit '+email,exact=True).click()
                q.wait_for_url(origin+'/admin/users/'+str(usr['id']))
                q.get_by_role('region',name='Account access').wait_for()
                q.get_by_role('button',name='Revoke Synthetic Reporting through Synthetic Learning Team').click()
                d=dialog();submit(d,'Revoke grant');d.wait_for(state='hidden');q.get_by_text('No organization-scoped app grants.',exact=True).wait_for()
                u.bring_to_front()
                assert stale_card.is_visible()
                with u.expect_response(lambda r:r.url==api+'/apps/synthetic-reports/launch-contexts') as denied:
                    stale_card.click()
                assert denied.value.status==404
                u.get_by_text('No apps are available to this account.',exact=False).wait_for()
                assert user.request.get(api+'/session').json()['authenticated'] is True
                assert u.url==origin+'/dashboard'
                q.bring_to_front()
                q.get_by_label('App',exact=True).select_option('synthetic-reports');q.get_by_role('button',name='Grant direct access',exact=True).click();q.get_by_text('Direct access granted.',exact=True).wait_for()
                u.reload(wait_until='domcontentloaded');u.get_by_role('region',name='Your apps').get_by_role('button',name='Open Synthetic Reporting').wait_for()
                open_page('/admin/applications','Applications');q.get_by_role('button',name='Edit Synthetic Reporting').click();q.wait_for_url(origin+'/admin/applications/synthetic-reports')
                app_detail=q.get_by_role('region',name='Synthetic Reporting application details')
                app_detail.get_by_role('button',name='Disable app',exact=True).click();d=dialog();submit(d,'Disable');d.wait_for(state='hidden')
                app_detail.get_by_role('button',name='Enable app',exact=True).wait_for()
                u.reload(wait_until='domcontentloaded');u.get_by_text('No apps are available to this account.',exact=False).wait_for()
                print('PASS revoke, direct grant, and disable affect actual launcher',flush=True)
                admin_bulk_smoke(owner,q,origin,logins['user']['id'],'portal-zero@example.invalid')
                audit_browser_smoke(owner,q,origin,logins['user']['id'])
                secret_values.append(record_export_browser_smoke(owner,q,origin,logins['user']['id']))
                u.goto(origin+'/audit-log',wait_until='domcontentloaded')
                u.wait_for_url(origin+'/dashboard')
                assert not u.get_by_role('link',name='Audit log',exact=True).count()
                assert user.request.get(api+'/manage/audit').status==403
                print('PASS normal account direct Audit log access denied',flush=True)
                # Existing user or reserved admin cannot access management; mobile focus and no overflow.
                mobile=context(viewport={'width':320,'height':740},has_touch=True,reduced_motion='reduce')
                login(mobile,'portal-owner@example.invalid',pw);m=mobile.new_page();m.set_default_timeout(12000)
                m.goto(origin+'/admin',wait_until='domcontentloaded');m.get_by_role('heading',name='Organizations',exact=True).wait_for();assert m.evaluate('document.documentElement.scrollWidth<=innerWidth')
                assert m.locator('.admin-toolbar-search input').evaluate('el => parseFloat(getComputedStyle(el).fontSize) >= 16')
                m.get_by_role('button',name='Filter',exact=True).click()
                assert m.locator('.admin-filter-find input').evaluate('el => parseFloat(getComputedStyle(el).fontSize) >= 16')
                m.keyboard.press('Escape')
                m.get_by_role('button',name='Add organization').click();m.locator('dialog[open]').wait_for();m.keyboard.press('Escape');m.locator('dialog[open]').wait_for(state='hidden')
                m.goto(origin+'/admin/users/'+str(usr['id']),wait_until='domcontentloaded');m.get_by_role('region',name='Account access').wait_for();assert m.evaluate('document.documentElement.scrollWidth<=innerWidth');shot(m,'mobile-access.png')
                assert not errors, 'Browser errors detected';file.flush();assert all(s not in log.read_text(errors='replace') and all(s not in line for line in console) for s in secret_values)
                print('PASS mobile layout and native dialog, no credential logs',flush=True)
                # Another active window changes the shared session cookie without
                # firing a visibility event. A sibling admin navigation must
                # revalidate the current actor before rendering record data.
                switched=context(viewport={'width':1024,'height':768});login(switched,'portal-owner@example.invalid',pw)
                w=switched.new_page();w.set_default_timeout(12000)
                w.goto(origin+'/admin/users',wait_until='domcontentloaded');w.get_by_role('row',name=re.compile('Portal Owner')).wait_for()
                login(switched,'portal-member@example.invalid',pw)
                w.get_by_role('link',name=re.compile('Portal Owner')).click()
                w.wait_for_url(origin+'/dashboard')
                assert not w.get_by_role('region',name='Account access').count()
                assert not w.get_by_role('row',name=re.compile('Portal Owner')).count()
                print('PASS sibling admin navigation rechecks changed cookie actor and clears prior data',flush=True)
                b.close()
        finally:
            try:
                stop_process(v)
            finally:
                stop_process(a)
