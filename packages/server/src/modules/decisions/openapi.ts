import { RECORD_TARGET_TYPES, decisionSchema } from '@kelpie/schemas'

import { booleanQuery, crudRoutes, enumQuery, idQuery, termQuery } from '../../lib/routeDescriptions.ts'
import type { RouteDescription } from '../../lib/routeDescriptions.ts'
import { DECISION_SORTS, DEFAULT_DECISION_SORT } from './repository.ts'
import { confirmBody, createBody, updateBody } from './routes.ts'

/** `/v1/decisions`, as the OpenAPI document describes it. */
export const decisionsRoutes: readonly RouteDescription[] = [
  ...crudRoutes({
    path: '/decisions',
    operations: 'decisions',
    tag: 'Decisions',
    one: 'a decision',
    many: 'decisions',
    record: { name: 'Decision', schema: decisionSchema },
    create: createBody,
    update: updateBody,
    createErrors: [404],
    sorts: DECISION_SORTS,
    defaultSort: DEFAULT_DECISION_SORT,
    filters: [
      enumQuery('target_type', 'Keeps the decisions on this record type.', RECORD_TARGET_TYPES),
      idQuery('target_id', 'Keeps the decisions on any of these records.'),
      termQuery(),
      booleanQuery('confirmed', 'True keeps the decisions a member confirmed. False keeps the proposals.'),
    ],
    notes: {
      list: 'A decision with a null `confirmed_at` is a proposal and not a commitment.',
      create: 'A decision that a key creates is a proposal until a member confirms it, unless the key has the `decisions:commit` scope.',
      update: 'Without the `decisions:commit` scope, a key cannot change the text of a confirmed decision.',
    },
  }),
  {
    method: 'POST',
    path: '/decisions/:id/confirm',
    operationId: 'decisions_confirm',
    tag: 'Decisions',
    summary: 'Confirm a proposed decision',
    description: 'Send the `updated_at` you read to refuse the confirmation when the text has changed since.',
    access: 'session',
    body: { name: 'DecisionConfirm', schema: confirmBody, optional: true },
    responses: [{ status: 200, description: 'The confirmed decision.', json: { name: 'Decision', schema: decisionSchema } }],
  },
]
