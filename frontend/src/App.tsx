import { portalAsset } from "./portal-routes"
import { useRef, useState, type FocusEvent, type FormEvent, type ReactNode } from 'react'
import type { SignInCredentials, SignInResult } from './portal-api'
import BounceCheckbox from './BounceCheckbox'

// Local line icons use the VSPH Leads 24-unit outline grid and currentColor.
const icons = {
  mail: ['M3 7a2 2 0 0 1 2 -2h14a2 2 0 0 1 2 2v10a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2z', 'M3 7l9 6l9 -6'],
  eye: ['M2 12s3.5 -7 10 -7s10 7 10 7s-3.5 7 -10 7s-10 -7 -10 -7z','M9 12a3 3 0 1 0 6 0a3 3 0 1 0 -6 0'],
  'eye-off': ['M3 3l18 18','M9.6 5.3a12 12 0 0 1 2.4 -.3c6.5 0 10 7 10 7a20 20 0 0 1 -4 4.7','M6.1 6.1c-2.7 2.3 -4.1 5.9 -4.1 5.9s3.5 7 10 7a11 11 0 0 0 4.2 -.8','M10 10a3 3 0 0 0 4 4'],
} as const

function Icon({ name, className }: { name: keyof typeof icons; className?: string }) {
  return <svg aria-hidden="true" focusable="false" className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    {icons[name].map((path, index) => <path key={index} d={path} />)}
  </svg>
}


function Intro({copy="Sign in to access the VSPH apps assigned to your account."}:{copy?:string}) {
  return <aside className="portal-intro" aria-labelledby="intro-heading">
    <div className="intro-content">
      <h1 id="intro-heading">Your work,<br />{' '}in one <em>place.</em></h1>
      <p className="intro-copy">{copy}</p>
    </div>
    <div className="intro-artwork" aria-hidden="true">
      <img src={portalAsset("/branding/portal-abstract.webp")} alt="" width="800" height="380" decoding="async" />
    </div>
  </aside>
}

type Field = 'email' | 'password'
type FieldErrors = Partial<Record<Field, string>>

function validationMessage(field: Field, input: HTMLInputElement): string | undefined {
  // Validation uses browser constraint flags; credentials are read only at submit.
  if (input.validity.valid) return undefined
  if (input.validity.valueMissing) {
    return field === 'email' ? 'Enter your email address.' : 'Enter your password.'
  }
  if (field === 'email' && input.validity.typeMismatch) return 'Use an email address like name@example.invalid.'
  return field === 'email' ? 'Check the email format.' : 'Check the password field.'
}

function FieldError({ field, message }: { field: Field; message?: string }) {
  return message ? <p id={`${field}-error`} role="alert" className="field-error">{message}</p> : null
}

type LoginProps = {
  checking: boolean
  connectionError: string | null
  notice?: string | null
  onRetry: () => void
  onSignIn: (credentials: SignInCredentials) => Promise<SignInResult>
  onForgotPassword?:()=>void
}

