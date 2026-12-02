import { BULK_ACTION_MAX_STORED_FAILURES, BULK_ACTION_TARGET_TYPES, BULK_JOB_FINAL_STATUSES } from '@kelpie/schemas'
import type { BulkJobStatus, EventActor } from '@kelpie/schemas'
import { z } from 'zod'

import type { Actor } from '../../lib/actor.ts'
import type { Database } from '../../lib/database.ts'
import { AppError, describeThrown } from '../../lib/errors.ts'
import type { JobDefinition, JobHandle } from '../../lib/jobs.ts'
import type { BulkAction, BulkActionRegistry, BulkActionTarget } from '../../runtime/bulkActions.ts'
import type { EntitlementRegistry } from '../../runtime/entitlements.ts'
import type { TransactionScope } from '../../runtime/transaction.ts'
import { resolveStoredCaller, storedCallerSchema } from '../auth/storedCaller.ts'
import type { StoredCallerGone } from '../auth/storedCaller.ts'
import { moduleEnabled, refusalFor } from './access.ts'
import './events.ts'
import * as repository from './repository.ts'
import type { BulkJobProgress, BulkJobRecord } from './repository.ts'
import type { StoredBulkFailure } from './schema.ts'

/**
 * `bulk-actions.run`: works through one job's records.
 *
 * Each record is one call into the owning module's service, in a transaction
 * of its own, so one failure undoes nothing else. Progress is saved after
 * every batch of `BATCH_SIZE`. A run that stops (a deploy, an expired job, a
 * crash) is retried by the queue and resumes at the saved `processed_count`.
 * The records of the batch that was in progress run again, and every action
 * answers `skipped` for a record it already changed, so nothing changes
 * twice. Their counts can move from `succeeded` to `skipped` on the way.
 *
 * Jobs of one workspace run one at a time (`groupConcurrency: 1`).
 */

export const RUN_BULK_JOB = 'bulk-actions.run'

/** The handle `define()` answers for this job, for a run to queue its own continuation. */
const RUN_BULK_JOB_HANDLE: JobHandle<RunBulkJobData> = { name: RUN_BULK_JOB }

/** A signal that never fires, for a run with no shutdown to watch. */
const NEVER = new AbortController().signal

/** How a run ended: the job is done with, or the worker is shutting down and it must go on later. */
export type BulkRunOutcome = 'ended' | 'paused'

/** How many records run between two progress saves and two cancel checks. */
export const BATCH_SIZE = 100

/** A run that fails is retried twice; the third failure ends the job `failed`. */
const RETRY_LIMIT = 2

/**
 * How long one run may take before the queue ends it and counts a failed
 * attempt. Sized for 10,000 records at about half a second each, a delete
 * with cascades among them. pg-boss's default of 15 minutes would cut a
 * large job and spend its retries while it was making progress.
 */
export const RUN_EXPIRY_SECONDS = 2 * 60 * 60

export const runBulkJobDataSchema = z.strictObject({
  workspaceId: z.string().min(1),
  jobId: z.string().min(1),
})

export type RunBulkJobData = z.infer<typeof runBulkJobDataSchema>

export interface BulkRunnerDependencies {
  readonly db: Database
  readonly transaction: TransactionScope
  readonly now: () => Date
  readonly registry: BulkActionRegistry
  readonly entitlements: EntitlementRegistry
}

const CALLER_GONE: Readonly<Record<StoredCallerGone, string>> = {
  left_workspace: 'The person who started this job is no longer a member of the workspace',
  session_ended: 'The session that started this job has ended',
  key_deleted: 'The API key that started this job was deleted',
  grant_revoked: 'The OAuth access that started this job was revoked',
}

interface Prepared {
  readonly actor: Actor
  readonly target: BulkActionTarget
  readonly action: BulkAction
}

function isFinal(status: string): boolean {
  return BULK_JOB_FINAL_STATUSES.some((final) => final === status)
}

