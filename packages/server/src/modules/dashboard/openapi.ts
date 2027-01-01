import { dashboardSchema } from '@kelpie/schemas'

import { capQuery } from '../../lib/routeDescriptions.ts'
import type { RouteDescription } from '../../lib/routeDescriptions.ts'
import { DEFAULT_SIGNAL_LIMIT } from './attention.ts'

/** `/v1/dashboard`, as the OpenAPI document describes it. */
export const dashboardRoutes: readonly RouteDescription[] = [
  {
    method: 'GET',
    path: '/dashboard',
    operationId: 'dashboard_get',
    tag: 'Dashboard',
    summary: 'Get what needs attention in the workspace',
    query: [capQuery('How many rows each embedded list holds. Its `total` counts all of them.', DEFAULT_SIGNAL_LIMIT)],
    responses: [{ status: 200, description: 'The dashboard.', json: { name: 'Dashboard', schema: dashboardSchema } }],
  },
]
