import { QueryClient } from '@tanstack/react-query'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useSearchParams } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'

import { ApiProvider } from '../api/ApiProvider.tsx'
import type { ApiClient } from '../api/client.ts'
import { UiExtensionProvider } from '../registry/UiExtensionProvider.tsx'
import { registerUiModules } from '../registry/registry.ts'
import type { UiModule } from '../registry/registry.ts'
import { stubClient } from '../testing/stubClient.ts'
import { Shell } from './Shell.tsx'

afterEach(cleanup)

/**
 * The shell sidebar swaps between the main app menu and the admin menu based on
 * the current route. These cover both modes and the back link that returns to
 * the main menu.
 */

const SESSION = {
  user_id: 'usr_1',
  session_id: 'ses_1',
  workspace_id: 'ws_1',
  role: 'owner',
  email_verified: true,
}

const ACCOUNT = {
  id: 'usr_1',
  email: 'ada@example.com',
  name: 'Ada Lovelace',
  email_verified: true,
}

const PREFERENCES = {
  timezone: 'UTC',
  theme: 'system',
  email_digest: true,
  mention_emails: true,
  product_updates: true,
  list_views: {},
}

function shellClient(role: string): ApiClient {
  return stubClient({
    get: (path) => {
      if (path === '/auth/me') {
        return { ...SESSION, role }
      }

      if (path === '/account') {
        return ACCOUNT
      }

      if (path === '/account/preferences') {
        return PREFERENCES
      }

      throw new Error(`Unexpected get ${path}`)
    },
    list: (path) => {
      if (path === '/workspaces/ws_1/modules') {
        return { items: [], nextCursor: null }
      }

      if (path === '/auth/workspaces') {
        return {
          items: [
            {
              id: 'ws_1',
              name: 'Acme Labs',
              timezone: 'UTC',
              role: 'owner',
            },
            {
              id: 'ws_2',
              name: 'Globex',
              timezone: 'UTC',
              role: 'member',
            },
          ],
          nextCursor: null,
        }
      }

      throw new Error(`Unexpected list ${path}`)
    },
    post: (path, body) => {
      if (path === '/auth/workspace') {
        const record = body !== null && typeof body === 'object' ? (body as Record<string, unknown>) : {}

        return {
          user_id: SESSION.user_id,
          session_id: SESSION.session_id,
          workspace_id: record.workspace_id,
          role: 'member',
          email_verified: true,
        }
      }

      throw new Error(`Unexpected post ${path}`)
    },
  })
}

function sidebarLinkLabels(): readonly string[] {
  const nav = document.querySelector('aside nav')

  if (nav === null) {
    throw new Error('sidebar nav not found')
  }

  return Array.from(nav.querySelectorAll('a')).map((link) => link.textContent ?? '')
}

/** Which way into onboarding the shell took: a rerun, or a new workspace. */
function OnboardingEcho(): React.JSX.Element {
  const [params] = useSearchParams()

  return <p>{params.get('new') === '1' ? 'new workspace form' : 'onboarding rerun'}</p>
}

