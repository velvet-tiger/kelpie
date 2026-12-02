import { z } from 'zod'

import type { BulkActionRegistry } from '../../runtime/bulkActions.ts'
import type { Queryable } from '../../runtime/transaction.ts'
import { requireStageWithSlug, setFieldAction, stageMoveAction } from '../bulkActionTargets.ts'
import { updateBody } from './routes.ts'
import type { RaisesService } from './service.ts'

/** The seeded stage a passed raise sits in. */
const PASSED_STAGE = 'passed'

/**
 * Bulk actions on raise records, through the raises service's own update, so
 * a stage move files the same `stage_changed` activity and event as a
 * single move. A stage must be one of the raise pipeline's own: another
 * pipeline's stage is a 422 at create, not a failure on every record.
 */
export function registerRaisesBulkActions(registry: BulkActionRegistry, db: Queryable, service: RaisesService): void {
  registry.action(
    stageMoveAction({
      db,
      key: 'raises.move_stage',
      targetType: 'raise',
      kind: 'raise',
      params: updateBody.pick({ stage_id: true }).required(),
      get: (actor, id) => service.get(actor, id),
      write: (actor, id, stageId) => service.update(actor, id, { stageId }),
    }),
  )

  registry.action(
    setFieldAction({
      key: 'raises.set_expected_close',
      label: 'Set expected close',
      targetType: 'raise',
      // Null clears it, as on a single edit.
      params: updateBody.pick({ expected_close: true }).required(),
      get: (actor, id) => service.get(actor, id),
      isSet: (record, params) => record.expectedClose === params.expected_close,
      write: (actor, id, params) => service.update(actor, id, { expectedClose: params.expected_close }),
    }),
  )

  // "Passed" is the pipeline's `passed` stage plus a reason, as the raise
  // page records it. Both are written in one update, so one activity.
  registry.action(
    setFieldAction({
      key: 'raises.mark_passed',
      label: 'Mark as passed',
      targetType: 'raise',
      // Required here: a pass without a reason is a stage move.
      params: z.strictObject({ pass_reason: updateBody.shape.pass_reason.unwrap().unwrap() }),
      check: async (actor) => {
        await requireStageWithSlug(db, actor, 'raise', PASSED_STAGE)
      },
      get: async (actor, id) => ({
        raise: await service.get(actor, id),
        passed: await requireStageWithSlug(db, actor, 'raise', PASSED_STAGE),
      }),
      isSet: ({ raise, passed }, params) => raise.stageId === passed.id && raise.passReason === params.pass_reason,
      write: async (actor, id, params) => {
        const passed = await requireStageWithSlug(db, actor, 'raise', PASSED_STAGE)

        return service.update(actor, id, { stageId: passed.id, passReason: params.pass_reason })
      },
    }),
  )
}
