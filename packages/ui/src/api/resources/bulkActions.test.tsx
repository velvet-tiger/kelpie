import { QueryClient } from '@tanstack/react-query'
import { cleanup, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it } from 'vitest'

import { ApiProvider } from '../ApiProvider.tsx'
import { stubClient } from '../../testing/stubClient.ts'
import { useRefreshAfterBulkJob } from './bulkActions.ts'

afterEach(cleanup)

function refreshedNames(targetType: 'person' | 'enquiry', actionKey: string): readonly unknown[] {
  const queryClient = new QueryClient()
  const names: unknown[] = []

  queryClient.invalidateQueries = (filters): Promise<void> => {
    names.push(filters?.queryKey?.[0])

    return Promise.resolve()
  }

  const wrapper = ({ children }: { readonly children: ReactNode }): React.JSX.Element => (
    <ApiProvider client={stubClient({})} queryClient={queryClient}>
      {children}
    </ApiProvider>
  )
  const { result } = renderHook(() => useRefreshAfterBulkJob(), { wrapper })

  result.current(targetType, actionKey)

  return names
}

describe('useRefreshAfterBulkJob', () => {
  it('refreshes the records an action creates on other types', () => {
    expect(refreshedNames('person', 'positions.add_to_company')).toEqual(
      expect.arrayContaining(['people', 'positions', 'companies']),
    )
    expect(refreshedNames('person', 'events.invite')).toEqual(expect.arrayContaining(['attendances', 'events']))
    expect(refreshedNames('person', 'hiring.add_candidate')).toEqual(expect.arrayContaining(['candidates']))
    expect(refreshedNames('enquiry', 'enquiries.convert_to_deal')).toEqual(expect.arrayContaining(['enquiries', 'deals']))
  })

  it('refreshes only the type and the shared reads for an action that creates nothing', () => {
    expect(refreshedNames('person', 'core.add_tags')).toEqual(['people', 'activities', 'lists', 'tags', 'dashboard'])
  })
})
