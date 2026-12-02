import { BULK_JOB_FINAL_STATUSES } from '@kelpie/schemas'
import type { BulkJobStatus } from '@kelpie/schemas'
import { and, eq, inArray, isNotNull, lt, notInArray, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'

import { keysetCondition, orderByWindow, timestampSort } from '../../lib/pagination.ts'
import type { ListWindow, SortableFields } from '../../lib/pagination.ts'
import type { Queryable, Transaction } from '../../runtime/transaction.ts'
import { workspaces } from '../workspace/schema.ts'
import { bulkJobs } from './schema.ts'
import type { StoredBulkFailure } from './schema.ts'

/**
 * Every column but `record_ids`. A job's id list can be ten thousand long,
 * and no reader but the worker needs it, which reads it a batch at a time.
 */
const jobColumns = {
  id: bulkJobs.id,
  workspaceId: bulkJobs.workspaceId,
  targetType: bulkJobs.targetType,
  actionKey: bulkJobs.actionKey,
  params: bulkJobs.params,
  status: bulkJobs.status,
  totalCount: bulkJobs.totalCount,
  recordCount: sql<number>`cardinality(${bulkJobs.recordIds})`.mapWith(Number),
  processedCount: bulkJobs.processedCount,
  succeededCount: bulkJobs.succeededCount,
  skippedCount: bulkJobs.skippedCount,
  failedCount: bulkJobs.failedCount,
  failures: bulkJobs.failures,
  failureReason: bulkJobs.failureReason,
  cancelRequestedAt: bulkJobs.cancelRequestedAt,
  idempotencyKey: bulkJobs.idempotencyKey,
  requestedBy: bulkJobs.requestedBy,
  caller: bulkJobs.caller,
  createdById: bulkJobs.createdById,
  createdAt: bulkJobs.createdAt,
  startedAt: bulkJobs.startedAt,
  finishedAt: bulkJobs.finishedAt,
}

export interface BulkJobRecord {
  readonly id: string
  readonly workspaceId: string
  readonly targetType: string
  readonly actionKey: string
  readonly params: Record<string, unknown>
  readonly status: string
  readonly totalCount: number
  /** How many ids `record_ids` holds: the records that existed when the job was created. */
  readonly recordCount: number
  readonly processedCount: number
  readonly succeededCount: number
  readonly skippedCount: number
  readonly failedCount: number
  readonly failures: StoredBulkFailure[]
  readonly failureReason: string | null
  readonly cancelRequestedAt: Date | null
  readonly idempotencyKey: string | null
  readonly requestedBy: string
  readonly caller: Record<string, unknown>
  readonly createdById: string | null
  readonly createdAt: Date
  readonly startedAt: Date | null
  readonly finishedAt: Date | null
}

export type NewBulkJob = typeof bulkJobs.$inferInsert

export const BULK_JOB_SORTS: SortableFields<BulkJobRecord> = {
  created_at: timestampSort(bulkJobs.createdAt, (job) => job.createdAt),
}

export const DEFAULT_BULK_JOB_SORT = '-created_at'

export async function insertJob(db: Queryable, values: NewBulkJob): Promise<BulkJobRecord> {
  const [created] = await db.insert(bulkJobs).values(values).returning(jobColumns)

  if (created === undefined) {
    throw new Error('insert into bulk_jobs returned no row')
  }

  return created
}

export async function findJob(db: Queryable, workspaceId: string, id: string): Promise<BulkJobRecord | undefined> {
  const [found] = await db
    .select(jobColumns)
    .from(bulkJobs)
    .where(and(eq(bulkJobs.workspaceId, workspaceId), eq(bulkJobs.id, id)))
    .limit(1)

  return found
}

export async function findJobByIdempotencyKey(
  db: Queryable,
  workspaceId: string,
  requestedBy: string,
  key: string,
): Promise<BulkJobRecord | undefined> {
  const [found] = await db
    .select(jobColumns)
    .from(bulkJobs)
    .where(
      and(
        eq(bulkJobs.workspaceId, workspaceId),
        eq(bulkJobs.requestedBy, requestedBy),
        eq(bulkJobs.idempotencyKey, key),
      ),
    )
    .limit(1)

  return found
}

/** Frees a key whose replay window has passed, so a new job may take it. */
export async function clearIdempotencyKey(db: Queryable, workspaceId: string, id: string): Promise<void> {
  await db
    .update(bulkJobs)
    .set({ idempotencyKey: null })
    .where(and(eq(bulkJobs.workspaceId, workspaceId), eq(bulkJobs.id, id)))
}

export interface BulkJobFilters {
  readonly status?: BulkJobStatus | undefined
  /** Only this requester's jobs. Absent for an admin, who reads every job. */
  readonly requestedBy?: string | undefined
  /** Only jobs on these types: the ones the caller may read. */
  readonly targetTypes: readonly string[]
}

/** @returns Up to `window.fetchLimit` rows, newest first by default. */
export function listJobs(
  db: Queryable,
  workspaceId: string,
  filters: BulkJobFilters,
  window: ListWindow<BulkJobRecord>,
): Promise<BulkJobRecord[]> {
  const conditions: (SQL | undefined)[] = [
    eq(bulkJobs.workspaceId, workspaceId),
    inArray(bulkJobs.targetType, [...filters.targetTypes]),
    filters.status === undefined ? undefined : eq(bulkJobs.status, filters.status),
    filters.requestedBy === undefined ? undefined : eq(bulkJobs.requestedBy, filters.requestedBy),
    keysetCondition(window, bulkJobs.id),
  ]

  return db
    .select(jobColumns)
    .from(bulkJobs)
    .where(and(...conditions))
    .orderBy(...orderByWindow(window, bulkJobs.id))
    .limit(window.fetchLimit)
}

/**
 * The ids at positions `from` to `from + count - 1` of `record_ids`,
 * counted from zero. Postgres arrays count from one.
 */
export async function readRecordIds(
  db: Queryable,
  workspaceId: string,
  id: string,
  from: number,
  count: number,
): Promise<readonly string[]> {
  const [row] = await db
    .select({ ids: sql<string[]>`${bulkJobs.recordIds}[${from + 1}:${from + count}]` })
    .from(bulkJobs)
    .where(and(eq(bulkJobs.workspaceId, workspaceId), eq(bulkJobs.id, id)))

  return row?.ids ?? []
}

/** Moves a queued job to running. A job already running keeps its first start time. */
export async function markRunning(
  db: Queryable,
  workspaceId: string,
  id: string,
  now: Date,
): Promise<BulkJobRecord | undefined> {
  const [updated] = await db
    .update(bulkJobs)
    .set({ status: 'running', startedAt: sql`coalesce(${bulkJobs.startedAt}, ${sql.param(now, bulkJobs.startedAt)})` })
    .where(
      and(
        eq(bulkJobs.workspaceId, workspaceId),
        eq(bulkJobs.id, id),
        inArray(bulkJobs.status, ['queued', 'running']),
      ),
    )
    .returning(jobColumns)

  return updated
}

export interface BulkJobProgress {
  readonly processedCount: number
  readonly succeededCount: number
  readonly skippedCount: number
  readonly failedCount: number
  readonly failures: readonly StoredBulkFailure[]
}

/**
 * Saves the counts after a batch. Absolute values: one worker runs a job at a
 * time. Only a running job takes them, so a job that ended meanwhile (a
 * cancel of a queued job that raced the worker) keeps the counts it ended with.
 *
 * @returns True when the job was running and took the counts.
 */
export async function saveProgress(
  db: Queryable,
  workspaceId: string,
  id: string,
  progress: BulkJobProgress,
): Promise<boolean> {
  const updated = await db
    .update(bulkJobs)
    .set({ ...progress, failures: [...progress.failures] })
    .where(and(eq(bulkJobs.workspaceId, workspaceId), eq(bulkJobs.id, id), eq(bulkJobs.status, 'running')))
    .returning({ id: bulkJobs.id })

  return updated.length > 0
}

/**
 * Serialises job creates in a workspace until the transaction ends.
 *
 * A create is refused from a count of active jobs, and two that count at the
 * same time both see room for one more. Count after this returns; a count
 * from before it may be out of date.
 *
 * The lock is on the workspace row, at `NO KEY UPDATE` strength, the lock a
 * webhook registration and a membership change take. A stronger lock would
 * also stop every insert of a row that refers to the workspace. A lock on the
 * requester's job rows would not do: a requester with none has no row to lock.
 */
export async function lockJobCreates(tx: Transaction, workspaceId: string): Promise<void> {
  await tx
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .for('no key update')
}

/** How many of this requester's jobs in the workspace are queued or running. */
export async function countActiveJobs(db: Queryable, workspaceId: string, requestedBy: string): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(bulkJobs)
    .where(
      and(
        eq(bulkJobs.workspaceId, workspaceId),
        eq(bulkJobs.requestedBy, requestedBy),
        inArray(bulkJobs.status, ['queued', 'running']),
      ),
    )

  return row?.count ?? 0
}

