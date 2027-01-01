import { convertPipelineRecordBody, opportunitySchema } from '@kelpie/schemas'

import { crudRoutes, idQuery, termQuery } from '../../lib/routeDescriptions.ts'
import type { RouteDescription } from '../../lib/routeDescriptions.ts'
import { convertRoute } from '../conversions/openapi.ts'
import { DEFAULT_OPPORTUNITY_SORT, OPPORTUNITY_SORTS } from './repository.ts'
import { createBody, updateBody } from './routes.ts'

/** `/v1/opportunities`, as the OpenAPI document describes it. */
export const opportunitiesRoutes: readonly RouteDescription[] = [
  ...crudRoutes({
    path: '/opportunities',
    operations: 'opportunities',
    tag: 'Opportunities',
    one: 'an opportunity',
    many: 'opportunities',
    record: { name: 'Opportunity', schema: opportunitySchema },
    create: createBody,
    update: updateBody,
    createErrors: [404],
    sorts: OPPORTUNITY_SORTS,
    defaultSort: DEFAULT_OPPORTUNITY_SORT,
    filters: [
      termQuery(),
      idQuery('kind', 'Keeps the records of any of these kinds.'),
      idQuery('company_id', 'Keeps the records linked to any of these companies.'),
      idQuery('stage_id', 'Keeps the records in any of these pipeline stages.'),
      idQuery('person_id', 'Keeps the records linked to any of these people.'),
    ],
  }),
  convertRoute({
    path: '/opportunities',
    operations: 'opportunities',
    tag: 'Opportunities',
    one: 'an opportunity',
    body: { name: 'PipelineRecordConvert', schema: convertPipelineRecordBody },
  }),
]
