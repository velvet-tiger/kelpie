import { QueryClient } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'

import { ApiProvider } from '../api/ApiProvider.tsx'
import type { ApiClient } from '../api/client.ts'
import { AiDrawerContext } from '../components/aiDrawerState.ts'
import type { AiDrawerState } from '../components/aiDrawerState.ts'
import { stubClient } from '../testing/stubClient.ts'
import { PeoplePage } from './PeoplePage.tsx'

afterEach(cleanup)

const SESSION = {
  user_id: 'usr_1',
  session_id: 'ses_1',
  workspace_id: 'ws_1',
  role: 'owner',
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

const WORKSPACE = { id: 'ws_1', name: 'Acme', timezone: 'UTC' }

const AI_DRAWER: AiDrawerState = {
  activeTask: undefined,
  isOpen: false,
  isPending: false,
  open: () => true,
  restore: () => true,
  reopen: () => undefined,
  close: () => undefined,
  finish: () => undefined,
}

function wirePerson(id: string, name: string, tags: readonly string[] = []): Record<string, unknown> {
  return {
    id,
    name,
    salutation: null,
    first_name: null,
    last_name: null,
    suffix: null,
    email: null,
    phones: [],
    social_profiles: [],
    timezone: null,
    addresses: [],
    preferred_channel: 'email',
    influence: 'influencer',
    relationship: 'cold',
    summary: '',
    tags,
    last_contacted_at: null,
    do_not_contact: false,
    consents: [],
    custom_fields: {},
    created_at: '2026-07-01T00:00:00.000Z',
    updated_at: '2026-08-01T00:00:00.000Z',
  }
}

const ADD_TAGS = {
  key: 'core.add_tags',
  label: 'Add tags',
  target_types: ['person'],
  params_schema: {
    type: 'object',
    properties: { tags: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } } },
    required: ['tags'],
    additionalProperties: false,
  },
  destructive: false,
}

function job(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    id: 'bjob_1',
    target_type: 'person',
    action: 'core.add_tags',
    params: { tags: ['investor'] },
    status: 'queued',
    total_count: 2,
    processed_count: 0,
    succeeded_count: 0,
    skipped_count: 0,
    failed_count: 0,
    failures: [],
    failure_reason: null,
    created_by_id: 'usr_1',
    created_at: '2026-12-03T00:00:00.000Z',
    started_at: null,
    finished_at: null,
    download_url: null,
    ...overrides,
  }
}

interface Calls {
  readonly posts: { readonly path: string; readonly body: unknown }[]
  peopleReads: number
}

function peopleClient(calls: Calls): ApiClient {
  let finished = false

  return stubClient({
    get: (path) => {
      if (path === '/auth/me') return SESSION
      if (path === '/account/preferences') return PREFERENCES
      if (path === '/workspaces/ws_1') return WORKSPACE
      if (path === '/tags') return { query: null, limit: 20, tags: [{ tag: 'investor', count: 3 }] }

      if (path === '/bulk-actions/bjob_1') {
        finished = true

        return job({ status: 'completed', processed_count: 2, succeeded_count: 2 })
      }

      throw new Error(`Unexpected get ${path}`)
    },
    list: (path) => {
      if (path === '/people') {
        calls.peopleReads += 1

        return {
          items: [
            wirePerson('per_1', 'Ada Lovelace', finished ? ['investor'] : []),
            wirePerson('per_2', 'Grace Hopper', finished ? ['investor'] : []),
          ],
          nextCursor: null,
        }
      }

      if (path === '/bulk-actions/catalog') {
        return { items: [ADD_TAGS], nextCursor: null }
      }

      return { items: [], nextCursor: null }
    },
    post: (path, body) => {
      calls.posts.push({ path, body })

      if (path === '/bulk-actions/preview') return { count: 2, over_limit: false }
      if (path === '/bulk-actions') return job({})

      throw new Error(`Unexpected post ${path}`)
    },
  })
}

function renderPeople(calls: Calls): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })

  render(
    <ApiProvider baseUrl="http://localhost/v1" client={peopleClient(calls)} queryClient={queryClient}>
      <AiDrawerContext value={AI_DRAWER}>
        <MemoryRouter initialEntries={['/people']}>
          <PeoplePage />
        </MemoryRouter>
      </AiDrawerContext>
    </ApiProvider>,
  )
}

describe('PeoplePage bulk actions', () => {
  it('adds tags to the selected people and reads the list again when the job ends', async () => {
    const calls: Calls = { posts: [], peopleReads: 0 }

    renderPeople(calls)

    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select Ada Lovelace' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Grace Hopper' }))

    expect(screen.getByText('2 people selected')).toBeTruthy()

    fireEvent.click(await screen.findByRole('button', { name: 'Actions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Add tags' }))

    const panel = screen.getByRole('region', { name: 'Add tags' })

    fireEvent.focus(within(panel).getByRole('combobox'))
    fireEvent.click(await within(panel).findByRole('button', { name: /investor/ }))
    fireEvent.click(within(panel).getByRole('button', { name: 'Continue' }))
    fireEvent.click(await within(panel).findByRole('button', { name: 'Run on 2 people' }))

    await waitFor(() => {
      expect(calls.posts.at(-1)).toEqual({
        path: '/bulk-actions',
        body: {
          target_type: 'person',
          action: 'core.add_tags',
          params: { tags: ['investor'] },
          selection: { ids: ['per_1', 'per_2'] },
        },
      })
    })

    const readsBefore = calls.peopleReads
    const progress = await screen.findByRole('region', { name: 'Add tags progress' })

    await waitFor(() => {
      expect(within(progress).getByText('Done')).toBeTruthy()
    })
    await waitFor(() => {
      expect(calls.peopleReads).toBeGreaterThan(readsBefore)
    })
    // The filter bar is back once the selection has gone to the job.
    expect(screen.getByPlaceholderText('Filter by name, position, company…')).toBeTruthy()
  })
})