/** The person who started the job, or the workspace when a workspace key did. */
function eventActorOf(job: BulkJobRecord): EventActor {
  return job.createdById === null ? { kind: 'system' } : { kind: 'user', id: job.createdById }
}

/**
 * Ends a job with a final status and publishes `bulk_actions.job.completed`.
 * Does nothing to a job that has ended already, so a retry or a dead-letter
 * call after the handler finished changes nothing.
 *
 * @returns The job as it ended, or undefined when nothing changed.
 */
export async function endJob(
  dependencies: Pick<BulkRunnerDependencies, 'transaction' | 'now'>,
  job: BulkJobRecord,
  status: BulkJobStatus,
  failureReason: string | null,
  onlyIfQueued = false,
): Promise<BulkJobRecord | undefined> {
  return dependencies.transaction(
    async ({ tx, events }) => {
      const ending = { status, failureReason, finishedAt: dependencies.now() }
      const ended = await repository.finishJob(tx, job.workspaceId, job.id, ending, onlyIfQueued)

      if (ended === undefined) return undefined

      events.emit(
        'bulk_actions.job.completed',
        { type: 'bulk_job', id: ended.id },
        {
          action: ended.actionKey,
          targetType: ended.targetType,
          status,
          totalCount: ended.totalCount,
          succeededCount: ended.succeededCount,
          skippedCount: ended.skippedCount,
          failedCount: ended.failedCount,
        },
      )

      return ended
    },
    { workspaceId: job.workspaceId, actor: eventActorOf(job) },
  )
}

/**
 * The actor, target and action a job runs with, checked again at start: the
 * caller may have gone, lost a role, or the module may be off since the job
 * was created. A string is the reason the job cannot run.
 */
async function prepare(dependencies: BulkRunnerDependencies, job: BulkJobRecord): Promise<Prepared | string> {
  const caller = storedCallerSchema.safeParse(job.caller)
  if (!caller.success) return 'The identity stored on this job cannot be read'

  const resolved = await resolveStoredCaller(dependencies.db, job.workspaceId, caller.data, dependencies.now())
  if (!resolved.ok) return CALLER_GONE[resolved.cause]

  const target = BULK_ACTION_TARGET_TYPES.some((type) => type === job.targetType)
    ? dependencies.registry.findTarget(job.targetType)
    : undefined
  const action = dependencies.registry.findAction(job.actionKey)

  if (target === undefined || action === undefined || !action.appliesTo(target)) {
    return `The action "${job.actionKey}" is no longer available for ${job.targetType} records`
  }

  for (const entry of [target, action]) {
    if (!(await moduleEnabled(dependencies.entitlements, job.workspaceId, entry))) {
      return `The "${entry.moduleId}" module is switched off for this workspace`
    }
  }

  const refusal = refusalFor(resolved.actor, target, action)
  if (refusal !== null) return refusal.message

  return { actor: resolved.actor, target, action }
}

function progressOf(job: BulkJobRecord): BulkJobProgress {
  return {
    processedCount: job.processedCount,
    succeededCount: job.succeededCount,
    skippedCount: job.skippedCount,
    failedCount: job.failedCount,
    failures: job.failures,
  }
}

/** Names the batch's failures where a name is cheap, and keeps those under the cap. */
async function storableFailures(
  prepared: Prepared,
  stored: readonly StoredBulkFailure[],
  failed: readonly { readonly id: string; readonly error: AppError }[],
): Promise<readonly StoredBulkFailure[]> {
  const room = BULK_ACTION_MAX_STORED_FAILURES - stored.length
  if (room <= 0 || failed.length === 0) return stored

  const kept = failed.slice(0, room)
  const names = await prepared.target.recordNames(prepared.actor, kept.map((entry) => entry.id))

  return [
    ...stored,
    ...kept.map((entry) => ({
      record_id: entry.id,
      record_name: names.get(entry.id) ?? null,
      code: entry.error.code,
      message: entry.error.message,
    })),
  ]
}

