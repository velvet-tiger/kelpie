import {
  BULK_JOB_FINAL_STATUSES,
  bulkActionBody,
  bulkActionCatalogEntrySchema,
  bulkActionPreviewSchema,
  bulkJobSchema,
  bulkPreviewBody,
} from '@kelpie/schemas'
import type {
  BulkActionCatalogEntry,
  BulkActionInput,
  BulkActionPreview,
  BulkActionTargetType,
  BulkJob,
  BulkJobStatus,
  BulkPreviewInput,
} from '@kelpie/schemas'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'

import { useApiClient } from '../context.ts'
import { toError } from '../errors.ts'
import { usePagedList } from '../resource.ts'
import type { MutationResult, RecordListResult, RecordResult } from '../resource.ts'
import type { CsvDownload } from './importJobs.ts'
import { asMutationResult } from './mutation.ts'

/**
 * `/v1/bulk-actions`: one action run over many records of one type, as a
 * background job.
 *
 * Hand-written rather than built from `createResourceHooks`: a job is created
 * from a selection, read while it runs, and cancelled by an action route.
 * None of the five shared verbs describe that.
 */

/** How often a job that is still working is asked again. */
const POLL_INTERVAL_MS = 1000

/** The catalog changes only when a module is switched on or off. */
const CATALOG_STALE_MS = 5 * 60 * 1000

export function isBulkJobFinal(status: BulkJobStatus): boolean {
  return BULK_JOB_FINAL_STATUSES.includes(status)
}

function jobKey(id: string): readonly unknown[] {
  return ['bulk-actions', 'detail', id]
}

export interface CatalogResult {
  readonly actions: readonly BulkActionCatalogEntry[]
  readonly isLoading: boolean
  readonly error: Error | null
}

/** The actions the caller may run on one type. Fetched only while `enabled`. */
export function useBulkActionCatalog(
  targetType: BulkActionTargetType,
  enabled = true,
): CatalogResult {
  const client = useApiClient()
  const query = useQuery({
    queryKey: ['bulk-actions', 'catalog', targetType],
    queryFn: async () =>
      (
        await client.list('/bulk-actions/catalog', bulkActionCatalogEntrySchema.parse, {
          target_type: targetType,
        })
      ).items,
    enabled,
    staleTime: CATALOG_STALE_MS,
  })

  return {
    actions: query.data ?? [],
    isLoading: query.isPending && enabled,
    error: toError(query.error),
  }
}

export interface PreviewResult {
  readonly preview: BulkActionPreview | undefined
  readonly isLoading: boolean
  readonly error: Error | null
}

/**
 * How many records a selection resolves to, for one action and its params.
 *
 * A `POST` that writes nothing, so it is read as a query: the same request
 * answers from the cache, and a new selection or new params ask again.
 * Pass `undefined` to ask nothing.
 */
export function useBulkActionPreview(input: BulkActionInput | undefined): PreviewResult {
  return usePreviewOf(input === undefined ? undefined : bulkActionBody(input))
}

/**
 * How many records a selection resolves to, with no action. Needs only the
 * type's read scope, so the "all that match" banner can count before the
 * reader picks an action.
 */
export function useBulkSelectionCount(input: BulkPreviewInput | undefined): PreviewResult {
  return usePreviewOf(input === undefined ? undefined : bulkPreviewBody(input))
}

function usePreviewOf(body: Record<string, unknown> | undefined): PreviewResult {
  const client = useApiClient()
  const query = useQuery({
    queryKey: ['bulk-actions', 'preview', body],
    queryFn: () => client.post('/bulk-actions/preview', body, bulkActionPreviewSchema.parse),
    enabled: body !== undefined,
    // A count is only true at the moment it is read. A second look asks again.
    staleTime: 0,
  })

  return {
    preview: query.data,
    isLoading: query.isPending && body !== undefined,
    error: toError(query.error),
  }
}

export function useCreateBulkJob(): MutationResult<BulkActionInput, BulkJob> {
  const client = useApiClient()
  const cache = useQueryClient()

  return asMutationResult(
    useMutation({
      mutationFn: (input: BulkActionInput) =>
        client.post('/bulk-actions', bulkActionBody(input), bulkJobSchema.parse),
      // Seeds the watcher, so polling starts from the answer rather than a second read.
      onSuccess: (job) => {
        cache.setQueryData(jobKey(job.id), job)
        void cache.invalidateQueries({ queryKey: ['bulk-actions', 'list'] })
      },
    }),
  )
}

