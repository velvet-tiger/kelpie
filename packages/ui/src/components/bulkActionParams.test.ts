import type { BulkActionCatalogEntry } from '@kelpie/schemas'
import { describe, expect, it } from 'vitest'

import { initialParamValues, paramFieldsFor, paramsFromValues, takesNoParams } from './bulkActionParams.ts'

function entry(properties: Record<string, unknown>, required: readonly string[]): BulkActionCatalogEntry {
  return {
    key: 'test.action',
    label: 'Test',
    targetTypes: ['deal'],
    paramsSchema: { type: 'object', properties, required, additionalProperties: false },
    destructive: false,
  }
}

const NULLABLE_DATE = {
  anyOf: [{ type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }, { type: 'null' }],
}

describe('paramFieldsFor', () => {
  it('reads a nullable date and a nullable owner', () => {
    const fields = paramFieldsFor(
      entry({ expected_close: NULLABLE_DATE, owner_id: { anyOf: [{ type: 'string' }, { type: 'null' }] } }, [
        'expected_close',
        'owner_id',
      ]),
      'deal',
    )

    expect(fields).toEqual([
      { name: 'expected_close', label: 'Expected close', kind: 'date', nullable: true },
      { name: 'owner_id', label: 'Owner', kind: 'member', nullable: true },
    ])
  })

  it('uses the labels the app already shows for an enum', () => {
    const fields = paramFieldsFor(
      entry({ status: { type: 'string', enum: ['draft', 'scheduled'] } }, ['status']),
      'event',
    )

    expect(fields?.[0]).toMatchObject({
      kind: 'enum',
      options: [
        { value: 'draft', label: 'Draft' },
        { value: 'scheduled', label: 'Scheduled' },
      ],
    })
  })

  it('refuses a param it has no picker for, and a stage on a type with no pipeline', () => {
    expect(paramFieldsFor(entry({ audience_id: { type: 'string' } }, ['audience_id']), 'person')).toBeUndefined()
    expect(paramFieldsFor(entry({ stage_id: { type: 'string' } }, ['stage_id']), 'person')).toBeUndefined()
  })
})

describe('paramsFromValues', () => {
  const fields = paramFieldsFor(entry({ expected_close: NULLABLE_DATE }, ['expected_close']), 'deal') ?? []

  it('holds back until a required field is filled, and sends null for a cleared one', () => {
    expect(paramsFromValues(fields, initialParamValues(fields))).toBeUndefined()
    expect(paramsFromValues(fields, { expected_close: '2027-01-31' })).toEqual({ expected_close: '2027-01-31' })
    expect(paramsFromValues(fields, { expected_close: null })).toEqual({ expected_close: null })
  })
})

describe('takesNoParams', () => {
  it('is true only for an action with nothing required', () => {
    expect(takesNoParams(entry({}, []))).toBe(true)
    expect(takesNoParams(entry({ expected_close: NULLABLE_DATE }, ['expected_close']))).toBe(false)
  })
})
