import { TAG_TARGET_TYPES, tagSuggestionsSchema } from '@kelpie/schemas'
import { z } from 'zod'

import { capQuery, enumQuery } from '../../lib/routeDescriptions.ts'
import type { RouteDescription } from '../../lib/routeDescriptions.ts'
import { DEFAULT_TAG_LIMIT, MAX_TAG_TERM_LENGTH } from './service.ts'

/** `/v1/tags`, as the OpenAPI document describes it. */
export const tagsRoutes: readonly RouteDescription[] = [
  {
    method: 'GET',
    path: '/tags',
    operationId: 'tags_list',
    tag: 'Tags',
    summary: 'List the tags in use',
    description: 'Not paged.',
    query: [
      { name: 'q', description: 'Keeps the tags that match this text.', schema: z.string().max(MAX_TAG_TERM_LENGTH) },
      enumQuery('target_type', 'Counts tags on these record types only.', TAG_TARGET_TYPES, { repeatable: true }),
      capQuery('How many tags to return.', DEFAULT_TAG_LIMIT),
    ],
    responses: [
      { status: 200, description: 'The tags.', json: { name: 'TagSuggestions', schema: tagSuggestionsSchema } },
    ],
  },
]