function SignInForm({ checking, connectionError, notice, onRetry, onSignIn,onForgotPassword }: LoginProps) {
  const [showPassword, setShowPassword] = useState(false)
  const [rememberMe, setRememberMe] = useState(false)
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const inFlight = useRef(false)
  const disabled = checking || Boolean(connectionError) || pending
  const [errors, setErrors] = useState<FieldErrors>({})

  function onFieldBlur(field: Field, event: FocusEvent<HTMLDivElement>) {
    if (inFlight.current || checking) return
    // The reveal toggle is part of the password field, so moving focus within
    // that field must not show a validation error.
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return
    const input = event.currentTarget.querySelector('input')
    if (!input) return
    const message = validationMessage(field, input)
    setErrors(previous => previous[field] === message ? previous : { ...previous, [field]: message })
  }

  function onFieldInput(field: Field, input: HTMLInputElement) {
    // Once shown, preserve errors until the field is actually valid. Untouched
    // fields get their first feedback on blur or a submit attempt. Native
    // input events also cover pasting the same text after form.reset().
    const message = validationMessage(field, input)
    setErrors(previous => previous[field] && previous[field] !== message ? { ...previous, [field]: message } : previous)
    if (failure) setFailure(null)
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (inFlight.current || disabled) return
    const form = event.currentTarget
    const email = form.querySelector<HTMLInputElement>('#email')
    const password = form.querySelector<HTMLInputElement>('#password')
    if (!email || !password) return
    const next = { email: validationMessage('email', email), password: validationMessage('password', password) }
    setErrors(next)
    setFailure(null)
    if (next.email || next.password) {
      const firstInvalid = next.email ? email : password
      firstInvalid.focus()
      return
    }
    inFlight.current = true
    setPending(true)
    // Credentials live only in this request payload, never in component state,
    // browser storage, query strings or diagnostic output.
    try {
      const request = onSignIn({ email: email.value, password: password.value, remember_me: rememberMe })
      password.value = ''
      setShowPassword(false)
      const result = await request
      if (result.ok) {
        form.reset()
        setRememberMe(false)
        setErrors({})
      } else {
        setFailure(result.message)
      }
    } catch {
      setFailure('Sign-in is unavailable. Try again.')
    } finally {
      password.value = ''
      setShowPassword(false)
      inFlight.current = false
      setPending(false)
    }
  }

  return <div className="signin-content">
    <div className="signin-heading">
      <h2 id="signin-heading">Sign in to VSPH</h2>
    </div>

    <form aria-labelledby="signin-heading" aria-busy={checking || pending} method="post" noValidate onSubmit={onSubmit}>
      <div className="form-field" onBlur={event => onFieldBlur('email', event)}>
        <label htmlFor="email">Email</label>
        <div className="input-wrap">
          <input id="email" type="email" placeholder="name@example.invalid" autoComplete="username" disabled={disabled} required spellCheck={false} autoCapitalize="none" autoCorrect="off"
            aria-invalid={Boolean(errors.email)} aria-describedby={errors.email ? 'email-error' : undefined}
            onInput={event => onFieldInput('email', event.currentTarget)} />
          <Icon name="mail" />
        </div>
        <FieldError field="email" message={errors.email} />
      </div>

      <div className="form-field" onBlur={event => onFieldBlur('password', event)}>
        <label htmlFor="password">Password</label>
        <div className="input-wrap">
          <input id="password" type={showPassword ? 'text' : 'password'} autoComplete="current-password" disabled={disabled} required spellCheck={false} autoCapitalize="none" autoCorrect="off"
            aria-invalid={Boolean(errors.password)} aria-describedby={errors.password ? 'password-error' : undefined}
            onInput={event => onFieldInput('password', event.currentTarget)} />
          <button className="password-toggle" aria-controls="password" aria-label={showPassword ? 'Hide password' : 'Show password'} aria-pressed={showPassword} type="button" disabled={disabled} onClick={() => setShowPassword(value => !value)}>
            <Icon name={showPassword ? 'eye-off' : 'eye'} />
          </button>
        </div>
        <FieldError field="password" message={errors.password} />
      </div>

      {onForgotPassword?<div className="signin-remember-row"><BounceCheckbox id="remember" label="Remember me" checked={rememberMe} onChange={setRememberMe} disabled={disabled} /><button className="text-action" type="button" disabled={disabled} onClick={onForgotPassword}>Forgot password?</button></div>:<BounceCheckbox id="remember" label="Remember me" checked={rememberMe} onChange={setRememberMe} disabled={disabled} />}

      <button className="primary-action" type="submit" disabled={disabled}>{pending ? 'Signing in…' : 'Sign in'}</button>

      {notice && !checking && !connectionError && !failure && <p className="form-notice" role="status">{notice}</p>}
      {checking && <p className="form-status" role="status">Checking your session…</p>}
      {connectionError && <div className="form-status" role="alert">{connectionError} <button className="text-action" type="button" onClick={onRetry}>Try again</button></div>}
      {failure && !connectionError && <p className="form-status" role="alert">{failure}</p>}
    </form>

    <div className="access-help"><span>Need access?</span> Contact your organization’s administrator.</div>
  </div>
}

export function PortalAuthShell({headingId,children,introCopy}:{headingId:string;children:ReactNode;introCopy?:string}) {
  return <main className="portal">
    <Intro copy={introCopy}/>
    <section className="signin-panel" aria-labelledby={headingId}>
      <header className="panel-header">
        <div className="brand">
          <img src={portalAsset("/branding/vsph-logo.svg")} alt="VSPH" width="124" height="48" />
        </div>
      </header>

      {children}

      <footer className="panel-footer">
        <span>Copyright © 2027 VSPH Global, all rights reserved.</span>
        <div className="footer-policies"><span>Terms of Use</span><span>Privacy Policy</span></div>
      </footer>
    </section>
  </main>
}

export default function App(props:LoginProps){return <PortalAuthShell headingId="signin-heading"><SignInForm {...props}/></PortalAuthShell>}
