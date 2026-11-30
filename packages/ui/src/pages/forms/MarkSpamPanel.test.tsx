import type { FormSubmission } from '@kelpie/schemas'
import { QueryClient } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ApiProvider } from '../../api/ApiProvider.tsx'
import { ApiError } from '../../api/client.ts'
import type { ClientStubs } from '../../testing/stubClient.ts'
import { stubClient } from '../../testing/stubClient.ts'
import { MarkSpamPanel } from './MarkSpamPanel.tsx'

afterEach(cleanup)

function isChecked(element: HTMLElement): boolean {
  return element instanceof HTMLInputElement && element.checked
}

/**
 * The "Mark as spam" confirmation: what it offers, what it sends, and how it
 * behaves while the request runs and when the server refuses it.
 */

const FIELDS = [
  { id: 'ff_name', mapTo: 'person.name' },
  { id: 'ff_email', mapTo: 'person.email' },
]

const STAMP = new Date('2026-12-01T09:00:00.000Z')

function submission(overrides: Partial<FormSubmission> = {}): FormSubmission {
  return {
    id: 'sub_1',
    formId: 'form_1',
    submittedAt: STAMP,
    status: 'accepted',
    spamReason: null,
    answers: { ff_name: 'Alex', ff_email: 'alex@example.com' },
    personId: 'person_1',
    companyId: 'company_1',
    positionId: null,
    dealId: 'deal_1',
    opportunityId: null,
    partnershipId: null,
    enquiryId: null,
    createdRecordIds: ['person_1', 'company_1', 'deal_1'],
    heldAt: null,
    markedBy: null,
    actionLog: [],
    createdAt: STAMP,
    ...overrides,
  }
}

/** The held submission as the server answers a mark, on the wire. */
const MARKED_WIRE = {
  submission: {
    id: 'sub_1',
    form_id: 'form_1',
    submitted_at: STAMP.toISOString(),
    status: 'spam',
    spam_reason: 'marked_by_member',
    answers: { ff_name: 'Alex', ff_email: 'alex@example.com' },
    person_id: null,
    company_id: null,
    position_id: null,
    deal_id: null,
    opportunity_id: null,
    partnership_id: null,
    enquiry_id: null,
    created_record_ids: [],
    held_at: STAMP.toISOString(),
    marked_by: 'usr_1',
    action_log: [],
    created_at: STAMP.toISOString(),
  },
  deleted_record_ids: ['deal_1', 'person_1'],
  blocked_sender: null,
}

function renderPanel(
  stubs: ClientStubs,
  record: FormSubmission = submission(),
): { readonly onClose: ReturnType<typeof vi.fn>; readonly queryClient: QueryClient } {
  const onClose = vi.fn()
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })

  // The submission's own read, as the page holds it.
  queryClient.setQueryData(['forms', 'submissions', record.formId, record.id], record)

  render(
    <ApiProvider baseUrl="http://localhost/v1" client={stubClient(stubs)} queryClient={queryClient}>
      <MarkSpamPanel
        fields={FIELDS}
        submission={record}
        nameById={new Map([['person_1', 'Alex Rivera']])}
        onClose={onClose}
      />
    </ApiProvider>,
  )

  return { onClose, queryClient }
}

describe('MarkSpamPanel', () => {
  it('ticks what the submission created, except the company, and sends the ticked ids', async () => {
    const sent: unknown[] = []
    const { onClose } = renderPanel({
      post: (_path, body) => {
        sent.push(body)

        return MARKED_WIRE
      },
    })

    expect(isChecked(screen.getByRole('checkbox', { name: /Person: Alex Rivera/u }))).toBe(true)
    expect(isChecked(screen.getByRole('checkbox', { name: /^Company/u }))).toBe(false)
    expect(screen.getByText(/removes every position at it/u)).toBeTruthy()
    expect(isChecked(screen.getByRole('checkbox', { name: /^Deal/u }))).toBe(true)
    expect(isChecked(screen.getByRole('checkbox', { name: /Block alex@example.com/u }))).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Mark as spam' }))

    await waitFor(() => {
      expect(onClose).toHaveBeenCalled()
    })
    expect(sent).toEqual([{ delete_record_ids: ['person_1', 'deal_1'], block_sender: true }])
  })

  it('starts the block box clear, with a warning, when the person was matched', () => {
    renderPanel({}, submission({ createdRecordIds: ['deal_1'] }))

    expect(isChecked(screen.getByRole('checkbox', { name: /Block alex@example.com/u }))).toBe(false)
    expect(screen.getByText(/may belong to a real contact/u)).toBeTruthy()
  })

  it('shows a refusal, stays open, and refetches the submission', async () => {
    const { onClose, queryClient } = renderPanel({
      post: () => Promise.reject(new ApiError(409, 'conflict', 'This submission is already held as spam')),
    })

    fireEvent.click(screen.getByRole('button', { name: 'Mark as spam' }))

    expect(await screen.findByText('This submission is already held as spam')).toBeTruthy()
    expect(onClose).not.toHaveBeenCalled()
    // Somebody else changed it: the page must read what it is now.
    expect(queryClient.getQueryState(['forms', 'submissions', 'form_1', 'sub_1'])?.isInvalidated).toBe(true)
  })

  it('disables the buttons while the request runs', async () => {
    renderPanel({ post: () => new Promise<unknown>(() => undefined) })

    fireEvent.click(screen.getByRole('button', { name: 'Mark as spam' }))

    const pending = await screen.findByRole('button', { name: 'Marking…' })

    expect(pending.hasAttribute('disabled')).toBe(true)
    expect(screen.getByRole('button', { name: 'Cancel' }).hasAttribute('disabled')).toBe(true)
  })

  it('offers no records when nothing is linked, and no block without an email answer', () => {
    renderPanel(
      {},
      submission({
        personId: null,
        companyId: null,
        dealId: null,
        createdRecordIds: [],
        answers: { ff_name: 'Alex' },
      }),
    )

    expect(screen.queryByText('Delete the records it linked')).toBeNull()
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.getByText(/cannot be unsent/u)).toBeTruthy()
  })
})
