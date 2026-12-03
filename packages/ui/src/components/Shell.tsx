import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import { Link, NavLink, Navigate, Outlet, useLocation, useNavigate } from 'react-router'

import { useAccount, useTheme } from '../api/resources/account.ts'
import { useLogOut, useSession } from '../api/resources/session.ts'
import { initialsOf } from '../lib/names.ts'
import type { ThemePreference } from '../lib/theme.ts'
import { ONBOARDING_RERUN_ENTRY } from '../pages/onboarding/onboardingRerun.ts'
import { useNavItems, useUserMenuItems } from '../registry/context.ts'
import type { NavItem } from '../registry/contributions.ts'
import { useVisibleNavItems } from '../registry/visibleNav.ts'
import { AiDrawerLauncher, AiDrawerPanel, AiDrawerProvider } from './AiDrawer.tsx'
import { useRestorePersonIntake } from './personIntakeTask.tsx'
import { ErrorBoundary } from './ErrorBoundary.tsx'
import { WorkspaceSwitcher } from './WorkspaceSwitcher.tsx'

/**
 * Sidebar, header, and the outlet every page renders into.
 *
 * Core numbers its nav items in hundreds so a module can land between two of
 * them without core renumbering, which is the contract `contributions.ts`
 * documents; a core entry added later slots at an intermediate value for the
 * same reason. The list is short because it holds what is ported: the mockup's
 * other entries arrive with the features behind them.
 */
const CORE_ADMIN_NAV: readonly NavItem[] = [
  { id: 'workspace', label: 'Workspace', to: '/admin/workspace', order: 100 },
  { id: 'team', label: 'Team', to: '/admin/team', order: 200 },
  { id: 'fields', label: 'Fields', to: '/admin/fields', order: 250 },
  { id: 'privacy', label: 'Privacy', to: '/admin/privacy', order: 275 },
  { id: 'data', label: 'Data', to: '/admin/data', order: 300 },
  { id: 'api-keys', label: 'API keys', to: '/admin/api-keys', order: 350 },
  { id: 'webhooks', label: 'Webhooks', to: '/admin/webhooks', order: 400 },
  { id: 'ai', label: 'AI', to: '/admin/ai', order: 500 },
  { id: 'modules', label: 'Modules', to: '/admin/modules', order: 600 },
]

const CORE_NAV: readonly NavItem[] = [
  { id: 'dashboard', label: 'Dashboard', to: '/dashboard', order: 50 },
  { id: 'people', label: 'People', to: '/people', order: 100 },
  { id: 'hiring', label: 'Hiring', to: '/hiring', order: 150 },
  { id: 'companies', label: 'Companies', to: '/companies', order: 200 },
  { id: 'enquiries', label: 'Enquiries', to: '/enquiries', order: 250 },
  { id: 'deals', label: 'Deals', to: '/deals', order: 300 },
  { id: 'opportunities', label: 'Opportunities', to: '/opportunities', order: 350 },
  { id: 'fundraising', label: 'Fundraising', to: '/fundraising', order: 360 },
  { id: 'events', label: 'Events', to: '/events', order: 370 },
  { id: 'partnerships', label: 'Partnerships', to: '/partnerships', order: 375 },
  { id: 'lists', label: 'Lists', to: '/lists', order: 378 },
  { id: 'forms', label: 'Forms', to: '/forms', order: 380 },
  { id: 'bulk-jobs', label: 'Bulk jobs', to: '/bulk-jobs', order: 385 },
  { id: 'handbook', label: 'Handbook', to: '/handbook', order: 390 },
  { id: 'planning', label: 'Planning', to: '/planning', order: 400 },
  { id: 'decisions', label: 'Decisions', to: '/decisions', order: 500 },
]

/**
 * `nav.primary` is one flat slot; the shell renders it as visual
 * groups: an unheaded top section, an unheaded directory pair (People,
 * Companies), a headed "CRM" section for pipeline objects, then a headed
 * "Tools" section for Lists, Forms and Bulk jobs. Presentation only — it stays here rather
 * than becoming extra slots.
 */
const TOP_LEVEL_NAV_IDS: ReadonlySet<string> = new Set(['dashboard', 'handbook', 'planning', 'decisions'])
const DIRECTORY_NAV_IDS: ReadonlySet<string> = new Set(['people', 'companies'])
const TOOLS_NAV_IDS: ReadonlySet<string> = new Set(['lists', 'forms', 'bulk-jobs'])