function renderShell(initialPath: string, role = 'owner', modules: readonly UiModule[] = []): void {
  render(
    <ApiProvider
      baseUrl="http://localhost/v1"
      client={shellClient(role)}
      queryClient={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <UiExtensionProvider extensions={registerUiModules(modules)}>
        <MemoryRouter initialEntries={[initialPath]}>
          <Routes>
            <Route element={<Shell />}>
              <Route path="dashboard" element={<p>Dashboard page</p>} />
              <Route path="admin/team" element={<p>Team page</p>} />
            </Route>
            <Route path="/onboarding/workspace" element={<OnboardingEcho />} />
          </Routes>
        </MemoryRouter>
      </UiExtensionProvider>
    </ApiProvider>,
  )
}

describe('the shell sidebar', () => {
  it('shows the main menu on app routes', async () => {
    renderShell('/dashboard')

    await waitFor(() => {
      const labels = sidebarLinkLabels()

      expect(labels).toContain('Dashboard')
      expect(labels).toContain('People')
      expect(labels).toContain('Admin')
      expect(labels).not.toContain('Workspace')
      expect(labels).not.toContain('← Back')
    })
  })

  it('shows the admin menu on admin routes', async () => {
    renderShell('/admin/team')

    await waitFor(() => {
      const labels = sidebarLinkLabels()

      expect(labels).toContain('← Back')
      expect(labels).toContain('Workspace')
      expect(labels).toContain('Team')
      expect(labels).not.toContain('Dashboard')
      expect(labels).not.toContain('People')
    })
  })

  it('shows the admin link to an admin', async () => {
    renderShell('/dashboard', 'admin')

    await waitFor(() => {
      expect(sidebarLinkLabels()).toContain('Admin')
    })
  })

  it('shows no admin link to a member', async () => {
    renderShell('/dashboard', 'member')

    await waitFor(() => {
      expect(sidebarLinkLabels()).toContain('Dashboard')
    })

    expect(sidebarLinkLabels()).not.toContain('Admin')
  })

  it('shows the AI link to a member, below where Admin sits for an admin', async () => {
    renderShell('/dashboard', 'member')

    await waitFor(() => {
      expect(sidebarLinkLabels()).toContain('AI')
    })

    cleanup()
    renderShell('/dashboard', 'admin')

    await waitFor(() => {
      expect(sidebarLinkLabels().slice(-2)).toEqual(['Admin', 'AI'])
    })
  })

  it('sends a member who opens an admin address to the dashboard', async () => {
    renderShell('/admin/team', 'member')

    expect(await screen.findByText('Dashboard page')).toBeTruthy()
    expect(screen.queryByText('Team page')).toBeNull()
    expect(sidebarLinkLabels()).not.toContain('← Back')
  })
})

describe('the account menu', () => {
  it('offers a rerun of the onboarding wizard', async () => {
    renderShell('/dashboard')

    await waitFor(() => {
      expect(screen.getByTitle('Ada Lovelace')).toBeTruthy()
    })

    await act(async () => {
      screen.getByTitle('Ada Lovelace').click()
    })

    expect(screen.getByRole('menuitem', { name: 'Rerun onboarding wizard' })).toBeTruthy()

    await act(async () => {
      screen.getByRole('menuitem', { name: 'Rerun onboarding wizard' }).click()
    })

    expect(await screen.findByText('onboarding rerun')).toBeTruthy()
  })
})

describe('a module item in the account menu', () => {
  /** One row that renders, one that has nothing to offer, the way a gated item behaves. */
  const menuModule: UiModule = {
    id: 'menu-test',
    register: (context) => {
      context.userMenuItem({
        id: 'operator',
        render: ({ close, itemClassName }) => (
          <button type="button" role="menuitem" className={itemClassName} onClick={close}>
            Operator
          </button>
        ),
      })
      context.userMenuItem({ id: 'hidden', render: () => null })
    },
  }

  async function openMenu(): Promise<void> {
    await waitFor(() => {
      expect(screen.getByTitle('Ada Lovelace')).toBeTruthy()
    })

    await act(async () => {
      screen.getByTitle('Ada Lovelace').click()
    })
  }

  it('sits above Sign out, and an item that renders nothing adds no row', async () => {
    renderShell('/dashboard', 'owner', [menuModule])
    await openMenu()

    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Account settings',
      'Preferences',
      'Rerun onboarding wizard',
      'Operator',
      'Sign out',
    ])
  })

  it('closes the menu when the item calls close', async () => {
    renderShell('/dashboard', 'owner', [menuModule])
    await openMenu()

    await act(async () => {
      screen.getByRole('menuitem', { name: 'Operator' }).click()
    })

    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('leaves the menu as core draws it with no modules', async () => {
    renderShell('/dashboard')
    await openMenu()

    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Account settings',
      'Preferences',
      'Rerun onboarding wizard',
      'Sign out',
    ])
  })
})

describe('the workspace switcher', () => {
  it('shows the current workspace between theme and account', async () => {
    renderShell('/dashboard')

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Switch workspace' })).toBeTruthy()
    })

    expect(screen.getByRole('button', { name: 'Switch workspace' }).textContent).toContain('Acme Labs')
  })

  it('lists memberships and moves the session into another workspace', async () => {
    renderShell('/dashboard')

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Switch workspace' })).toBeTruthy()
    })

    await act(async () => {
      screen.getByRole('button', { name: 'Switch workspace' }).click()
    })

    expect(screen.getByRole('menuitem', { name: /Globex/u })).toBeTruthy()

    await act(async () => {
      screen.getByRole('menuitem', { name: /Globex/u }).click()
    })

    await waitFor(() => {
      expect(screen.getByText('Dashboard page')).toBeTruthy()
    })
  })

  it('opens the create form from New workspace', async () => {
    renderShell('/dashboard')

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Switch workspace' })).toBeTruthy()
    })

    await act(async () => {
      screen.getByRole('button', { name: 'Switch workspace' }).click()
    })

    await act(async () => {
      screen.getByRole('menuitem', { name: 'New workspace' }).click()
    })

    expect(await screen.findByText('new workspace form')).toBeTruthy()
  })
})
