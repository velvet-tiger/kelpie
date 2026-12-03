import { z } from 'zod'

import { AppError } from '../../lib/errors.ts'
import type { BulkActionRegistry, BulkRecordOutcome } from '../../runtime/bulkActions.ts'
import type { Queryable } from '../../runtime/transaction.ts'
import { requireFirstClosedStage, setFieldAction, stageMoveAction } from '../bulkActionTargets.ts'
import type { ConversionsService } from '../conversions/index.ts'
import { updateBody } from './routes.ts'
import type { EnquiriesService, EnquiryView } from './service.ts'

const ALREADY_CONVERTED: BulkRecordOutcome = { result: 'skipped', reason: 'already_converted' }

function isConverted(enquiry: EnquiryView): boolean {
  return enquiry.convertedDealId !== null || enquiry.convertedTargetId !== null
}

/**
 * Bulk actions on enquiry records, through the enquiries service's own update, so
 * a stage move files the same `stage_changed` activity and event as a
 * single move. A stage must be one of the enquiry pipeline's own: another
 * pipeline's stage is a 422 at create, not a failure on every record.
 */
export function registerEnquiriesBulkActions(
  registry: BulkActionRegistry,
  db: Queryable,
  service: EnquiriesService,
  conversions: ConversionsService,
): void {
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

  // The conversion `POST /v1/enquiries/:id/convert` runs, with its default
  // target: a Deal. It creates a Deal, so it needs `deals:write` as well as
  // the enquiry's write scope, as the single conversion does.
  registry.action({
    key: 'enquiries.convert_to_deal',
    label: 'Convert to deal',
    targetTypes: ['enquiry'],
    params: z.strictObject({}),
    scope: 'write',
    extraScopes: ['deals:write'],
    destructive: false,
    run: async (actor, _targetType, enquiryId) => {
      if (isConverted(await service.get(actor, enquiryId))) return ALREADY_CONVERTED

      try {
        await conversions.convert(actor, 'enquiry', enquiryId, { targetType: 'deal' })
      } catch (error: unknown) {
        // Converted by someone else since the read. Any other conflict, such
        // as a deal pipeline with no stages, is a failure of this record.
        if (error instanceof AppError && error.code === 'conflict' && isConverted(await service.get(actor, enquiryId))) {
          return ALREADY_CONVERTED
        }

        throw error
      }

      return { result: 'succeeded' }
    },
  })
}
