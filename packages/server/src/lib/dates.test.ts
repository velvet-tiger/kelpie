import { describe, expect, it } from 'vitest'

import { isoDateSchema } from './dates.ts'

describe('isoDateSchema', () => {
  it.each(['2026-10-11', '0001-01-01', '2024-02-29'])('accepts %s', (value) => {
    expect(isoDateSchema.safeParse(value).success).toBe(true)
  })

  /** JavaScript dates have a year zero and Postgres dates do not, so the insert would fail as a 500. */
  it('refuses year 0000', () => {
    const parsed = isoDateSchema.safeParse('0000-01-01')

    expect(parsed.success).toBe(false)
    expect(parsed.error?.issues[0]?.message).toBe('Use a year from 0001')
  })

  it.each(['2026-02-30', '2026-1-1', 'yesterday'])('refuses %s', (value) => {
    expect(isoDateSchema.safeParse(value).success).toBe(false)
  })
})
