import { personSchema } from '@kelpie/schemas'

import { ADDRESS_RULES, crudRoutes, idQuery, termQuery } from '../../lib/routeDescriptions.ts'
import type { RouteDescription } from '../../lib/routeDescriptions.ts'
import { DEFAULT_PERSON_SORT, PERSON_SORTS } from './repository.ts'
import { createBody, updateBody } from './routes.ts'

/** `/v1/people`, as the OpenAPI document describes it. */
export const peopleRoutes: readonly RouteDescription[] = crudRoutes({
  path: '/people',
  operations: 'people',
  tag: 'People',
  one: 'a person',
  many: 'people',
  record: { name: 'Person', schema: personSchema },
  create: createBody,
  update: updateBody,
  sorts: PERSON_SORTS,
  defaultSort: DEFAULT_PERSON_SORT,
  filters: [
    termQuery(),
    idQuery('company_id', 'Keeps the people who hold a position at any of these companies.'),
  ],
  notes: {
    create: `Send \`name\`, or a \`first_name\` or \`last_name\` to compose one from. A job title belongs to a position. ${ADDRESS_RULES}`,
    update: `Changing a name part does not change \`name\`. ${ADDRESS_RULES}`,
  },
})
