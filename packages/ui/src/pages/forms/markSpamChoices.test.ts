import type { FormSubmission } from '@kelpie/schemas'
import { describe, expect, it } from 'vitest'

import { blockSenderStartsTicked, markSpamRecordChoices, submittedEmail } from './markSpamChoices.ts'

/**
 * What the "Mark as spam" confirmation offers to delete, and which boxes start
 * ticked. A delete cannot be undone, so only a record the submission created
 * starts ticked.
 */

function submission(overrides: Partial<FormSubmission> = {}): FormSubmission {
  const stamp = new Date('2026-12-01T09:00:00.000Z')

  return {
    id: 'sub_1',
    formId: 'form_1',
    submittedAt: stamp,
    status: 'accepted',
    spamReason: null,
    answers: { ff_email: ' Alex@Example.com ', ff_name: 'Alex' },
    personId: 'person_1',
    companyId: 'company_1',
    positionId: null,
    dealId: 'deal_1',
    opportunityId: null,
    partnershipId: null,
    enquiryId: null,
    createdRecordIds: ['person_1', 'deal_1'],
    heldAt: null,
    markedBy: null,
    actionLog: [],
    createdAt: stamp,
    ...overrides,
  }
}

describe('markSpamRecordChoices', () => {
  it('lists each linked record, ticked only when the submission created it', () => {
    const names = new Map([['person_1', 'Alex Rivera']])

    expect(markSpamRecordChoices(submission(), names)).toEqual([
      { target: 'person', id: 'person_1', label: 'Person: Alex Rivera', origin: 'created', widens: false, ticked: true },
      { target: 'company', id: 'company_1', label: 'Company', origin: 'matched', widens: true, ticked: false },
      { target: 'deal', id: 'deal_1', label: 'Deal', origin: 'created', widens: false, ticked: true },
    ])
  })

  it('leaves a company it created unticked, because its delete takes other people\'s positions', () => {
    const choices = markSpamRecordChoices(
      submission({ createdRecordIds: ['person_1', 'company_1', 'deal_1'] }),
      new Map(),
    )

    expect(choices.map((choice) => [choice.target, choice.origin, choice.ticked])).toEqual([
      ['person', 'created', true],
      ['company', 'created', false],
      ['deal', 'created', true],
    ])
  })

  it('ticks nothing on a submission stored before created ids were recorded', () => {
    const choices = markSpamRecordChoices(submission({ createdRecordIds: null }), new Map())

    expect(choices.map((choice) => [choice.origin, choice.ticked])).toEqual([
      ['unknown', false],
      ['unknown', false],
      ['unknown', false],
    ])
  })

  it('offers nothing for a submission with no links', () => {
    expect(
      markSpamRecordChoices(
        submission({ personId: null, companyId: null, dealId: null, createdRecordIds: [] }),
        new Map(),
      ),
    ).toEqual([])
  })
})

describe('submittedEmail', () => {
  const fields = [
    { id: 'ff_name', mapTo: 'person.name' },
    { id: 'ff_email', mapTo: 'person.email' },
  ]

  it('reads the email field, trimmed and lowercased', () => {
    expect(submittedEmail(fields, submission())).toBe('alex@example.com')
  })

  it('is null when the form has no email field, or the answer is blank or for an old field', () => {
    expect(submittedEmail([{ id: 'ff_name', mapTo: 'person.name' }], submission())).toBeNull()
    expect(submittedEmail(fields, submission({ answers: { ff_email: '  ' } }))).toBeNull()
    expect(submittedEmail([{ id: 'ff_new', mapTo: 'person.email' }], submission())).toBeNull()
  })
})

describe('blockSenderStartsTicked', () => {
  it('ticks only when the submission created the person', () => {
    expect(blockSenderStartsTicked(submission())).toBe(true)
    expect(blockSenderStartsTicked(submission({ createdRecordIds: ['deal_1'] }))).toBe(false)
    expect(blockSenderStartsTicked(submission({ createdRecordIds: null }))).toBe(false)
    expect(blockSenderStartsTicked(submission({ personId: null }))).toBe(false)
  })
})
