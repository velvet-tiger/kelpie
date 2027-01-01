import { sampleDataCountsSchema } from '@kelpie/schemas'

import type { RouteDescription } from '../../lib/routeDescriptions.ts'

/** The sample data action, as the OpenAPI document describes it. */
export const sampleDataRoutes: readonly RouteDescription[] = [
  {
    method: 'POST',
    path: '/workspaces/:id/sample-data',
    operationId: 'sample_data_install',
    tag: 'Workspaces',
    summary: 'Add sample records to a workspace',
    description: 'Existing records stay. A sample email or domain that is already present is a `409`.',
    responses: [
      {
        status: 201,
        description: 'How many of each record were added.',
        json: { name: 'SampleDataCounts', schema: sampleDataCountsSchema },
      },
    ],
  },
]
