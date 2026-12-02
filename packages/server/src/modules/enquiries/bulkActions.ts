import { z } from 'zod'

import type { BulkActionRegistry } from '../../runtime/bulkActions.ts'
import type { Queryable } from '../../runtime/transaction.ts'
import { requireFirstClosedStage, setFieldAction, stageMoveAction } from '../bulkActionTargets.ts'
import { updateBody } from './routes.ts'
import type { EnquiriesService } from './service.ts'

/**
 * Bulk actions on enquiry records, through the enquiries service's own update, so
 * a stage move files the same `stage_changed` activity and event as a
 * single move. A stage must be one of the enquiry pipeline's own: another
 * pipeline's stage is a 422 at create, not a failure on every record.
 */
export function registerEnquiriesBulkActions(registry: BulkActionRegistry, db: Queryable, service: EnquiriesService): void {
  registry.action(
    stageMoveAction({
      db,
      key: 'enquiries.move_stage',
      targetType: 'enquiry',
      kind: 'enquiry',
      params: updateBody.pick({ stage_id: true }).required(),
      get: (actor, id) => service.get(actor, id),
      write: (actor, id, stageId) => service.update(actor, id, { stageId }),
    }),
  )

  // Closing moves an enquiry to its pipeline's first closed stage, where a
  // conversion to a deal puts it too.
  registry.action(
    setFieldAction({
      key: 'enquiries.close',
      label: 'Close',
      targetType: 'enquiry',
      params: z.strictObject({}),
      check: async (actor) => {
        await requireFirstClosedStage(db, actor, 'enquiry')
      },
      get: async (actor, id) => ({
        enquiry: await service.get(actor, id),
        closed: await requireFirstClosedStage(db, actor, 'enquiry'),
      }),
      isSet: ({ enquiry, closed }) => enquiry.stageId === closed.id,
      write: async (actor, id) => {
        const closed = await requireFirstClosedStage(db, actor, 'enquiry')

        return service.update(actor, id, { stageId: closed.id })
      },
    }),
  )
}
