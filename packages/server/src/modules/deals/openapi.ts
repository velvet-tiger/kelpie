import { convertPipelineRecordBody, dealSchema } from '@kelpie/schemas'

import { crudRoutes, idQuery, termQuery } from '../../lib/routeDescriptions.ts'
import type { RouteDescription } from '../../lib/routeDescriptions.ts'
import { convertRoute } from '../conversions/openapi.ts'
import { DEAL_SORTS, DEFAULT_DEAL_SORT } from './repository.ts'
import { createBody, updateBody } from './routes.ts'

/** `/v1/deals`, as the OpenAPI document describes it. */
export const dealsRoutes: readonly RouteDescription[] = [
  ...crudRoutes({
    path: '/deals',
    operations: 'deals',
    tag: 'Deals',
    one: 'a deal',
    many: 'deals',
    record: { name: 'Deal', schema: dealSchema },
    create: createBody,
    update: updateBody,
    createErrors: [404],
    sorts: DEAL_SORTS,
    defaultSort: DEFAULT_DEAL_SORT,
    filters: [
      termQuery(),
      idQuery('company_id', 'Keeps the records linked to any of these companies.'),
      idQuery('stage_id', 'Keeps the records in any of these pipeline stages.'),
      idQuery('person_id', 'Keeps the records linked to any of these people.'),
    ],
  }),
  convertRoute({
    path: '/deals',
    operations: 'deals',
    tag: 'Deals',
    one: 'a deal',
    body: { name: 'PipelineRecordConvert', schema: convertPipelineRecordBody },
  }),
]
