import { portalHref, portalAsset } from "./portal-routes"
import { lazy, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from 'react'
import { getApps, getFrequentApps, getLaunchContexts, getSession, isExpired, launchApp, PortalActorMismatchError, PortalApiError, signOut } from './portal-api'
import type { AuthenticatedSession, FrequentApp, LaunchContext, PortalApp, PortalSession, SignInResult } from './portal-api'
import { AUDIT_LOG_PATH, adminSectionRoute, isAdminRoute, type DashboardRoute } from './portal-routes'
import { SidebarIcon } from '@phosphor-icons/react/Sidebar'
import { SidebarSimpleIcon } from '@phosphor-icons/react/SidebarSimple'
import { HouseIcon } from '@phosphor-icons/react/House'
import { ClockIcon } from '@phosphor-icons/react/Clock'
import { SquaresFourIcon } from '@phosphor-icons/react/SquaresFour'
import { MagnifyingGlassIcon } from '@phosphor-icons/react/MagnifyingGlass'
import { CaretRightIcon } from '@phosphor-icons/react/CaretRight'
import { UserIcon } from '@phosphor-icons/react/User'
import { SignOutIcon } from '@phosphor-icons/react/SignOut'
import { ArrowRightIcon } from '@phosphor-icons/react/ArrowRight'
import { XIcon } from '@phosphor-icons/react/X'
import { GearSixIcon } from '@phosphor-icons/react/GearSix'
import { ShieldCheckIcon } from '@phosphor-icons/react/ShieldCheck'
import { ListChecksIcon } from '@phosphor-icons/react/ListChecks'
import DeferredPage from './DeferredPage'
import AccountAvatar from './SharedAccountAvatar'
import {ProfilePage,SettingsPage} from './AccountPages'
import LaunchContextDialog from './LaunchContextDialog'

const Administration = lazy(() => import('./Administration'))
const AuditLog = lazy(() => import('./AuditLog'))

// Official local Phosphor 2.1.10 (MIT). Direct imports keep the rest of
// its icon catalogue out of the bundle. All icons inherit the existing
// rendered 20px/24px boxes and VSPH currentColor; only the active nav fills.
const icons = {
  panel: SidebarIcon,
  panelExpand: SidebarSimpleIcon,
  home: HouseIcon,
  recent: ClockIcon,
  grid: SquaresFourIcon,
  search: MagnifyingGlassIcon,
  chevron: CaretRightIcon,
  user: UserIcon,
  logout: SignOutIcon,
  arrow: ArrowRightIcon,
  close: XIcon,
  settings: GearSixIcon,
  administration: ShieldCheckIcon,
  audit: ListChecksIcon,
} as const

type IconName = keyof typeof icons
function Icon({ name, className, active = false }: { name: IconName; className?: string; active?: boolean }) {
  const Glyph = icons[name]
  const weight = active ? 'fill' : 'regular'
  return <Glyph size={24} weight={weight} color="currentColor" aria-hidden="true" focusable="false" className={className} data-icon-weight={weight} />
}

const marks = new Map([['crm',portalAsset('/branding/vsph-crm-app.svg')],['lms',portalAsset('/branding/vsph-lms-app.svg')]])
function AppMark({ app, className = '' }: { app: PortalApp; className?: string }) {
  const mark = marks.get(app.key)
  return mark ? <img className={`dashboard-app-mark ${className}`} src={mark} alt="" width="64" height="64" /> : <span className={`dashboard-app-mark dashboard-app-mark-fallback ${className}`} aria-hidden="true"><Icon name="grid" /></span>
}

function samePrincipal(first: AuthenticatedSession, second: PortalSession): second is AuthenticatedSession {
  return second.authenticated && first.user.id === second.user.id && first.user.email === second.user.email && first.user.role === second.user.role && first.user.display_name === second.user.display_name && first.user.must_change_password === second.user.must_change_password && first.csrf_token === second.csrf_token
}

type HistoryState = { kind: 'error' } | { kind: 'ready'; apps: FrequentApp[] }
type Catalog = { kind: 'loading' } | { kind: 'error' } | { kind: 'ready'; apps: PortalApp[]; history: HistoryState }

const navigation = [
  { route: '/dashboard', name: 'For you', icon: 'home' },
  { route: '/recent', name: 'Recent', icon: 'recent' },
  { route: '/apps', name: 'All apps', icon: 'grid' },
  { route: '/settings', name: 'Settings', icon: 'settings' },
] as const
const administrationNavigation = [
  { route: '/admin', name: 'Organizations' },
  { route: '/admin/applications', name: 'Applications' },
  { route: '/admin/users', name: 'Users' },
] as const

function localNavigation(event: MouseEvent<HTMLAnchorElement>, navigate: () => void) {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  navigate()
}

// Platform hints stay local to the browser and are not sent anywhere.
function isApplePlatform() { return /Mac|iPad|iPhone|iPod/i.test(navigator.platform) }
const narrowQuery = '(max-width: 760px)'
function useNarrow() {
  const [narrow, setNarrow] = useState(() => window.matchMedia(narrowQuery).matches)
  useEffect(() => {
    const media = window.matchMedia(narrowQuery)
    const change = () => setNarrow(media.matches)
    media.addEventListener('change', change)
    return () => media.removeEventListener('change', change)
  }, [])
  return [narrow, setNarrow] as const
}

function AccountMenu({ userId, displayName, disabled, profile, logout }: { userId: number; displayName: string; disabled: boolean; profile: () => void; logout: () => void }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const items = useRef<Array<HTMLButtonElement | null>>([])
  const firstFocus = useRef(0)
  function close(restore = false) {
    setOpen(false)
    if (restore) trigger.current?.focus()
  }
  useEffect(() => { if (open) items.current[firstFocus.current]?.focus() }, [open])
  useEffect(() => {
    if (!open) return
    function outside(event: PointerEvent) { if (!box.current?.contains(event.target as Node)) setOpen(false) }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [open])
  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    const index = items.current.indexOf(document.activeElement as HTMLButtonElement)
    if (event.key === 'Escape') { event.preventDefault(); close(true) }
    else if (event.key === 'Tab') {
      event.preventDefault()
      const modal = box.current?.closest<HTMLElement>('[aria-modal="true"]')
      const scope = modal ?? document
      const tabbable = Array.from(scope.querySelectorAll<HTMLElement>('a[href],button:not([disabled]),input:not([disabled]),[tabindex]'))
        .filter(el => el.tabIndex >= 0 && el.getClientRects().length > 0 && !el.closest('[inert],[aria-hidden="true"]'))
      const origin = trigger.current ? tabbable.indexOf(trigger.current) : -1
      const offset = event.shiftKey ? -1 : 1
      const next = modal && tabbable.length ? tabbable[(origin + offset + tabbable.length) % tabbable.length] : tabbable[origin + offset]
      close()
      ;(next ?? trigger.current)?.focus()
    }
    else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault()
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + 2) % 2
      items.current[next]?.focus()
    }
  }
  return <div className="dashboard-account" ref={box} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) close() }}>
    <button ref={trigger} type="button" className="dashboard-icon-button dashboard-avatar-button" aria-label={`Account menu for ${displayName}`} title={displayName} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? 'account-menu' : undefined} disabled={disabled}
      onClick={() => { firstFocus.current = 0; setOpen(value => !value) }} onKeyDown={event => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); firstFocus.current = event.key === 'ArrowDown' ? 0 : 1; setOpen(true) }
        if (event.key === 'Escape') close(true)
      }}><span className="dashboard-avatar-mark"><AccountAvatar userId={userId} /></span><span className="dashboard-account-name" dir="auto">{displayName}</span></button>
    {open && <div id="account-menu" role="menu" aria-label="Account" className="dashboard-popover dashboard-account-menu" onKeyDown={keyboard}>
      <button type="button" role="menuitem" tabIndex={-1} ref={element => { items.current[0] = element }} onClick={() => { close(); profile() }}><Icon name="user" />Profile</button>
      <button type="button" role="menuitem" tabIndex={-1} ref={element => { items.current[1] = element }} onClick={() => { close(); logout() }}><Icon name="logout" />Logout</button>
    </div>}
  </div>
}

