import type { BulkJobStatus } from '@kelpie/schemas'

/** A job's status in words, as the progress panel and the Bulk jobs page show it. */
export const STATUS_TEXT: Readonly<Record<BulkJobStatus, string>> = {
  queued: 'Waiting to start',
  running: 'Running',
  completed: 'Done',
  completed_with_errors: 'Done, with some failures',
  failed: 'Stopped before it finished',
  cancelled: 'Cancelled',
}
