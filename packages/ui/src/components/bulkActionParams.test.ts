import type { BulkActionCatalogEntry } from '@kelpie/schemas'
import { describe, expect, it } from 'vitest'

import { initialParamValues, paramFieldsFor, paramsFromValues } from './bulkActionParams.ts'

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

  it('draws an unknown simple param from its schema, and refuses one no input fits', () => {
    expect(paramFieldsFor(entry({ audience_id: { type: 'string' } }, ['audience_id']), 'person')).toEqual([
      { name: 'audience_id', label: 'Audience id', kind: 'text', nullable: false },
    ])
    expect(paramFieldsFor(entry({ limit: { type: 'number' } }, []), 'person')).toEqual([
      { name: 'limit', label: 'Limit', kind: 'number', integer: false, nullable: false, optional: true },
    ])
    expect(paramFieldsFor(entry({ mapping: { type: 'object' } }, ['mapping']), 'person')).toBeUndefined()
    expect(
      paramFieldsFor(entry({ ids: { type: 'array', items: { type: 'string' } } }, ['ids']), 'person'),
    ).toBeUndefined()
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

describe('paramsFromValues for schema-drawn fields', () => {
  const fields =
    paramFieldsFor(entry({ priority: { type: 'integer' }, note: { type: 'string' } }, ['priority']), 'person') ?? []

  it('sends a number, refuses a fraction for an integer, and leaves an empty optional field out', () => {
    expect(paramsFromValues(fields, { priority: '2', note: '' })).toEqual({ priority: 2 })
    expect(paramsFromValues(fields, { priority: '2.5', note: '' })).toBeUndefined()
    expect(paramsFromValues(fields, { priority: '1', note: ' hi ' })).toEqual({ priority: 1, note: 'hi' })
  })
})

/** `customFieldWireValue.nullable()` as the server's `z.toJSONSchema` writes it. */
const CUSTOM_VALUE = {
  anyOf: [
    {
      anyOf: [
        { type: 'string', maxLength: 65536 },
        { type: 'number' },
        { type: 'boolean' },
        { type: 'array', items: { type: 'string' } },
        {
          type: 'object',
          properties: { amount_cents: { type: 'integer' }, currency: { type: 'string' } },
          required: ['amount_cents', 'currency'],
        },
      ],
    },
    { type: 'null' },
  ],
}

describe('Set field and the record pickers', () => {
  it('reads field_id and value as a custom field and a value for it', () => {
    const fields = paramFieldsFor(
      entry({ field_id: { type: 'string' }, value: CUSTOM_VALUE }, ['field_id', 'value']),
      'person',
    )

    expect(fields).toEqual([
      { name: 'field_id', label: 'Field', kind: 'customField', objectType: 'person' },
      { name: 'value', label: 'Value', kind: 'customValue', objectType: 'person', fieldParam: 'field_id' },
    ])
  })

  it('refuses a custom value with no field beside it, and draws a plain value param from its schema', () => {
    expect(paramFieldsFor(entry({ value: CUSTOM_VALUE }, ['value']), 'person')).toBeUndefined()
    expect(paramFieldsFor(entry({ value: { type: 'string' } }, ['value']), 'person')).toEqual([
      { name: 'value', label: 'Value', kind: 'text', nullable: false },
    ])
  })

  it('refuses a custom field on a type that has none', () => {
    expect(
      paramFieldsFor(entry({ field_id: { type: 'string' }, value: CUSTOM_VALUE }, ['field_id', 'value']), 'decision'),
    ).toBeUndefined()
  })

  it('sends a currency in the wire shape, null to clear, and nothing until a value is chosen', () => {
    const fields = paramFieldsFor(
      entry({ field_id: { type: 'string' }, value: CUSTOM_VALUE }, ['field_id', 'value']),
      'person',
    )

    if (fields === undefined) throw new Error('expected fields')

    expect(paramsFromValues(fields, initialParamValues(fields))).toBeUndefined()
    expect(
      paramsFromValues(fields, { field_id: 'cfd_1', value: { amountCents: 1250, currency: 'AUD' } }),
    ).toEqual({ field_id: 'cfd_1', value: { amount_cents: 1250, currency: 'AUD' } })
    expect(paramsFromValues(fields, { field_id: 'cfd_1', value: null })).toEqual({ field_id: 'cfd_1', value: null })
    expect(paramsFromValues(fields, { field_id: 'cfd_1', value: false })).toEqual({ field_id: 'cfd_1', value: false })
    expect(paramsFromValues(fields, { field_id: 'cfd_1', value: 3 })).toEqual({ field_id: 'cfd_1', value: 3 })
  })

  it('draws event_id, role_id and company_id as record pickers, and title and date from their schemas', () => {
    const fields = paramFieldsFor(
      entry(
        {
          event_id: { type: 'string' },
          role_id: { type: 'string' },
          company_id: { type: 'string' },
          title: { type: 'string', minLength: 1 },
          date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
        },
        ['event_id', 'role_id', 'company_id', 'title', 'date'],
      ),
      'person',
    )

    expect(fields).toEqual([
      { name: 'event_id', label: 'Event', kind: 'record', recordType: 'event' },
      { name: 'role_id', label: 'Role', kind: 'record', recordType: 'role' },
      { name: 'company_id', label: 'Company', kind: 'record', recordType: 'company' },
      { name: 'title', label: 'Title', kind: 'text', nullable: false },
      { name: 'date', label: 'Date', kind: 'date', nullable: false },
    ])
  })
})
