import { consentPurposeSchema } from '@kelpie/schemas'

import { crudRoutes, termQuery } from '../../lib/routeDescriptions.ts'
import type { RouteDescription } from '../../lib/routeDescriptions.ts'
import { CONSENT_PURPOSE_SORTS, DEFAULT_CONSENT_PURPOSE_SORT } from './repository.ts'
import { createBody, updateBody } from './routes.ts'

/** `/v1/consent_purposes`, as the OpenAPI document describes it. */
export const consentPurposesRoutes: readonly RouteDescription[] = crudRoutes({
  path: '/consent_purposes',
  operations: 'consent_purposes',
  tag: 'Consent purposes',
  one: 'a consent purpose',
  many: 'consent purposes',
  record: { name: 'ConsentPurpose', schema: consentPurposeSchema },
  create: createBody,
  update: updateBody,
  sorts: CONSENT_PURPOSE_SORTS,
  defaultSort: DEFAULT_CONSENT_PURPOSE_SORT,
  filters: [
    termQuery(),
  ],
})
