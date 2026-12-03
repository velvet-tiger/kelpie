import { BULK_JOB_STATUSES, RECORD_TARGET_TYPE_LABELS } from '@kelpie/schemas'
import type { BulkActionTargetType, BulkJob, BulkJobStatus } from '@kelpie/schemas'
import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'

import { useTimezone } from '../api/resources/account.ts'
import {
  isBulkJobFinal,
  useBulkActionCatalog,
  useBulkJob,
  useBulkJobs,
  useCancelBulkJob,
} from '../api/resources/bulkActions.ts'
import { BulkError, BulkJobDownload, JobCounts } from '../components/BulkActions.tsx'
import { STATUS_TEXT } from '../components/bulkJobStatus.ts'
import { DataTable } from '../components/DataTable.tsx'
import type { Column } from '../components/DataTable.tsx'
import { PageHeader } from '../components/PageHeader.tsx'
import { Paginator } from '../components/Paginator.tsx'
import { ErrorPanel, LoadingPanel, NotFoundPanel } from '../components/QueryState.tsx'
import { formatDateTime } from '../lib/dates.ts'

/**
 * Bulk jobs: every bulk action the reader may see, newest first, and one job
 * with its counts, its failed records, Cancel while it works, and its file
 * when it made one.
 *
 * Read through `GET /v1/bulk-actions`, the same list an agent reads. The job
 * list does not poll; one job does, until it ends.
 */

const TYPE_LABELS: Readonly<Record<BulkActionTargetType, string>> = {
  ...RECORD_TARGET_TYPE_LABELS,
  decision: 'Decision',
  plan_item: 'Plan item',
}

const STATUS_FILTER_LABELS: Readonly<Record<BulkJobStatus, string>> = {
  queued: 'Queued',
  running: 'Running',
  completed: 'Done',
  completed_with_errors: 'Done, with failures',
  failed: 'Stopped',
  cancelled: 'Cancelled',
}

function isStatus(value: string): value is BulkJobStatus {
  return (BULK_JOB_STATUSES as readonly string[]).includes(value)
}

/** The action's label from its type's catalog. The key while that loads, or for an action no longer offered. */
function ActionLabel({ job }: { readonly job: BulkJob }): React.JSX.Element {
  const catalog = useBulkActionCatalog(job.targetType)
  const entry = catalog.actions.find((action) => action.key === job.action)

  return <>{entry?.label ?? job.action}</>
}

export function BulkJobsPage(): React.JSX.Element {
  const [status, setStatus] = useState<BulkJobStatus | undefined>(undefined)
  const jobs = useBulkJobs(status)
  const navigate = useNavigate()
  const timezone = useTimezone()

  const columns: readonly Column<BulkJob>[] = [
    {
      key: 'action',
      header: 'Action',
      render: (job) => (
        <Link to={`/bulk-jobs/${job.id}`} className="font-medium text-ink hover:text-accent">
          <ActionLabel job={job} />
        </Link>
      ),
    },
    { key: 'type', header: 'Records', render: (job) => TYPE_LABELS[job.targetType] },
    { key: 'status', header: 'Status', render: (job) => STATUS_TEXT[job.status] },
    {
      key: 'counts',
      header: 'Counts',
      render: (job) =>
        `${job.processedCount.toLocaleString()} of ${job.totalCount.toLocaleString()} · ${job.succeededCount.toLocaleString()} succeeded · ${job.skippedCount.toLocaleString()} skipped · ${job.failedCount.toLocaleString()} failed`,
    },
    { key: 'created', header: 'Created', render: (job) => formatDateTime(job.createdAt, timezone) },
  ]

  return (
    <div className="animate-fade-in">
      <PageHeader title="Bulk jobs" description="Actions run on many records at once, newest first." />

      <label className="mb-3 inline-flex items-center gap-2 text-[12px] font-medium text-ink-muted">
        Status
        <select
          value={status ?? ''}
          onChange={(event) => {
            setStatus(isStatus(event.target.value) ? event.target.value : undefined)
          }}
          className="rounded-md border border-border bg-surface px-2 py-1 text-[13px] text-ink outline-none focus:border-accent"
        >
          <option value="">Any status</option>
          {BULK_JOB_STATUSES.map((value) => (
            <option key={value} value={value}>
              {STATUS_FILTER_LABELS[value]}
            </option>
          ))}
        </select>
      </label>

      {jobs.error !== null ? (
        <ErrorPanel error={jobs.error} />
      ) : jobs.isLoading ? (
        <LoadingPanel label="Loading bulk jobs…" />
      ) : (
        <>
          <Paginator list={jobs} placement="top" />
          <DataTable
            columns={columns}
            rows={jobs.records}
            getRowId={(job) => job.id}
            onRowClick={(job) => {
              void navigate(`/bulk-jobs/${job.id}`)
            }}
            emptyMessage={status === undefined ? 'No bulk jobs yet' : 'No bulk jobs have this status'}
            emptyDescription={
              status === undefined
                ? 'Select records on a list page and choose an action to start one.'
                : 'Choose another status.'
            }
          />
          <Paginator list={jobs} placement="bottom" />
        </>
      )}
    </div>
  )
}

export function BulkJobDetail(): React.JSX.Element {
  const { id } = useParams()
  const watched = useBulkJob(id)
  const cancel = useCancelBulkJob()
  const timezone = useTimezone()
  const job = watched.record

  if (watched.isNotFound) {
    return <NotFoundPanel label="Bulk job" backTo="/bulk-jobs" />
  }

  if (watched.error !== null) {
    return <ErrorPanel error={watched.error} />
  }

  if (watched.isLoading || job === undefined) {
    return <LoadingPanel label="Loading bulk job…" />
  }

  const working = !isBulkJobFinal(job.status)

  return (
    <div className="animate-fade-in mx-auto max-w-3xl">
      <Link
        to="/bulk-jobs"
        className="mb-4 inline-flex text-[12px] font-medium text-ink-muted transition hover:text-accent"
      >
        ← Bulk jobs
      </Link>

      <div className="mb-4 flex flex-wrap items-start gap-3">
        <div className="min-w-[12rem] flex-1">
          <h1 className="text-[22px] font-semibold tracking-tight text-ink">
            <ActionLabel job={job} />
          </h1>
          <p className="mt-1 text-[12px] text-ink-muted">
            {TYPE_LABELS[job.targetType]} records · created {formatDateTime(job.createdAt, timezone)}
            {job.startedAt !== null && ` · started ${formatDateTime(job.startedAt, timezone)}`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {job.downloadUrl !== null && <BulkJobDownload job={job} />}
          {working && (
            <button
              type="button"
              disabled={cancel.isPending}
              onClick={() => {
                cancel.run(job.id)
              }}
              className="rounded-md border border-border px-2.5 py-1 text-[12px] font-medium text-ink-muted transition hover:border-danger hover:text-danger disabled:opacity-50"
            >
              {cancel.isPending ? 'Cancelling…' : 'Cancel'}
            </button>
          )}
        </div>
      </div>

      <section aria-label="Progress" className="rounded-md border border-border bg-surface-raised px-4 py-3">
        <p className="text-[13px] font-semibold text-ink" aria-live="polite">
          {STATUS_TEXT[job.status]}
        </p>
        {cancel.error !== null && (
          <div className="mt-2">
            <BulkError error={cancel.error} />
          </div>
        )}
        <JobCounts job={job} />
      </section>
    </div>
  )
}
