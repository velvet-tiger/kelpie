import { QueryClient } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'

import { ApiProvider } from '../api/ApiProvider.tsx'
import type { QueryParameters } from '../api/client.ts'
import type { WirePage } from '../testing/stubClient.ts'
import { stubClient } from '../testing/stubClient.ts'
import { BulkJobDetail, BulkJobsPage } from './BulkJobsPage.tsx'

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

function wireJob(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'bjob_1',
    target_type: 'person',
    action: 'people.set_relationship',
    params: { relationship: 'warm' },
    status: 'completed_with_errors',
    total_count: 3,
    processed_count: 3,
    succeeded_count: 1,
    skipped_count: 1,
    failed_count: 1,
    failures: [{ record_id: 'per_2', record_name: 'Grace', code: 'conflict', message: 'Changed since' }],
    failure_reason: null,
    created_by_id: 'usr_1',
    created_at: '2026-12-03T09:30:00.000Z',
    started_at: '2026-12-03T09:30:01.000Z',
    finished_at: '2026-12-03T09:30:05.000Z',
    download_url: null,
    ...overrides,
  }
}

const CATALOG = [
  {
    key: 'people.set_relationship',
    label: 'Set relationship warmth',
    target_types: ['person'],
    params_schema: { type: 'object', properties: {} },
    destructive: false,
  },
]

interface Calls {
  readonly lists: { readonly path: string; readonly query: QueryParameters | undefined }[]
  readonly posts: string[]
  readonly texts: string[]
}

function renderAt(path: string, jobs: Record<string, unknown>[], detail?: () => Record<string, unknown>): Calls {
  const calls: Calls = { lists: [], posts: [], texts: [] }
  const client = stubClient({
    get: (requested) => {
      if (requested === '/auth/me') return SESSION
      if (requested === '/account/preferences') return PREFERENCES
      if (requested === '/workspaces/ws_1') return WORKSPACE
      if (requested === '/bulk-actions/bjob_1' && detail !== undefined) return detail()

      throw new Error(`Unexpected get ${requested}`)
    },
    list: (requested, query): WirePage => {
      calls.lists.push({ path: requested, query })

      if (requested === '/bulk-actions/catalog') return { items: CATALOG, nextCursor: null }
      if (requested === '/bulk-actions') {
        const status = query?.status

        return { items: jobs.filter((job) => status === undefined || job.status === status), nextCursor: null }
      }

      throw new Error(`Unexpected list ${requested}`)
    },
    post: (requested) => {
      calls.posts.push(requested)

      return wireJob({ status: 'cancelled' })
    },
    getText: (requested) => {
      calls.texts.push(requested)

      return 'id,name\n'
    },
  })
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })

  render(
    <ApiProvider baseUrl="http://localhost/v1" client={client} queryClient={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/bulk-jobs" element={<BulkJobsPage />} />
          <Route path="/bulk-jobs/:id" element={<BulkJobDetail />} />
        </Routes>
      </MemoryRouter>
    </ApiProvider>,
  )

  return calls
}

describe('BulkJobsPage', () => {
  it('lists jobs with their action, record type, status, counts and time', async () => {
    renderAt('/bulk-jobs', [wireJob()])

    const link = await screen.findByRole('link', { name: 'Set relationship warmth' })
    const row = link.closest('tr')

    if (row === null) throw new Error('expected a table row')

    expect(link.getAttribute('href')).toBe('/bulk-jobs/bjob_1')
    expect(within(row).getByText('Person')).toBeTruthy()
    expect(within(row).getByText('Done, with some failures')).toBeTruthy()
    expect(within(row).getByText('3 of 3 · 1 succeeded · 1 skipped · 1 failed')).toBeTruthy()
  })

  it('asks the API for one status when the filter is set', async () => {
    const calls = renderAt('/bulk-jobs', [wireJob(), wireJob({ id: 'bjob_2', status: 'running' })])

    await screen.findAllByRole('link', { name: 'Set relationship warmth' })
    fireEvent.change(screen.getByRole('combobox', { name: 'Status' }), { target: { value: 'running' } })

    await waitFor(() => {
      expect(calls.lists.some((call) => call.path === '/bulk-actions' && call.query?.status === 'running')).toBe(
        true,
      )
    })
    await waitFor(() => {
      expect(screen.getAllByRole('link', { name: 'Set relationship warmth' })).toHaveLength(1)
    })
  })

  it('says so when there are no jobs', async () => {
    renderAt('/bulk-jobs', [])

    expect(await screen.findByText('No bulk jobs yet')).toBeTruthy()
  })
})

describe('BulkJobDetail', () => {
  it('shows a finished job’s counts and the records that failed, with no Cancel', async () => {
    renderAt('/bulk-jobs/bjob_1', [], () => wireJob())

    expect(await screen.findByRole('heading', { name: 'Set relationship warmth' })).toBeTruthy()
    expect(screen.getByText('Grace')).toBeTruthy()
    expect(screen.getByText(/Changed since/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Download CSV' })).toBeNull()
  })

  it('cancels a running job', async () => {
    const calls = renderAt('/bulk-jobs/bjob_1', [], () =>
      wireJob({ status: 'running', processed_count: 1, succeeded_count: 1, skipped_count: 0, failed_count: 0, failures: [] }),
    )

    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))

    await waitFor(() => {
      expect(calls.posts).toEqual(['/bulk-actions/bjob_1/cancel'])
    })
  })

  it('downloads the file of a finished export', async () => {
    URL.createObjectURL = (): string => 'blob:export'
    URL.revokeObjectURL = (): void => undefined

    const calls = renderAt('/bulk-jobs/bjob_1', [], () =>
      wireJob({
        action: 'core.export',
        status: 'completed',
        failed_count: 0,
        failures: [],
        download_url: '/v1/bulk-actions/bjob_1/download',
      }),
    )

    fireEvent.click(await screen.findByRole('button', { name: 'Download CSV' }))

    await waitFor(() => {
      expect(calls.texts).toEqual(['/bulk-actions/bjob_1/download'])
    })
  })
})
