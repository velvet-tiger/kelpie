import type { BulkActionRegistry } from '../../runtime/bulkActions.ts'
import type { Queryable } from '../../runtime/transaction.ts'
import { setFieldAction, stageMoveAction } from '../bulkActionTargets.ts'
import { updateBody } from './routes.ts'
import type { PartnershipsService } from './service.ts'

/**
 * Bulk actions on partnership records, through the partnerships service's own update, so
 * a stage move files the same `stage_changed` activity and event as a
 * single move. A stage must be one of the partnership pipeline's own: another
 * pipeline's stage is a 422 at create, not a failure on every record.
 */
export function registerPartnershipsBulkActions(registry: BulkActionRegistry, db: Queryable, service: PartnershipsService): void {
  registry.action(
    stageMoveAction({
      db,
      key: 'partnerships.move_stage',
      targetType: 'partnership',
      kind: 'partnership',
      params: updateBody.pick({ stage_id: true }).required(),
      get: (actor, id) => service.get(actor, id),
      write: (actor, id, stageId) => service.update(actor, id, { stageId }),
    }),
  )

  registry.action(
    setFieldAction({
      key: 'partnerships.set_next_touchpoint',
      label: 'Set next touchpoint',
      targetType: 'partnership',
      // Null clears it, as on a single edit.
      params: updateBody.pick({ next_touchpoint: true }).required(),
      get: (actor, id) => service.get(actor, id),
      isSet: (partnership, params) => partnership.nextTouchpoint === params.next_touchpoint,
      write: (actor, id, params) => service.update(actor, id, { nextTouchpoint: params.next_touchpoint }),
    }),
  )
}