const ADMIN_ENTRY_PATH = '/admin/workspace'
const AI_ENTRY_PATH = '/ai'

function isAdminRoute(pathname: string): boolean {
  return pathname.startsWith('/admin/')
}

function linkClass({ isActive }: { isActive: boolean }): string {
  return [
    'block rounded-md px-2 py-1 text-[13px] transition-colors duration-100',
    isActive
      ? 'bg-sidebar-active font-medium text-sidebar-ink'
      : 'text-sidebar-muted hover:bg-sidebar-hover hover:text-sidebar-ink',
  ].join(' ')
}

const THEME_CYCLE: Readonly<Record<ThemePreference, ThemePreference>> = {
  system: 'light',
  light: 'dark',
  dark: 'system',
}

const THEME_LABELS: Readonly<Record<ThemePreference, string>> = {
  system: 'System',
  light: 'Light',
  dark: 'Dark',
}

export function Shell(): React.JSX.Element {
  // The drawer's state sits here, above the routed outlet, so an AI task
  // survives a route change.
  return (
    <AiDrawerProvider>
      <ShellLayout />
    </AiDrawerProvider>
  )
}

/**
 * The class every user-menu row shares. Contributed rows receive it too, so a
 * module's item cannot drift from core's look.
 */
const USER_MENU_ITEM_CLASS =
  'block w-full px-3 py-1.5 text-left text-[13px] text-ink hover:bg-surface-sunken'

