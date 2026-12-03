import { OPEN_PLAN_ITEM_STATUSES, PLAN_ITEM_TARGET_TYPES } from '@kelpie/schemas'
import type { BulkActionTargetType, PlanItemTargetType } from '@kelpie/schemas'
import { z } from 'zod'

import type { Actor } from '../../lib/actor.ts'
import type { BulkActionRegistry } from '../../runtime/bulkActions.ts'
import type { Queryable } from '../../runtime/transaction.ts'
import { requireTeamMember, setFieldAction } from '../bulkActionTargets.ts'
import { createBody, updateBody } from './routes.ts'
import type { PlansService } from './service.ts'

const addItemParams = createBody
  .pick({ title: true, date: true })
  // Absent or null leaves the item unassigned, as the panel's own form does.
  .extend({ owner_id: createBody.shape.owner_id.unwrap().optional() })

type AddItemParams = z.infer<typeof addItemParams>

/**
 * The pipelines `plans.add_item` covers. Enquiries and events take plan items
 * one at a time, but the bulk action is for the four sales and partner
 * pipelines only.
 */
const ADD_ITEM_TARGET_TYPES = ['deal', 'opportunity', 'partnership', 'raise'] as const satisfies readonly PlanItemTargetType[]

function isPlanItemTargetType(targetType: BulkActionTargetType): targetType is PlanItemTargetType {
  return PLAN_ITEM_TARGET_TYPES.some((planTarget) => planTarget === targetType)
}

/** Whether the record already has an open item with this title, date and owner. */
async function hasMatchingOpenItem(
  service: PlansService,
  actor: Actor,
  targetType: PlanItemTargetType,
  targetId: string,
  params: AddItemParams,
): Promise<boolean> {
  const ownerId = params.owner_id ?? null
  let cursor: string | undefined

  // A record holds a handful of open items, so this is one page in practice.
  for (;;) {
    const page = await service.list(
      actor,
      { targetType, targetIds: [targetId], statuses: OPEN_PLAN_ITEM_STATUSES },
      { limit: '100', ...(cursor === undefined ? {} : { cursor }) },
    )

    if (page.items.some((item) => item.title === params.title && item.date === params.date && item.ownerId === ownerId)) {
      return true
    }

    if (page.nextCursor === null) return false

    cursor = page.nextCursor
  }
}

/** Bulk actions on plan items, through the plans service's own update. */
export function registerPlansBulkActions(registry: BulkActionRegistry, db: Queryable, service: PlansService): void {
  registry.action(
    setFieldAction({
      key: 'plans.mark_done',
      label: 'Mark done',
      targetType: 'plan_item',
      params: z.strictObject({}),
      get: (actor, id) => service.get(actor, id),
      isSet: (item) => item.status === 'done',
      write: (actor, id) => service.update(actor, id, { status: 'done' }),
    }),
  )

  registry.action(
    setFieldAction({
      key: 'plans.reassign',
      label: 'Reassign',
      targetType: 'plan_item',
      // Null leaves it unassigned, as on a single edit.
      params: updateBody.pick({ owner_id: true }).required(),
      // Once here, so an unknown member is one 404 at create, not a failure per item.
      check: (actor, params) => requireTeamMember(db, actor, params.owner_id),
      get: (actor, id) => service.get(actor, id),
      isSet: (item, params) => item.ownerId === params.owner_id,
      write: (actor, id, params) => service.update(actor, id, { ownerId: params.owner_id }),
    }),
  )

  registry.action(
    setFieldAction({
      key: 'plans.reschedule',
      label: 'Reschedule',
      targetType: 'plan_item',
      params: updateBody.pick({ date: true }).required(),
      get: (actor, id) => service.get(actor, id),
      isSet: (item, params) => item.date === params.date,
      write: (actor, id, params) => service.update(actor, id, { date: params.date }),
    }),
  )

  // Creates a Plan item on each record, so it needs the plan item write scope
  // as well as the record's. An item with the same title, date and owner
  // that is still open is the same next step: the record is skipped.
  registry.action<AddItemParams>({
    key: 'plans.add_item',
    label: 'Add a plan item',
    targetTypes: ADD_ITEM_TARGET_TYPES,
    params: addItemParams,
    scope: 'write',
    extraScopes: ['plan_items:write'],
    destructive: false,
    // Once here, so an unknown member is one 404 at create, not a failure per record.
    check: (actor, _targetType, params) => requireTeamMember(db, actor, params.owner_id ?? null),
    run: async (actor, targetType, recordId, params) => {
      if (!isPlanItemTargetType(targetType)) throw new Error(`"${targetType}" records have no plan items`)

      if (await hasMatchingOpenItem(service, actor, targetType, recordId, params)) {
        return { result: 'skipped', reason: 'already_planned' }
      }

      await service.create(actor, {
        targetType,
        targetId: recordId,
        title: params.title,
        date: params.date,
        ownerId: params.owner_id ?? null,
        status: 'todo',
      })

      return { result: 'succeeded' }
    },
  })
}
