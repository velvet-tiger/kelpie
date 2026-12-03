import { z } from 'zod'

import { RECORD_TARGET_TYPES } from './values.ts'
import { definedFields, idSchema, nullableTimestampSchema, timestampSchema } from './wire.ts'

/**
 * Wire and request shapes for `/v1/bulk-actions`: one action run over many
 * records of one type, as a background job.
 *
 * The server validates requests with the request schemas here, and the UI
 * builds its bodies with the builders, so the two cannot drift.
 */

/**
 * The record types a bulk action can run on. Every polymorphic record type,
 * plus Decisions and Plan items, which have list pages and actions of their
 * own but are not targets a note or a list can point at.
 */
export const BULK_ACTION_TARGET_TYPES = [...RECORD_TARGET_TYPES, 'decision', 'plan_item'] as const

export type BulkActionTargetType = (typeof BULK_ACTION_TARGET_TYPES)[number]

/** The most records one job may run on, after the selection is resolved. */
export const BULK_ACTION_MAX_RECORDS = 10_000

/** The most failed records a job keeps with their reason. Later failures are counted only. */
export const BULK_ACTION_MAX_STORED_FAILURES = 500

/**
 * `queued` until a worker starts it, `running` while it works, then one of
 * the four final statuses.
 */
export const BULK_JOB_STATUSES = [
  'queued',
  'running',
  'completed',
  'completed_with_errors',
  'failed',
  'cancelled',
] as const

export type BulkJobStatus = (typeof BULK_JOB_STATUSES)[number]

/** The statuses a job never leaves. */
export const BULK_JOB_FINAL_STATUSES: readonly BulkJobStatus[] = [
  'completed',
  'completed_with_errors',
  'failed',
  'cancelled',
]

/**
 * Filter keys that shape a page rather than a set. A filter selection names
 * a set, so these are refused.
 */
export const BULK_SELECTION_PAGE_KEYS = ['cursor', 'limit', 'sort'] as const

const selectionIds = z.array(idSchema).max(BULK_ACTION_MAX_RECORDS)

/**
 * What an action applies to: explicit ids, or a filter with optional
 * exceptions. Exactly one of `ids` and `filter`. The filter takes the same
 * keys as the type's list `GET`, as a JSON object; the server checks them
 * against the type.
 */
export const bulkSelectionRequestSchema = z.union([
  z.strictObject({ ids: selectionIds.min(1) }),
  z.strictObject({
    filter: z.record(z.string(), z.unknown()),
    except_ids: selectionIds.optional(),
  }),
])

export type BulkSelectionRequest = z.infer<typeof bulkSelectionRequestSchema>

/** The body of `POST /v1/bulk-actions` and `POST /v1/bulk-actions/preview`. */
export const bulkActionRequestSchema = z.strictObject({
  target_type: z.enum(BULK_ACTION_TARGET_TYPES),
  action: z.string().min(1).max(200),
  params: z.record(z.string(), z.unknown()).default({}),
  selection: bulkSelectionRequestSchema,
})

export type BulkActionRequest = z.infer<typeof bulkActionRequestSchema>

/**
 * The body of `POST /v1/bulk-actions/preview`. With an `action`, the preview
 * checks the action as a create would. Without one, it only counts the
 * selection, so a client can show a count before the user picks an action.
 * `params` belong to an action, so they are refused without one.
 */
export const bulkPreviewRequestSchema = z
  .strictObject({
    target_type: z.enum(BULK_ACTION_TARGET_TYPES),
    action: z.string().min(1).max(200).optional(),
    params: z.record(z.string(), z.unknown()).optional(),
    selection: bulkSelectionRequestSchema,
  })
  .refine((body) => body.action !== undefined || body.params === undefined, {
    message: 'params need an action',
    path: ['params'],
  })

export type BulkPreviewRequest = z.infer<typeof bulkPreviewRequestSchema>

export type BulkSelection =
  | { readonly ids: readonly string[] }
  | { readonly filter: Readonly<Record<string, unknown>>; readonly exceptIds?: readonly string[] }

export interface BulkActionInput {
  readonly targetType: BulkActionTargetType
  readonly action: string
  readonly params?: Readonly<Record<string, unknown>>
  readonly selection: BulkSelection
}

function selectionBody(selection: BulkSelection): Record<string, unknown> {
  return 'ids' in selection
    ? { ids: selection.ids }
    : definedFields({ filter: selection.filter, except_ids: selection.exceptIds })
}

export function bulkActionBody(input: BulkActionInput): Record<string, unknown> {
  return {
    target_type: input.targetType,
    action: input.action,
    params: input.params ?? {},
    selection: selectionBody(input.selection),
  }
}

