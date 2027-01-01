import { companySchema } from '@kelpie/schemas'

import { ADDRESS_RULES, booleanQuery, crudRoutes, idQuery, termQuery } from '../../lib/routeDescriptions.ts'
import type { RouteDescription } from '../../lib/routeDescriptions.ts'
import { COMPANY_SORTS, DEFAULT_COMPANY_SORT } from './repository.ts'
import { createBody, updateBody } from './routes.ts'

/** `/v1/companies`, as the OpenAPI document describes it. */
export const companiesRoutes: readonly RouteDescription[] = crudRoutes({
  path: '/companies',
  operations: 'companies',
  tag: 'Companies',
  one: 'a company',
  many: 'companies',
  record: { name: 'Company', schema: companySchema },
  create: createBody,
  update: updateBody,
  sorts: COMPANY_SORTS,
  defaultSort: DEFAULT_COMPANY_SORT,
  filters: [
    termQuery(),
    idQuery('person_id', 'Keeps the companies where any of these people hold a position.'),
    booleanQuery('is_own', 'True keeps the companies that are this workspace itself. False keeps the rest.'),
  ],
  notes: {
    create: ADDRESS_RULES,
    update: ADDRESS_RULES,
  },
})