function AppSearch({ query, setQuery, matches, catalogKind, busy, launchBusy, showAll, launch, field, retry, searchModifier }: {
  query: string; setQuery: (value: string) => void; matches: PortalApp[]; catalogKind: Catalog['kind']; busy: boolean; launchBusy: boolean; showAll: () => void; launch: (key: string) => void; field: RefObject<HTMLInputElement | null>; retry: () => void; searchModifier: 'Ctrl' | '⌘'
}) {
  const [open, setOpen] = useState(false)
  const hasQuery = query.length > 0
  const visible = open && query.trim().length > 0
  const searchStatus = !visible ? '' : catalogKind === 'loading' ? 'Loading your apps…' : catalogKind === 'error' ? 'Couldn’t load your apps.' : matches.length === 0 ? 'No matching apps.' : `${matches.length} matching ${matches.length === 1 ? 'app' : 'apps'}.`
  function submit(event: FormEvent) { event.preventDefault(); setOpen(false); showAll() }
  return <form className="dashboard-search" role="search" aria-label="Search applications" onSubmit={submit}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setOpen(false) }}
    onKeyDown={event => { if (event.key === 'Escape' && visible) { event.preventDefault(); setOpen(false); field.current?.focus() } }}>
    <div className="dashboard-search-field"><Icon name="search" /><input ref={field} type="search" name="app-search" aria-label="Search apps" placeholder="Search" title={`Search apps (${searchModifier === '⌘' ? 'Command' : 'Ctrl'}+K)`} value={query} autoComplete="off"
      aria-controls={visible ? 'app-search-results' : undefined} disabled={busy} onFocus={() => setOpen(true)} onChange={event => { setQuery(event.currentTarget.value); setOpen(true) }} /><span className="dashboard-search-trailing" data-has-query={hasQuery}>
      <kbd className="dashboard-search-shortcut" aria-hidden="true">{searchModifier} K</kbd>
      <button type="button" className="dashboard-search-clear" aria-label="Clear search" aria-hidden={!hasQuery || undefined} tabIndex={hasQuery ? 0 : -1} disabled={!hasQuery || busy}
        onClick={() => { field.current?.focus(); setQuery(''); setOpen(false) }}><Icon name="close" /></button>
    </span></div>
    <span className="dashboard-sr-only" role="status" aria-live="polite" aria-atomic="true">{searchStatus}</span>
    {visible && <div id="app-search-results" className="dashboard-popover dashboard-search-results" aria-label="Search results">
      {catalogKind === 'loading' ? <p>Loading your apps…</p> : catalogKind === 'error' ? <div className="dashboard-search-recovery"><p>Couldn’t load your apps.</p><button type="button" onClick={retry}>Reload apps</button></div> : matches.length === 0 ? <p>No matching apps.</p> : <ul>{matches.map(app => <li key={app.key}>
        <button type="button" disabled={launchBusy} onClick={() => { setOpen(false); launch(app.key) }}><AppMark app={app} /><span>{app.name}</span><Icon name="arrow" /></button>
      </li>)}</ul>}
    </div>}
  </form>
}

