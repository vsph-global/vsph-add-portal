import {useEffect,useRef,useState,type FormEvent} from 'react'
import {MonitorIcon} from '@phosphor-icons/react/Monitor'
import {MoonIcon} from '@phosphor-icons/react/Moon'
import {SunIcon} from '@phosphor-icons/react/Sun'
import {EyeIcon} from '@phosphor-icons/react/Eye'
import {EyeSlashIcon} from '@phosphor-icons/react/EyeSlash'
import AccountAvatar from './SharedAccountAvatar'
import {passwordProblem} from './PasswordChange'
import PasswordRequirements,{emptyPasswordChecks,passwordChecks} from './PasswordRequirements'
import {usePortalTheme,type ThemePreference} from './PortalTheme'
import type {AuthenticatedSession,SignInResult} from './portal-api'
const roles={superadmin:'Super admin',admin:'Admin',user:'User'}
function normalizedName(value:string){return value.normalize('NFC').replace(/\p{Zs}+/gu,' ').trim()}
function validName(value:string){const normalized=normalizedName(value);return Array.from(normalized).length>=1&&Array.from(normalized).length<=100&&/\p{L}/u.test(normalized)&&!/[<>\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value)}
type AccountCallbacks={onSaveName:(name:string)=>Promise<SignInResult>;onChangePassword:(current:string,next:string)=>Promise<SignInResult>;onEmailChange:(email:string,current:string)=>Promise<SignInResult>}

