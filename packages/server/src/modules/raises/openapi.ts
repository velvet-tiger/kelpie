import { convertPipelineRecordBody, raiseSchema } from '@kelpie/schemas'

import { crudRoutes, idQuery, termQuery } from '../../lib/routeDescriptions.ts'
import type { RouteDescription } from '../../lib/routeDescriptions.ts'
import { convertRoute } from '../conversions/openapi.ts'
import { DEFAULT_RAISE_SORT, RAISE_SORTS } from './repository.ts'
import { createBody, updateBody } from './routes.ts'

/** `/v1/raises`, as the OpenAPI document describes it. */
export const raisesRoutes: readonly RouteDescription[] = [
  ...crudRoutes({
    path: '/raises',
    operations: 'raises',
    tag: 'Raises',
    one: 'a raise',
    many: 'raises',
    record: { name: 'Raise', schema: raiseSchema },
    create: createBody,
    update: updateBody,
    createErrors: [404],
    sorts: RAISE_SORTS,
    defaultSort: DEFAULT_RAISE_SORT,
    filters: [
      termQuery(),
      idQuery('company_id', 'Keeps the records linked to any of these companies.'),
      idQuery('stage_id', 'Keeps the records in any of these pipeline stages.'),
      idQuery('person_id', 'Keeps the records linked to any of these people.'),
    ],
  }),
  convertRoute({
    path: '/raises',
    operations: 'raises',
    tag: 'Raises',
    one: 'a raise',
    body: { name: 'PipelineRecordConvert', schema: convertPipelineRecordBody },
  }),
]