/** A preview of a selection alone, before an action is picked. */
export interface BulkPreviewInput {
  readonly targetType: BulkActionTargetType
  readonly selection: BulkSelection
}

/** The body that counts a selection with no action. To preview an action, send `bulkActionBody`. */
export function bulkPreviewBody(input: BulkPreviewInput): Record<string, unknown> {
  return { target_type: input.targetType, selection: selectionBody(input.selection) }
}

/** A catalog entry: an action the caller may run on a type. */
export interface BulkActionCatalogEntry {
  readonly key: string
  readonly label: string
  readonly targetTypes: readonly BulkActionTargetType[]
  /** JSON Schema for `params`, generated from the action's Zod schema. */
  readonly paramsSchema: Readonly<Record<string, unknown>>
  readonly destructive: boolean
}

export const bulkActionCatalogEntrySchema: z.ZodType<BulkActionCatalogEntry, unknown> = z
  .object({
    key: z.string(),
    label: z.string(),
    target_types: z.array(z.enum(BULK_ACTION_TARGET_TYPES)),
    params_schema: z.record(z.string(), z.unknown()),
    destructive: z.boolean(),
  })
  .transform(
    (wire): BulkActionCatalogEntry => ({
      key: wire.key,
      label: wire.label,
      targetTypes: wire.target_types,
      paramsSchema: wire.params_schema,
      destructive: wire.destructive,
    }),
  )

/** The answer to a preview: how many records the selection resolves to. */
export interface BulkActionPreview {
  readonly count: number
  readonly overLimit: boolean
}

export const bulkActionPreviewSchema: z.ZodType<BulkActionPreview, unknown> = z
  .object({ count: z.number().int().nonnegative(), over_limit: z.boolean() })
  .transform((wire): BulkActionPreview => ({ count: wire.count, overLimit: wire.over_limit }))

/** One record the action failed on. `record_name` is null when no name was cheap to find. */
export interface BulkJobFailure {
  readonly recordId: string
  readonly recordName: string | null
  readonly code: string
  readonly message: string
}

export const bulkJobFailureWireSchema = z.object({
  record_id: idSchema,
  record_name: z.string().nullable(),
  code: z.string(),
  message: z.string(),
})

export interface BulkJob {
  readonly id: string
  readonly targetType: BulkActionTargetType
  readonly action: string
  readonly params: Readonly<Record<string, unknown>>
  readonly status: BulkJobStatus
  readonly totalCount: number
  readonly processedCount: number
  readonly succeededCount: number
  readonly skippedCount: number
  readonly failedCount: number
  readonly failures: readonly BulkJobFailure[]
  /** Why the job itself stopped, when its status is `failed`. Null otherwise. */
  readonly failureReason: string | null
  /** Null for a job a workspace API key created: no person is behind it. */
  readonly createdById: string | null
  readonly createdAt: Date
  readonly startedAt: Date | null
  readonly finishedAt: Date | null
  /**
   * The path of the job's file, such as the CSV of an export. Null until the
   * job is `completed` or `completed_with_errors`, for an action that makes
   * no file, and for anyone but the job's requester.
   */
  readonly downloadUrl: string | null
}

export const bulkJobSchema: z.ZodType<BulkJob, unknown> = z
  .object({
    id: idSchema,
    target_type: z.enum(BULK_ACTION_TARGET_TYPES),
    action: z.string(),
    params: z.record(z.string(), z.unknown()),
    status: z.enum(BULK_JOB_STATUSES),
    total_count: z.number().int().nonnegative(),
    processed_count: z.number().int().nonnegative(),
    succeeded_count: z.number().int().nonnegative(),
    skipped_count: z.number().int().nonnegative(),
    failed_count: z.number().int().nonnegative(),
    failures: z.array(bulkJobFailureWireSchema),
    failure_reason: z.string().nullable(),
    created_by_id: idSchema.nullable(),
    created_at: timestampSchema,
    started_at: nullableTimestampSchema,
    finished_at: nullableTimestampSchema,
    download_url: z.string().nullable(),
  })
  .transform(
    (wire): BulkJob => ({
      id: wire.id,
      targetType: wire.target_type,
      action: wire.action,
      params: wire.params,
      status: wire.status,
      totalCount: wire.total_count,
      processedCount: wire.processed_count,
      succeededCount: wire.succeeded_count,
      skippedCount: wire.skipped_count,
      failedCount: wire.failed_count,
      failures: wire.failures.map((failure) => ({
        recordId: failure.record_id,
        recordName: failure.record_name,
        code: failure.code,
        message: failure.message,
      })),
      failureReason: wire.failure_reason,
      createdById: wire.created_by_id,
      createdAt: wire.created_at,
      startedAt: wire.started_at,
      finishedAt: wire.finished_at,
      downloadUrl: wire.download_url,
    }),
  )
