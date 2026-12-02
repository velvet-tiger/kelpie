import type { BulkActionRegistry } from '../../runtime/bulkActions.ts'
import type { Queryable } from '../../runtime/transaction.ts'
import { setFieldAction, stageMoveAction } from '../bulkActionTargets.ts'
import { updateBody } from './routes.ts'
import type { OpportunitiesService } from './service.ts'

/**
 * Bulk actions on opportunity records, through the opportunities service's own update, so
 * a stage move files the same `stage_changed` activity and event as a
 * single move. A stage must be one of the opportunity pipeline's own: another
 * pipeline's stage is a 422 at create, not a failure on every record.
 */
export function registerOpportunitiesBulkActions(registry: BulkActionRegistry, db: Queryable, service: OpportunitiesService): void {
  registry.action(
    stageMoveAction({
      db,
      key: 'opportunities.move_stage',
      targetType: 'opportunity',
      kind: 'opportunity',
      params: updateBody.pick({ stage_id: true }).required(),
      get: (actor, id) => service.get(actor, id),
      write: (actor, id, stageId) => service.update(actor, id, { stageId }),
    }),
  )

  registry.action(
    setFieldAction({
      key: 'opportunities.set_expected_close',
      label: 'Set expected close',
      targetType: 'opportunity',
      // Null clears it, as on a single edit.
      params: updateBody.pick({ expected_close: true }).required(),
      get: (actor, id) => service.get(actor, id),
      isSet: (record, params) => record.expectedClose === params.expected_close,
      write: (actor, id, params) => service.update(actor, id, { expectedClose: params.expected_close }),
    }),
  )

  registry.action(
    setFieldAction({
      key: 'opportunities.set_kind',
      label: 'Set kind',
      targetType: 'opportunity',
      params: updateBody.pick({ kind: true }).required(),
      get: (actor, id) => service.get(actor, id),
      isSet: (opportunity, params) => opportunity.kind === params.kind,
      write: (actor, id, params) => service.update(actor, id, { kind: params.kind }),
    }),
  )
}
