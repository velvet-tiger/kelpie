import type { BulkActionTargetType } from '@kelpie/schemas'
import { QueryClient } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { JSX } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'

import { ApiProvider } from '../api/ApiProvider.tsx'
import { ApiError } from '../api/client.ts'
import type { ClientStubs, WirePage } from '../testing/stubClient.ts'
import { stubClient } from '../testing/stubClient.ts'
import { useBulkSelection } from '../lib/bulkSelection.ts'
import type { BulkFilter } from '../lib/bulkSelection.ts'
import { setInputValue } from '../testing/inputs.ts'
import { BulkActions } from './BulkActions.tsx'
import type { BulkActionPreset } from './BulkActions.tsx'
import { DataTable } from './DataTable.tsx'
import type { Column } from './DataTable.tsx'

afterEach(cleanup)

interface Row {
  readonly id: string
  readonly name: string
}

const PAGE_ONE: readonly Row[] = [
  { id: 'per_1', name: 'Ada' },
  { id: 'per_2', name: 'Grace' },
]

const PAGE_TWO: readonly Row[] = [
  { id: 'per_3', name: 'Linus' },
  { id: 'per_4', name: 'Margaret' },
]

const COLUMNS: readonly Column<Row>[] = [{ key: 'name', header: 'Name', render: (row) => row.name }]

const EMPTY_PARAMS = { type: 'object', properties: {}, additionalProperties: false }

function catalogEntry(
  key: string,
  label: string,
  params: Record<string, unknown> = EMPTY_PARAMS,
  destructive = false,
): Record<string, unknown> {
  return { key, label, target_types: ['person'], params_schema: params, destructive }
}

const DELETE = catalogEntry('core.delete', 'Delete', EMPTY_PARAMS, true)

const SET_RELATIONSHIP = catalogEntry('people.set_relationship', 'Set relationship warmth', {
  type: 'object',
  properties: { relationship: { type: 'string', enum: ['cold', 'warm', 'strong'] } },
  required: ['relationship'],
  additionalProperties: false,
})

const ADD_TAGS = catalogEntry('core.add_tags', 'Add tags', {
  type: 'object',
  properties: {
    tags: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } },
  },
  required: ['tags'],
  additionalProperties: false,
})

const MOVE_STAGE = catalogEntry('deals.move_stage', 'Move to stage', {
  type: 'object',
  properties: { stage_id: { type: 'string', minLength: 1 } },
  required: ['stage_id'],
  additionalProperties: false,
})

/** An object param, which no form input fits, so the action cannot be drawn. */
const UNRENDERABLE = catalogEntry('acme.sync', 'Sync to Acme', {
  type: 'object',
  properties: { mapping: { type: 'object', properties: {} } },
  required: ['mapping'],
  additionalProperties: false,
})

/** A module's action whose params core does not know, drawn from the schema alone. */
const MODULE_ACTION = catalogEntry('mailchimp.add_to_audience', 'Add to Mailchimp audience', {
  type: 'object',
  properties: {
    audience_id: { type: 'string', title: 'Audience' },
    mode: { type: 'string', enum: ['subscribed', 'pending'] },
    send_welcome: { type: 'boolean' },
    priority: { type: 'integer' },
    start_on: { type: 'string', format: 'date' },
  },
  required: ['audience_id', 'mode', 'send_welcome', 'priority'],
  additionalProperties: false,
})

