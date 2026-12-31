import { portalAsset } from "./portal-routes"
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { EyeIcon } from '@phosphor-icons/react/Eye'
import { EyeSlashIcon } from '@phosphor-icons/react/EyeSlash'
import type { AuthenticatedSession, SignInResult } from './portal-api'
import PasswordRequirements,{MIN_PASSWORD_LENGTH,MAX_PASSWORD_LENGTH,passwordChecks} from './PasswordRequirements'
import './admin.css'

export function passwordProblem(password: string, current: string, email: string): string | null {
  if (Array.from(password).length < MIN_PASSWORD_LENGTH) return `Use at least ${MIN_PASSWORD_LENGTH} characters.`
  if (password.length > MAX_PASSWORD_LENGTH) return `Use no more than ${MAX_PASSWORD_LENGTH.toLocaleString('en-US')} characters.`
  const local = email.split('@')[0].toLowerCase()
  if (local && password.toLowerCase().includes(local)) return 'Choose a password that does not contain the part of your email before @.'
  if (password === current) return 'Choose a different password from your current password.'
  return null
}

export default function PasswordChange({session,onChange,onLogout,refreshSession}: {
  session: AuthenticatedSession
  onChange: (currentPassword: string, newPassword: string) => Promise<SignInResult>
  onLogout: () => Promise<SignInResult>
  refreshSession: () => void
}) {
  const [current,setCurrent] = useState('')
  const [next,setNext] = useState('')
  const [confirm,setConfirm] = useState('')
  const [reveal,setReveal] = useState(false)
  const [error,setError] = useState<string|null>(null)
  const [errorField,setErrorField] = useState<'current'|'new'|'confirm'|null>(null)
  const [busy,setBusy] = useState<'change'|'logout'|null>(null)
  const pending = useRef(false)
  const currentField = useRef<HTMLInputElement>(null)
  const newField = useRef<HTMLInputElement>(null)
  const confirmField = useRef<HTMLInputElement>(null)
  useEffect(() => {
    function visible() { if (document.visibilityState === 'visible' && !pending.current) refreshSession() }
    function restored(event: PageTransitionEvent) { if (event.persisted && !pending.current) refreshSession() }
    document.addEventListener('visibilitychange',visible)
    window.addEventListener('pageshow',restored)
    return () => { document.removeEventListener('visibilitychange',visible); window.removeEventListener('pageshow',restored) }
  },[refreshSession])
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending.current) return
    setError(null);setErrorField(null)
    if (!current) { setError('Enter your current temporary password.');setErrorField('current'); currentField.current?.focus(); return }
    const problem = passwordProblem(next,current,session.user.email)
    if (problem) { setError(problem);setErrorField('new'); newField.current?.focus(); return }
    if (next!==confirm) {setError('The new passwords do not match.');setErrorField('confirm');confirmField.current?.focus();return}
    pending.current=true;setBusy('change')
    try {
      const result=await onChange(current,next)
      setCurrent('');setNext('');setConfirm('');setReveal(false)
      if (!result.ok) setError(result.message)
    } finally {pending.current=false;setBusy(null)}
  }
  async function logout() {
    if (pending.current) return
    pending.current=true;setBusy('logout');setError(null)
    setCurrent('');setNext('');setConfirm('');setReveal(false)
    try {const result=await onLogout();if(!result.ok)setError(result.message)}
    finally {pending.current=false;setBusy(null)}
  }
  return <main className="portal-password-change">
    <section className="portal-password-panel" aria-labelledby="change-password-heading">
      <img className="portal-password-brand" src={portalAsset("/branding/vsph-logo.svg")} alt="VSPH" width="124" height="48" />
      <h1 id="change-password-heading">Change your password</h1>
      <p>For your security, change your temporary password before using the portal.</p>
      <p className="portal-password-email">{session.user.email}</p>
      <form aria-busy={Boolean(busy)} onSubmit={submit}>
        <div className="admin-field"><label htmlFor="current-password">Current password</label><input ref={currentField} id="current-password" name="current-password" type="password" autoComplete="current-password" maxLength={1024} aria-invalid={errorField==='current'} aria-describedby={errorField==='current'?'current-password-error':undefined} value={current} onChange={e=>{setCurrent(e.target.value);setError(null);setErrorField(null)}} required disabled={Boolean(busy)} />{errorField==='current' && error && <p className="admin-error" id="current-password-error" role="alert">{error}</p>}</div>
        <div className="admin-field"><label htmlFor="new-password">New password</label>
          <div className="admin-password-input"><input ref={newField} id="new-password" name="new-password" type={reveal?'text':'password'} autoComplete="new-password" spellCheck={false} maxLength={1024} aria-invalid={errorField==='new'} aria-describedby={errorField==='new'?'password-requirements new-password-error':'password-requirements'} value={next} onChange={e=>{setNext(e.target.value);setError(null);setErrorField(null)}} required disabled={Boolean(busy)} />
          <button type="button" className="admin-reveal" aria-label={reveal?'Hide new password':'Show new password'} aria-pressed={reveal} aria-controls="new-password" disabled={Boolean(busy)} onClick={()=>setReveal(value=>!value)}>{reveal?<EyeSlashIcon aria-hidden="true"/>:<EyeIcon aria-hidden="true"/>}</button></div>
          <PasswordRequirements id="password-requirements" checks={passwordChecks(next,confirm,current,session.user.email)} accountChecks/>{errorField==='new' && error && <p className="admin-error" id="new-password-error" role="alert">{error}</p>}
        </div>
        <div className="admin-field"><label htmlFor="confirm-new-password">Confirm new password</label><input ref={confirmField} id="confirm-new-password" name="confirm-new-password" type="password" autoComplete="new-password" maxLength={1024} aria-invalid={errorField==='confirm'} aria-describedby={'password-requirements'+(errorField==='confirm'?' confirm-password-error':'')} value={confirm} onChange={e=>{setConfirm(e.target.value);setError(null);setErrorField(null)}} required disabled={Boolean(busy)} />{errorField==='confirm' && error && <p className="admin-error" id="confirm-password-error" role="alert">{error}</p>}</div>
        {error && !errorField && <p className="admin-error" role="alert">{error}</p>}
        <div className="portal-password-actions"><button className="admin-primary" type="submit" disabled={Boolean(busy)}>{busy==='change'?'Changing password…':'Change password'}</button>
          <button className="admin-secondary" type="button" onClick={()=>void logout()} disabled={Boolean(busy)}>{busy==='logout'?'Logging out…':'Logout'}</button></div>
      </form>
    </section>
  </main>
}
