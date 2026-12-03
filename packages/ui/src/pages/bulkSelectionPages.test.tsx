import { ATTENDANCE_STATUSES, CANDIDATE_STATUSES, EVENT_FORMATS, EVENT_STATUSES } from '@kelpie/schemas'
import { QueryClient } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { JSX } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'

import { ApiProvider } from '../api/ApiProvider.tsx'
import type { WirePage } from '../testing/stubClient.ts'
import { stubClient } from '../testing/stubClient.ts'
import { EventDetail } from './EventDetail.tsx'
import { ListDetail } from './ListDetail.tsx'
import { PlanningPage } from './PlanningPage.tsx'
import { RoleDetail } from './RoleDetail.tsx'

/**
 * Selection on the pages whose rows are cards: each sends the filter its own
 * list reads for "select all that match", and the List page runs on the
 * records, not the memberships, with its own list preset.
 */

afterEach(cleanup)

const STAMPS = { created_at: '2026-12-01T00:00:00.000Z', updated_at: '2026-12-01T00:00:00.000Z' }

const SESSION = { user_id: 'usr_1', session_id: 'ses_1', workspace_id: 'ws_1', role: 'owner', email_verified: true }

const PREFERENCES = {
  timezone: 'UTC',
  theme: 'system',
  email_digest: true,
  mention_emails: true,
  product_updates: true,
  list_views: {},
}

const DELETE = {
  key: 'core.delete',
  label: 'Delete',
  target_types: ['candidate'],
  params_schema: { type: 'object', properties: {}, additionalProperties: false },
  destructive: true,
}

const REMOVE_FROM_LIST = {
  key: 'core.remove_from_list',
  label: 'Remove from list',
  target_types: ['person'],
  params_schema: {
    type: 'object',
    properties: { list_id: { type: 'string', minLength: 1 } },
    required: ['list_id'],
    additionalProperties: false,
  },
  destructive: false,
}

interface Post {
  readonly path: string
  readonly body: Record<string, unknown>
}

function renderPage(
  path: string,
  route: string,
  page: JSX.Element,
  gets: Readonly<Record<string, unknown>>,
  lists: Readonly<Record<string, WirePage>>,
): Post[] {
  const posts: Post[] = []
  const client = stubClient({
    get: (requested) => {
      if (requested === '/auth/me') return SESSION
      if (requested === '/account/preferences') return PREFERENCES
      if (requested === '/workspaces/ws_1') return { id: 'ws_1', name: 'Acme', timezone: 'UTC' }
      if (requested in gets) return gets[requested]

      throw new Error(`Unexpected get ${requested}`)
    },
    list: (requested) => lists[requested] ?? { items: [], nextCursor: null },
    post: (requested, body) => {
      posts.push({ path: requested, body: body as Record<string, unknown> })

      if (requested === '/bulk-actions/preview') return { count: 3, over_limit: false }

      throw new Error(`Unexpected post ${requested}`)
    },
  })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })

  render(
    <ApiProvider baseUrl="http://localhost/v1" client={client} queryClient={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path={route} element={page} />
        </Routes>
      </MemoryRouter>
    </ApiProvider>,
  )

  return posts
}

const PAGE_BOX = 'Select all rows on this page'

async function selectAllMatching(): Promise<void> {
  fireEvent.click(await screen.findByRole('checkbox', { name: PAGE_BOX }))
  fireEvent.click(await screen.findByRole('button', { name: 'Select all that match this filter' }))
}

function lastSelection(posts: readonly Post[]): unknown {
  return posts.filter((post) => post.path === '/bulk-actions/preview').at(-1)?.body
}