async function recordExists(prepared: Prepared, id: string): Promise<boolean> {
  return (await prepared.target.existingIds(prepared.actor, [id])).has(id)
}

/**
 * Runs one batch of records, one service call each.
 *
 * Only an `AppError` is a record failure: it is the refusal the single-record
 * call would give. A `not_found` for a record that no longer exists is a
 * skip. Anything else is a fault in the job itself, so it is thrown, the
 * batch's progress is not saved, and the queue retries the job.
 */
async function runBatch(
  job: BulkJobRecord,
  prepared: Prepared,
  ids: readonly string[],
  progress: BulkJobProgress,
): Promise<BulkJobProgress> {
  let succeeded = 0
  let skipped = 0
  const failed: { readonly id: string; readonly error: AppError }[] = []

  for (const id of ids) {
    try {
      const outcome = await prepared.action.run(prepared.actor, prepared.target.targetType, id, job.params, {
        jobCreatedAt: job.createdAt,
      })

      if (outcome.result === 'succeeded') succeeded += 1
      else skipped += 1
    } catch (error: unknown) {
      if (!(error instanceof AppError)) throw error

      if (error.code === 'not_found' && !(await recordExists(prepared, id))) {
        // The record went away since the job was created. A not_found about
        // anything else (a stage or an owner deleted meanwhile) is a failure.
        skipped += 1
        continue
      }

      failed.push({ id, error })
    }
  }

  return {
    processedCount: progress.processedCount + ids.length,
    succeededCount: progress.succeededCount + succeeded,
    skippedCount: progress.skippedCount + skipped,
    failedCount: progress.failedCount + failed.length,
    failures: await storableFailures(prepared, progress.failures, failed),
  }
}

/**
 * Runs a job from where it stopped. Exported so a test can run the handler
 * without a worker.
 *
 * @returns `paused` when `shutdown` fired: the batches that finished are
 *   saved and the job is still `running`, for a continuation to pick up.
 * @throws Error when the queue's signal fires, or on a fault that is not a
 *   record failure, after saving the batches that finished. The queue retries.
 */
export async function runBulkJob(
  dependencies: BulkRunnerDependencies,
  data: RunBulkJobData,
  signal: AbortSignal,
  shutdown: AbortSignal = NEVER,
): Promise<BulkRunOutcome> {
  // A run fetched as the worker stops: pause before touching the job, so it
  // is not marked running only to be paused again.
  if (shutdown.aborted) return 'paused'

  const job = await repository.findJob(dependencies.db, data.workspaceId, data.jobId)
  if (job === undefined || isFinal(job.status)) return 'ended'

  if (job.cancelRequestedAt !== null) {
    await endJob(dependencies, job, 'cancelled', null)
    return 'ended'
  }

  const prepared = await prepare(dependencies, job)
  if (typeof prepared === 'string') {
    await endJob(dependencies, job, 'failed', prepared)
    return 'ended'
  }

  // Undefined when the job ended since the read above: a cancel of a queued
  // job ends it at once, without a flag for the loop to see.
  const running = await repository.markRunning(dependencies.db, job.workspaceId, job.id, dependencies.now())
  if (running === undefined) return 'ended'

  // The ids that named no record are counted already and are not in `record_ids`.
  const unknownCount = job.totalCount - job.recordCount
  let progress = progressOf(job)

  while (progress.processedCount < job.totalCount) {
    if (signal.aborted) {
      throw new Error(`bulk job ${job.id} stopped at ${String(progress.processedCount)}: the queue ended the run`)
    }

    // Every finished batch is saved, so stopping here loses nothing.
    if (shutdown.aborted) return 'paused'

    const current = await repository.findJob(dependencies.db, job.workspaceId, job.id)
    if (current === undefined || isFinal(current.status)) return 'ended'
    if (current.cancelRequestedAt !== null) {
      await endJob(dependencies, current, 'cancelled', null)
      return 'ended'
    }

    // Checked again before every batch, so a key deleted, a member removed or
    // a scope taken away stops a long job at the next batch. Done records stay done.
    const allowed = await prepare(dependencies, current)
    if (typeof allowed === 'string') {
      await endJob(dependencies, current, 'failed', allowed)
      return 'ended'
    }

    const from = progress.processedCount - unknownCount
    const ids = await repository.readRecordIds(dependencies.db, job.workspaceId, job.id, from, BATCH_SIZE)

    if (ids.length === 0) {
      throw new Error(`bulk job ${job.id} has no record at position ${String(from)} of ${String(job.recordCount)}`)
    }

    progress = await runBatch(job, allowed, ids, progress)

    // False when the job ended during the batch. Its counts are the ones it ended with.
    if (!(await repository.saveProgress(dependencies.db, job.workspaceId, job.id, progress))) return 'ended'
  }

  await endJob(dependencies, job, progress.failedCount > 0 ? 'completed_with_errors' : 'completed', null)

  return 'ended'
}

