import { SEARCH_COLLECTIONS, searchResultsSchema } from '@kelpie/schemas'
import { z } from 'zod'

import { capQuery, enumQuery } from '../../lib/routeDescriptions.ts'
import type { RouteDescription } from '../../lib/routeDescriptions.ts'
import { MAX_SEARCH_TERM_LENGTH } from './query.ts'
import { DEFAULT_SEARCH_LIMIT } from './service.ts'

/** `/v1/search`, as the OpenAPI document describes it. */
export const searchRoutes: readonly RouteDescription[] = [
  {
    method: 'GET',
    path: '/search',
    operationId: 'search_query',
    tag: 'Search',
    summary: 'Search every kind of record',
    description: 'Not paged. Narrow the query when a group has more than it shows.',
    query: [
      {
        name: 'q',
        description: 'What to search for. Not blank.',
        schema: z.string().min(1).max(MAX_SEARCH_TERM_LENGTH),
        required: true,
      },
      enumQuery('type', 'Searches only these collections.', SEARCH_COLLECTIONS, { repeatable: true }),
      capQuery('How many results each group holds. Its `total` counts all of them.', DEFAULT_SEARCH_LIMIT),
    ],
    responses: [
      { status: 200, description: 'Results by collection.', json: { name: 'SearchResults', schema: searchResultsSchema } },
    ],
  },
]
