import { z } from 'zod'

import type { BulkActionRegistry } from '../../runtime/bulkActions.ts'
import type { Queryable } from '../../runtime/transaction.ts'
import { requireTeamMember, setFieldAction } from '../bulkActionTargets.ts'
import { updateBody } from './routes.ts'
import type { PlansService } from './service.ts'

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
}
