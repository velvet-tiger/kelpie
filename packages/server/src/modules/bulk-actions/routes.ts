import { BULK_ACTION_TARGET_TYPES, BULK_JOB_STATUSES, bulkActionRequestSchema, bulkPreviewRequestSchema } from '@kelpie/schemas'
import type { BulkActionTargetType, BulkJobStatus } from '@kelpie/schemas'
import type { Context, Hono } from 'hono'
import { stream } from 'hono/streaming'
import { z } from 'zod'

import { AppError } from '../../lib/errors.ts'
import { pageBody, readJsonBody, readListParameters } from '../../lib/http.ts'
import type { Actor } from '../auth/actor.ts'
import { resolveActorFrom } from '../auth/credentials.ts'
import type { CredentialDependencies } from '../auth/credentials.ts'
import type { BulkJobRecord } from './repository.ts'
import type { BulkActionsService, BulkCatalogEntry, BulkPreview } from './service.ts'

/** The longest `Idempotency-Key` a create keeps. A longer one is refused, not cut. */
export const MAX_IDEMPOTENCY_KEY_LENGTH = 255

export const idempotencyKeyArg = z.string().min(1).max(MAX_IDEMPOTENCY_KEY_LENGTH)

export const targetTypeArg = z.enum(BULK_ACTION_TARGET_TYPES)

export const jobStatusArg = z.enum(BULK_JOB_STATUSES)

export interface BulkActionsRoutesDependencies extends CredentialDependencies {
  readonly service: BulkActionsService
}

/**
 * The job as the wire shows it. The record ids stay on the server: they can
 * run to 10,000. `downloadUrl` is what `BulkActionsService.downloadUrl`
 * answers for the caller.
 */
/** Each job's download URL for this caller, by job id, for a page of jobs. */
export async function downloadUrlsOf(
  service: BulkActionsService,
  actor: Actor,
  jobs: readonly BulkJobRecord[],
): Promise<ReadonlyMap<string, string | null>> {
  const urls = await Promise.all(jobs.map(async (job) => [job.id, await service.downloadUrl(actor, job)] as const))

  return new Map(urls)
}

export function jobResponse(job: BulkJobRecord, downloadUrl: string | null): Record<string, unknown> {
  return {
    id: job.id,
    target_type: job.targetType,
    action: job.actionKey,
    params: job.params,
    status: job.status,
    total_count: job.totalCount,
    processed_count: job.processedCount,
    succeeded_count: job.succeededCount,
    skipped_count: job.skippedCount,
    failed_count: job.failedCount,
    failures: job.failures,
    failure_reason: job.failureReason,
    created_by_id: job.createdById,
    created_at: job.createdAt.toISOString(),
    started_at: job.startedAt?.toISOString() ?? null,
    finished_at: job.finishedAt?.toISOString() ?? null,
    download_url: downloadUrl,
  }
}

export function catalogEntryResponse(entry: BulkCatalogEntry): Record<string, unknown> {
  return {
    key: entry.action.key,
    label: entry.action.label,
    target_types: entry.action.targetTypes,
    params_schema: entry.paramsSchema,
    destructive: entry.action.destructive,
  }
}

export function previewResponse(preview: BulkPreview): Record<string, unknown> {
  return { count: preview.count, over_limit: preview.overLimit }
}

function readQueryEnum<Value extends string>(
  context: Context,
  name: string,
  schema: z.ZodType<Value>,
): Value | undefined {
  const raw = context.req.query(name)

  if (raw === undefined) return undefined

  const parsed = schema.safeParse(raw)

  if (!parsed.success) {
    throw AppError.validationFailed(`"${raw}" is not a valid ${name}`, [
      { field: name, message: `Unknown value "${raw}"` },
    ])
  }

  return parsed.data
}

function readCatalogTargetType(context: Context): BulkActionTargetType {
  const targetType = readQueryEnum(context, 'target_type', targetTypeArg)

  if (targetType === undefined) {
    throw AppError.validationFailed('The catalog is always for one record type', [
      { field: 'target_type', message: 'Required' },
    ])
  }

  return targetType
}

function readStatusFilter(context: Context): BulkJobStatus | undefined {
  return readQueryEnum(context, 'status', jobStatusArg)
}

function readIdempotencyKey(context: Context): string | undefined {
  const raw = context.req.header('Idempotency-Key')

  if (raw === undefined || raw.length === 0) return undefined

  const parsed = idempotencyKeyArg.safeParse(raw)

  if (!parsed.success) {
    throw AppError.validationFailed('The Idempotency-Key header is too long', [
      {
        field: 'Idempotency-Key',
        message: `At most ${String(MAX_IDEMPOTENCY_KEY_LENGTH)} characters`,
      },
    ])
  }

  return parsed.data
}

export function mountBulkActionsRoutes(
  router: Hono,
  dependencies: BulkActionsRoutesDependencies,
): void {
  const requireActor = (context: Context): Promise<Actor> =>
    resolveActorFrom(dependencies, context)

  // Before `/bulk-actions/:id`, so "catalog" is not read as a job id.
  router.get('/bulk-actions/catalog', async (context) => {
    const entries = await dependencies.service.catalog(
      await requireActor(context),
      readCatalogTargetType(context),
    )

    // Not paged: a type has a handful of actions.
    return context.json({ data: entries.map(catalogEntryResponse), next_cursor: null })
  })

  router.post('/bulk-actions/preview', async (context) => {
    const body = await readJsonBody(context, bulkPreviewRequestSchema)
    const preview = await dependencies.service.preview(await requireActor(context), body)

    return context.json(previewResponse(preview))
  })

  router.post('/bulk-actions', async (context) => {
    const body = await readJsonBody(context, bulkActionRequestSchema)
    const actor = await requireActor(context)
    const job = await dependencies.service.create(actor, body, readIdempotencyKey(context))

    return context.json(jobResponse(job, await dependencies.service.downloadUrl(actor, job)), 202)
  })

  router.get('/bulk-actions', async (context) => {
    const actor = await requireActor(context)
    const page = await dependencies.service.list(
      actor,
      { status: readStatusFilter(context) },
      readListParameters(context),
    )

    const urls = await downloadUrlsOf(dependencies.service, actor, page.items)

    return context.json(pageBody(page, (job) => jobResponse(job, urls.get(job.id) ?? null)))
  })

  router.get('/bulk-actions/:id', async (context) => {
    const actor = await requireActor(context)
    const job = await dependencies.service.get(actor, context.req.param('id'))

    return context.json(jobResponse(job, await dependencies.service.downloadUrl(actor, job)))
  })

  router.post('/bulk-actions/:id/cancel', async (context) => {
    const actor = await requireActor(context)
    const job = await dependencies.service.cancel(actor, context.req.param('id'))

    return context.json(jobResponse(job, await dependencies.service.downloadUrl(actor, job)))
  })

  /**
   * Streams a finished job's file, such as the CSV of an export.
   *
   * Every check runs before the stream opens: once the first chunk is
   * written, the status is already sent.
   */
  router.get('/bulk-actions/:id/download', async (context) => {
    const file = await dependencies.service.download(await requireActor(context), context.req.param('id'))
    const encoder = new TextEncoder()

    context.header('Content-Type', file.contentType)
    context.header('Content-Disposition', `attachment; filename="${file.fileName}"`)
    // A workspace's data is not a thing to leave in a shared cache.
    context.header('Cache-Control', 'private, no-store')

    return stream(context, async (writable) => {
      for await (const line of file.lines) {
        await writable.write(encoder.encode(line))
      }
    })
  })
}