/**
 * Queues a fresh run of a job the worker paused for shutdown. A fresh run,
 * not a retry, so a deploy never spends the job's retries or reaches the last
 * attempt that would end it `failed`. Grouped as a create's run is, so the
 * workspace still runs one bulk job at a time.
 */
async function queueContinuation(dependencies: BulkRunnerDependencies, data: RunBulkJobData): Promise<void> {
  await dependencies.transaction(
    async ({ jobs }) => {
      await jobs.enqueue(RUN_BULK_JOB_HANDLE, data, { group: { id: data.workspaceId } })
    },
    { workspaceId: data.workspaceId, actor: { kind: 'system' } },
  )
}

const ABANDONED = 'The job stopped and its retries ran out'

/** Ends a job the queue gave up on. Does nothing to one that has ended. */
async function failAbandoned(dependencies: BulkRunnerDependencies, data: RunBulkJobData, reason: string): Promise<void> {
  const job = await repository.findJob(dependencies.db, data.workspaceId, data.jobId)

  if (job !== undefined) {
    await endJob(dependencies, job, 'failed', reason)
  }
}

export function defineRunBulkJob(dependencies: BulkRunnerDependencies): JobDefinition<RunBulkJobData> {
  return {
    name: RUN_BULK_JOB,
    schema: runBulkJobDataSchema,
    defaults: {
      retryLimit: RETRY_LIMIT,
      retryDelay: 30,
      retryBackoff: true,
      groupConcurrency: 1,
      expireInSeconds: RUN_EXPIRY_SECONDS,
    },
    // A worker that shuts down stops the run between batches and queues a
    // continuation, so the pg-boss row is released at once. A hard crash, with
    // no shutdown, still leaves the row active until RUN_EXPIRY_SECONDS, and
    // the workspace's other bulk jobs wait for it, since the group runs one
    // job at a time. The retry then resumes at the last saved batch.
    handler: async ({ data, signal, shutdown, lastAttempt, log }) => {
      try {
        const outcome = await runBulkJob(dependencies, data, signal, shutdown)

        if (outcome === 'paused') {
          log.info('bulk job paused for shutdown; a continuation is queued', { jobId: data.jobId })
          await queueContinuation(dependencies, data)
        }
      } catch (error: unknown) {
        // Every throw is rethrown. On the last run the job also ends `failed`,
        // keeping its counts, so the reader is not left with a job that says
        // `running` for good. The cause goes to the log, not to the reader:
        // it can be a database message.
        if (lastAttempt === true) {
          log.error('bulk job failed on its last run', { jobId: data.jobId, error: describeThrown(error) })
          await failAbandoned(dependencies, data, ABANDONED)
        }

        throw error
      }
    },
    onDeadLetter: ({ data }) => failAbandoned(dependencies, data, ABANDONED),
  }
}
