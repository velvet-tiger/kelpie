import { BULK_ACTION_MAX_RECORDS, BULK_JOB_FINAL_STATUSES } from '@kelpie/schemas'
import type { BulkActionRequest, BulkActionTargetType, BulkJobStatus } from '@kelpie/schemas'
import { z } from 'zod'

import { requireWorkspaceId, toEventActor } from '../../lib/actor.ts'
import type { Actor } from '../../lib/actor.ts'
import { UNIQUE_VIOLATION, postgresErrorCode } from '../../lib/database.ts'
import type { Database } from '../../lib/database.ts'
import { AppError } from '../../lib/errors.ts'
import type { IdFactory } from '../../lib/ids.ts'
import type { JobHandle } from '../../lib/jobs.ts'
import { readListWindow, toPage } from '../../lib/pagination.ts'
import type { ListQueryParameters, Page } from '../../lib/pagination.ts'
import type { BulkAction, BulkActionRegistry } from '../../runtime/bulkActions.ts'
import type { EntitlementRegistry } from '../../runtime/entitlements.ts'
import type { TransactionScope } from '../../runtime/transaction.ts'
import { requesterKey, storeCaller } from '../auth/storedCaller.ts'
import { canReadJob, jobOwnerFilter, moduleEnabled, readableTargetTypes, refusalFor, resolveRunnable } from './access.ts'
import * as repository from './repository.ts'
import { BULK_JOB_SORTS, DEFAULT_BULK_JOB_SORT } from './repository.ts'
import type { BulkJobRecord } from './repository.ts'
import { endJob } from './runner.ts'
import type { RunBulkJobData } from './runner.ts'
import { requireRunnableSize, resolveSelection, selectionSize } from './selection.ts'

/**
 * Bulk actions: the catalog, previews, and the jobs that run them.
 *
 * Creating a job does every check a single change would, once, before any
 * record is touched: the action exists for the type, the module is on, the
 * caller has the role and the scopes. The worker checks them again when the
 * job starts, and each record's service call checks its own rules.
 */

/** How long an `Idempotency-Key` answers with the job it first created. */
export const BULK_IDEMPOTENCY_WINDOW_MS = 24 * 60 * 60 * 1000

/** Finished jobs older than this are removed after a later create. */
const JOB_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

/** How many expired jobs one create removes, so the sweep stays bounded. */
const SWEEP_LIMIT = 100

export interface BulkActionsDependencies {
  readonly db: Database
  readonly transaction: TransactionScope
  readonly createId: IdFactory
  readonly now: () => Date
  readonly registry: BulkActionRegistry
  readonly entitlements: EntitlementRegistry
  readonly runJob: JobHandle<RunBulkJobData>
}

/** One catalog entry: an action the caller may run on a type. */
export interface BulkCatalogEntry {
  readonly action: BulkAction
  readonly paramsSchema: Readonly<Record<string, unknown>>
}

export interface BulkPreview {
  /** What the job's `total_count` would be. Over the cap, the cap plus one. */
  readonly count: number
  readonly overLimit: boolean
}

export interface BulkJobFilters {
  readonly status?: BulkJobStatus | undefined
}

export interface BulkActionsService {
  catalog(actor: Actor, targetType: BulkActionTargetType): Promise<readonly BulkCatalogEntry[]>
  preview(actor: Actor, request: BulkActionRequest): Promise<BulkPreview>
  create(actor: Actor, request: BulkActionRequest, idempotencyKey: string | undefined): Promise<BulkJobRecord>
  get(actor: Actor, id: string): Promise<BulkJobRecord>
  list(actor: Actor, filters: BulkJobFilters, query: ListQueryParameters): Promise<Page<BulkJobRecord>>
  cancel(actor: Actor, id: string): Promise<BulkJobRecord>
}

/** JSON Schema for an action's params, as a form builder reads it. */
function paramsJsonSchema(action: BulkAction): Readonly<Record<string, unknown>> {
  const schema: Record<string, unknown> = z.toJSONSchema(action.paramsSchema, { io: 'input' })
  delete schema.$schema

  return schema
}

function isFinal(status: string): boolean {
  return BULK_JOB_FINAL_STATUSES.some((final) => final === status)
}

