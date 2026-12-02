import { BULK_ACTION_TARGET_TYPES, BULK_JOB_STATUSES } from '@kelpie/schemas'
import { sql } from 'drizzle-orm'
import { index, integer, jsonb, pgTable, text, uniqueIndex } from 'drizzle-orm/pg-core'

import { checkOneOf, createdAt, moment, primaryId } from '../../lib/columns.ts'
import { users } from '../auth/schema.ts'
import { workspaces } from '../workspace/schema.ts'

export { BULK_ACTION_TARGET_TYPES, BULK_JOB_STATUSES } from '@kelpie/schemas'

/** One failed record as the job keeps it. Capped at `BULK_ACTION_MAX_STORED_FAILURES`. */
export interface StoredBulkFailure {
  readonly record_id: string
  readonly record_name: string | null
  readonly code: string
  readonly message: string
}

/**
 * One run of one bulk action over a fixed set of records.
 *
 * The row is what the UI and agents read. The pg-boss job on
 * `bulk-actions.run` only drives the work. `record_ids` is the selection as
 * resolved when the job was created, without the ids that named no record:
 * those are counted in `skipped_count` from the start, so `total_count` minus
 * the length of `record_ids` is how many there were. `processed_count` counts
 * both, and the worker resumes at `processed_count` minus that number.
 *
 * `caller` is the creator's identity (`auth/storedCaller.ts`), never a whole
 * actor: the worker rebuilds the actor from it, so a member removed or a key
 * deleted since the job was created stops the job. `requested_by` says who
 * may read the job without a role check (`user:<id>` or `api_key:<id>`), and
 * scopes the idempotency key. `created_by_id` is the person, null for a
 * workspace key.
 */
export const bulkJobs = pgTable(
  'bulk_jobs',
  {
    id: primaryId(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    targetType: text('target_type').notNull(),
    actionKey: text('action_key').notNull(),
    params: jsonb('params').$type<Record<string, unknown>>().notNull(),
    recordIds: text('record_ids').array().notNull(),
    status: text('status').notNull(),
    totalCount: integer('total_count').notNull(),
    processedCount: integer('processed_count').notNull().default(0),
    succeededCount: integer('succeeded_count').notNull().default(0),
    skippedCount: integer('skipped_count').notNull().default(0),
    failedCount: integer('failed_count').notNull().default(0),
    failures: jsonb('failures').$type<StoredBulkFailure[]>().notNull().default([]),
    /** Why the job itself stopped. Set only with status `failed`. */
    failureReason: text('failure_reason'),
    cancelRequestedAt: moment('cancel_requested_at'),
    idempotencyKey: text('idempotency_key'),
    requestedBy: text('requested_by').notNull(),
    caller: jsonb('caller').$type<Record<string, unknown>>().notNull(),
    createdById: text('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    startedAt: moment('started_at'),
    finishedAt: moment('finished_at'),
  },
  (table) => [
    checkOneOf('bulk_jobs_status_check', table.status, BULK_JOB_STATUSES),
    checkOneOf('bulk_jobs_target_type_check', table.targetType, BULK_ACTION_TARGET_TYPES),
    index('bulk_jobs_workspace_created_idx').on(table.workspaceId, table.createdAt, table.id),
    uniqueIndex('bulk_jobs_idempotency_idx')
      .on(table.workspaceId, table.requestedBy, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} is not null`),
  ],
)
