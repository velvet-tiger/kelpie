import { BULK_JOB_STATUSES } from '@kelpie/schemas'
import type { BulkJobStatus } from '@kelpie/schemas'
import { z } from 'zod'

import type { ModuleEventCatalog } from '../../runtime/module.ts'

/**
 * Domain events published by the bulk-actions module.
 *
 * Each record a job changes publishes its own module's event, as a single
 * change does. This module owns only the one event per job, with its final
 * status and counts. A job is not a record type, so no webhook carries it.
 */

export const bulkActionsEvents = {
  'bulk_actions.job.completed': z.object({
    action: z.string(),
    targetType: z.string(),
    status: z.enum(BULK_JOB_STATUSES),
    totalCount: z.number().int(),
    succeededCount: z.number().int(),
    skippedCount: z.number().int(),
    failedCount: z.number().int(),
  }),
} satisfies ModuleEventCatalog

export interface BulkJobCompletedData {
  readonly action: string
  readonly targetType: string
  readonly status: BulkJobStatus
  readonly totalCount: number
  readonly succeededCount: number
  readonly skippedCount: number
  readonly failedCount: number
}

declare module '../../runtime/events.ts' {
  interface KelpieEventMap {
    'bulk_actions.job.completed': BulkJobCompletedData
  }
}