export function createBulkActionsService(dependencies: BulkActionsDependencies): BulkActionsService {
  const { registry, entitlements } = dependencies

  async function requireReadable(actor: Actor, id: string): Promise<BulkJobRecord> {
    const job = await repository.findJob(dependencies.db, requireWorkspaceId(actor), id)

    // A job the caller may not read is indistinguishable from one that never existed.
    if (job === undefined || !canReadJob(registry, actor, job)) {
      throw AppError.notFound('Bulk job not found')
    }

    return job
  }

  /**
   * The job an earlier create with this key made, if it is inside the replay
   * window. The key belongs to the person, not the credential, so the same
   * person on a narrower key or grant can send it. A replay is answered only
   * when this caller could read the job and could create it now.
   *
   * @throws AppError 409 when the key names a job this caller may not have.
   */
  async function replayed(actor: Actor, key: string): Promise<BulkJobRecord | undefined> {
    const workspaceId = requireWorkspaceId(actor)
    const earlier = await repository.findJobByIdempotencyKey(dependencies.db, workspaceId, requesterKey(actor), key)

    if (earlier === undefined) return undefined

    if (dependencies.now().getTime() - earlier.createdAt.getTime() >= BULK_IDEMPOTENCY_WINDOW_MS) {
      await repository.clearIdempotencyKey(dependencies.db, workspaceId, earlier.id)
      return undefined
    }

    if (!(await mayReplay(actor, workspaceId, earlier))) {
      throw AppError.conflict('This Idempotency-Key was already used for a job this connection may not read')
    }

    return earlier
  }

  async function mayReplay(actor: Actor, workspaceId: string, job: BulkJobRecord): Promise<boolean> {
    if (!canReadJob(registry, actor, job)) return false

    const target = registry.findTarget(job.targetType)
    const action = registry.findAction(job.actionKey)

    if (target === undefined || action === undefined || !action.appliesTo(target)) return false
    if (!(await moduleEnabled(entitlements, workspaceId, target))) return false
    if (!(await moduleEnabled(entitlements, workspaceId, action))) return false

    return refusalFor(actor, target, action) === null
  }

  async function insertAndEnqueue(
    actor: Actor,
    request: BulkActionRequest,
    selection: Awaited<ReturnType<typeof resolveSelection>>,
    idempotencyKey: string | undefined,
  ): Promise<BulkJobRecord> {
    const workspaceId = requireWorkspaceId(actor)
    const caller = storeCaller(actor)

    if (caller === undefined) {
      throw new AppError('forbidden', 'Name a workspace of this connection with workspace_id')
    }

    return dependencies.transaction(
      async ({ tx, jobs }) => {
        const job = await repository.insertJob(tx, {
          id: dependencies.createId('bulkJob'),
          workspaceId,
          targetType: request.target_type,
          actionKey: request.action,
          params: request.params,
          recordIds: [...selection.recordIds],
          status: 'queued',
          totalCount: selectionSize(selection),
          processedCount: selection.unknownCount,
          skippedCount: selection.unknownCount,
          idempotencyKey: idempotencyKey ?? null,
          requestedBy: requesterKey(actor),
          caller,
          createdById: actor.userId,
        })

        // Grouped by workspace, so one workspace runs one bulk job at a time.
        await jobs.enqueue(dependencies.runJob, { workspaceId, jobId: job.id }, { group: { id: workspaceId } })

        return job
      },
      { workspaceId, actor: toEventActor(actor) },
    )
  }

  return {
    async catalog(actor, targetType) {
      const workspaceId = requireWorkspaceId(actor)
      const target = registry.findTarget(targetType)

      if (target === undefined || !(await moduleEnabled(entitlements, workspaceId, target))) return []

      const entries: BulkCatalogEntry[] = []

      for (const action of registry.listActions()) {
        if (!action.appliesTo(target) || refusalFor(actor, target, action) !== null) continue
        if (!(await moduleEnabled(entitlements, workspaceId, action))) continue

        entries.push({ action, paramsSchema: paramsJsonSchema(action) })
      }

      return entries
    },

    async preview(actor, request) {
      const workspaceId = requireWorkspaceId(actor)
      const { target, action } = await resolveRunnable(
        registry,
        entitlements,
        actor,
        workspaceId,
        request.target_type,
        request.action,
      )

      await action.check(actor, request.target_type, request.params)
      const selection = await resolveSelection(actor, target, request.selection)

      return {
        count: Math.min(selectionSize(selection), BULK_ACTION_MAX_RECORDS + 1),
        overLimit: selection.overLimit,
      }
    },

    async create(actor, request, idempotencyKey) {
      const workspaceId = requireWorkspaceId(actor)
      // Checked before a replay too, so a replay never answers where a fresh create is refused.
      const { target, action } = await resolveRunnable(
        registry,
        entitlements,
        actor,
        workspaceId,
        request.target_type,
        request.action,
      )

      if (idempotencyKey !== undefined) {
        const earlier = await replayed(actor, idempotencyKey)
        if (earlier !== undefined) return earlier
      }

      await action.check(actor, request.target_type, request.params)
      const selection = await resolveSelection(actor, target, request.selection)
      requireRunnableSize(selection)

      let job: BulkJobRecord

      try {
        job = await insertAndEnqueue(actor, request, selection, idempotencyKey)
      } catch (error: unknown) {
        // Two creates with one key at once: the other insert won, so answer with its job.
        if (idempotencyKey === undefined || postgresErrorCode(error) !== UNIQUE_VIOLATION) throw error

        const winner = await replayed(actor, idempotencyKey)
        if (winner === undefined) throw error
        return winner
      }

      const cutoff = new Date(dependencies.now().getTime() - JOB_RETENTION_MS)
      await repository.deleteExpiredJobs(dependencies.db, workspaceId, cutoff, SWEEP_LIMIT)

      return job
    },

    get: requireReadable,

    async list(actor, filters, query) {
      const window = readListWindow(query, BULK_JOB_SORTS, DEFAULT_BULK_JOB_SORT)
      const rows = await repository.listJobs(
        dependencies.db,
        requireWorkspaceId(actor),
        { status: filters.status, requestedBy: jobOwnerFilter(actor), targetTypes: readableTargetTypes(registry, actor) },
        window,
      )

      return toPage(rows, window, (job) => job.id)
    },

    async cancel(actor, id) {
      const workspaceId = requireWorkspaceId(actor)
      const job = await requireReadable(actor, id)

      if (isFinal(job.status)) {
        throw AppError.conflict(`This job has already ended: it is ${job.status}`)
      }

      // A queued job has not started, so nothing runs to see a flag: it ends now.
      if (job.status === 'queued') {
        const ended = await endJob(dependencies, job, 'cancelled', null, true)

        if (ended !== undefined) return ended
      }

      // Running, or started between the read and the update: the worker stops before its next batch.
      await repository.requestCancel(dependencies.db, workspaceId, id, dependencies.now())

      return requireReadable(actor, id)
    },
  }
}
