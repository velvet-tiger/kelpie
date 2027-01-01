import {
  BULK_ACTION_TARGET_TYPES,
  BULK_JOB_STATUSES,
  bulkActionCatalogEntrySchema,
  bulkActionPreviewSchema,
  bulkActionRequestSchema,
  bulkJobSchema,
  bulkPreviewRequestSchema,
} from '@kelpie/schemas'

import { enumQuery, pageQuery } from '../../lib/routeDescriptions.ts'
import type { NamedSchema, RouteDescription } from '../../lib/routeDescriptions.ts'
import { BULK_JOB_SORTS, DEFAULT_BULK_JOB_SORT } from './repository.ts'

const job: NamedSchema = { name: 'BulkJob', schema: bulkJobSchema }

/** `/v1/bulk-actions`, as the OpenAPI document describes it. */
export const bulkActionsRoutes: readonly RouteDescription[] = [
  {
    method: 'GET',
    path: '/bulk-actions/catalog',
    operationId: 'bulk_actions_catalog',
    tag: 'Bulk actions',
    summary: 'List the bulk actions of one record type',
    description: 'Not paged: `next_cursor` is always null.',
    query: [enumQuery('target_type', 'The record type.', BULK_ACTION_TARGET_TYPES, { required: true })],
    responses: [
      {
        status: 200,
        description: 'The actions. `params_schema` is the JSON Schema of the `params` each one takes.',
        page: { name: 'BulkAction', schema: bulkActionCatalogEntrySchema },
      },
    ],
  },
  {
    method: 'POST',
    path: '/bulk-actions/preview',
    operationId: 'bulk_actions_preview',
    tag: 'Bulk actions',
    summary: 'Count the records a bulk action would touch',
    description:
      '`params` needs `action`. With an `action`, the caller needs the role that action asks for, and a scoped key needs the scope of what it does, such as `people:delete`. A scoped key always needs the read scope of the record type.',
    body: { name: 'BulkActionPreviewRequest', schema: bulkPreviewRequestSchema },
    errors: [404],
    responses: [
      { status: 200, description: 'The count.', json: { name: 'BulkActionPreview', schema: bulkActionPreviewSchema } },
    ],
  },
  {
    method: 'POST',
    path: '/bulk-actions',
    operationId: 'bulk_actions_run',
    tag: 'Bulk actions',
    summary: 'Start a bulk action',
    description:
      'The work runs as a job. Read the job to follow it. A scoped key also needs the read scope of the record type, and the scope of what the action does, such as `people:read` and `people:delete`. The caller needs the role the action asks for. An `Idempotency-Key` has at most 255 characters.',
    body: { name: 'BulkActionRequest', schema: bulkActionRequestSchema },
    errors: [404],
    responses: [{ status: 202, description: 'The queued job.', json: job }],
  },
  {
    method: 'GET',
    path: '/bulk-actions',
    operationId: 'bulk_actions_list',
    tag: 'Bulk actions',
    summary: 'List bulk action jobs',
    query: [
      enumQuery('status', 'Keeps the jobs in this state.', BULK_JOB_STATUSES),
      ...pageQuery(BULK_JOB_SORTS, DEFAULT_BULK_JOB_SORT),
    ],
    responses: [{ status: 200, description: 'A page of jobs.', page: job }],
  },
  {
    method: 'GET',
    path: '/bulk-actions/:id',
    operationId: 'bulk_actions_get',
    tag: 'Bulk actions',
    summary: 'Get a bulk action job',
    responses: [{ status: 200, description: 'The job.', json: job }],
  },
  {
    method: 'POST',
    path: '/bulk-actions/:id/cancel',
    operationId: 'bulk_actions_cancel',
    tag: 'Bulk actions',
    summary: 'Cancel a bulk action job',
    description:
      'Records the job already changed stay changed. The caller needs the role the action asks for. A scoped key also needs the read scope of the record type, and the scope of what the action does, such as `people:read` and `people:delete`.',
    responses: [{ status: 200, description: 'The job.', json: job }],
  },
  {
    method: 'GET',
    path: '/bulk-actions/:id/download',
    operationId: 'bulk_actions_download',
    tag: 'Bulk actions',
    summary: 'Download the file of a finished job',
    description:
      'Only the caller that started the job can download its file. A job whose file is not ready answers `409`.',
    errors: [409],
    responses: [{ status: 200, description: 'The file.', contentType: 'text/csv' }],
  },
]