export interface BulkJobEnding {
  readonly status: BulkJobStatus
  readonly failureReason: string | null
  readonly finishedAt: Date
}

/**
 * Sets a final status, unless the job already has one. With `onlyIfQueued`,
 * only a job no worker has started.
 *
 * @returns The job as it ended, or undefined when it had ended already, or
 *   had started and `onlyIfQueued` was set.
 */
export async function finishJob(
  db: Queryable,
  workspaceId: string,
  id: string,
  ending: BulkJobEnding,
  onlyIfQueued = false,
): Promise<BulkJobRecord | undefined> {
  const [updated] = await db
    .update(bulkJobs)
    .set(ending)
    .where(
      and(
        eq(bulkJobs.workspaceId, workspaceId),
        eq(bulkJobs.id, id),
        onlyIfQueued ? eq(bulkJobs.status, 'queued') : notInArray(bulkJobs.status, [...BULK_JOB_FINAL_STATUSES]),
      ),
    )
    .returning(jobColumns)

  return updated
}

/** Marks a running job for the worker to stop before its next batch. */
export async function requestCancel(
  db: Queryable,
  workspaceId: string,
  id: string,
  now: Date,
): Promise<BulkJobRecord | undefined> {
  const [updated] = await db
    .update(bulkJobs)
    .set({ cancelRequestedAt: sql`coalesce(${bulkJobs.cancelRequestedAt}, ${sql.param(now, bulkJobs.cancelRequestedAt)})` })
    .where(and(eq(bulkJobs.workspaceId, workspaceId), eq(bulkJobs.id, id), eq(bulkJobs.status, 'running')))
    .returning(jobColumns)

  return updated
}

/**
 * Removes up to `limit` finished jobs created before `cutoff`. A job that
 * has not finished is never removed, however old.
 */
export async function deleteExpiredJobs(
  db: Queryable,
  workspaceId: string,
  cutoff: Date,
  limit: number,
): Promise<void> {
  const expired = db
    .select({ id: bulkJobs.id })
    .from(bulkJobs)
    .where(
      and(
        eq(bulkJobs.workspaceId, workspaceId),
        lt(bulkJobs.createdAt, cutoff),
        isNotNull(bulkJobs.finishedAt),
        inArray(bulkJobs.status, [...BULK_JOB_FINAL_STATUSES]),
      ),
    )
    .limit(limit)

  await db.delete(bulkJobs).where(inArray(bulkJobs.id, expired))
}