/** The caller's recent jobs, newest first. */
export function useBulkJobs(status?: BulkJobStatus): RecordListResult<BulkJob> {
  return usePagedList<BulkJob>({
    queryKey: ['bulk-actions', 'list', { status }],
    path: '/bulk-actions',
    decode: bulkJobSchema.parse,
    query: { status },
  })
}

/** Watches one job, asking again while it is `queued` or `running`. */
export function useBulkJob(id: string | undefined): RecordResult<BulkJob> {
  const client = useApiClient()
  const query = useQuery({
    queryKey: jobKey(id ?? ''),
    enabled: id !== undefined,
    queryFn: () => client.get(`/bulk-actions/${String(id)}`, bulkJobSchema.parse),
    refetchInterval: (current) =>
      current.state.data !== undefined && isBulkJobFinal(current.state.data.status)
        ? false
        : POLL_INTERVAL_MS,
  })
  const error = toError(query.error)

  return {
    record: query.data,
    isLoading: query.isPending && id !== undefined,
    error,
    isNotFound: error !== null && 'status' in error && error.status === 404,
  }
}

export function useCancelBulkJob(): MutationResult<string, BulkJob> {
  const client = useApiClient()
  const cache = useQueryClient()

  return asMutationResult(
    useMutation({
      mutationFn: (id: string) =>
        client.post(`/bulk-actions/${id}/cancel`, {}, bulkJobSchema.parse),
      onSuccess: (job) => {
        cache.setQueryData(jobKey(job.id), job)
      },
    }),
  )
}

/** The cache name of each type's own resource, as its hooks file declares it. */
const RESOURCE_CACHE_NAMES: Readonly<Record<BulkActionTargetType, string>> = {
  person: 'people',
  company: 'companies',
  deal: 'deals',
  opportunity: 'opportunities',
  partnership: 'partnerships',
  raise: 'raises',
  enquiry: 'enquiries',
  candidate: 'candidates',
  event: 'events',
  attendance: 'attendances',
  decision: 'decisions',
  plan_item: 'planItems',
}

/**
 * What a finished job may have changed beside the records themselves: each
 * record's timeline, list membership, the tag suggestions and the dashboard.
 */
const ALSO_CHANGED = ['activities', 'lists', 'tags', 'dashboard'] as const

/**
 * The records of other types an action creates, by action key, as cache
 * names. Their pages read them in lists of their own: a Company's Positions,
 * an Event's Attendances, a Role's Candidates, the Planning page, Deals.
 */
const ACTION_CREATES: Readonly<Record<string, readonly string[]>> = {
  'events.invite': ['attendances', 'events'],
  'hiring.add_candidate': ['candidates', 'roles'],
  'positions.add_to_company': ['positions', 'companies'],
  'plans.add_item': ['planItems'],
  'enquiries.convert_to_deal': ['deals'],
}

/** Refreshes every cached read a finished job of this action on this type may have made stale. */
export function useRefreshAfterBulkJob(): (targetType: BulkActionTargetType, actionKey: string) => void {
  const cache = useQueryClient()

  return useCallback(
    (targetType: BulkActionTargetType, actionKey: string) => {
      const created = ACTION_CREATES[actionKey] ?? []

      for (const name of [RESOURCE_CACHE_NAMES[targetType], ...ALSO_CHANGED, ...created]) {
        void cache.invalidateQueries({ queryKey: [name] })
      }
    },
    [cache],
  )
}

/**
 * The file a finished job made, such as the CSV of an export, fetched
 * through the API client as `useExportCsv` fetches a whole export: a
 * failure is an `ApiError` to show beside the button, not an error page.
 *
 * The job's `download_url` says a file is there for this reader. The path is
 * asked relative to the client's `/v1` base. The text read cannot see the
 * server's `Content-Disposition`, so the name is built the same way here:
 * an export's object is the type's plural, as its cache name is.
 */
export function useDownloadBulkJob(): MutationResult<BulkJob, CsvDownload> {
  const client = useApiClient()

  return asMutationResult(
    useMutation({
      mutationFn: async (job: BulkJob): Promise<CsvDownload> => {
        if (job.downloadUrl === null) {
          throw new Error(`Bulk job ${job.id} has no file to download`)
        }

        return {
          fileName: `kelpie-${RESOURCE_CACHE_NAMES[job.targetType]}-selection.csv`,
          csv: await client.getText(`/bulk-actions/${job.id}/download`),
        }
      },
    }),
  )
}
