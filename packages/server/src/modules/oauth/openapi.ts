import { oauthDecisionSchema, oauthGrantSchema, oauthRequestSchema } from '@kelpie/schemas'

import { NO_CONTENT } from '../../lib/routeDescriptions.ts'
import type { NamedSchema, RouteDescription } from '../../lib/routeDescriptions.ts'
import { approveBody } from './routes.ts'

const decision: NamedSchema = { name: 'OAuthDecision', schema: oauthDecisionSchema }

/** `/v1/oauth`, as the OpenAPI document describes it. The protocol endpoints at `/oauth` are not under `/v1`. */
export const oauthRoutes: readonly RouteDescription[] = [
  {
    method: 'GET',
    path: '/oauth/requests/:id',
    operationId: 'oauth_requests_get',
    tag: 'Connected apps',
    summary: 'Get a connection request to approve or deny',
    access: 'session',
    responses: [
      { status: 200, description: 'The request.', json: { name: 'OAuthRequest', schema: oauthRequestSchema } },
    ],
  },
  {
    method: 'POST',
    path: '/oauth/requests/:id/approve',
    operationId: 'oauth_requests_approve',
    tag: 'Connected apps',
    summary: 'Approve a connection request',
    access: 'session',
    body: { name: 'OAuthApprove', schema: approveBody },
    responses: [{ status: 200, description: 'Where to send the browser.', json: decision }],
  },
  {
    method: 'POST',
    path: '/oauth/requests/:id/deny',
    operationId: 'oauth_requests_deny',
    tag: 'Connected apps',
    summary: 'Deny a connection request',
    access: 'session',
    responses: [{ status: 200, description: 'Where to send the browser.', json: decision }],
  },
  {
    method: 'GET',
    path: '/oauth/grants',
    operationId: 'oauth_grants_list',
    tag: 'Connected apps',
    summary: 'List the apps the signed-in person connected',
    description: 'Not paged: `next_cursor` is always null.',
    access: 'session',
    responses: [
      { status: 200, description: 'The grants.', page: { name: 'OAuthGrant', schema: oauthGrantSchema } },
    ],
  },
  {
    method: 'DELETE',
    path: '/oauth/grants/:id',
    operationId: 'oauth_grants_delete',
    tag: 'Connected apps',
    summary: 'Disconnect an app from one workspace',
    access: 'session',
    responses: [NO_CONTENT],
  },
  {
    method: 'DELETE',
    path: '/oauth/connections/:id',
    operationId: 'oauth_connections_delete',
    tag: 'Connected apps',
    summary: 'Disconnect an app from every workspace',
    access: 'session',
    responses: [NO_CONTENT],
  },
]