function wireJob(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'bjob_1',
    target_type: 'person',
    action: 'core.delete',
    params: {},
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

interface HarnessProps {
  readonly rows: readonly Row[]
  readonly hasNext: boolean
  readonly filter: BulkFilter
  readonly sort?: string | undefined
  readonly targetType: BulkActionTargetType
  readonly presets?: Readonly<Record<string, BulkActionPreset>> | undefined
}

function Harness({ rows, hasNext, filter, sort, targetType, presets }: HarnessProps): JSX.Element {
  const bulk = useBulkSelection({ filter, resetOn: [sort] })

  return (
    <>
      <BulkActions
        targetType={targetType}
        selection={bulk}
        pageIds={rows.map((row) => row.id)}
        hasNextPage={hasNext}
        noun={{ one: 'person', many: 'people' }}
        presets={presets}
      >
        <input aria-label="Filter" />
      </BulkActions>
      <DataTable
        columns={COLUMNS}
        rows={rows}
        getRowId={(row) => row.id}
        selection={{ ...bulk, rowLabel: (row) => row.name }}
      />
    </>
  )
}

interface Setup {
  readonly posts: { readonly path: string; readonly body: Record<string, unknown> }[]
  readonly rerender: (props: Partial<HarnessProps>) => void
}

function setup(stubs: ClientStubs, initial: Partial<HarnessProps> = {}): Setup {
  const posts: { path: string; body: Record<string, unknown> }[] = []
  const client = stubClient({
    ...stubs,
    post: (path, body) => {
      posts.push({ path, body: body as Record<string, unknown> })

      return stubs.post?.(path, body)
    },
  })
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  let props: HarnessProps = {
    rows: PAGE_ONE,
    hasNext: false,
    filter: {},
    targetType: 'person',
    ...initial,
  }

  const view = (): JSX.Element => (
    <ApiProvider client={client} queryClient={queryClient}>
      <MemoryRouter>
        <Harness {...props} />
      </MemoryRouter>
    </ApiProvider>
  )
  const { rerender } = render(view())

  return {
    posts,
    rerender: (next) => {
      props = { ...props, ...next }
      rerender(view())
    },
  }
}

function catalogStub(entries: readonly Record<string, unknown>[]): (path: string) => WirePage {
  return (path) => {
    if (path === '/bulk-actions/catalog') {
      return { items: entries, nextCursor: null }
    }

    throw new Error(`Unexpected list ${path}`)
  }
}

function checkbox(name: string): HTMLInputElement {
  return screen.getByRole('checkbox', { name }) as HTMLInputElement
}

const PAGE_BOX = 'Select all rows on this page'

describe('Bulk selection in the table', () => {
  it('ticks every row on the page from the header, and shows the action bar', () => {
    setup({ list: catalogStub([DELETE]) })

    fireEvent.click(checkbox(PAGE_BOX))

    expect(checkbox('Select Ada').checked).toBe(true)
    expect(checkbox('Select Grace').checked).toBe(true)
    expect(screen.getByText('2 people selected')).toBeTruthy()
    // The action bar takes the filter bar's place.
    expect(screen.queryByRole('textbox', { name: 'Filter' })).toBeNull()
  })

  it('shows the header box as indeterminate while part of the page is ticked', () => {
    setup({ list: catalogStub([DELETE]) })

    fireEvent.click(checkbox('Select Ada'))

    expect(checkbox(PAGE_BOX).indeterminate).toBe(true)
    expect(checkbox(PAGE_BOX).checked).toBe(false)

    fireEvent.click(checkbox(PAGE_BOX))

    expect(checkbox(PAGE_BOX).indeterminate).toBe(false)
    expect(checkbox('Select Grace').checked).toBe(true)
  })

  it('clears the selection when the filter or the sort changes', () => {
    const { rerender } = setup({ list: catalogStub([DELETE]) })

    fireEvent.click(checkbox('Select Ada'))
    rerender({ filter: { q: 'ad' } })

    expect(checkbox('Select Ada').checked).toBe(false)
    expect(screen.getByRole('textbox', { name: 'Filter' })).toBeTruthy()

    fireEvent.click(checkbox('Select Grace'))
    rerender({ sort: '-name' })

    expect(checkbox('Select Grace').checked).toBe(false)
  })

  it('keeps ticked rows across pages', () => {
    const { rerender } = setup({ list: catalogStub([DELETE]) }, { hasNext: true })

    fireEvent.click(checkbox('Select Ada'))
    rerender({ rows: PAGE_TWO, hasNext: false })
    fireEvent.click(checkbox('Select Linus'))
    rerender({ rows: PAGE_ONE, hasNext: true })

    expect(checkbox('Select Ada').checked).toBe(true)
    expect(screen.getByText('2 people selected')).toBeTruthy()
  })
})

describe('Select all that match', () => {
  it('offers the filter when the page is ticked and more pages exist, and counts it with a preview', async () => {
    const { posts } = setup(
      {
        list: catalogStub([SET_RELATIONSHIP, DELETE]),
        post: (path) => {
          if (path === '/bulk-actions/preview') {
            return { count: 120, over_limit: false }
          }

          throw new Error(`Unexpected post ${path}`)
        },
      },
      { hasNext: true, filter: { q: 'ad' } },
    )

    fireEvent.click(checkbox(PAGE_BOX))
    fireEvent.click(await screen.findByRole('button', { name: 'Select all that match this filter' }))

    expect(await screen.findByText(/All 120 matching people are selected/)).toBeTruthy()
    // The count asks with no action, so it needs only the type's read scope.
    expect(posts.at(-1)?.body).toEqual({
      target_type: 'person',
      selection: { filter: { q: 'ad' } },
    })

    fireEvent.click(checkbox('Select Grace'))

    await waitFor(() => {
      expect(posts.at(-1)?.body.selection).toEqual({ filter: { q: 'ad' }, except_ids: ['per_2'] })
    })
    expect(checkbox('Select Ada').checked).toBe(true)
    expect(checkbox('Select Grace').checked).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }))

    expect(checkbox('Select Ada').checked).toBe(false)
  })

  it('shows the banner without a number when the count is refused', async () => {
    setup(
      {
        list: catalogStub([DELETE]),
        post: () => {
          throw new ApiError(403, 'forbidden', 'This connection needs the people:read scope')
        },
      },
      { hasNext: true },
    )

    fireEvent.click(checkbox(PAGE_BOX))
    fireEvent.click(await screen.findByRole('button', { name: 'Select all that match this filter' }))

    await waitFor(() => {
      expect(screen.getByText(/All matching people are selected/)).toBeTruthy()
    })
    expect(screen.queryByText(/people:read/)).toBeNull()
  })

  it('does not offer the filter when there is no next page', () => {
    setup({ list: catalogStub([DELETE]) }, { hasNext: false })

    fireEvent.click(checkbox(PAGE_BOX))

    expect(screen.queryByRole('button', { name: 'Select all that match this filter' })).toBeNull()
  })
})

