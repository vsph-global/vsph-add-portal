export type PortalRole = 'superadmin' | 'admin' | 'user'

export type PortalUser = { id: number; email: string; role: PortalRole }
export type AnonymousSession = { authenticated: false; user: null; csrf_token: string }
export type AuthenticatedSession = { authenticated: true; user: PortalUser; csrf_token: string }
export type PortalSession = AnonymousSession | AuthenticatedSession
export type PortalApp = { key: string; name: string }
export type SignInCredentials = { email: string; password: string; remember_me: boolean }
export type SignInResult = { ok: true } | { ok: false; message: string }
export type LaunchDestination = '/lms/login' | '/crm/v2/login'

export class PortalApiError extends Error {
  constructor(readonly status: number, readonly code: string) {
    super('Portal API request failed')
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function csrfToken(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9]{1,256}$/.test(value)
}

function role(value: unknown): value is PortalRole {
  return value === 'superadmin' || value === 'admin' || value === 'user'
}

function parseSession(value: unknown): PortalSession {
  if (!record(value) || !csrfToken(value.csrf_token)) throw new Error('Invalid session response')
  if (value.authenticated === false && value.user === null) {
    return { authenticated: false, user: null, csrf_token: value.csrf_token }
  }
  if (value.authenticated === true && record(value.user) &&
      typeof value.user.id === 'number' && Number.isSafeInteger(value.user.id) && value.user.id > 0 &&
      typeof value.user.email === 'string' && value.user.email.length > 0 && role(value.user.role)) {
    return { authenticated: true, user: { id: value.user.id, email: value.user.email, role: value.user.role }, csrf_token: value.csrf_token }
  }
  throw new Error('Invalid session response')
}

async function request(path: string, init: RequestInit = {}): Promise<Response> {
  const response = await fetch(path, {
    ...init,
    credentials: 'same-origin',
    mode: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    headers: { Accept: 'application/json', ...init.headers },
  })
  if (!response.ok) {
    let code = 'unavailable'
    try {
      const value: unknown = await response.json()
      if (record(value) && typeof value.code === 'string') code = value.code
    } catch { /* Never display an untrusted response body or raw server error. */ }
    throw new PortalApiError(response.status, code)
  }
  return response
}

export async function getSession(signal?: AbortSignal): Promise<PortalSession> {
  const response = await request('/portal-api/session', { signal })
  return parseSession(await response.json())
}

export async function signIn(credentials: SignInCredentials, token: string): Promise<AuthenticatedSession> {
  const response = await request('/portal-api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRFToken': token },
    body: JSON.stringify(credentials),
  })
  const session = parseSession(await response.json())
  if (!session.authenticated) throw new Error('Sign-in did not create an authenticated session')
  return session
}

export async function signOut(token: string): Promise<void> {
  const response = await request('/portal-api/auth/logout', {
    method: 'POST', headers: { 'X-CSRFToken': token },
  })
  if (response.status !== 204) throw new Error('Unconfirmed sign-out')
}

export async function getApps(signal?: AbortSignal): Promise<PortalApp[]> {
  const response = await request('/portal-api/apps', { signal })
  const value: unknown = await response.json()
  if (!record(value) || !Array.isArray(value.apps)) throw new Error('Invalid application response')
  const result: PortalApp[] = []
  const keys = new Set<string>()
  for (const app of value.apps) {
    if (!record(app) || typeof app.key !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(app.key) ||
        typeof app.name !== 'string' || !app.name.trim() || keys.has(app.key)) throw new Error('Invalid application response')
    keys.add(app.key)
    result.push({ key: app.key, name: app.name })
  }
  return result
}

export async function launchApp(key: string): Promise<LaunchDestination> {
  const response = await request(`/portal-api/apps/${encodeURIComponent(key)}/launch`)
  const value: unknown = await response.json()
  if (!record(value) || (value.url !== '/lms/login' && value.url !== '/crm/v2/login')) throw new Error('Unapproved launch destination')
  return value.url
}

export function isExpired(error: unknown): boolean {
  return error instanceof PortalApiError && error.status === 401
}

export function signInError(error: unknown): string {
  if (error instanceof PortalApiError) {
    if (error.code === 'invalid_credentials') return 'Email or password is incorrect. Try again.'
    if (error.status === 429 || error.code === 'rate_limited') return 'Too many sign-in attempts. Try again later.'
    if (error.status === 403) return 'Sign-in couldn’t be verified. Try again.'
    if (error.code === 'invalid_request') return 'Check your email and password and try again.'
  }
  return 'Sign-in is unavailable. Try again.'
}
