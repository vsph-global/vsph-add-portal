import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import App from './App'
import { notifySessionInvalidation, subscribeSessionInvalidation } from './session-events'
import Dashboard from './Dashboard'
import PasswordChange from './PasswordChange'
import EmailAccess from './EmailAccess'
import {changePassword,getSession,PortalApiError,PortalActorMismatchError,signIn,signInError,signOut,updateOwnProfile,requestEmailChange,requestPasswordReset,redeemEmailLink,sameIdentityLease,type EmailLinkPurpose} from './portal-api'
import {DASHBOARD_PATH,LOGIN_PATH,PASSWORD_CHANGE_PATH,FORGOT_PASSWORD_PATH,emailLinkToken,isEmailAuthRoute,isEmailLinkRoute,isSuperadminRoute,portalRoute,setPortalRoute,type DashboardRoute,type PortalRoute,type EmailLinkRoute,portalAsset} from './portal-routes'
import type {AuthenticatedSession,PortalRole,PortalSession,SignInCredentials,SignInResult} from './portal-api'
function samePrincipal(first:AuthenticatedSession,second:PortalSession):second is AuthenticatedSession{
  return sameIdentityLease(first,second)&&first.user.display_name===second.user.display_name
}
type SidebarPreference={userId:number;role:PortalRole;csrfToken:string;collapsed:boolean}
function sameSidebarSession(preference:SidebarPreference|null,session:AuthenticatedSession){
  return preference!==null&&preference.userId===session.user.id&&preference.role===session.user.role&&preference.csrfToken===session.csrf_token
}
function authorizedRoute(session:PortalSession|null,route:PortalRoute):PortalRoute{
  if(isEmailAuthRoute(route))return route
  if(!session?.authenticated)return LOGIN_PATH
  if(session.user.must_change_password)return PASSWORD_CHANGE_PATH
  if(route===LOGIN_PATH||route===PASSWORD_CHANGE_PATH||(isSuperadminRoute(route)&&session.user.role!=='superadmin'))return DASHBOARD_PATH
  return route
}
const failure=(message:string):SignInResult=>({ok:false,message})
const sessionChanged='Your session changed. Sign in again if needed.'
function formError(error:unknown,type:'name'|'password'|'email'|'reset'|'link',purpose?:EmailLinkPurpose):string{
  if(error instanceof PortalApiError){
    if(error.code==='invalid_credentials')return 'That current password is incorrect. Try again.'
    if(error.code==='invalid_link')return purpose==='invite'?'This invitation is invalid or expired. Ask your administrator for a new invitation.':purpose==='email'?'This confirmation link is invalid or expired. Request another email change.':'This reset link is invalid or expired. Request a new link.'
    if(error.code==='email_unavailable')return type==='email'?'Could not confirm the email request. Your sign-in email is unchanged.':'Email requests aren’t available right now. Try again later.'
    if(error.code==='conflict'&&(type==='email'||purpose==='email'))return 'This email address can’t be used. Choose a different address.'
    if(error.status===429)return 'Too many attempts. Try again later.'
    if(error.status===400)return type==='name'?'Check your display name and try again.':type==='password'||type==='link'?'Check your password and try again.':'Check the email address and try again.'
    if(error.status===401||error.status===403)return sessionChanged
  }
  if(type==='password')return 'Couldn’t confirm the password change. Sign in again if needed.'
  if(type==='name')return 'Couldn’t confirm the profile update. Try loading the profile again.'
  if(type==='email')return 'Couldn’t confirm the email request. Your sign-in email is unchanged.'
  if(type==='link')return 'Couldn’t complete this request. Sign in again or request a new link.'
  return 'Couldn’t confirm the reset request. Try again.'
}
function SessionGate({error,retry}:{error:string|null;retry:()=>void}){
  return <main className="portal-password-change">
    <section className="portal-password-panel" aria-labelledby="session-gate-heading">
      <img className="portal-password-brand" src={portalAsset('/branding/vsph-logo.svg')} alt="VSPH" width="124" height="48" />
      <h1 id="session-gate-heading">{error?'Couldn’t open the portal':'Opening your portal'}</h1>
      {error?<><p role="alert">{error}</p><button className="admin-secondary" type="button" onClick={retry}>Try again</button></>:<p role="status">Checking your session…</p>}
    </section>
  </main>
}
export default function AuthPortal({initialEmailLink}:{initialEmailLink?:{token:string|null}}){
  const [session,setSession]=useState<PortalSession|null>(null),sessionRef=useRef<PortalSession|null>(null)
  const epoch=useRef(0),sessionRead=useRef<AbortController|null>(null)
  const [sidebarPreference,setSidebarPreference]=useState<SidebarPreference|null>(null)
  const [checking,setChecking]=useState(true),[connectionError,setConnectionError]=useState<string|null>(null)
  const [sessionNotice,setSessionNotice]=useState<string|null>(null),[signInNotice,setSignInNotice]=useState<string|null>(null),[revision,setRevision]=useState(0)
  const [route,setRoute]=useState<PortalRoute>(()=>portalRoute(window.location.pathname)??LOGIN_PATH),routeRef=useRef(route)
  const [link,setLink]=useState<{route:EmailLinkRoute;token:string}|null>(()=>isEmailLinkRoute(route)&&initialEmailLink?.token?{route,token:initialEmailLink.token}:null)
  const linkRef=useRef(link)
  useLayoutEffect(()=>{if(initialEmailLink)initialEmailLink.token=null},[initialEmailLink])
  const acceptSession=useCallback((data:PortalSession)=>{
    sessionRef.current=data
    if(data.authenticated)setSignInNotice(null)
    setSidebarPreference(prior=>{if(!data.authenticated)return null;return !data.user.must_change_password&&sameSidebarSession(prior,data)?prior:{userId:data.user.id,role:data.user.role,csrfToken:data.csrf_token,collapsed:true}})
    setSession(data)
  },[])
  const changeDesktopCollapsed=useCallback((collapsed:boolean)=>{
    if(!session?.authenticated)return
    setSidebarPreference(prior=>sameSidebarSession(prior,session)&&prior?{...prior,collapsed}:prior)
  },[session])
  const advanceEpoch=useCallback(()=>{
    epoch.current++;sessionRead.current?.abort();sessionRead.current=null
  },[])
  const clearSession=useCallback((message?:string)=>{
    advanceEpoch();sessionRef.current=null;setSession(null)
    setSessionNotice(message??null);setConnectionError(null);setChecking(true)
  },[advanceEpoch])
  const refreshSession=useCallback((message?:string)=>{
    clearSession(message);setRevision(v=>v+1)
  },[clearSession])
  // A verified sign-out can clear the browser cookie even if its originating
  // screen was abandoned. Always recheck the local authoritative state.
  const onLogoutConfirmed=useCallback(()=>{
    if(sessionRef.current?.authenticated)setSignInNotice(null)
    notifySessionInvalidation();refreshSession()
  },[refreshSession])
  // An abandoned child must not reset a newer actor's verified session.
  const viewEpoch=epoch.current
  const refreshFromView=useCallback((message?:string)=>{
    if(epoch.current===viewEpoch)refreshSession(message)
  },[refreshSession,viewEpoch])
  const retrySession=useCallback(()=>refreshFromView(),[refreshFromView])
  function clearLink(){linkRef.current=null;setLink(null)}
  const move=useCallback((next:PortalRoute,replace=true)=>{
    routeRef.current=next
    if(linkRef.current?.route!==next){linkRef.current=null;setLink(null)}
    setPortalRoute(next,replace);setRoute(next)
  },[])
  useEffect(()=>{
    const controller=new AbortController(),started=epoch.current
    sessionRead.current=controller
    const current=()=>!controller.signal.aborted&&epoch.current===started
    // React StrictMode abandons its first effect before the real mount. Do not
    // issue a redundant bootstrap request for that abandoned effect.
    void Promise.resolve().then(async()=>{
      if(!current())return
      try{
        const data=await getSession(controller.signal)
        if(current()){acceptSession(data);setConnectionError(null);setChecking(false)}
      }catch{
        if(current()){sessionRef.current=null;setSession(null);setConnectionError('Couldn’t connect to the sign-in service.');setChecking(false)}
      }finally{if(sessionRead.current===controller)sessionRead.current=null}
    })
    return()=>{controller.abort();if(sessionRead.current===controller)sessionRead.current=null}
  },[revision,acceptSession])
  useEffect(()=>{
    if(checking||session===null)return
    const target=authorizedRoute(session,route);setPortalRoute(target)
    if(target!==route){routeRef.current=target;setRoute(target);if(linkRef.current?.route!==target)clearLink()}
  },[checking,session,route])
  useEffect(()=>{
    function onPopState(){
      const next=portalRoute(window.location.pathname)
      if(!next){window.location.reload();return}
      const token=emailLinkToken(next,window.location.hash)
      linkRef.current=isEmailLinkRoute(next)&&token?{route:next,token}:null;setLink(linkRef.current)
      setPortalRoute(next);routeRef.current=next;setRoute(next)
    }
    window.addEventListener('popstate',onPopState);return()=>window.removeEventListener('popstate',onPopState)
  },[])
  useEffect(()=>subscribeSessionInvalidation(()=>{
    setSignInNotice(null);refreshSession()
  }),[refreshSession])
  useEffect(()=>{
    function hide(event:PageTransitionEvent){
      const hideLink=()=>{if(isEmailLinkRoute(routeRef.current)){linkRef.current=null;setLink(null)}}
      // Avoid freezing an authenticated screen into a back/forward cache
      // snapshot. No new session request is made until a real restore.
      if(event.persisted)flushSync(()=>{hideLink();clearSession();setSignInNotice(null)})
      else hideLink()
    }
    function restored(event:PageTransitionEvent){if(event.persisted)refreshSession()}
    window.addEventListener('pagehide',hide);window.addEventListener('pageshow',restored)
    return()=>{window.removeEventListener('pagehide',hide);window.removeEventListener('pageshow',restored)}
  },[clearSession,refreshSession])
  const navigate=useCallback((next:DashboardRoute)=>move(next,false),[move])
  const go=useCallback((next:PortalRoute)=>move(next,false),[move])
  function current(started:number){return epoch.current===started}
  function live(expected:AuthenticatedSession,started:number){const session=sessionRef.current;return current(started)&&session!==null&&sameIdentityLease(expected,session)}
  async function verifyProfile(expected:AuthenticatedSession,started:number):Promise<AuthenticatedSession>{
    const fresh=await getSession()
    if(!sameIdentityLease(expected,fresh)||!live(expected,started))throw new PortalActorMismatchError()
    if(routeRef.current!=='/profile'||document.visibilityState!=='visible')throw new Error('Profile no longer visible')
    return fresh
  }
  function handleExpired(error:unknown,started:number){
    if(current(started)&&(error instanceof PortalActorMismatchError||error instanceof PortalApiError&&error.code!=='invalid_credentials'&&[401,403].includes(error.status)))refreshSession()
  }
  async function login(credentials:SignInCredentials):Promise<SignInResult>{
    const expected=sessionRef.current,started=viewEpoch
    if(!current(started)||!expected||expected.authenticated)return failure('Sign-in isn’t available yet. Try again.')
    let changed=false
    try{
      const verified=await signIn(credentials,expected.csrf_token)
      changed=true;notifySessionInvalidation()
      if(!current(started)){refreshSession();return failure(sessionChanged)}
      const confirmed=await getSession()
      if(!current(started)||!samePrincipal(verified,confirmed)){refreshSession();return failure('Sign-in couldn’t be verified. Try again.')}
      advanceEpoch();acceptSession(confirmed);setChecking(false);setSessionNotice(null);setSignInNotice(null);setConnectionError(null);return {ok:true}
    }catch(error){if(changed||current(started)&&error instanceof PortalApiError&&error.status===403)refreshSession();return failure(signInError(error))}
  }
  async function saveName(name:string):Promise<SignInResult>{
    const expected=sessionRef.current,started=viewEpoch
    if(!current(started)||!expected?.authenticated||expected.user.must_change_password)return failure(sessionChanged)
    try{
      const fresh=await verifyProfile(expected,started)
      if(!live(expected,started))return failure(sessionChanged)
      const returned=await updateOwnProfile(name,fresh),confirmed=await getSession()
      if(!current(started))return failure(sessionChanged)
      if(!sameIdentityLease(expected,confirmed)||!live(expected,started)){refreshSession();return failure(sessionChanged)}
      if(confirmed.user.display_name!==returned.display_name){refreshSession();return failure('Couldn’t confirm the profile update.')}
      acceptSession(confirmed);return {ok:true}
    }catch(error){handleExpired(error,started);return failure(formError(error,'name'))}
  }
  async function requestOwnEmail(email:string,password:string):Promise<SignInResult>{
    const expected=sessionRef.current,started=viewEpoch
    if(!current(started)||!expected?.authenticated||expected.user.must_change_password||!expected.email_enabled)return failure('Email changes aren’t available right now.')
    try{
      const fresh=await verifyProfile(expected,started)
      if(!live(expected,started))return failure(sessionChanged)
      if(!fresh.email_enabled)return failure('Email changes aren’t available right now.')
      await requestEmailChange(email,password,fresh.csrf_token)
      const confirmed=await getSession()
      if(!current(started))return failure(sessionChanged)
      if(!sameIdentityLease(expected,confirmed)||!live(expected,started)){refreshSession();return failure(sessionChanged)}
      return {ok:true}
    }catch(error){handleExpired(error,started);return failure(formError(error,'email'))}
  }
  async function finishPasswordOrEmail(notice:string,started:number,expected?:AuthenticatedSession):Promise<SignInResult>{
    // A confirmed credential mutation invalidates prior leases. Never restore
    // the old actor's flow or notice if a replacement session appeared.
    if(!current(started)||(expected&&!live(expected,started))){refreshSession();return failure(sessionChanged)}
    clearSession()
    const mutationEpoch=epoch.current
    try{
      const fresh=await getSession()
      if(!current(mutationEpoch)||fresh.authenticated){refreshSession();return failure(sessionChanged)}
      advanceEpoch();setSignInNotice(notice);acceptSession(fresh);setChecking(false);clearLink();move(LOGIN_PATH)
    }catch{
      if(!current(mutationEpoch)){refreshSession();return failure(sessionChanged)}
      setSignInNotice(notice);clearLink();move(LOGIN_PATH);refreshSession()
    }
    return {ok:true}
  }
  async function completeChange(currentPassword:string,newPassword:string):Promise<SignInResult>{
    const expected=sessionRef.current,started=viewEpoch
    if(!current(started)||!expected?.authenticated||(!expected.user.must_change_password&&routeRef.current!=='/profile'))return failure('This password change is no longer available. Sign in again.')
    try{
      const fresh=await getSession()
      if(!current(started))return failure(sessionChanged)
      if(!sameIdentityLease(expected,fresh)||!live(expected,started)){refreshSession();return failure(sessionChanged)}
      if(document.visibilityState!=='visible'||(!expected.user.must_change_password&&routeRef.current!=='/profile'))return failure('Open your profile to continue.')
      await changePassword(currentPassword,newPassword,fresh.csrf_token)
      notifySessionInvalidation()
      return await finishPasswordOrEmail('Password changed. Sign in with your new password.',started,expected)
    }catch(error){handleExpired(error,started);return failure(formError(error,'password'))}
  }
  async function forcedLogout():Promise<SignInResult>{
    const expected=sessionRef.current,started=viewEpoch
    if(!current(started)||!expected?.authenticated)return failure('Sign in again.')
    try{await signOut(expected.csrf_token);onLogoutConfirmed();return {ok:true}}
    catch(error){handleExpired(error,started);return failure('Couldn’t log out. Try again.')}
  }
  async function verifyAnonymous(expected:PortalSession,started:number){
    const fresh=await getSession(),liveSession=sessionRef.current
    if(!current(started)||expected.authenticated||fresh.authenticated||liveSession?.authenticated!==false||expected.csrf_token!==fresh.csrf_token||liveSession.csrf_token!==fresh.csrf_token)throw new PortalActorMismatchError()
    if(document.visibilityState!=='visible')throw new Error('Email request hidden')
    return fresh
  }
  async function reset(address:string):Promise<SignInResult>{
    const expected=sessionRef.current,started=viewEpoch
    if(!current(started)||!expected||expected.authenticated||!expected.email_enabled||routeRef.current!==FORGOT_PASSWORD_PATH)return failure('Email password resets aren’t available right now.')
    try{
      const fresh=await verifyAnonymous(expected,started)
      if(!current(started)||!fresh.email_enabled||routeRef.current!==FORGOT_PASSWORD_PATH)return failure('Email password resets aren’t available right now.')
      await requestPasswordReset(address,fresh.csrf_token)
      await verifyAnonymous(expected,started)
      return routeRef.current===FORGOT_PASSWORD_PATH?{ok:true}:failure('Open the reset page to continue.')
    }catch(error){handleExpired(error,started);return failure(formError(error,'reset'))}
  }
  async function redeem(purpose:EmailLinkPurpose,password:string):Promise<SignInResult>{
    const expected=sessionRef.current,chosen=linkRef.current,currentRoute=routeRef.current,started=viewEpoch
    const expectedRoute=purpose==='invite'?'/auth/invite':purpose==='reset'?'/auth/reset-password':'/auth/confirm-email'
    if(!current(started)||!expected||expected.authenticated||!chosen||chosen.route!==expectedRoute||currentRoute!==expectedRoute)return failure('This link is invalid or expired.')
    try{
      const fresh=await verifyAnonymous(expected,started)
      if(!current(started)||linkRef.current!==chosen||routeRef.current!==currentRoute)return failure('Open the original email link to continue.')
      await redeemEmailLink(purpose,chosen.token,password,fresh.csrf_token)
      notifySessionInvalidation()
      if(linkRef.current!==chosen||routeRef.current!==currentRoute){refreshSession();return failure('Your request completed. Sign in again if needed.')}
      return await finishPasswordOrEmail(purpose==='email'?'Email address changed. Sign in with your new email.':purpose==='invite'?'Password set. Sign in to the portal.':'Password changed. Sign in with your new password.',started)
    }catch(error){handleExpired(error,started);return failure(formError(error,'link',purpose))}
  }
  if(isEmailAuthRoute(route))return <EmailAccess key={route} route={route} session={session} checking={checking} error={connectionError} token={link?.route===route?link.token:null} go={go} retry={retrySession} logout={forcedLogout} requestReset={reset} redeem={redeem}/>
  if(session?.authenticated&&session.user.must_change_password)return <PasswordChange session={session} onChange={completeChange} onLogout={forcedLogout} refreshSession={refreshFromView}/>
  if(session?.authenticated){
    const destination=authorizedRoute(session,route)
    return <Dashboard key={viewEpoch} session={session} route={destination===LOGIN_PATH||destination===PASSWORD_CHANGE_PATH||isEmailAuthRoute(destination)?DASHBOARD_PATH:destination} onNavigate={navigate} refreshSession={refreshFromView} onLogoutConfirmed={onLogoutConfirmed} sessionNotice={sessionNotice}
      desktopCollapsed={sameSidebarSession(sidebarPreference,session)&&sidebarPreference!==null?sidebarPreference.collapsed:true} onDesktopCollapsed={changeDesktopCollapsed} onSaveName={saveName} onChangePassword={completeChange} onEmailChange={requestOwnEmail}/>
  }
  if(session===null)return <SessionGate error={connectionError} retry={retrySession}/>
  return <App checking={false} connectionError={null} notice={signInNotice} onRetry={retrySession} onSignIn={login} onForgotPassword={session.email_enabled?()=>go(FORGOT_PASSWORD_PATH):undefined}/>
}