describe('The Actions menu and its forms', () => {
  it('lists the catalog actions it can draw and leaves out the rest', async () => {
    setup({ list: catalogStub([SET_RELATIONSHIP, UNRENDERABLE, DELETE]) })

    fireEvent.click(checkbox('Select Ada'))
    fireEvent.click(await screen.findByRole('button', { name: 'Actions' }))

    const items = within(screen.getByRole('menu')).getAllByRole('menuitem')

    expect(items.map((item) => item.textContent)).toEqual(['Set relationship warmth', 'Delete'])
  })

  it('draws an enum param as a select of its values, and previews the chosen one', async () => {
    const { posts } = setup({
      list: catalogStub([SET_RELATIONSHIP]),
      post: () => ({ count: 1, over_limit: false }),
    })

    fireEvent.click(checkbox('Select Ada'))
    fireEvent.click(await screen.findByRole('button', { name: 'Actions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Set relationship warmth' }))

    const select = screen.getByRole('combobox', { name: 'Relationship warmth' }) as HTMLSelectElement
    const continueButton = screen.getByRole('button', { name: 'Continue' }) as HTMLButtonElement

    expect([...select.options].map((option) => option.value)).toEqual(['', 'cold', 'warm', 'strong'])
    expect(continueButton.disabled).toBe(true)

    fireEvent.change(select, { target: { value: 'warm' } })
    fireEvent.click(continueButton)

    // The confirm step names the value chosen, by its label.
    expect(await screen.findByText('Set relationship warmth to warm for 1 person.')).toBeTruthy()
    expect(posts.at(-1)).toEqual({
      path: '/bulk-actions/preview',
      body: {
        target_type: 'person',
        action: 'people.set_relationship',
        params: { relationship: 'warm' },
        selection: { ids: ['per_1'] },
      },
    })
  })

  it('draws a tags param with the tag picker', async () => {
    const { posts } = setup({
      list: catalogStub([ADD_TAGS]),
      get: (path) => {
        if (path === '/tags') {
          return { query: null, limit: 20, tags: [{ tag: 'investor', count: 2 }] }
        }

        throw new Error(`Unexpected get ${path}`)
      },
      post: () => ({ count: 2, over_limit: false }),
    })

    fireEvent.click(checkbox(PAGE_BOX))
    fireEvent.click(await screen.findByRole('button', { name: 'Actions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Add tags' }))
    fireEvent.focus(screen.getByRole('combobox'))
    fireEvent.click(await screen.findByRole('button', { name: /investor/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))

    await waitFor(() => {
      expect(posts.at(-1)?.body.params).toEqual({ tags: ['investor'] })
    })
    expect(await screen.findByText('Add tags investor to 2 people.')).toBeTruthy()
  })

  it('draws a stage param as the stages of the type’s own pipeline', async () => {
    const lists: string[] = []
    const { posts } = setup(
      {
        list: (path, query) => {
          lists.push(`${path}?kind=${String(query?.kind)}`)

          if (path === '/bulk-actions/catalog') {
            return { items: [{ ...MOVE_STAGE, target_types: ['deal'] }], nextCursor: null }
          }

          if (path === '/pipeline_stages') {
            return {
              items: [
                {
                  id: 'stg_won',
                  kind: 'deal',
                  slug: 'won',
                  label: 'Won',
                  sort_order: 2,
                  open: false,
                  probability: 100,
                  created_at: '2026-01-01T00:00:00.000Z',
                  updated_at: '2026-01-01T00:00:00.000Z',
                },
                {
                  id: 'stg_new',
                  kind: 'deal',
                  slug: 'qualifying',
                  label: 'Qualifying',
                  sort_order: 1,
                  open: true,
                  probability: 10,
                  created_at: '2026-01-01T00:00:00.000Z',
                  updated_at: '2026-01-01T00:00:00.000Z',
                },
              ],
              nextCursor: null,
            }
          }

          throw new Error(`Unexpected list ${path}`)
        },
        post: () => ({ count: 1, over_limit: false }),
      },
      { targetType: 'deal' },
    )

    fireEvent.click(checkbox('Select Ada'))
    fireEvent.click(await screen.findByRole('button', { name: 'Actions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to stage' }))

    const select = screen.getByRole('combobox', { name: 'Stage' }) as HTMLSelectElement

    await waitFor(() => {
      expect([...select.options].map((option) => option.textContent)).toEqual([
        'Choose…',
        'Qualifying',
        'Won',
      ])
    })
    expect(lists).toContain('/pipeline_stages?kind=deal')

    fireEvent.change(select, { target: { value: 'stg_won' } })
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))

    await waitFor(() => {
      expect(posts.at(-1)?.body).toMatchObject({ target_type: 'deal', params: { stage_id: 'stg_won' } })
    })
    // The stage by its label, not its id.
    expect(await screen.findByText('Move 1 person to Won.')).toBeTruthy()
  })
})

