import { relinkEmailDomainsCountsSchema } from '@kelpie/schemas'

import type { RouteDescription } from '../../lib/routeDescriptions.ts'

/** The relink action, as the OpenAPI document describes it. */
export const emailDomainLinkerRoutes: readonly RouteDescription[] = [
  {
    method: 'POST',
    path: '/workspaces/:id/relink-email-domains',
    operationId: 'workspaces_relink_email_domains',
    tag: 'Workspaces',
    summary: 'Link people to companies by email domain',
    responses: [
      {
        status: 200,
        description: 'What the sweep did.',
        json: { name: 'RelinkEmailDomainsCounts', schema: relinkEmailDomainsCountsSchema },
      },
    ],
  },
]
