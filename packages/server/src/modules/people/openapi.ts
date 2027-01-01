import { personSchema } from '@kelpie/schemas'

import { crudRoutes, idQuery, termQuery } from '../../lib/routeDescriptions.ts'
import type { RouteDescription } from '../../lib/routeDescriptions.ts'
import { DEFAULT_PERSON_SORT, PERSON_SORTS } from './repository.ts'
import { createBody, updateBody } from './routes.ts'

/** What the schema of `addresses` checks and JSON Schema cannot say. */
const ADDRESS_RULES =
  '`addresses` holds at most one of each `kind`. When it is not empty, exactly one is `primary`. Each needs at least one location field, and `country` is an ISO 3166-1 alpha-2 code.'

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
