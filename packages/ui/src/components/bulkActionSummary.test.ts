import { describe, expect, it } from 'vitest'

import type { ParamField } from './bulkActionParams.ts'
import { runSummary } from './bulkActionSummary.ts'

const OWNER: ParamField = { name: 'owner_id', label: 'Owner', kind: 'member', nullable: true }
const LIST: ParamField = { name: 'list_id', label: 'List', kind: 'list', listType: 'person' }

describe('runSummary', () => {
  it('names an owner and a list by the text the reader picked', () => {
    expect(
      runSummary({
        actionKey: 'core.set_owner',
        actionLabel: 'Change owner',
        fields: [OWNER],
        params: { owner_id: 'mem_1' },
        choices: { owner_id: 'Ada Lovelace' },
        records: '3 deals',
      }),
    ).toBe('Change the owner of 3 deals to Ada Lovelace.')
    expect(
      runSummary({
        actionKey: 'core.add_to_list',
        actionLabel: 'Add to list',
        fields: [LIST],
        params: { list_id: 'lst_1' },
        choices: { list_id: 'Investors' },
        records: '68 people',
      }),
    ).toBe('Add 68 people to Investors.')
  })

  it('says when an owner is cleared', () => {
    expect(
      runSummary({
        actionKey: 'core.set_owner',
        actionLabel: 'Change owner',
        fields: [OWNER],
        params: { owner_id: null },
        choices: {},
        records: '1 deal',
      }),
    ).toBe('Change the owner of 1 deal to no owner.')
  })

  it('lists each param of an action it has no sentence for', () => {
    expect(
      runSummary({
        actionKey: 'mailchimp.add_to_audience',
        actionLabel: 'Add to Mailchimp audience',
        fields: [
          { name: 'audience_id', label: 'Audience', kind: 'text', nullable: false },
          { name: 'send_welcome', label: 'Send welcome', kind: 'boolean' },
        ],
        params: { audience_id: 'aud_1', send_welcome: true },
        choices: {},
        records: '2 people',
      }),
    ).toBe('Add to Mailchimp audience for 2 people: Audience aud_1, Send welcome yes.')
  })
})