function SectionHeader({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="dashboard-section-header"><h2>{title}</h2>{children}</div>
}

function AppCard({ app, busy, active, launch }: { app: PortalApp; busy: boolean; active: boolean; launch: (key: string) => void }) {
  const descriptionId = useId()
  return <button type="button" className="dashboard-app-card dashboard-interactive-card" disabled={busy} onClick={() => launch(app.key)} aria-label={`Open ${app.name}`} aria-describedby={app.description ? descriptionId : undefined}>
    <span className="dashboard-app-cover"><AppMark app={app} /></span>
    <span className="dashboard-app-copy"><span className="dashboard-app-name">{active ? `Opening ${app.name}…` : app.name}</span>{app.description && <span id={descriptionId} className="dashboard-app-description">{app.description}</span>}</span>
  </button>
}
function HistoryCard({ app, busy, launch }: { app: FrequentApp; busy: boolean; launch: (key: string) => void }) {
  const countId = useId(), dateId = useId()
  const visited = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(app.last_visited_at))
  return <button type="button" className="dashboard-history-card dashboard-interactive-card" disabled={busy} onClick={() => launch(app.key)} aria-label={`Open ${app.name}`} aria-describedby={`${countId} ${dateId}`}>
    <AppMark app={app} /><span className="dashboard-app-name">{app.name}</span>
    <span id={countId} className="dashboard-app-description">Opened {app.visit_count} {app.visit_count === 1 ? 'time' : 'times'} through this portal</span>
    <time id={dateId} dateTime={app.last_visited_at} className="dashboard-history-date">{visited}</time>
  </button>
}

