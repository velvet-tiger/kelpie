import { handbookPageSchema } from '@kelpie/schemas'

import { crudRoutes, idQuery, termQuery } from '../../lib/routeDescriptions.ts'
import type { RouteDescription } from '../../lib/routeDescriptions.ts'
import { DEFAULT_HANDBOOK_PAGE_SORT, HANDBOOK_PAGE_SORTS } from './repository.ts'
import { createBody, updateBody } from './routes.ts'

/** `/v1/handbook_pages`, as the OpenAPI document describes it. */
export const handbookRoutes: readonly RouteDescription[] = crudRoutes({
  path: '/handbook_pages',
  operations: 'handbook_pages',
  tag: 'Handbook',
  one: 'a handbook page',
  many: 'handbook pages',
  record: { name: 'HandbookPage', schema: handbookPageSchema },
  create: createBody,
  update: updateBody,
  sorts: HANDBOOK_PAGE_SORTS,
  defaultSort: DEFAULT_HANDBOOK_PAGE_SORT,
  filters: [
    termQuery(),
    idQuery('slug', 'Keeps the pages with any of these slugs.'),
  ],
})
