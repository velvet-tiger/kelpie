import { positionSchema } from '@kelpie/schemas'

import { crudRoutes, idQuery } from '../../lib/routeDescriptions.ts'
import type { RouteDescription } from '../../lib/routeDescriptions.ts'
import { DEFAULT_POSITION_SORT, POSITION_SORTS } from './repository.ts'
import { createBody, updateBody } from './routes.ts'

/** `/v1/positions`, as the OpenAPI document describes it. */
export const positionsRoutes: readonly RouteDescription[] = crudRoutes({
  path: '/positions',
  operations: 'positions',
  tag: 'Positions',
  one: 'a position',
  many: 'positions',
  record: { name: 'Position', schema: positionSchema },
  create: createBody,
  update: updateBody,
  createErrors: [404],
  sorts: POSITION_SORTS,
  defaultSort: DEFAULT_POSITION_SORT,
  filters: [
    idQuery('person_id', 'Keeps the positions of any of these people.'),
    idQuery('company_id', 'Keeps the positions at any of these companies.'),
  ],
  notes: {
    update: 'The person and the company of a position cannot change.',
  },
})