describe('Select all that match on the card pages', () => {
  it('sends role_id on the Role page', async () => {
    const posts = renderPage(
      '/hiring/rol_1',
      '/hiring/:id',
      <RoleDetail />,
      { '/roles/rol_1': { id: 'rol_1', title: 'Engineer', status: 'open', ...STAMPS } },
      {
        '/candidates': {
          items: [
            {
              id: 'cnd_1',
              role_id: 'rol_1',
              person_id: 'per_1',
              status: CANDIDATE_STATUSES[0],
              interview_stage: null,
              referrer_person_id: null,
              ...STAMPS,
            },
          ],
          nextCursor: 'next',
        },
      },
    )

    await selectAllMatching()

    await waitFor(() => {
      expect(lastSelection(posts)).toEqual({ target_type: 'candidate', selection: { filter: { role_id: ['rol_1'] } } })
    })
  })

  it('sends event_id on the Event page', async () => {
    const posts = renderPage(
      '/events/evt_1',
      '/events/:id',
      <EventDetail />,
      {
        '/events/evt_1': {
          id: 'evt_1',
          name: 'Launch',
          kind: 'meetup',
          starts_at: '2027-01-10T09:00:00.000Z',
          ends_at: '2027-01-10T11:00:00.000Z',
          timezone: 'UTC',
          location: '',
          meeting_url: null,
          format: EVENT_FORMATS[0],
          details: '',
          status: EVENT_STATUSES[0],
          owner_id: null,
          summary: '',
          tags: [],
          associations: [],
          custom_fields: {},
          ...STAMPS,
        },
      },
      {
        '/attendances': {
          items: [
            {
              id: 'att_1',
              event_id: 'evt_1',
              person_id: 'per_1',
              status: ATTENDANCE_STATUSES[0],
              source: 'manual',
              ...STAMPS,
            },
          ],
          nextCursor: 'next',
        },
      },
    )

    fireEvent.click(await screen.findByRole('tab', { name: 'Attendees' }))
    await selectAllMatching()

    await waitFor(() => {
      expect(lastSelection(posts)).toEqual({ target_type: 'attendance', selection: { filter: { event_id: ['evt_1'] } } })
    })
  })

  it('sends the type filter on the Planning page', async () => {
    const posts = renderPage(
      '/planning',
      '/planning',
      <PlanningPage />,
      {},
      {
        '/plan_items': {
          items: [
            {
              id: 'pln_1',
              target_type: 'deal',
              target_id: 'del_1',
              date: '2027-01-10',
              title: 'Call',
              owner_id: null,
              status: 'todo',
              ...STAMPS,
            },
          ],
          nextCursor: 'next',
        },
      },
    )

    fireEvent.change(await screen.findByRole('combobox', { name: 'Record type' }), { target: { value: 'deal' } })
    await selectAllMatching()

    await waitFor(() => {
      expect(lastSelection(posts)).toEqual({ target_type: 'plan_item', selection: { filter: { target_type: 'deal' } } })
    })
  })
})

describe('The List page', () => {
  it('removes the ticked records from this list, by record id', async () => {
    const posts = renderPage(
      '/lists/lst_1',
      '/lists/:id',
      <ListDetail />,
      {
        '/lists/lst_1': {
          id: 'lst_1',
          name: 'Investors',
          description: null,
          target_type: 'person',
          member_count: 2,
          ...STAMPS,
        },
      },
      {
        '/lists/lst_1/members': {
          items: [
            {
              id: 'lmb_1',
              list_id: 'lst_1',
              target_type: 'person',
              target_id: 'per_1',
              target_name: 'Ada',
              added_at: '2026-12-01T00:00:00.000Z',
            },
            {
              id: 'lmb_2',
              list_id: 'lst_1',
              target_type: 'person',
              target_id: 'per_2',
              target_name: 'Grace',
              added_at: '2026-12-01T00:00:00.000Z',
            },
          ],
          nextCursor: 'next',
        },
        '/bulk-actions/catalog': { items: [REMOVE_FROM_LIST, DELETE], nextCursor: null },
      },
    )

    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select Ada' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Grace' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Actions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove from this list' }))

    expect(await screen.findByText('Remove 3 people from Investors.')).toBeTruthy()
    expect(lastSelection(posts)).toEqual({
      target_type: 'person',
      action: 'core.remove_from_list',
      params: { list_id: 'lst_1' },
      selection: { ids: ['per_1', 'per_2'] },
    })
    // Whole page ticked with more pages: still no "select all that match".
    expect(screen.queryByRole('button', { name: 'Select all that match this filter' })).toBeNull()
  })
})
