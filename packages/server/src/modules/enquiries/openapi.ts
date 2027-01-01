import { convertEnquiryBody, enquirySchema } from '@kelpie/schemas'

import { crudRoutes, idQuery, termQuery } from '../../lib/routeDescriptions.ts'
import type { RouteDescription } from '../../lib/routeDescriptions.ts'
import { convertRoute } from '../conversions/openapi.ts'
import { DEFAULT_ENQUIRY_SORT, ENQUIRY_SORTS } from './repository.ts'
import { createBody, updateBody } from './routes.ts'

/** `/v1/enquiries`, as the OpenAPI document describes it. */
export const enquiriesRoutes: readonly RouteDescription[] = [
  ...crudRoutes({
    path: '/enquiries',
    operations: 'enquiries',
    tag: 'Enquiries',
    one: 'an enquiry',
    many: 'enquiries',
    record: { name: 'Enquiry', schema: enquirySchema },
    create: createBody,
    update: updateBody,
    createErrors: [404],
    sorts: ENQUIRY_SORTS,
    defaultSort: DEFAULT_ENQUIRY_SORT,
    filters: [
      termQuery(),
      idQuery('source', 'Keeps the enquiries from any of these sources.'),
      idQuery('company_id', 'Keeps the records linked to any of these companies.'),
      idQuery('stage_id', 'Keeps the records in any of these pipeline stages.'),
      idQuery('person_id', 'Keeps the records linked to any of these people.'),
    ],
  }),
  convertRoute({
    path: '/enquiries',
    operations: 'enquiries',
    tag: 'Enquiries',
    one: 'an enquiry',
    body: { name: 'EnquiryConvert', schema: convertEnquiryBody },
  }),
]
