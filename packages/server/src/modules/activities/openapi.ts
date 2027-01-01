import { RECORD_TARGET_TYPES, activitySchema } from '@kelpie/schemas'

import { enumQuery, idQuery, pageQuery } from '../../lib/routeDescriptions.ts'
import type { RouteDescription } from '../../lib/routeDescriptions.ts'
import { ACTIVITY_SORTS, DEFAULT_ACTIVITY_SORT } from './repository.ts'

/** `/v1/activities`, as the OpenAPI document describes it. */
export const activitiesRoutes: readonly RouteDescription[] = [
  {
    method: 'GET',
    path: '/activities',
    operationId: 'activities_list',
    tag: 'Activities',
    summary: 'List the activity of one record',
    query: [
      enumQuery('target_type', 'The type of the record.', RECORD_TARGET_TYPES, { required: true }),
      { ...idQuery('target_id', 'The record.'), repeatable: false, required: true },
      ...pageQuery(ACTIVITY_SORTS, DEFAULT_ACTIVITY_SORT),
    ],
    errors: [404],
    responses: [{ status: 200, description: 'A page of activity.', page: { name: 'Activity', schema: activitySchema } }],
  },
]
