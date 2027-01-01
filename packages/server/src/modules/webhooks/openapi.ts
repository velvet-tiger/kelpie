import {
  WEBHOOK_DELIVERY_STATUSES,
  WEBHOOK_STATUSES,
  createdWebhookSchema,
  webhookDeliverySchema,
  webhookSchema,
} from '@kelpie/schemas'

import { NO_CONTENT, enumQuery, pageQuery } from '../../lib/routeDescriptions.ts'
import type { NamedSchema, RouteDescription } from '../../lib/routeDescriptions.ts'
import { DEFAULT_DELIVERY_SORT, DEFAULT_WEBHOOK_SORT, DELIVERY_SORTS, WEBHOOK_SORTS } from './repository.ts'
import { createBody, rotateBody, updateBody } from './routes.ts'

const webhook: NamedSchema = { name: 'Webhook', schema: webhookSchema }
const created: NamedSchema = { name: 'CreatedWebhook', schema: createdWebhookSchema }

/** `/v1/webhooks`, as the OpenAPI document describes it. */
export const webhooksRoutes: readonly RouteDescription[] = [
  {
    method: 'GET',
    path: '/webhooks',
    operationId: 'webhooks_list',
    tag: 'Webhooks',
    summary: 'List webhooks',
    query: [
      enumQuery('status', 'Keeps the webhooks in this state.', WEBHOOK_STATUSES),
      ...pageQuery(WEBHOOK_SORTS, DEFAULT_WEBHOOK_SORT),
    ],
    responses: [{ status: 200, description: 'A page of webhooks.', page: webhook }],
  },
  {
    method: 'POST',
    path: '/webhooks',
    operationId: 'webhooks_create',
    tag: 'Webhooks',
    summary: 'Create a webhook',
    description: 'Each event may be listed once.',
    body: { name: 'WebhookCreate', schema: createBody },
    responses: [
      { status: 201, description: 'The webhook with its signing `secret`, which no later read returns.', json: created },
    ],
  },
  {
    method: 'GET',
    path: '/webhooks/:id',
    operationId: 'webhooks_get',
    tag: 'Webhooks',
    summary: 'Get a webhook',
    responses: [{ status: 200, description: 'The webhook.', json: webhook }],
  },
  {
    method: 'PATCH',
    path: '/webhooks/:id',
    operationId: 'webhooks_update',
    tag: 'Webhooks',
    summary: 'Update a webhook',
    description: 'A field that is absent is left as it is. Each event may be listed once.',
    body: { name: 'WebhookUpdate', schema: updateBody },
    responses: [{ status: 200, description: 'The webhook after the change.', json: webhook }],
  },
  {
    method: 'POST',
    path: '/webhooks/:id/rotate_secret',
    operationId: 'webhooks_rotate_secret',
    tag: 'Webhooks',
    summary: 'Replace the signing secret of a webhook',
    description: 'With `overlap: true`, deliveries are signed with the old secret too for a time.',
    body: { name: 'WebhookRotateSecret', schema: rotateBody, optional: true },
    responses: [
      { status: 200, description: 'The webhook with its new `secret`, which no later read returns.', json: created },
    ],
  },
  {
    method: 'DELETE',
    path: '/webhooks/:id',
    operationId: 'webhooks_delete',
    tag: 'Webhooks',
    summary: 'Delete a webhook',
    responses: [NO_CONTENT],
  },
  {
    method: 'GET',
    path: '/webhooks/:id/deliveries',
    operationId: 'webhook_deliveries_list',
    tag: 'Webhooks',
    summary: 'List the deliveries of a webhook',
    query: [
      enumQuery('status', 'Keeps the deliveries with this result.', WEBHOOK_DELIVERY_STATUSES),
      ...pageQuery(DELIVERY_SORTS, DEFAULT_DELIVERY_SORT),
    ],
    responses: [
      {
        status: 200,
        description: 'A page of deliveries.',
        page: { name: 'WebhookDelivery', schema: webhookDeliverySchema },
      },
    ],
  },
]
