import { describe, expect, it } from 'vitest'

import type { ApiKeyGranularScope, ApiKeyScopeResourceRow } from './apiKeyScopes.ts'
import {
  API_KEY_EXTRA_SCOPES,
  API_KEY_GRANULAR_SCOPES,
  API_KEY_OBJECT_DATA_RESOURCES,
  API_KEY_SCOPE_GROUPS,
  API_KEY_SCOPE_LABELS,
} from './apiKeyScopes.ts'

const gridRows: readonly ApiKeyScopeResourceRow[] = API_KEY_SCOPE_GROUPS.flatMap((group) => group.resources)

function rowScopes(row: ApiKeyScopeResourceRow): ApiKeyGranularScope[] {
  return [row.read, row.write, row.delete].filter((scope): scope is ApiKeyGranularScope => scope !== undefined)
}

describe('API_KEY_SCOPE_GROUPS', () => {
  it('places every granular scope except the extra permissions exactly once', () => {
    const extras = API_KEY_EXTRA_SCOPES as readonly string[]
    const placed = gridRows.flatMap(rowScopes).sort()
    const expected = API_KEY_GRANULAR_SCOPES.filter((scope) => !extras.includes(scope)).sort()

    expect(placed).toEqual(expected)
  })

  it('gives a delete scope only to object data resources', () => {
    const deletable = gridRows.filter((row) => row.delete !== undefined).map((row) => row.read)

    expect(deletable).toEqual(API_KEY_OBJECT_DATA_RESOURCES.map((resource) => `${resource}:read`))
  })

  it('names each row after its read label, and each write or delete scope after the same name', () => {
    for (const row of gridRows) {
      expect(API_KEY_SCOPE_LABELS[row.read]).toBe(`${row.label} (read)`)

      if (row.write !== undefined) {
        expect(API_KEY_SCOPE_LABELS[row.write]).toBe(`${row.label} (write)`)
      }

      if (row.delete !== undefined) {
        expect(API_KEY_SCOPE_LABELS[row.delete]).toBe(`${row.label} (delete)`)
      }
    }
  })

  it('keeps the three blocks in order', () => {
    expect(API_KEY_SCOPE_GROUPS.map((group) => group.label)).toEqual(['Object data', 'Object config', 'Workspace admin'])
  })
})
