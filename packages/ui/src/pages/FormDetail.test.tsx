import { QueryClient } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'

import { ApiProvider } from '../api/ApiProvider.tsx'
import { ApiError } from '../api/client.ts'
import type { ApiClient } from '../api/client.ts'
import { stubClient } from '../testing/stubClient.ts'
import { FormDetail } from './FormDetail.tsx'

afterEach(cleanup)

/**
 * The Duplicate button on a form's page. The page mounts at its real route, so a
 * copy's navigation shows in the location, and every request goes through the
 * stub client as it does in the other page tests.
 */

const FORM_ID = 'frm_source'
const COPY_ID = 'frm_copy'

const PREFERENCES = {
  timezone: 'UTC',
  theme: 'system',
  email_digest: true,
  mention_emails: true,
  product_updates: true,
  list_views: {},
}

/** A form in the wire shape the API answers with. It carries no fields, which the header does not need. */
function wireForm(id: string, name: string, status: 'active' | 'paused'): Record<string, unknown> {
  return {
    id,
    name,
    title: name,
    description: null,
    status,
    fields: [],
    thank_you_message: 'Thanks. We will be in touch.',
    create_deal: false,
    deal_stage_id: null,
    deal_name_template: null,
    create_opportunity: false,
    opportunity_kind: null,
    opportunity_stage_id: null,
    opportunity_name_template: null,
    opportunity_owner_id: null,
    create_partnership: false,
    partnership_kind: null,
    partnership_stage_id: null,
    partnership_name_template: null,
    partnership_owner_id: null,
    create_enquiry: false,
    enquiry_source: null,
    enquiry_stage_id: null,
    enquiry_name_template: null,
    enquiry_owner_id: null,
    person_tags: [],
    company_tags: [],
    list_ids: [],
    attach_targets: [],
    notify_email: false,
    notify_recipients: [],
    notify_subject: '',
    notify_body: '',
    auto_reply: false,
    auto_reply_subject: '',
    auto_reply_body: '',
    auto_reply_reply_to: null,
    require_spam_check: false,
    slug: 'website-contact',
    created_at: '2026-07-01T00:00:00.000Z',
    updated_at: '2026-08-01T00:00:00.000Z',
  }
}

/** A client that answers the form and its submissions, and answers the duplicate with `answer`. */
function formClient(answer: (body: unknown) => unknown): ApiClient {
  return stubClient({
    get: (path) => {
      if (path === `/forms/${FORM_ID}`) {
        return wireForm(FORM_ID, 'Website contact', 'active')
      }

      if (path === `/forms/${COPY_ID}`) {
        return wireForm(COPY_ID, 'Website contact (copy)', 'paused')
      }

      if (path === '/account/preferences') {
        return PREFERENCES
      }

      throw new Error(`Unexpected get ${path}`)
    },
    list: (path) => {
      if (
        path === '/people' ||
        path === '/companies' ||
        path === `/forms/${FORM_ID}/submissions`
      ) {
        return { items: [], nextCursor: null }
      }

      throw new Error(`Unexpected list ${path}`)
    },
    post: (path, body) => {
      if (path === `/forms/${FORM_ID}/duplicate`) {
        return answer(body)
      }

      throw new Error(`Unexpected post ${path}`)
    },
  })
}

function LocationProbe(): React.JSX.Element {
  const location = useLocation()

  return <p data-testid="location">{location.pathname}</p>
}

function renderFormPage(client: ApiClient): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })

  render(
    <ApiProvider baseUrl="http://localhost/v1" client={client} queryClient={queryClient}>
      <MemoryRouter initialEntries={[`/forms/${FORM_ID}`]}>
        <Routes>
          <Route
            path="forms/:id"
            element={
              <>
                <FormDetail />
                <LocationProbe />
              </>
            }
          />
        </Routes>
      </MemoryRouter>
    </ApiProvider>,
  )
}

function currentPath(): string | null {
  return screen.getByTestId('location').textContent
}

describe('FormDetail duplicate button', () => {
  it('opens the copy once the copy is made, and sends no name by default', async () => {
    const bodies: unknown[] = []

    renderFormPage(
      formClient((body) => {
        bodies.push(body)

        return wireForm(COPY_ID, 'Website contact (copy)', 'paused')
      }),
    )

    fireEvent.click(await screen.findByRole('button', { name: 'Duplicate' }))

    await waitFor(() => {
      expect(currentPath()).toBe(`/forms/${COPY_ID}`)
    })
    expect(await screen.findByText('Website contact (copy)')).toBeTruthy()
    expect(bodies).toEqual([{}])
  })

  it('holds the button on "Duplicating…" until the copy is answered', async () => {
    let answer: (value: unknown) => void = () => undefined
    const copy = new Promise<unknown>((resolve) => {
      answer = resolve
    })

    renderFormPage(formClient(() => copy))

    fireEvent.click(await screen.findByRole('button', { name: 'Duplicate' }))

    const pending = await screen.findByRole('button', { name: 'Duplicating…' })

    expect(pending.hasAttribute('disabled')).toBe(true)

    answer(wireForm(COPY_ID, 'Website contact (copy)', 'paused'))

    await waitFor(() => {
      expect(currentPath()).toBe(`/forms/${COPY_ID}`)
    })
  })

  it('shows the reason when the copy fails the create checks, and stays on the form', async () => {
    renderFormPage(
      formClient(() => {
        throw new ApiError(422, 'validation_failed', 'Request body is invalid', [
          { field: 'fields.0.map_to', message: 'Unknown map target person.custom_fields.topic' },
        ])
      }),
    )

    fireEvent.click(await screen.findByRole('button', { name: 'Duplicate' }))

    expect(await screen.findByText('Request body is invalid')).toBeTruthy()
    expect(screen.getByText('fields.0.map_to')).toBeTruthy()
    expect(currentPath()).toBe(`/forms/${FORM_ID}`)
  })
})