function PasswordForm({email,change,close}:{email:string;change:AccountCallbacks['onChangePassword'];close:()=>void}){
  const form=useRef<HTMLFormElement>(null),lock=useRef(false),[busy,setBusy]=useState(false),[revealed,setRevealed]=useState(false),[error,setError]=useState<string|null>(null),[field,setField]=useState<string|null>(null),[checks,setChecks]=useState(emptyPasswordChecks)
  const clear=()=>{form.current?.reset();setRevealed(false);setChecks(emptyPasswordChecks)}
  useEffect(()=>{function hidden(){if(document.visibilityState==='hidden')clear()}document.addEventListener('visibilitychange',hidden);window.addEventListener('pagehide',clear);return()=>{document.removeEventListener('visibilitychange',hidden);window.removeEventListener('pagehide',clear);form.current?.reset()}},[])
  function invalid(name:string,message:string){setField(name);setError(message);form.current?.querySelector<HTMLInputElement>(`[name="${name}"]`)?.focus()}
  async function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(lock.current)return
    setField(null);setError(null)
    const data=new FormData(event.currentTarget),current=String(data.get('current-password')??''),next=String(data.get('new-password')??''),confirm=String(data.get('confirm-password')??'')
    if(!current)return invalid('current-password','Enter your current password.')
    const issue=passwordProblem(next,current,email);if(issue)return invalid('new-password',issue)
    if(next!==confirm)return invalid('confirm-password','The new passwords do not match.')
    lock.current=true;setBusy(true);clear()
    try{const result=await change(current,next);if(!result.ok){setError(result.message);form.current?.querySelector<HTMLInputElement>('[name="current-password"]')?.focus()}}
    finally{lock.current=false;setBusy(false)}
  }
  const fieldError=(name:string)=>field===name&&error?<p className="admin-error" role="alert" id={'profile-'+name+'-error'}>{error}</p>:null
  return <form className="account-inline-form" ref={form} noValidate onSubmit={submit} aria-busy={busy} onInput={e=>{setError(null);setField(null);const data=new FormData(e.currentTarget);setChecks(passwordChecks(String(data.get('new-password')??''),String(data.get('confirm-password')??''),String(data.get('current-password')??''),email))}}>
    <div className="admin-field"><label htmlFor="profile-current-password">Current password</label><input autoFocus id="profile-current-password" name="current-password" type="password" autoComplete="current-password" maxLength={1024} aria-invalid={field==='current-password'} aria-describedby={field==='current-password'?'profile-current-password-error':undefined} required disabled={busy}/>{fieldError('current-password')}</div>
    <div className="admin-field"><label htmlFor="profile-new-password">New password</label><div className="admin-password-input"><input id="profile-new-password" name="new-password" type={revealed?'text':'password'} autoComplete="new-password" spellCheck={false} maxLength={1024} required disabled={busy} aria-invalid={field==='new-password'} aria-describedby={'profile-password-hint'+(field==='new-password'?' profile-new-password-error':'')}/><button className="admin-reveal" type="button" aria-controls="profile-new-password" aria-label={revealed?'Hide new password':'Show new password'} aria-pressed={revealed} disabled={busy} onClick={()=>setRevealed(v=>!v)}>{revealed?<EyeSlashIcon/>:<EyeIcon/>}</button></div><PasswordRequirements id="profile-password-hint" checks={checks} accountChecks/>{fieldError('new-password')}</div>
    <div className="admin-field"><label htmlFor="profile-confirm-password">Confirm new password</label><input id="profile-confirm-password" name="confirm-password" type="password" autoComplete="new-password" maxLength={1024} required disabled={busy} aria-invalid={field==='confirm-password'} aria-describedby={'profile-password-hint'+(field==='confirm-password'?' profile-confirm-password-error':'')}/>{fieldError('confirm-password')}</div>
    {error&&!field&&<p className="account-error" role="alert">{error}</p>}
    <div className="account-form-actions"><button type="button" className="admin-secondary" disabled={busy} onClick={()=>{clear();close()}}>Cancel</button><button type="submit" className="admin-primary" disabled={busy}>{busy?'Changing password…':'Change password'}</button></div>
  </form>
}
function EmailForm({email,change,close}:{email:string;change:AccountCallbacks['onEmailChange'];close:()=>void}){
  const form=useRef<HTMLFormElement>(null),lock=useRef(false),[busy,setBusy]=useState(false),[message,setMessage]=useState<{error:boolean;text:string;field?:"new-email"|"current-password"}|null>(null)
  const clearPassword=()=>{const password=form.current?.querySelector<HTMLInputElement>('input[type=password]');if(password)password.value=''}
  useEffect(()=>{function hidden(){if(document.visibilityState==='hidden')clearPassword()}document.addEventListener('visibilitychange',hidden);window.addEventListener('pagehide',clearPassword);return()=>{document.removeEventListener('visibilitychange',hidden);window.removeEventListener('pagehide',clearPassword);clearPassword()}},[])
  async function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(lock.current)return;setMessage(null)
    const data=new FormData(event.currentTarget),next=String(data.get('new-email')??'').trim().toLowerCase(),current=String(data.get('current-password')??'')
    if(!next||next.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(next)||next===email.toLowerCase()){setMessage({error:true,field:'new-email',text:'Enter a different valid email address.'});form.current?.querySelector<HTMLInputElement>('#profile-new-email')?.focus();return}
    if(!current){setMessage({error:true,field:'current-password',text:'Enter your current password.'});form.current?.querySelector<HTMLInputElement>('input[type=password]')?.focus();return}
    lock.current=true;setBusy(true);clearPassword()
    try{const result=await change(next,current);setMessage(result.ok?{error:false,text:'Confirmation requested. Check your new email for the link. Keep using your current email until you confirm.'}:{error:true,text:result.message});if(result.ok)form.current?.reset()}
    finally{lock.current=false;setBusy(false)}
  }
  return <form className="account-inline-form" ref={form} noValidate onSubmit={submit} aria-busy={busy} onInput={()=>setMessage(null)}>
    <div className="admin-field"><label htmlFor="profile-new-email">New email address</label><input autoFocus id="profile-new-email" name="new-email" type="email" autoComplete="email" spellCheck={false} aria-invalid={message?.field==='new-email'} aria-describedby={message?.field==='new-email'?'profile-email-change-message':undefined} maxLength={254} required disabled={busy}/></div>
    <div className="admin-field"><label htmlFor="profile-email-password">Current password</label><input id="profile-email-password" name="current-password" type="password" autoComplete="current-password" aria-invalid={message?.field==='current-password'} aria-describedby={message?.field==='current-password'?'profile-email-change-message':undefined} maxLength={1024} required disabled={busy}/></div>
    <p className="admin-help">Confirm the change using the secure link sent to your new email address. Your current email remains active until then.</p>
    {message&&<p id="profile-email-change-message" className={message.error?'account-error':'account-status'} role={message.error?'alert':'status'}>{message.text}</p>}
    <div className="account-form-actions"><button type="button" className="admin-secondary" disabled={busy} onClick={()=>{clearPassword();close()}}>Cancel</button><button type="submit" className="admin-primary" disabled={busy}>{busy?'Requesting…':'Request email change'}</button></div>
  </form>
}
export function ProfilePage({session,onSaveName,onChangePassword,onEmailChange}:{session:AuthenticatedSession}&AccountCallbacks){
  const initial=session.user.display_name??'', [name,setName]=useState(initial),[nameNotice,setNameNotice]=useState<{error:boolean;text:string}|null>(null),[saving,setSaving]=useState(false),[editing,setEditing]=useState<'email'|'password'|null>(null)
  const nameLock=useRef(false),nameInput=useRef<HTMLInputElement>(null),emailButton=useRef<HTMLButtonElement>(null),passwordButton=useRef<HTMLButtonElement>(null)
  useEffect(()=>{setName(initial)},[initial])
  const dirty=normalizedName(name)!==initial
  async function save(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(nameLock.current||!dirty)return
    if(!validName(name)){setNameNotice({error:true,text:'Enter a display name with a letter (up to 100 characters).'});nameInput.current?.focus();return}
    nameLock.current=true;setSaving(true);setNameNotice(null)
    try{const result=await onSaveName(normalizedName(name));setNameNotice(result.ok?{error:false,text:'Display name updated.'}:{error:true,text:result.message})}
    finally{nameLock.current=false;setSaving(false)}
  }
  return <section className="dashboard-page account-page" aria-labelledby="profile-heading">
    <h1 id="profile-heading">Profile</h1>
    <section className="account-panel" aria-labelledby="personal-details"><h2 id="personal-details">Personal details</h2>
      <div className="account-photo"><AccountAvatar userId={session.user.id}/><div className="account-photo-copy"><h3>Profile photo</h3><p id="profile-photo-note">Photo uploads aren’t available yet.</p></div><button type="button" className="admin-secondary" disabled aria-describedby="profile-photo-note">Upload photo</button></div>
      <form onSubmit={save} noValidate aria-busy={saving}>
        <div className="account-fields"><div className="admin-field"><label htmlFor="profile-display-name">Display name</label><input ref={nameInput} id="profile-display-name" value={name} onChange={event=>{setName(event.target.value);setNameNotice(null)}} disabled={saving} autoComplete="name" maxLength={200} required aria-invalid={Boolean(nameNotice?.error)} aria-describedby={nameNotice?.error?'profile-name-message':undefined}/></div>
        <div className="admin-field"><span className="admin-step-label">Role</span><p className="account-detail-value">{roles[session.user.role]}</p></div></div>
        {nameNotice&&<p id="profile-name-message" className={nameNotice.error?'account-error':'account-status'} role={nameNotice.error?'alert':'status'}>{nameNotice.text}</p>}
        <div className="account-form-actions">{dirty&&<button type="button" className="admin-secondary" disabled={saving} onClick={()=>{setName(initial);setNameNotice(null)}}>Cancel</button>}<button className="admin-primary" type="submit" disabled={saving||!dirty}>{saving?'Saving…':'Save changes'}</button></div>
      </form>
    </section>
    <section className="account-panel" aria-labelledby="profile-email-heading"><div className="account-section-heading"><h2 id="profile-email-heading">Email address</h2><button ref={emailButton} type="button" className="admin-secondary" disabled={!session.email_enabled||editing==='email'} aria-expanded={editing==='email'} aria-controls={editing==='email'?'email-edit-section':undefined} aria-describedby={!session.email_enabled?'email-disabled-note':undefined} onClick={()=>setEditing('email')}>Change email</button></div>
      <p className="account-detail-value">{session.user.email}</p>{!session.email_enabled&&<p id="email-disabled-note" className="admin-help">Email changes aren’t available until email delivery is configured.</p>}
      {editing==='email'&&session.email_enabled&&<div id="email-edit-section"><EmailForm email={session.user.email} change={onEmailChange} close={()=>{setEditing(null);requestAnimationFrame(()=>emailButton.current?.focus())}}/></div>}
    </section>
    <section className="account-panel" aria-labelledby="profile-password-heading"><div className="account-section-heading"><h2 id="profile-password-heading">Password</h2><button ref={passwordButton} className="admin-secondary" type="button" disabled={editing==='password'} aria-expanded={editing==='password'} aria-controls={editing==='password'?'password-edit-section':undefined} onClick={()=>setEditing('password')}>Change password</button></div>
      <p>Changing your password signs you out of the portal on all devices.</p>
      {editing==='password'&&<div id="password-edit-section"><PasswordForm email={session.user.email} change={onChangePassword} close={()=>{setEditing(null);requestAnimationFrame(()=>passwordButton.current?.focus())}}/></div>}
    </section>
  </section>
}
export function SettingsPage({searchModifier}:{searchModifier:'Ctrl'|'⌘'}){
  const {mode,choose}=usePortalTheme(),[notice,setNotice]=useState<string|null>(null)
  const options:{mode:ThemePreference;name:string;Icon:typeof SunIcon}[]=[{mode:'system',name:'System',Icon:MonitorIcon},{mode:'light',name:'Light',Icon:SunIcon},{mode:'dark',name:'Dark',Icon:MoonIcon}]
  return <section className="dashboard-page account-page" aria-labelledby="settings-heading"><h1 id="settings-heading">Settings</h1>
    <section className="account-panel" aria-labelledby="appearance-heading"><h2 id="appearance-heading">Appearance</h2><p role="status">{notice??'Choose a theme for this browser.'}</p>
      <fieldset className="theme-options"><legend>Theme</legend>{options.map(({mode:choice,name,Icon})=><label className="theme-option" key={choice} data-current={mode===choice}><input type="radio" name="portal-theme" checked={mode===choice} onChange={()=>{const saved=choose(choice);setNotice(saved?`${name} theme saved.`:'Theme changed for this visit. Browser storage is unavailable.')}}/><Icon aria-hidden="true"/>{name}</label>)}</fieldset>
    </section>
    <section className="account-panel" aria-labelledby="shortcuts-heading"><h2 id="shortcuts-heading">Keyboard shortcuts</h2><dl className="dashboard-shortcuts"><div><dt>Search apps</dt><dd><kbd aria-label={searchModifier==='⌘'?'Command':undefined}>{searchModifier}</kbd><span>+</span><kbd>K</kbd></dd></div><div><dt>Expand or collapse sidebar</dt><dd><kbd>Ctrl</kbd><span>+</span><kbd>Shift</kbd><span>+</span><kbd>S</kbd></dd></div></dl><p>If your browser uses these shortcuts, use the sidebar buttons instead.</p></section>
  </section>
}
