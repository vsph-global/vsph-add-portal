import {PortalAuthShell} from "./App"
import {useEffect,useRef,useState,type FormEvent} from 'react'
import {EyeIcon} from '@phosphor-icons/react/Eye'
import {EyeSlashIcon} from '@phosphor-icons/react/EyeSlash'
import {passwordProblem} from './PasswordChange'
import PasswordRequirements,{emptyPasswordChecks,passwordChecks} from './PasswordRequirements'
import {DASHBOARD_PATH,FORGOT_PASSWORD_PATH,LOGIN_PATH,type EmailAuthRoute,type PortalRoute} from './portal-routes'
import type {EmailLinkPurpose,PortalSession,SignInResult} from './portal-api'
const headings={'/auth/forgot-password':'Reset password','/auth/invite':'Set your password','/auth/reset-password':'Reset your password','/auth/confirm-email':'Confirm email address'} as const
const submitCopy={
  '/auth/forgot-password':['Request reset link','Requesting reset link…'],
  '/auth/invite':['Set password','Setting password…'],
  '/auth/reset-password':['Reset password','Resetting password…'],
  '/auth/confirm-email':['Confirm email','Confirming email…'],
} as const satisfies Record<EmailAuthRoute,readonly [string,string]>
const linkPurpose={'/auth/invite':'invite','/auth/reset-password':'reset','/auth/confirm-email':'email'} as const
export default function EmailAccess({route,session,checking,token,error,go,retry,logout,requestReset,redeem}:{
  route:EmailAuthRoute;session:PortalSession|null;checking:boolean;token:string|null;error:string|null;
  go:(route:PortalRoute)=>void;retry:()=>void;logout:()=>Promise<SignInResult>;requestReset:(email:string)=>Promise<SignInResult>;redeem:(purpose:EmailLinkPurpose,password:string)=>Promise<SignInResult>
}){
  const form=useRef<HTMLFormElement>(null),lock=useRef(false),[busy,setBusy]=useState(false),[reveal,setReveal]=useState(false),[notice,setNotice]=useState<{error:boolean;text:string}|null>(null),[checks,setChecks]=useState(emptyPasswordChecks)
  const forget=route===FORGOT_PASSWORD_PATH,purpose=forget?null:linkPurpose[route]
  function clear(){form.current?.reset();setReveal(false);setChecks(emptyPasswordChecks)}
  useEffect(()=>{setNotice(null);clear()},[route,token,session])
  useEffect(()=>{function hidden(){if(document.visibilityState==='hidden')clear()}document.addEventListener('visibilitychange',hidden);window.addEventListener('pagehide',clear);return()=>{document.removeEventListener('visibilitychange',hidden);window.removeEventListener('pagehide',clear);form.current?.reset()}},[])
  useEffect(()=>{
    function visible(){if(document.visibilityState==='visible'&&!lock.current)retry()}
    document.addEventListener('visibilitychange',visible);return()=>document.removeEventListener('visibilitychange',visible)
  },[retry])
  async function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(lock.current||!session||session.authenticated)return
    setNotice(null);const data=new FormData(event.currentTarget)
    let run:()=>Promise<SignInResult>
    if(forget){
      if(!session.email_enabled)return
      const address=String(data.get('email')??'').trim().toLowerCase()
      if(!address||address.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)){setNotice({error:true,text:'Enter a valid email address.'});form.current?.querySelector<HTMLInputElement>('input')?.focus();return}
      run=()=>requestReset(address)
    }else{
      if(!token||!purpose)return
      const password=String(data.get('password')??'')
      if(purpose==='email'){
        if(!password){setNotice({error:true,text:'Enter your current password.'});form.current?.querySelector<HTMLInputElement>('input')?.focus();return}
      }else{
        const issue=passwordProblem(password,'','')
        if(issue){setNotice({error:true,text:issue});form.current?.querySelector<HTMLInputElement>('input')?.focus();return}
        if(password!==String(data.get('confirm')??'')){setNotice({error:true,text:'The new passwords do not match.'});form.current?.querySelector<HTMLInputElement>('[name="confirm"]')?.focus();return}
      }
      run=()=>redeem(purpose,password)
    }
    lock.current=true;setBusy(true);clear()
    try{
      const result=await run()
      if(!result.ok)setNotice({error:true,text:result.message})
      else if(forget)setNotice({error:false,text:'If the account is eligible, check your inbox for password reset instructions.'})
    }finally{lock.current=false;setBusy(false)}
  }
  async function leaveSession(){if(lock.current)return;lock.current=true;setBusy(true);setNotice(null);clear();try{const result=await logout();if(!result.ok)setNotice({error:true,text:result.message})}finally{lock.current=false;setBusy(false)}}
  return <PortalAuthShell headingId="email-access-heading" introCopy="Set or recover the password for your VSPH account.">
    <div className="signin-content portal-email-content">
      <div className="signin-heading"><h2 id="email-access-heading">{headings[route]}</h2></div>
      {checking?<p role="status">Checking your session…</p>:error?<div className="account-inline-form"><p role="alert">{error}</p><button className="admin-secondary" type="button" onClick={retry}>Try again</button></div>:session?.authenticated?<div className="account-inline-form"><p>Sign out of the portal before continuing with this request.</p><button className="admin-primary" type="button" disabled={busy} onClick={()=>void leaveSession()}>{busy?'Logging out…':'Logout'}</button></div>:forget&&!session?.email_enabled?<p>Email password resets aren’t available right now. Contact your organization’s administrator.</p>:!forget&&!token?<div className="account-inline-form"><p role="alert">This link is invalid or expired.</p>{purpose==='reset'?<button className="admin-primary" type="button" onClick={()=>go(FORGOT_PASSWORD_PATH)}>Request a new link</button>:<p>{purpose==='invite'?'Ask your organization’s administrator for a new invitation.':'Sign in to request another email change.'}</p>}</div>:<form ref={form} className="account-inline-form" noValidate aria-busy={busy} onSubmit={submit} onInput={e=>{setNotice(null);if(!forget&&purpose!=='email'){const data=new FormData(e.currentTarget);setChecks(passwordChecks(String(data.get('password')??''),String(data.get('confirm')??'')))}}}>
        {forget?<><p>Enter the email address you use to sign in.</p><div className="admin-field"><label htmlFor="recover-email">Email</label><input id="recover-email" name="email" type="email" autoComplete="email" maxLength={254} spellCheck={false} required disabled={busy}/></div></>:<>
          {purpose==='email'&&<p>Enter your current password to confirm the new sign-in email address.</p>}
          <div className="admin-field"><label htmlFor="link-password">{purpose==='email'?'Current password':'New password'}</label><div className="admin-password-input"><input id="link-password" name="password" type={reveal?'text':'password'} autoComplete={purpose==='email'?'current-password':'new-password'} maxLength={1024} spellCheck={false} aria-describedby={purpose!=='email'?'link-password-hint':undefined} required disabled={busy}/><button className="admin-reveal" type="button" aria-controls="link-password" aria-label={reveal?'Hide password':'Show password'} aria-pressed={reveal} disabled={busy} onClick={()=>setReveal(value=>!value)}>{reveal?<EyeSlashIcon/>:<EyeIcon/>}</button></div>{purpose!=='email'&&<PasswordRequirements id="link-password-hint" checks={checks}/>}</div>
          {purpose!=='email'&&<div className="admin-field"><label htmlFor="link-confirm">Confirm new password</label><input id="link-confirm" name="confirm" type="password" autoComplete="new-password" aria-describedby="link-password-hint" maxLength={1024} required disabled={busy}/></div>}
        </>}
        <button className="primary-action" type="submit" disabled={busy}>{submitCopy[route][busy?1:0]}</button>
      </form>}
      {notice&&<p role={notice.error?'alert':'status'} className={notice.error?'account-error':'account-status'}>{notice.text}</p>}{purpose==='reset'&&notice?.error&&notice.text.includes('invalid or expired')&&<button type="button" className="admin-secondary" onClick={()=>go(FORGOT_PASSWORD_PATH)}>Request a new link</button>}
      <div className="portal-password-actions"><button type="button" className="text-action" onClick={()=>{clear();go(session?.authenticated?DASHBOARD_PATH:LOGIN_PATH)}} disabled={busy}>{session?.authenticated?'Back to portal':'Back to sign-in'}</button></div>
    </div>
  </PortalAuthShell>
}