function ShellLayout(): React.JSX.Element {
  // A reload finds a person-intake run this tab started, and shows it in the
  // header with the drawer closed.
  useRestorePersonIntake()
  const navigate = useNavigate()
  const location = useLocation()
  const { account } = useAccount()
  const logOut = useLogOut()
  const moduleNav = useNavItems('primary')
  const moduleAdminNav = useNavItems('admin')
  const moduleUserMenu = useUserMenuItems()
  const [menuOpen, setMenuOpen] = useState(false)
  const closeMenu = useCallback((): void => {
    setMenuOpen(false)
  }, [])
  // Below `md` the sidebar is an off-canvas drawer; from `md` up it is always
  // shown and this flag has no effect.
  const [navOpen, setNavOpen] = useState(false)
  // The same preference the account page writes, so this button and that page
  // cannot disagree about which theme the account is on.
  const { theme, setTheme } = useTheme()
  const menuRef = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')

  useEffect(() => {
    if (!menuOpen) {
      return
    }

    function onPointerDown(event: MouseEvent): void {
      if (menuRef.current?.contains(event.target as Node) !== true) {
        setMenuOpen(false)
      }
    }

    function onKeyDown(event: KeyboardEvent): void {
      if (event.key === 'Escape') {
        setMenuOpen(false)
      }
    }

    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)

    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [menuOpen])

  useEffect(() => {
    if (!navOpen) {
      return
    }

    function onKeyDown(event: KeyboardEvent): void {
      if (event.key === 'Escape') {
        setNavOpen(false)
      }
    }

    document.addEventListener('keydown', onKeyDown)

    return () => {
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [navOpen])

  const navItems = useVisibleNavItems(CORE_NAV, moduleNav)
  const topLevelItems = navItems.filter((item) => TOP_LEVEL_NAV_IDS.has(item.id))
  const nonTopLevelItems = navItems.filter((item) => !TOP_LEVEL_NAV_IDS.has(item.id))
  const directoryItems = nonTopLevelItems.filter((item) => DIRECTORY_NAV_IDS.has(item.id))
  const toolsItems = nonTopLevelItems.filter((item) => TOOLS_NAV_IDS.has(item.id))
  const crmItems = nonTopLevelItems.filter(
    (item) => !DIRECTORY_NAV_IDS.has(item.id) && !TOOLS_NAV_IDS.has(item.id),
  )
  const adminItems = useVisibleNavItems(CORE_ADMIN_NAV, moduleAdminNav)
  // Admin is for owners and admins. A member gets no link to it, and an admin
  // address sends a member back to the dashboard. The check is on the path, so
  // an admin page that a module adds is covered too. The API refuses the same
  // work on its own; this only keeps a member off pages that cannot work.
  const { session } = useSession()
  const isAdmin = session?.role === 'owner' || session?.role === 'admin'
  const onAdminRoute = isAdminRoute(location.pathname)
  const inAdminNav = onAdminRoute && isAdmin

  return (
    <div className="flex min-h-screen bg-surface">
      {navOpen && (
        <div
          aria-hidden
          className="fixed inset-0 z-40 bg-black/40 md:hidden"
          onClick={() => {
            setNavOpen(false)
          }}
        />
      )}
      <aside
        id="shell-nav"
        className={[
          'fixed inset-y-0 left-0 z-40 flex w-[240px] shrink-0 flex-col border-r border-sidebar-border bg-sidebar transition-transform duration-150 md:static md:w-[200px] md:translate-x-0',
          navOpen ? 'translate-x-0' : '-translate-x-full',
        ].join(' ')}
      >
        <div className="flex items-center justify-between px-3 py-4">
          <NavLink to="/dashboard" className="group block px-2">
            <div className="text-[15px] font-semibold tracking-tight text-sidebar-ink transition-opacity group-hover:opacity-80">
              Kelpie
            </div>
          </NavLink>
          <button
            type="button"
            aria-label="Close navigation"
            onClick={() => {
              setNavOpen(false)
            }}
            className="rounded-md px-2 py-1 text-[12px] text-sidebar-muted transition hover:bg-sidebar-hover hover:text-sidebar-ink md:hidden"
          >
            Close
          </button>
        </div>

        {/* A tap on any link closes the drawer, including a tap on the link
            for the page already open, which does not change the route. */}
        <nav
          className="flex flex-1 flex-col gap-5 overflow-y-auto px-2 pb-4"
          onClick={(event) => {
            if (event.target instanceof Element && event.target.closest('a') !== null) {
              setNavOpen(false)
            }
          }}
        >
          {inAdminNav ? (
            <>
              <Link
                to="/dashboard"
                className="inline-flex px-2 text-[12px] font-medium text-sidebar-muted transition-colors hover:text-sidebar-ink"
              >
                ← Back
              </Link>

              <div>
                <div className="mb-1 px-2 text-[11px] text-sidebar-muted">Admin</div>
                <div className="flex flex-col gap-0.5">
                  {adminItems.map((item) => (
                    <NavLink key={item.id} to={item.to} className={linkClass}>
                      {item.label}
                    </NavLink>
                  ))}
                </div>
              </div>
            </>
          ) : (
            <>
              <div className="flex flex-col gap-0.5">
                {topLevelItems.map((item) => (
                  <NavLink key={item.id} to={item.to} className={linkClass}>
                    {item.label}
                  </NavLink>
                ))}
              </div>

              {directoryItems.length > 0 && (
                <div className="flex flex-col gap-0.5">
                  {directoryItems.map((item) => (
                    <NavLink key={item.id} to={item.to} className={linkClass}>
                      {item.label}
                    </NavLink>
                  ))}
                </div>
              )}

              {crmItems.length > 0 && (
                <div>
                  <div className="mb-1 px-2 text-[11px] text-sidebar-muted">CRM</div>
                  <div className="flex flex-col gap-0.5">
                    {crmItems.map((item) => (
                      <NavLink key={item.id} to={item.to} className={linkClass}>
                        {item.label}
                      </NavLink>
                    ))}
                  </div>
                </div>
              )}

              {toolsItems.length > 0 && (
                <div>
                  <div className="mb-1 px-2 text-[11px] text-sidebar-muted">Tools</div>
                  <div className="flex flex-col gap-0.5">
                    {toolsItems.map((item) => (
                      <NavLink key={item.id} to={item.to} className={linkClass}>
                        {item.label}
                      </NavLink>
                    ))}
                  </div>
                </div>
              )}

              {/* AI is how a member connects an agent, so every member gets
                  the link. Admin is for owners and admins. */}
              <div className="flex flex-col gap-0.5">
                {isAdmin && (
                  <NavLink to={ADMIN_ENTRY_PATH} className={linkClass}>
                    Admin
                  </NavLink>
                )}
                <NavLink to={AI_ENTRY_PATH} className={linkClass}>
                  AI
                </NavLink>
              </div>
            </>
          )}
        </nav>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-11 items-center gap-2 border-b border-border px-3 sm:gap-3 md:px-5">
          <button
            type="button"
            aria-label="Open navigation"
            aria-controls="shell-nav"
            aria-expanded={navOpen}
            onClick={() => {
              setNavOpen(true)
            }}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-ink-muted transition hover:bg-surface-sunken hover:text-ink md:hidden"
          >
            <svg viewBox="0 0 16 16" aria-hidden className="h-4 w-4">
              <path d="M2 4h12M2 8h12M2 12h12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
          <form
            className="min-w-0 flex-1"
            onSubmit={(event) => {
              event.preventDefault()
              const term = query.trim()

              if (term.length === 0) {
                return
              }

              void navigate(`/search?q=${encodeURIComponent(term)}`)
            }}
          >
            <input
              value={query}
              onChange={(event) => {
                setQuery(event.target.value)
              }}
              aria-label="Search"
              placeholder="Search…"
              className="w-full max-w-sm rounded-md border border-transparent bg-surface-sunken px-2.5 py-1 text-[13px] text-ink outline-none transition placeholder:text-ink-faint focus:border-border focus:bg-surface-raised"
            />
          </form>
          <AiDrawerLauncher />
          <button
            type="button"
            onClick={() => {
              setTheme(THEME_CYCLE[theme])
            }}
            title={`Theme: ${THEME_LABELS[theme]}`}
            className="rounded-md px-2 py-1 text-[12px] text-ink-muted transition hover:bg-surface-sunken hover:text-ink"
          >
            {THEME_LABELS[theme]}
          </button>
          <WorkspaceSwitcher />
          <div className="relative" ref={menuRef}>
            <button
              type="button"
              onClick={() => {
                setMenuOpen((current) => !current)
              }}
              aria-expanded={menuOpen}
              aria-haspopup="menu"
              className="flex h-7 w-7 items-center justify-center rounded-full bg-accent text-[10px] font-semibold text-accent-fg transition hover:bg-accent-hover"
              title={account?.name ?? 'Account'}
            >
              {account === undefined ? '?' : initialsOf(account.name)}
            </button>
            {menuOpen && (
              <div
                role="menu"
                className="absolute right-0 z-20 mt-1.5 w-56 overflow-hidden rounded-md border border-border bg-surface-raised py-1"
              >
                <div className="border-b border-border px-3 py-2">
                  <div className="truncate text-[13px] font-medium text-ink">
                    {account?.name ?? 'Loading…'}
                  </div>
                  <div className="truncate font-mono text-[11px] text-ink-faint">
                    {account?.email ?? ''}
                  </div>
                </div>
                <NavLink
                  to="/account/profile"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false)
                  }}
                  className="block px-3 py-1.5 text-left text-[13px] text-ink hover:bg-surface-sunken"
                >
                  Account settings
                </NavLink>
                <NavLink
                  to="/account/preferences"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false)
                  }}
                  className="block px-3 py-1.5 text-left text-[13px] text-ink hover:bg-surface-sunken"
                >
                  Preferences
                </NavLink>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false)
                    void navigate(ONBOARDING_RERUN_ENTRY)
                  }}
                  className={USER_MENU_ITEM_CLASS}
                >
                  Rerun onboarding wizard
                </button>
                {moduleUserMenu.map((item) => (
                  <Fragment key={item.id}>
                    {item.render({ close: closeMenu, itemClassName: USER_MENU_ITEM_CLASS })}
                  </Fragment>
                ))}
                <button
                  type="button"
                  role="menuitem"
                  disabled={logOut.isPending}
                  onClick={() => {
                    setMenuOpen(false)
                    logOut
                      .runAsync()
                      .catch(() => undefined)
                      .finally(() => {
                        void navigate('/login', { replace: true })
                      })
                  }}
                  className={`${USER_MENU_ITEM_CLASS} border-t border-border`}
                >
                  Sign out
                </button>
              </div>
            )}
          </div>
        </header>

        <div className="flex min-h-0 flex-1">
          <main className="min-w-0 flex-1 overflow-auto px-4 py-5 md:px-5">
            {/* Keyed on the path so navigating away from a crashed page remounts
                the boundary instead of leaving it stuck showing the old error. */}
            <ErrorBoundary key={location.pathname}>
              {/* Nothing shows on an admin address until the role is known. */}
              {!onAdminRoute || isAdmin ? (
                <Outlet />
              ) : session === undefined ? null : (
                <Navigate to="/dashboard" replace />
              )}
            </ErrorBoundary>
          </main>
          {/* Outside the route boundary, so a page that throws does not take a
              running AI task with it. */}
          <AiDrawerPanel />
        </div>
      </div>
    </div>
  )
}
