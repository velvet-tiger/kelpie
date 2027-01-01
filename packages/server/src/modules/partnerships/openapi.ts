import { convertPipelineRecordBody, partnershipSchema } from '@kelpie/schemas'

import { crudRoutes, idQuery, termQuery } from '../../lib/routeDescriptions.ts'
import type { RouteDescription } from '../../lib/routeDescriptions.ts'
import { convertRoute } from '../conversions/openapi.ts'
import { DEFAULT_PARTNERSHIP_SORT, PARTNERSHIP_SORTS } from './repository.ts'
import { createBody, updateBody } from './routes.ts'

/** `/v1/partnerships`, as the OpenAPI document describes it. */
export const partnershipsRoutes: readonly RouteDescription[] = [
  ...crudRoutes({
    path: '/partnerships',
    operations: 'partnerships',
    tag: 'Partnerships',
    one: 'a partnership',
    many: 'partnerships',
    record: { name: 'Partnership', schema: partnershipSchema },
    create: createBody,
    update: updateBody,
    createErrors: [404],
    sorts: PARTNERSHIP_SORTS,
    defaultSort: DEFAULT_PARTNERSHIP_SORT,
    filters: [
      termQuery(),
      idQuery('kind', 'Keeps the records of any of these kinds.'),
      idQuery('company_id', 'Keeps the records linked to any of these companies.'),
      idQuery('stage_id', 'Keeps the records in any of these pipeline stages.'),
      idQuery('person_id', 'Keeps the records linked to any of these people.'),
    ],
  }),
  convertRoute({
    path: '/partnerships',
    operations: 'partnerships',
    tag: 'Partnerships',
    one: 'a partnership',
    body: { name: 'PipelineRecordConvert', schema: convertPipelineRecordBody },
  }),
]
