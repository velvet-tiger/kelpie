import { apiKeySchema, createdApiKeySchema } from '@kelpie/schemas'

import { NO_CONTENT, enumQuery } from '../../lib/routeDescriptions.ts'
import type { RouteDescription } from '../../lib/routeDescriptions.ts'
import { KEY_KINDS } from './keys.ts'
import { createBody } from './routes.ts'

/** `/v1/api-keys`, as the OpenAPI document describes it. */
export const apiKeysRoutes: readonly RouteDescription[] = [
  {
    method: 'POST',
    path: '/api-keys',
    operationId: 'api_keys_create',
    tag: 'API keys',
    summary: 'Create an API key',
    description:
      'With no `scopes`, the key gets the default ones. `full_access: true` gives every scope and cannot be sent with `scopes`.',
    body: { name: 'ApiKeyCreate', schema: createBody },
    responses: [
      {
        status: 201,
        description: 'The key with its `secret`, which no later request returns.',
        json: { name: 'CreatedApiKey', schema: createdApiKeySchema },
      },
    ],
  },
  {
    method: 'GET',
    path: '/api-keys',
    operationId: 'api_keys_list',
    tag: 'API keys',
    summary: 'List API keys',
    description: 'Not paged: `next_cursor` is always null.',
    query: [enumQuery('kind', 'Which keys to list.', KEY_KINDS, { required: true })],
    responses: [{ status: 200, description: 'The keys.', page: { name: 'ApiKey', schema: apiKeySchema } }],
  },
  {
    method: 'DELETE',
    path: '/api-keys/:id',
    operationId: 'api_keys_delete',
    tag: 'API keys',
    summary: 'Revoke an API key',
    responses: [NO_CONTENT],
  },
]
