import { importJobSchema } from '@kelpie/schemas'
import { z } from 'zod'

import { NO_CONTENT } from '../../lib/routeDescriptions.ts'
import type { NamedSchema, RouteDescription } from '../../lib/routeDescriptions.ts'
import { createJobForm } from './routes.ts'

const job: NamedSchema = { name: 'ImportJob', schema: importJobSchema }

const csvFile = z.file().describe('The CSV file, at most 10 MB.')

/** `/v1/export` and `/v1/import`, as the OpenAPI document describes them. */
export const importExportRoutes: readonly RouteDescription[] = [
  {
    method: 'GET',
    path: '/export/:file',
    operationId: 'export_csv',
    tag: 'Import and export',
    summary: 'Export every record of one type as CSV',
    description: '`file` is the record type and `.csv`, such as `people.csv`.',
    responses: [{ status: 200, description: 'The records.', contentType: 'text/csv' }],
  },
  {
    method: 'GET',
    path: '/export/templates/:file',
    operationId: 'export_template_csv',
    tag: 'Import and export',
    summary: 'Get an empty CSV with the columns an import reads',
    description: '`file` is the record type and `.csv`, such as `people.csv`.',
    responses: [{ status: 200, description: 'The template.', contentType: 'text/csv' }],
  },
  {
    method: 'POST',
    path: '/import/jobs',
    operationId: 'import_jobs_create',
    tag: 'Import and export',
    summary: 'Upload a CSV and forecast its import',
    description:
      'Writes no records. A new job is always a dry run, so `dry_run: false` is refused. `column_map` is a JSON object in text: each Kelpie column with a source header or null.',
    body: {
      name: 'ImportJobCreate',
      schema: createJobForm.extend({ file: csvFile }),
      contentType: 'multipart/form-data',
    },
    responses: [
      { status: 201, description: 'The job with its forecast.', json: job },
      { status: 202, description: 'The job. Its forecast is still running.', json: job },
    ],
  },
  {
    method: 'GET',
    path: '/import/jobs/:id',
    operationId: 'import_jobs_get',
    tag: 'Import and export',
    summary: 'Get an import job',
    responses: [{ status: 200, description: 'The job.', json: job }],
  },
  {
    method: 'DELETE',
    path: '/import/jobs/:id',
    operationId: 'import_jobs_delete',
    tag: 'Import and export',
    summary: 'Delete an import job',
    responses: [NO_CONTENT],
  },
  {
    method: 'POST',
    path: '/import/jobs/:id/commit',
    operationId: 'import_jobs_commit',
    tag: 'Import and export',
    summary: 'Import the records of a forecast job',
    description: 'Send the same file again. The job keeps only its digest.',
    body: { name: 'ImportJobCommit', schema: z.object({ file: csvFile }), contentType: 'multipart/form-data' },
    responses: [
      { status: 200, description: 'The finished job.', json: job },
      { status: 202, description: 'The job. Its import is still running.', json: job },
    ],
  },
]
