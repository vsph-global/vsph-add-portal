import { useCallback, useEffect, useRef, useState } from 'react'
import App from './App'
import { getApps, getSession, isExpired, launchApp, PortalApiError, signIn, signInError, signOut } from './portal-api'
import type { AuthenticatedSession, PortalApp, PortalSession, SignInCredentials, SignInResult } from './portal-api'

const LOGIN_PATH = '/login'
const APPS_PATH = '/apps'

function canonicalPath(path: string) {
  if (window.location.pathname !== path || window.location.search || window.location.hash) {
    window.history.replaceState(null, '', path)
  }
  document.title = path === LOGIN_PATH ? 'Sign in | VSPH App Portal' : 'Your apps | VSPH App Portal'
}

type AppState = { kind: 'loading' } | { kind: 'error' } | { kind: 'ready'; apps: PortalApp[] }

function samePrincipal(first: AuthenticatedSession, second: PortalSession): second is AuthenticatedSession {
  return second.authenticated && first.user.id === second.user.id && first.user.email === second.user.email && first.user.role === second.user.role
}

function AuthenticatedProof({ session, refreshSession, sessionNotice }: {
  session: AuthenticatedSession; refreshSession: (message?: string) => void; sessionNotice: string | null
}) {
  const [apps, setApps] = useState<AppState>({ kind: 'loading' })
  const [revision, setRevision] = useState(0)
  const [notice, setNotice] = useState<string | null>(sessionNotice)
  const [busy, setBusy] = useState<string | null>(null)
  const action = useRef<string | null>(null)

  const reloadApps = useCallback(() => {
    setApps({ kind: 'loading' })
    setRevision(value => value + 1)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    void (async () => {
      const data = await getApps(controller.signal)
      // A different same-origin tab may have changed the session cookie.
      // Revalidate the principal before associating any app data with its email.
      const current = await getSession(controller.signal)
      if (controller.signal.aborted) return
      if (!samePrincipal(session, current)) { refreshSession(); return }
      setApps({ kind: 'ready', apps: data })
    })().catch(error => {
      if (controller.signal.aborted) return
      setApps({ kind: 'error' })
      if (isExpired(error)) refreshSession()
    })
    return () => controller.abort()
  }, [revision, refreshSession, session])

  // Returning to a tab or restoring a page must re-check the principal, not
  // just the app list: another tab may have logged in as a different user.
  useEffect(() => {
    function onVisibilityChange() {
      if (document.visibilityState === 'visible' && !action.current) refreshSession()
    }
    function onPageShow(event: PageTransitionEvent) {
      if (event.persisted && !action.current) refreshSession()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('pageshow', onPageShow)
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('pageshow', onPageShow)
    }
  }, [refreshSession])

  async function launch(key: string) {
    if (action.current || apps.kind !== 'ready' || !apps.apps.some(app => app.key === key)) return
    action.current = key
    setBusy(key)
    setNotice(null)
    try {
      const current = await getSession()
      if (!samePrincipal(session, current)) { refreshSession(); return }
      window.location.assign(await launchApp(key))
    } catch (error) {
      if (isExpired(error)) refreshSession()
      else {
        setNotice(error instanceof PortalApiError && error.status === 404 ? 'This app is no longer available to your account.' : 'Couldn’t open the app. Try again.')
        reloadApps()
      }
    } finally {
      action.current = null
      setBusy(null)
    }
  }

  async function logout() {
    if (action.current) return
    action.current = 'logout'
    setBusy('logout')
    setNotice(null)
    // Hide application metadata during logout. Never claim a successful sign-out
    // before the server clears its session. A failure permits another attempt.
    setApps({ kind: 'loading' })
    try {
      await signOut(session.csrf_token)
      refreshSession()
    } catch (error) {
      if (isExpired(error)) refreshSession()
      else if (error instanceof PortalApiError && error.status === 403) {
        refreshSession('Couldn’t verify sign-out. Try signing out again.')
      } else {
        setNotice('Couldn’t sign out. Try again.')
        reloadApps()
      }
    } finally {
      action.current = null
      setBusy(null)
    }
  }

  return <main className="verified-session" aria-labelledby="apps-heading">
    <header className="verified-session-header">
      <img src="/branding/vsph-logo.svg" alt="VSPH" width="124" height="48" />
      <button type="button" className="secondary-action" disabled={busy !== null} onClick={() => void logout()}>{busy === 'logout' ? 'Signing out…' : 'Sign out'}</button>
    </header>
    <section className="verified-session-content">
      <h1 id="apps-heading">Your apps</h1>
      <p>Signed in as {session.user.email}</p>
      {notice && <p className="form-status" role="alert">{notice}</p>}
      {busy === 'logout' && <p role="status">Signing out…</p>}
      {busy !== 'logout' && apps.kind === 'loading' && <p role="status">Loading your apps…</p>}
      {busy !== 'logout' && apps.kind === 'error' && <div role="alert">Couldn’t load your apps. <button className="text-action" type="button" onClick={reloadApps}>Try again</button></div>}
      {busy !== 'logout' && apps.kind === 'ready' && apps.apps.length === 0 && <p>No applications assigned. Contact your organization’s administrator.</p>}
      {busy !== 'logout' && apps.kind === 'ready' && apps.apps.length > 0 && <ul className="verified-apps">{apps.apps.map(app => <li key={app.key}>
        <button type="button" className="secondary-action" disabled={busy !== null} onClick={() => void launch(app.key)}>{busy === app.key ? `Opening ${app.name}…` : app.name}</button>
      </li>)}</ul>}
    </section>
  </main>
}

export default function AuthPortal() {
  const [session, setSession] = useState<PortalSession | null>(null)
  const [checking, setChecking] = useState(true)
  const [connectionError, setConnectionError] = useState<string | null>(null)
  const [sessionNotice, setSessionNotice] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)

  const refreshSession = useCallback((message?: string) => {
    setSession(null)
    setSessionNotice(message ?? null)
    setConnectionError(null)
    setChecking(true)
    setRevision(value => value + 1)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    void getSession(controller.signal).then(data => {
      if (!controller.signal.aborted) {
        setSession(data)
        setConnectionError(null)
        setChecking(false)
      }
    }).catch(() => {
      if (!controller.signal.aborted) {
        setSession(null)
        setConnectionError('Couldn’t connect to the sign-in service.')
        setChecking(false)
      }
    })
    return () => controller.abort()
  }, [revision])

  useEffect(() => {
    if (!checking) canonicalPath(session?.authenticated ? APPS_PATH : LOGIN_PATH)
  }, [checking, session])

  async function login(credentials: SignInCredentials): Promise<SignInResult> {
    if (checking || !session || session.authenticated) return { ok: false, message: 'Sign-in isn’t available yet. Try again.' }
    try {
      const verified = await signIn(credentials, session.csrf_token)
      const confirmed = await getSession()
      if (!samePrincipal(verified, confirmed)) {
        refreshSession()
        return { ok: false, message: 'Sign-in couldn’t be verified. Try again.' }
      }
      setSession(confirmed)
      setSessionNotice(null)
      setConnectionError(null)
      return { ok: true }
    } catch (error) {
      if (error instanceof PortalApiError && error.status === 403) refreshSession()
      return { ok: false, message: signInError(error) }
    }
  }

  if (session?.authenticated) return <AuthenticatedProof session={session} refreshSession={refreshSession} sessionNotice={sessionNotice} />
  if (checking && window.location.pathname === APPS_PATH) return <main className="route-not-found" role="status"><p>Checking your session…</p></main>
  return <App checking={checking} connectionError={connectionError} onRetry={() => refreshSession()} onSignIn={login} />
}
