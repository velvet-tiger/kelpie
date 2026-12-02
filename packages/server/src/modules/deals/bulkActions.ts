import type { BulkActionRegistry } from '../../runtime/bulkActions.ts'
import type { Queryable } from '../../runtime/transaction.ts'
import { setFieldAction, stageMoveAction } from '../bulkActionTargets.ts'
import { updateBody } from './routes.ts'
import type { DealsService } from './service.ts'

/**
 * Bulk actions on deal records, through the deals service's own update, so
 * a stage move files the same `stage_changed` activity and event as a
 * single move. A stage must be one of the deal pipeline's own: another
 * pipeline's stage is a 422 at create, not a failure on every record.
 */
export function registerDealsBulkActions(registry: BulkActionRegistry, db: Queryable, service: DealsService): void {
  registry.action(
    stageMoveAction({
      db,
      key: 'deals.move_stage',
      targetType: 'deal',
      kind: 'deal',
      params: updateBody.pick({ stage_id: true }).required(),
      get: (actor, id) => service.get(actor, id),
      write: (actor, id, stageId) => service.update(actor, id, { stageId }),
    }),
  )

  registry.action(
    setFieldAction({
      key: 'deals.set_expected_close',
      label: 'Set expected close',
      targetType: 'deal',
      // Null clears it, as on a single edit.
      params: updateBody.pick({ expected_close: true }).required(),
      get: (actor, id) => service.get(actor, id),
      isSet: (record, params) => record.expectedClose === params.expected_close,
      write: (actor, id, params) => service.update(actor, id, { expectedClose: params.expected_close }),
    }),
  )
}