describe('Confirming and running', () => {
  it('asks for the typed count before a destructive action over 100 records', async () => {
    const { posts } = setup({
      list: catalogStub([DELETE]),
      post: (path) =>
        path === '/bulk-actions/preview' ? { count: 150, over_limit: false } : wireJob({ total_count: 150 }),
      get: () => wireJob({ total_count: 150 }),
    })

    fireEvent.click(checkbox('Select Ada'))
    fireEvent.click(await screen.findByRole('button', { name: 'Actions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))

    const run = (await screen.findByRole('button', { name: 'Run on 150 people' })) as HTMLButtonElement

    expect(screen.getByText('This cannot be undone.')).toBeTruthy()
    expect(run.disabled).toBe(true)

    setInputValue(screen.getByRole('textbox', { name: 'Type 150 to confirm' }), '15')
    expect(run.disabled).toBe(true)

    setInputValue(screen.getByRole('textbox', { name: 'Type 150 to confirm' }), '150')
    await waitFor(() => {
      expect(run.disabled).toBe(false)
    })

    fireEvent.click(run)

    await waitFor(() => {
      expect(posts.some((post) => post.path === '/bulk-actions')).toBe(true)
    })
  })

  it('does not ask for a typed count at 100 records or fewer', async () => {
    setup({
      list: catalogStub([DELETE]),
      post: () => ({ count: 2, over_limit: false }),
    })

    fireEvent.click(checkbox(PAGE_BOX))
    fireEvent.click(await screen.findByRole('button', { name: 'Actions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))

    const run = (await screen.findByRole('button', { name: 'Run on 2 people' })) as HTMLButtonElement

    expect(run.disabled).toBe(false)
    expect(screen.queryByRole('textbox', { name: /to confirm/ })).toBeNull()
  })

  it('polls the job to its end and lists the records that failed', async () => {
    let reads = 0
    const finished = wireJob({
      status: 'completed_with_errors',
      processed_count: 2,
      succeeded_count: 1,
      failed_count: 1,
      failures: [
        { record_id: 'per_2', record_name: 'Grace', code: 'conflict', message: 'Blocked by 3 Positions' },
      ],
      finished_at: '2026-12-03T00:00:05.000Z',
    })

    setup({
      list: catalogStub([DELETE]),
      post: (path) => (path === '/bulk-actions/preview' ? { count: 2, over_limit: false } : wireJob()),
      get: (path) => {
        if (path !== '/bulk-actions/bjob_1') {
          throw new Error(`Unexpected get ${path}`)
        }

        reads += 1

        return reads === 1 ? wireJob({ status: 'running', processed_count: 1, succeeded_count: 1 }) : finished
      },
    })

    fireEvent.click(checkbox(PAGE_BOX))
    fireEvent.click(await screen.findByRole('button', { name: 'Actions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Run on 2 people' }))

    const progress = await screen.findByRole('region', { name: 'Delete progress' })

    // The job holds its own records now, so the ticks are gone.
    expect(checkbox('Select Ada').checked).toBe(false)
    expect(within(progress).getByRole('button', { name: 'Cancel' })).toBeTruthy()

    await waitFor(
      () => {
        expect(within(progress).getByText('Done, with some failures')).toBeTruthy()
      },
      { timeout: 4000 },
    )

    expect(within(progress).getByText(/2 of 2 processed/)).toBeTruthy()
    expect(within(progress).getByText('Grace')).toBeTruthy()
    expect(within(progress).getByText(/Blocked by 3 Positions/)).toBeTruthy()
    expect(within(progress).queryByRole('button', { name: 'Cancel' })).toBeNull()

    const readsAtEnd = reads

    await new Promise((resolve) => {
      setTimeout(resolve, 1500)
    })

    // Polling stopped at the final status.
    expect(reads).toBe(readsAtEnd)
  })

  it('shows the server’s own words when the create is refused', async () => {
    setup({
      list: catalogStub([DELETE]),
      post: (path) => {
        if (path === '/bulk-actions/preview') {
          return { count: 2, over_limit: false }
        }

        throw new ApiError(403, 'forbidden', 'This connection needs the people:delete scope')
      },
    })

    fireEvent.click(checkbox(PAGE_BOX))
    fireEvent.click(await screen.findByRole('button', { name: 'Actions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Run on 2 people' }))

    expect(await screen.findByText('This connection needs the people:delete scope')).toBeTruthy()
    // The selection stays, so the reader can choose something else.
    expect(checkbox('Select Ada').checked).toBe(true)
  })
})

describe('Actions menu keyboard and module actions', () => {
  it('moves focus into the menu, along it with the arrows, and out with Escape', async () => {
    setup({ list: catalogStub([SET_RELATIONSHIP, DELETE]) })

    fireEvent.click(checkbox('Select Ada'))
    const button = await screen.findByRole('button', { name: 'Actions' })

    fireEvent.click(button)

    const items = within(screen.getByRole('menu')).getAllByRole('menuitem')

    await waitFor(() => {
      expect(document.activeElement).toBe(items[0])
    })

    fireEvent.keyDown(items[0] as HTMLElement, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(items[1])

    fireEvent.keyDown(items[1] as HTMLElement, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(items[0])

    fireEvent.keyDown(items[0] as HTMLElement, { key: 'End' })
    expect(document.activeElement).toBe(items[1])

    fireEvent.keyDown(items[1] as HTMLElement, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(button)
  })

  it('moves focus to the action panel heading when an action is chosen', async () => {
    setup({ list: catalogStub([SET_RELATIONSHIP]) })

    fireEvent.click(checkbox('Select Ada'))
    fireEvent.click(await screen.findByRole('button', { name: 'Actions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Set relationship warmth' }))

    await waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByRole('heading', { name: 'Set relationship warmth' }),
      )
    })
  })

  it('draws a module action’s params from its schema and sends typed values', async () => {
    const { posts } = setup({
      list: catalogStub([MODULE_ACTION, UNRENDERABLE]),
      post: () => ({ count: 1, over_limit: false }),
    })

    fireEvent.click(checkbox('Select Ada'))
    fireEvent.click(await screen.findByRole('button', { name: 'Actions' }))

    expect(screen.queryByRole('menuitem', { name: 'Sync to Acme' })).toBeNull()

    fireEvent.click(screen.getByRole('menuitem', { name: 'Add to Mailchimp audience' }))

    setInputValue(screen.getByRole('textbox', { name: 'Audience' }), 'aud_1')
    fireEvent.change(screen.getByRole('combobox', { name: 'Mode' }), { target: { value: 'pending' } })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Send welcome' }))
    setInputValue(screen.getByRole('spinbutton', { name: 'Priority' }), '3')

    expect((screen.getByLabelText('Start on') as HTMLInputElement).type).toBe('date')

    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))

    await waitFor(() => {
      expect(posts.at(-1)?.body.params).toEqual({
        audience_id: 'aud_1',
        mode: 'pending',
        send_welcome: true,
        priority: 3,
      })
    })
  })

  it('shows the server’s words when the job cap refuses a create', async () => {
    setup({
      list: catalogStub([DELETE]),
      post: (path) => {
        if (path === '/bulk-actions/preview') {
          return { count: 2, over_limit: false }
        }

        throw new ApiError(409, 'conflict', 'You already have 5 bulk jobs queued or running')
      },
    })

    fireEvent.click(checkbox(PAGE_BOX))
    fireEvent.click(await screen.findByRole('button', { name: 'Actions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Run on 2 people' }))

    expect(await screen.findByText('You already have 5 bulk jobs queued or running')).toBeTruthy()
  })
})

const EXPORT = catalogEntry('core.export', 'Export to CSV')

const REMOVE_FROM_LIST = catalogEntry('core.remove_from_list', 'Remove from list', {
  type: 'object',
  properties: { list_id: { type: 'string', minLength: 1 } },
  required: ['list_id'],
  additionalProperties: false,
})

const SET_FIELD = catalogEntry('core.set_custom_field', 'Set field', {
  type: 'object',
  properties: {
    field_id: { type: 'string' },
    value: {
      anyOf: [
        { anyOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }, { type: 'array', items: { type: 'string' } }] },
        { type: 'null' },
      ],
    },
  },
  required: ['field_id', 'value'],
  additionalProperties: false,
})

const REGION_FIELD = {
  id: 'cfd_region',
  object_type: 'person',
  key: 'region',
  label: 'Region',
  type: 'text',
  options: [],
  description: '',
  sort_order: 0,
  created_at: '2026-12-03T00:00:00.000Z',
  updated_at: '2026-12-03T00:00:00.000Z',
}

describe('Export these first', () => {
  it('starts an export of the same selection, then offers its file', async () => {
    let exportReads = 0
    const texts: string[] = []
    const { posts } = setup({
      list: catalogStub([EXPORT, DELETE]),
      post: (path, body) => {
        if (path === '/bulk-actions/preview') return { count: 2, over_limit: false }

        const action = (body as Record<string, unknown>).action

        return wireJob({ id: action === 'core.export' ? 'bjob_export' : 'bjob_1', action })
      },
      get: (path) => {
        if (path !== '/bulk-actions/bjob_export') throw new Error(`Unexpected get ${path}`)

        exportReads += 1

        return exportReads === 1
          ? wireJob({ id: 'bjob_export', action: 'core.export', status: 'running' })
          : wireJob({
              id: 'bjob_export',
              action: 'core.export',
              status: 'completed',
              processed_count: 2,
              succeeded_count: 2,
              download_url: '/v1/bulk-actions/bjob_export/download',
            })
      },
      getText: (path) => {
        texts.push(path)

        return 'id,name\n'
      },
    })
    const createObjectURL = (): string => 'blob:export'

    URL.createObjectURL = createObjectURL
    URL.revokeObjectURL = (): void => undefined

    fireEvent.click(checkbox(PAGE_BOX))
    fireEvent.click(await screen.findByRole('button', { name: 'Actions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Export these first' }))

    await waitFor(() => {
      expect(posts.some((post) => post.path === '/bulk-actions' && post.body.action === 'core.export')).toBe(true)
    })
    expect(posts.find((post) => post.path === '/bulk-actions')?.body).toEqual({
      target_type: 'person',
      action: 'core.export',
      params: {},
      selection: { ids: ['per_1', 'per_2'] },
    })

    // The file is built when it is downloaded, so the delete waits for it.
    const run = screen.getByRole('button', { name: 'Run on 2 people' }) as HTMLButtonElement

    expect(run.disabled).toBe(true)
    expect(screen.getByText(/The file shows the records as they are when you download it/)).toBeTruthy()

    const download = await screen.findByRole('button', { name: 'Download CSV' }, { timeout: 4000 })

    // Finished but not saved: still held.
    expect(run.disabled).toBe(true)

    fireEvent.click(download)

    await waitFor(() => {
      expect(texts).toEqual(['/bulk-actions/bjob_export/download'])
    })
    await waitFor(() => {
      expect(run.disabled).toBe(false)
    })
    // The export panel is still there beside the confirmation.
    expect(screen.getByRole('region', { name: 'Export' })).toBeTruthy()
  })

  it('keeps the export and its hold across Back and Continue', async () => {
    const purge = catalogEntry(
      'acme.purge',
      'Purge',
      {
        type: 'object',
        properties: { reason: { type: 'string', enum: ['spam', 'duplicate'] } },
        required: ['reason'],
        additionalProperties: false,
      },
      true,
    )

    setup({
      list: catalogStub([EXPORT, purge]),
      post: (path, body) =>
        path === '/bulk-actions/preview'
          ? { count: 2, over_limit: false }
          : wireJob({ id: 'bjob_export', action: (body as Record<string, unknown>).action }),
      get: () => wireJob({ id: 'bjob_export', action: 'core.export', status: 'running' }),
    })

    fireEvent.click(checkbox(PAGE_BOX))
    fireEvent.click(await screen.findByRole('button', { name: 'Actions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Purge' }))
    fireEvent.change(screen.getByRole('combobox', { name: 'Reason' }), { target: { value: 'spam' } })
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Export these first' }))
    await screen.findByRole('region', { name: 'Export' })

    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))

    // The same export is back, still holding Run, with its way out.
    const run = (await screen.findByRole('button', { name: 'Run on 2 people' })) as HTMLButtonElement

    expect(screen.getByRole('region', { name: 'Export' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Export these first' })).toBeNull()
    expect(run.disabled).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Go on without the file' }))
    fireEvent.click(screen.getByRole('button', { name: 'Yes, go on without it' }))

    await waitFor(() => {
      expect(run.disabled).toBe(false)
    })
  })

  it('holds the delete until the reader says to go on without the file', async () => {
    setup({
      list: catalogStub([EXPORT, DELETE]),
      post: (path, body) =>
        path === '/bulk-actions/preview'
          ? { count: 2, over_limit: false }
          : wireJob({ id: 'bjob_export', action: (body as Record<string, unknown>).action }),
      get: () => wireJob({ id: 'bjob_export', action: 'core.export', status: 'running' }),
    })

    fireEvent.click(checkbox(PAGE_BOX))
    fireEvent.click(await screen.findByRole('button', { name: 'Actions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Export these first' }))

    const run = screen.getByRole('button', { name: 'Run on 2 people' }) as HTMLButtonElement

    await screen.findByRole('region', { name: 'Export' })
    expect(run.disabled).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Go on without the file' }))
    // One click is not enough: the reader confirms.
    expect(run.disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Keep waiting' }))
    expect(run.disabled).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Go on without the file' }))
    fireEvent.click(screen.getByRole('button', { name: 'Yes, go on without it' }))

    await waitFor(() => {
      expect(run.disabled).toBe(false)
    })
  })

  it('is not offered when the catalog has no export', async () => {
    setup({
      list: catalogStub([DELETE]),
      post: () => ({ count: 2, over_limit: false }),
    })

    fireEvent.click(checkbox(PAGE_BOX))
    fireEvent.click(await screen.findByRole('button', { name: 'Actions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))

    expect(await screen.findByText('This cannot be undone.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Export these first' })).toBeNull()
  })
})

describe('Phase 2 forms', () => {
  it('sets a custom field: a field picker, then that field’s own input', async () => {
    const { posts } = setup({
      list: (path) => {
        if (path === '/bulk-actions/catalog') return { items: [SET_FIELD], nextCursor: null }
        if (path === '/custom_fields') return { items: [REGION_FIELD], nextCursor: null }

        throw new Error(`Unexpected list ${path}`)
      },
      post: () => ({ count: 1, over_limit: false }),
    })

    fireEvent.click(checkbox('Select Ada'))
    fireEvent.click(await screen.findByRole('button', { name: 'Actions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Set field' }))

    expect(screen.getByText('Choose a field first.')).toBeTruthy()

    const field = screen.getByRole('combobox', { name: 'Field' })

    await screen.findByRole('option', { name: 'Region' })
    fireEvent.change(field, { target: { value: 'cfd_region' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add…' }))

    const input = screen.getByRole('textbox')

    fireEvent.change(input, { target: { value: 'APAC' } })
    fireEvent.blur(input)
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))

    expect(await screen.findByText('Set Region to APAC for 1 person.')).toBeTruthy()
    expect(posts.at(-1)?.body).toEqual({
      target_type: 'person',
      action: 'core.set_custom_field',
      params: { field_id: 'cfd_region', value: 'APAC' },
      selection: { ids: ['per_1'] },
    })
  })

  it('runs a preset action without asking for the preset param', async () => {
    const { posts } = setup(
      {
        list: catalogStub([REMOVE_FROM_LIST]),
        post: () => ({ count: 1, over_limit: false }),
      },
      {
        presets: {
          'core.remove_from_list': {
            label: 'Remove from this list',
            params: { list_id: 'lst_1' },
            choices: { list_id: 'Investors' },
          },
        },
      },
    )

    fireEvent.click(checkbox('Select Ada'))
    fireEvent.click(await screen.findByRole('button', { name: 'Actions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove from this list' }))

    expect(await screen.findByText('Remove 1 person from Investors.')).toBeTruthy()
    expect(screen.queryByRole('combobox', { name: 'List' })).toBeNull()
    expect(posts.at(-1)?.body).toEqual({
      target_type: 'person',
      action: 'core.remove_from_list',
      params: { list_id: 'lst_1' },
      selection: { ids: ['per_1'] },
    })
  })
})

describe('The job progress panel', () => {
  it('links to the job on the Bulk jobs page', async () => {
    setup({
      list: catalogStub([DELETE]),
      post: (path) => (path === '/bulk-actions/preview' ? { count: 2, over_limit: false } : wireJob()),
      get: () => wireJob({ status: 'completed', processed_count: 2, succeeded_count: 2 }),
    })

    fireEvent.click(checkbox(PAGE_BOX))
    fireEvent.click(await screen.findByRole('button', { name: 'Actions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Run on 2 people' }))

    const progress = await screen.findByRole('region', { name: 'Delete progress' })
    const link = within(progress).getByRole('link', { name: 'Open in Bulk jobs' })

    expect(link.getAttribute('href')).toBe('/bulk-jobs/bjob_1')
  })
})