function Welcome({ go }: { go: () => void }) {
  const now = new Date(), hour = now.getHours()
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'
  return <section className="dashboard-welcome" aria-labelledby="welcome-heading">
    <div className="dashboard-welcome-copy">
      <p>{new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' }).format(now)}</p>
      <h1 id="welcome-heading">{greeting}!</h1>
      <button type="button" className="dashboard-banner-action" onClick={go}><Icon name="grid" /> View all apps</button>
    </div>
    <img src={portalAsset("/branding/vsph-dashboard-banner.webp")} className="dashboard-banner-art" alt="" width="800" height="286" />
  </section>
}

export default function Dashboard({ session, route, onNavigate, refreshSession, sessionNotice, desktopCollapsed, onDesktopCollapsed,onSaveName,onChangePassword,onEmailChange,onLogoutConfirmed }: {
  session: AuthenticatedSession; route: DashboardRoute; onNavigate: (route: DashboardRoute) => void;
  refreshSession: (message?: string) => void; sessionNotice: string | null; desktopCollapsed: boolean; onDesktopCollapsed: (collapsed: boolean) => void;onSaveName:(name:string)=>Promise<SignInResult>;onChangePassword:(current:string,next:string)=>Promise<SignInResult>;onEmailChange:(email:string,password:string)=>Promise<SignInResult>;onLogoutConfirmed:()=>void
}) {
  const [catalog, setCatalog] = useState<Catalog>({ kind: 'loading' })
  const [revision, setRevision] = useState(0)
  const catalogController = useRef<AbortController | null>(null)
  const [catalogRefresh, setCatalogRefresh] = useState<'idle'|'refreshing'|'failed'>('idle')
  const catalogRefreshRef = useRef<typeof catalogRefresh>('idle')
  const updateCatalogRefresh = useCallback((state:typeof catalogRefresh)=>{
    catalogRefreshRef.current=state
    setCatalogRefresh(state)
  }, [])
  const activeSession = useRef<AuthenticatedSession | null>(null)
  useLayoutEffect(() => {
    activeSession.current = session
    return () => {
      activeSession.current = null
      catalogController.current?.abort()
    }
  }, [session])
  const [notice, setNotice] = useState<string | null>(sessionNotice)
  const [busy, setBusy] = useState<string | null>(null)
  const action = useRef<string | null>(null)
  const [launchChoice,setLaunchChoice]=useState<{key:string;name:string;contexts:LaunchContext[]}|null>(null)
  const launchEpoch=useRef(0),launchTrigger=useRef<HTMLElement|null>(null)
  useLayoutEffect(()=>{launchEpoch.current++;setLaunchChoice(null);return()=>{launchEpoch.current++}},[route,session])
  useEffect(()=>{function abandon(){launchEpoch.current++;setLaunchChoice(null)}function hidden(){if(document.visibilityState==='hidden')abandon()}document.addEventListener('visibilitychange',hidden);window.addEventListener('pagehide',abandon);return()=>{document.removeEventListener('visibilitychange',hidden);window.removeEventListener('pagehide',abandon)}},[])
  const [query, setQuery] = useState('')
  const applePlatform = isApplePlatform()
  const searchModifier = applePlatform ? '⌘' : 'Ctrl'
  const [narrow, setNarrow] = useNarrow(), [mobileOpen, setMobileOpen] = useState(false)
  const isCollapsed = narrow ? !mobileOpen : desktopCollapsed
  const [adminOpen, setAdminOpen] = useState(() => isAdminRoute(route))
  const adminActive = isAdminRoute(route)
  const showAdminLinks = adminOpen && !isCollapsed
  const selectedAdminSection = adminActive ? adminSectionRoute(route) : null
  const toggle = useRef<HTMLButtonElement>(null)
  const sidebar = useRef<HTMLElement>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const pendingSearchFocus = useRef(false)
  const content = useRef<HTMLElement>(null)
  const previousRoute = useRef(route)
  const [focusRevision, setFocusRevision] = useState(0)
  const previousFocusRevision = useRef(0)

  const reload = useCallback(() => {
    // Keep the existing same-account catalog while fetching its replacement.
    // A superseded request must not publish obsolete grants.
    catalogController.current?.abort()
    updateCatalogRefresh('refreshing')
    setCatalog(previous => previous.kind === 'ready' ? previous : { kind: 'loading' })
    setRevision(value => value + 1)
  }, [updateCatalogRefresh])
  useEffect(() => {
    const controller = new AbortController()
    catalogController.current = controller
    void (async () => {
      const apps = await getApps(session.user.id, controller.signal)
      let history: HistoryState
      try {
        const data = await getFrequentApps(session.user.id, controller.signal)
        // History cannot add an application not in the current authorized catalog.
        const names = new Map(apps.map(app => [app.key, app.name]))
        history = { kind: 'ready', apps: data.filter(app => names.has(app.key)).map(app => ({ ...app, name: names.get(app.key)! })) }
      } catch (error) {
        if (isExpired(error) || error instanceof PortalApiError && error.status===403 || error instanceof PortalActorMismatchError || controller.signal.aborted) throw error
        history = { kind: 'error' }
      }
      const current = await getSession(controller.signal)
      if (controller.signal.aborted) return
      if (!samePrincipal(session, current)) { refreshSession(); return }
      setCatalog({ kind: 'ready', apps, history })
      updateCatalogRefresh('idle')
    })().catch(async error => {
      if (controller.signal.aborted) return
      if (isExpired(error) || error instanceof PortalApiError && error.status===403) {
        setCatalog({ kind: 'error' })
        refreshSession()
      } else if (error instanceof PortalActorMismatchError) {
        setCatalog({ kind: 'error' })
        // Do not display another account's response or retry in a loop.
        // If the live session changed, refresh under the new verified principal.
        try {
          const current = await getSession(controller.signal)
          if (!controller.signal.aborted && !samePrincipal(session, current)) refreshSession()
        } catch { /* The existing retry action remains available. */ }
      } else {
        // A transport failure alone is not sign-out. Keep last verified cards
        // (including any denied-key removal), but block launches until retry.
        setCatalog(previous => previous.kind==='ready'?previous:{kind:'error'})
      }
      if(!controller.signal.aborted)updateCatalogRefresh('failed')
    })
    return () => controller.abort()
  }, [revision, refreshSession, session, updateCatalogRefresh])
  useEffect(() => {
    if (previousRoute.current !== route || previousFocusRevision.current !== focusRevision) {
      content.current?.focus({ preventScroll: true })
      window.scrollTo({ top: 0, behavior: 'instant' })
      previousRoute.current = route
      previousFocusRevision.current = focusRevision
    }
  }, [route, focusRevision])
  useEffect(() => {
    if (!narrow) setMobileOpen(false)
  }, [narrow])
  useEffect(() => {
    if (isAdminRoute(route)) setAdminOpen(true)
  }, [route])
  const toggleAdministration = useCallback(() => {
    if (isCollapsed) {
      setAdminOpen(true)
      if (narrow) setMobileOpen(true)
      else onDesktopCollapsed(false)
      return
    }
    setAdminOpen(value => !value)
  }, [isCollapsed, narrow, onDesktopCollapsed])
  const toggleSidebar = useCallback(() => {
    if (!isCollapsed) {
      pendingSearchFocus.current = false
      toggle.current?.focus()
    }
    if (narrow) { toggle.current?.focus(); setMobileOpen(value => !value) }
    else onDesktopCollapsed(!desktopCollapsed)
  }, [isCollapsed, narrow, desktopCollapsed, onDesktopCollapsed])
  const openSearch = useCallback(() => {
    // The media-query change event can arrive after a keyboard shortcut.
    // Reconcile the actual breakpoint before opening the appropriate sidebar.
    const currentNarrow = window.matchMedia(narrowQuery).matches
    if (currentNarrow === narrow && !isCollapsed) { searchInput.current?.focus(); return }
    pendingSearchFocus.current = true
    setNarrow(currentNarrow)
    if (currentNarrow) setMobileOpen(true)
    else onDesktopCollapsed(false)
  }, [isCollapsed, narrow, onDesktopCollapsed, setNarrow])
  useLayoutEffect(() => {
    if (!isCollapsed && pendingSearchFocus.current) {
      pendingSearchFocus.current = false
      searchInput.current?.focus()
    }
  }, [isCollapsed, narrow])
  useEffect(() => {
    function key(event: globalThis.KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || document.querySelector('dialog[open]')) return
      if (event.ctrlKey && !event.altKey && !event.metaKey && event.shiftKey && event.key.toLowerCase() === 's') { event.preventDefault(); toggleSidebar(); return }
      if (((event.ctrlKey && !event.metaKey) || (applePlatform && event.metaKey && !event.ctrlKey)) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k') { event.preventDefault(); openSearch(); return }
      if (!narrow || !mobileOpen) return
      if (event.key === 'Escape') { event.preventDefault(); setMobileOpen(false); toggle.current?.focus(); return }
      if (event.key === 'Tab') {
        const nodes = Array.from(sidebar.current?.querySelectorAll<HTMLElement>('a[href],button:not([disabled]),input:not([disabled])') ?? []).filter(el => el.tabIndex >= 0 && el.getClientRects().length > 0 && !el.closest('[inert],[aria-hidden="true"]'))
        if (!nodes.length) return
        const active = document.activeElement
        if (event.shiftKey && active === nodes[0]) { event.preventDefault(); nodes[nodes.length - 1].focus() }
        else if (!event.shiftKey && active === nodes[nodes.length - 1]) { event.preventDefault(); nodes[0].focus() }
      }
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [narrow, mobileOpen, openSearch, toggleSidebar, applePlatform])

  function go(next: DashboardRoute, retainQuery = false) {
    launchEpoch.current++;setLaunchChoice(null)
    if (!retainQuery) setQuery('')
    setMobileOpen(false)
    onNavigate(next)
    setFocusRevision(value => value + 1)
  }
  async function launch(key: string,chosen?:number) {
    if (catalogRefreshRef.current!=='idle' || action.current || catalog.kind !== 'ready' || !catalog.apps.some(app => app.key === key)) return
    const epoch=launchEpoch.current
    if(chosen===undefined)launchTrigger.current=document.activeElement instanceof HTMLElement?document.activeElement:null
    action.current = key;setBusy(key);setNotice(null);setLaunchChoice(null)
    const active=()=>activeSession.current===session
    const stillCurrent=()=>active()&&launchEpoch.current===epoch&&document.visibilityState==='visible'
    function invalidated(){if(active())refreshSession()}
    let submittedContext=false
    try {
      let current=await getSession()
      if(!samePrincipal(session,current)){invalidated();return}
      if(!stillCurrent())return
      const contexts=await getLaunchContexts(key,current.user.id)
      current=await getSession()
      if(!samePrincipal(session,current)){invalidated();return}
      if(!stillCurrent())return
      let organizationId:number|undefined
      if(contexts.mode==='sso'){
        if(!contexts.contexts.length){setNotice('No organization connection is available for this app. Contact your organization’s administrator.');return}
        if(chosen!==undefined){
          if(!contexts.contexts.some(context=>context.organization_id===chosen)){setNotice('This organization connection is no longer available. Try again.');return}
          organizationId=chosen
        }else if(contexts.contexts.length>1){
          setMobileOpen(false)
          setLaunchChoice({key,name:catalog.apps.find(app=>app.key===key)!.name,contexts:contexts.contexts})
          return
        }else organizationId=contexts.contexts[0].organization_id
      }else if(chosen!==undefined){setNotice('This app’s connection changed. Try again.');return}
      if(!stillCurrent())return
      submittedContext=organizationId!==undefined
      const url=await launchApp(key,current.csrf_token,organizationId)
      const confirmed=await getSession()
      if(!samePrincipal(session,confirmed)){invalidated();return}
      if(stillCurrent())window.location.assign(url)
    }catch(error){
      if(isExpired(error)||(error instanceof PortalApiError&&error.status===403)||error instanceof PortalActorMismatchError)invalidated()
      else if(active()&&error instanceof PortalApiError&&error.status===404){
        // A denied grant (or outdated SSO organization binding) is not logout.
        // Withdraw only the denied result until fresh policy confirms availability.
        setCatalog(previous=>previous.kind!=='ready'?previous:{
          ...previous,apps:previous.apps.filter(app=>app.key!==key),
          history:previous.history.kind==='ready'?{kind:'ready',apps:previous.history.apps.filter(app=>app.key!==key)}:previous.history,
        })
        if(stillCurrent())setNotice(submittedContext?'This app or organization connection is no longer available. Try again.':'This app is no longer available to your account.')
        reload()
      }else if(stillCurrent()){
        setNotice(error instanceof PortalApiError&&error.code==='sso_mapping_required'?'No organization connection is available for this app. Contact your organization’s administrator.':error instanceof PortalApiError&&error.code==='sso_context_required'?'This app now requires an organization choice. Try again.':'Couldn’t open the app. Try again.');reload()
      }
    }finally{action.current=null;setBusy(null)}
  }
  async function logout() {
    if (action.current) return
    catalogController.current?.abort()
    action.current = 'logout'; setBusy('logout'); setNotice(null); setCatalog({ kind: 'loading' }); setQuery('')
    try {
      await signOut(session.csrf_token)
      // A confirmed logout may change browser cookies even if this view was abandoned.
      onLogoutConfirmed()
    }
    catch (error) {
      if(activeSession.current!==session)return
      if (isExpired(error)) refreshSession()
      else if (error instanceof PortalApiError && error.status === 403) refreshSession('Couldn’t verify logout. Try again.')
      else { setNotice('Couldn’t log out. Try again.'); reload() }
    } finally { action.current = null; setBusy(null) }
  }

  const authorized = catalog.kind === 'ready' && busy !== 'logout' ? catalog.apps : []
  const matches = authorized.filter(app => `${app.name} ${app.key} ${app.description ?? ''}`.toLowerCase().includes(query.trim().toLowerCase()))
  const history = catalog.kind === 'ready' && busy !== 'logout' ? catalog.history : null
  const recent = history?.kind === 'ready' ? [...history.apps].sort((a,b) => Date.parse(b.last_visited_at) - Date.parse(a.last_visited_at) || a.key.localeCompare(b.key)) : []
  const isBusy = busy !== null||launchChoice!==null
  const launchBusy=isBusy||catalogRefresh!=='idle'
  const launchStatus = busy && busy !== 'logout' ? `Opening ${authorized.find(app => app.key === busy)?.name ?? 'app'}…` : ''
  function historyBody(items: FrequentApp[]) {
    if (catalog.kind === 'error') return <div className="dashboard-empty" role="alert">Couldn’t load your activity. <button className="text-action" type="button" onClick={reload}>Reload activity</button></div>
    if (!history || catalog.kind !== 'ready') return <p className="dashboard-empty" role="status">Loading your activity…</p>
    if (history.kind === 'error') return <div className="dashboard-empty" role="alert">Couldn’t load your activity. <button className="text-action" type="button" onClick={reload}>Reload activity</button></div>
    if (!items.length) return <p className="dashboard-empty">Apps you open through this portal will appear here.</p>
    return <div className="dashboard-history-grid">{items.map(app => <HistoryCard key={app.key} app={app} busy={launchBusy} launch={key => void launch(key)} />)}</div>
  }
  function appBody(items: PortalApp[], searched = false) {
    if (catalog.kind === 'loading') return <p className="dashboard-empty" role="status">Loading your apps…</p>
    if (catalog.kind === 'error') return <div className="dashboard-empty" role="alert">Couldn’t load your apps. <button className="text-action" type="button" onClick={reload}>Reload apps</button></div>
    if (!items.length) return <p className="dashboard-empty">{searched ? 'No matching apps.' : 'No apps are available to this account. Contact your organization’s administrator if you need access.'}</p>
    return <div className="dashboard-app-grid">{items.map(app => <AppCard key={app.key} app={app} busy={launchBusy} active={busy === app.key} launch={key => void launch(key)} />)}</div>
  }

  return <div className="dashboard-shell" data-collapsed={isCollapsed} data-narrow={narrow}>
    <a className="dashboard-skip-link" href="#dashboard-main" tabIndex={narrow && mobileOpen ? -1 : undefined} onClick={event => { event.preventDefault(); content.current?.focus(); content.current?.scrollIntoView({ block: 'start' }) }}>Skip to content</a>
    <span className="dashboard-sr-only" role="status" aria-live="polite" aria-atomic="true">{launchStatus}</span>
    {narrow && mobileOpen && <button className="dashboard-scrim" type="button" tabIndex={-1} aria-label="Close sidebar" onClick={() => { setMobileOpen(false); toggle.current?.focus() }} />}
    <aside ref={sidebar} className="dashboard-sidebar" id="dashboard-sidebar" aria-label="Portal navigation" role={narrow && mobileOpen ? 'dialog' : undefined} aria-modal={narrow && mobileOpen || undefined}>
      <div className="dashboard-brand-band">
        <a className="dashboard-brand" aria-label="VSPH home" href={portalHref("/dashboard")} tabIndex={isCollapsed ? -1 : undefined} aria-hidden={isCollapsed || undefined} onClick={event => localNavigation(event, () => go('/dashboard'))}><img src={portalAsset("/branding/vsph-logo.svg")} alt="VSPH" width="124" height="48" /></a>
        <button ref={toggle} className="dashboard-icon-button dashboard-sidebar-toggle" type="button" data-rail={isCollapsed} aria-label={isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'} title={`${isCollapsed ? 'Expand' : 'Collapse'} sidebar (Ctrl+Shift+S)`} aria-expanded={!isCollapsed} aria-controls="dashboard-sidebar" onClick={toggleSidebar}>
          <Icon name={isCollapsed ? 'panelExpand' : 'panel'} className="dashboard-toggle-panel" />
          {isCollapsed && <img className="dashboard-toggle-mark" src={portalAsset("/branding/vsph-mark.svg")} alt="" width="20" height="20" />}
        </button>
      </div>
      <div className="dashboard-search-slot">
        {isCollapsed
          ? <button className="dashboard-icon-button dashboard-rail-search" type="button" title={`Search apps (${applePlatform ? 'Command' : 'Ctrl'}+K)`} aria-label="Search apps" disabled={isBusy} onClick={openSearch}><Icon name="search" /></button>
          : <AppSearch query={query} setQuery={setQuery} matches={matches} catalogKind={catalog.kind} busy={isBusy} launchBusy={launchBusy} showAll={() => go('/apps', true)} launch={key => void launch(key)} field={searchInput} retry={reload} searchModifier={searchModifier} />}
      </div>
      <nav className="dashboard-nav-scroll" aria-label="Main navigation">
        <div className="dashboard-nav-appgroup dashboard-general-group"><p className="dashboard-nav-heading dashboard-general-heading"><span className="dashboard-heading-label">General</span><span className="dashboard-general-divider" aria-hidden="true" /></p><ul className="dashboard-nav-group">{navigation.map(item => {
          const active = route === item.route
          return <li key={item.route}><a href={portalHref(item.route)} className="dashboard-nav-row" aria-current={active?'page':undefined} aria-label={item.name} title={isCollapsed ? item.name : undefined} onClick={event => localNavigation(event, () => go(item.route))}><Icon name={item.icon} active={active} /><span className="dashboard-nav-label">{item.name}</span></a></li>
        })}
        {session.user.role === 'superadmin' && <li className="dashboard-admin-group">
          <button className="dashboard-nav-row dashboard-nav-app dashboard-admin-toggle" type="button" data-active={adminActive} aria-label="Administration" title={isCollapsed ? 'Administration' : undefined} aria-expanded={showAdminLinks} aria-controls="dashboard-admin-links" onClick={toggleAdministration}>
            <Icon name="administration" active={adminActive} /><span className="dashboard-nav-label">Administration</span><Icon name="chevron" className="dashboard-nav-trailing" />
          </button>
          <div className="dashboard-admin-links" id="dashboard-admin-links" data-open={showAdminLinks} inert={!showAdminLinks} aria-hidden={!showAdminLinks || undefined}>
            <ul className="dashboard-nav-group dashboard-admin-inner">{administrationNavigation.map(item => <li key={item.route}><a className="dashboard-nav-row dashboard-admin-child" href={portalHref(item.route)} aria-current={route === item.route ? 'page' : selectedAdminSection === item.route ? 'location' : undefined} onClick={event => localNavigation(event, () => go(item.route))}><span className="dashboard-nav-label">{item.name}</span></a></li>)}</ul>
          </div>
        </li>}
        {session.user.role==='superadmin'&&<li><a href={portalHref(AUDIT_LOG_PATH)} className="dashboard-nav-row" aria-current={route===AUDIT_LOG_PATH?'page':undefined} aria-label="Audit log" title={isCollapsed?'Audit log':undefined} onClick={event=>localNavigation(event,()=>go(AUDIT_LOG_PATH))}><Icon name="audit" active={route===AUDIT_LOG_PATH}/><span className="dashboard-nav-label">Audit log</span></a></li>}
        </ul></div>
        {authorized.length > 0 && <div className="dashboard-nav-applications" inert={isCollapsed} aria-hidden={isCollapsed || undefined}><div className="dashboard-nav-appgroup dashboard-applications-inner"><p className="dashboard-nav-heading">Applications</p><ul className="dashboard-nav-group">{authorized.map(app => <li key={app.key}>
          <button type="button" className="dashboard-nav-row dashboard-nav-app" disabled={launchBusy} aria-label={`Open ${app.name}`} title={isCollapsed ? app.name : undefined} onClick={() => void launch(app.key)}><AppMark app={app} /><span className="dashboard-nav-label">{app.name}</span><Icon name="chevron" className="dashboard-nav-trailing" /></button>
        </li>)}</ul></div></div>}
      </nav>
      <footer className="dashboard-sidebar-footer"><AccountMenu userId={session.user.id} displayName={session.user.display_name ?? session.user.email} disabled={isBusy} profile={() => go('/profile')} logout={() => void logout()} /></footer>
    </aside>
    <main id="dashboard-main" className="dashboard-content" ref={content} tabIndex={-1} inert={narrow && mobileOpen}>
      {notice && <p className="dashboard-notice" role="alert">{notice}</p>}
      {catalogRefresh==='failed'&&catalog.kind==='ready'&&<p className="dashboard-notice" role="alert">Couldn’t refresh your apps. <button className="text-action" type="button" onClick={reload}>Reload apps</button></p>}
      {busy === 'logout' && <p role="status">Logging out…</p>}
      {busy !== 'logout' && (route === '/dashboard' ? <>
        <Welcome go={() => go('/apps')} />
        <section className="dashboard-section" aria-label="Your apps"><SectionHeader title="Your apps"><a className="dashboard-show-all" href={portalHref("/apps")} onClick={event => localNavigation(event, () => go('/apps'))}>Show all <span className="dashboard-show-all-icon"><Icon name="chevron" /></span></a></SectionHeader>{appBody(authorized)}</section>
        <section className="dashboard-section" aria-label="Frequently visited"><SectionHeader title="Frequently visited" />{historyBody(history?.kind === 'ready' ? history.apps : [])}</section>
      </> : route === '/apps' ? <section className="dashboard-page" aria-labelledby="all-apps-heading"><h1 id="all-apps-heading">All apps</h1>{query.trim() && <div className="dashboard-filter-bar"><p className="dashboard-page-description">Results for “{query.trim()}”</p><button type="button" className="text-action" onClick={() => { setQuery(''); setFocusRevision(value => value + 1) }}>Clear search</button></div>}{appBody(matches, Boolean(query.trim()))}</section> : route === '/recent' ? <section className="dashboard-page" aria-labelledby="recent-heading"><h1 id="recent-heading">Recent</h1><p className="dashboard-page-description">Apps you have opened through this portal, most recent first.</p>{historyBody(recent)}</section> : route === '/settings' ? <SettingsPage searchModifier={searchModifier} /> : route===AUDIT_LOG_PATH && session.user.role==='superadmin' ? <DeferredPage key="audit" label="audit log"><AuditLog session={session} refreshSession={refreshSession}/></DeferredPage> : isAdminRoute(route) && session.user.role==='superadmin' ? <DeferredPage key="administration" label="administration"><Administration session={session} route={route} navigate={go} refreshSession={refreshSession} reloadCatalog={reload} /></DeferredPage> : <ProfilePage session={session} onSaveName={onSaveName} onChangePassword={onChangePassword} onEmailChange={onEmailChange}/>)}
    </main>
    {launchChoice&&<LaunchContextDialog appName={launchChoice.name} contexts={launchChoice.contexts} returnFocus={launchTrigger.current} onClose={()=>setLaunchChoice(null)} onChoose={id=>void launch(launchChoice.key,id)}/>}
  </div>
}
