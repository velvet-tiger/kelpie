import { PLAN_ITEM_STATUSES, PLAN_ITEM_TARGET_TYPES, planItemSchema } from '@kelpie/schemas'
import { z } from 'zod'

import { crudRoutes, enumQuery, idQuery } from '../../lib/routeDescriptions.ts'
import type { RouteDescription } from '../../lib/routeDescriptions.ts'
import { DEFAULT_PLAN_ITEM_SORT, PLAN_ITEM_SORTS } from './repository.ts'
import { createBody, updateBody } from './routes.ts'

/** `/v1/plan_items`, as the OpenAPI document describes it. */
export const plansRoutes: readonly RouteDescription[] = crudRoutes({
  path: '/plan_items',
  operations: 'plan_items',
  tag: 'Plan items',
  one: 'a plan item',
  many: 'plan items',
  record: { name: 'PlanItem', schema: planItemSchema },
  create: createBody,
  update: updateBody,
  createErrors: [404],
  sorts: PLAN_ITEM_SORTS,
  defaultSort: DEFAULT_PLAN_ITEM_SORT,
  filters: [
    enumQuery('target_type', 'Keeps the items on this record type.', PLAN_ITEM_TARGET_TYPES),
    idQuery('target_id', 'Keeps the items on any of these records.'),
    enumQuery('status', 'Keeps the items in any of these states.', PLAN_ITEM_STATUSES, { repeatable: true }),
    { name: 'from', description: 'Keeps the items dated on or after this day.', schema: z.iso.date() },
    { name: 'to', description: 'Keeps the items dated on or before this day.', schema: z.iso.date() },
  ],
})
