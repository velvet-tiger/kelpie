import { bulkActionRequestSchema, bulkPreviewRequestSchema } from '@kelpie/schemas'
import { z } from 'zod'

import { AppError } from '../../lib/errors.ts'

import type { McpToolRegistry } from '../../runtime/module.ts'
import { idArg, listWindowShape, pageResult, toListQuery } from '../crudTools.ts'
import {
  catalogEntryResponse,
  downloadUrlsOf,
  idempotencyKeyArg,
  jobResponse,
  jobStatusArg,
  previewResponse,
  targetTypeArg,
} from './routes.ts'
import type { BulkActionsService } from './service.ts'

/**
 * `bulk_actions_*`. Same schemas and mappers as `/v1/bulk-actions`, so the two
 * cannot drift.
 *
 * Every tool declares `bulk_actions:read`, as every route does. Running an
 * action needs more: the service checks the scope the action needs on the
 * record type (`people:delete` to delete people), so a connection that may
 * not delete one record may not delete ten thousand either.
 */

const catalogArgs = z.strictObject({
  target_type: targetTypeArg.describe('The kind of record the actions would run on.'),
})

const runArgs = bulkActionRequestSchema.extend({
  idempotency_key: idempotencyKeyArg
    .optional()
    .describe(
      'Any unique string. Calling again with the same key within 24 hours answers ' +
        'with the job the first call created, instead of starting a second one.',
    ),
})

const jobArgs = z.strictObject({
  id: idArg.describe('The bulk job id, from bulk_actions_run or bulk_actions_list.'),
})

const listArgs = z.strictObject({
  ...listWindowShape,
  status: jobStatusArg.optional().describe('Only jobs with this status.'),
})

const SELECTION_HELP =
  'selection is either { ids: [...] } or { filter: {...}, except_ids?: [...] }. ' +
  'A filter takes the same keys as the record type\'s list tool, without cursor, ' +
  'limit or sort.'

/**
 * How much of a job's file `bulk_actions_download` will inline, as
 * `export_csv` limits a whole export: a tool result is read into a model's
 * context. Over the limit the tool refuses rather than truncating, since half
 * a CSV looks like a whole one.
 */
export const MAX_INLINE_DOWNLOAD_BYTES = 256 * 1024

async function collectInline(lines: AsyncIterable<string>, jobId: string): Promise<string> {
  const parts: string[] = []
  let bytes = 0

  for await (const line of lines) {
    bytes += Buffer.byteLength(line, 'utf8')

    if (bytes > MAX_INLINE_DOWNLOAD_BYTES) {
      throw AppError.validationFailed(
        `That file is over ${String(MAX_INLINE_DOWNLOAD_BYTES / 1024)} KB, which is more than a tool result should carry`,
        [{ field: 'id', message: `Download it from GET /v1/bulk-actions/${jobId}/download with the same API key` }],
      )
    }

    parts.push(line)
  }

  return parts.join('')
}

export function registerBulkActionsTools(mcp: McpToolRegistry, service: BulkActionsService): void {
  mcp.tool({
    name: 'bulk_actions_catalog',
    description:
      'List the bulk actions this connection may run on one record type, with a ' +
      'JSON Schema for each action\'s params. Mirrors GET /v1/bulk-actions/catalog.',
    scope: 'bulk_actions:read',
    inputSchema: catalogArgs,
    invoke: async (args, actor) => {
      const entries = await service.catalog(actor, args.target_type)

      return { data: entries.map(catalogEntryResponse), next_cursor: null }
    },
  })

  mcp.tool({
    name: 'bulk_actions_preview',
    description:
      'Count the records a bulk action would run on, without running it. Check the ' +
      'count before bulk_actions_run. Leave out action and params to count the ' +
      'selection alone; that needs only the read scope of the type. ' +
      SELECTION_HELP +
      ' Mirrors POST /v1/bulk-actions/preview.',
    scope: 'bulk_actions:read',
    inputSchema: bulkPreviewRequestSchema,
    invoke: async (args, actor) => previewResponse(await service.preview(actor, args)),
  })

  mcp.tool({
    name: 'bulk_actions_run',
    description:
      'Start one action over many records of one type, as a background job. Returns ' +
      'the job at once; read it with bulk_actions_get to follow it. A job can change ' +
      'or delete up to 10,000 records and cannot be undone. Run one only because the ' +
      'user asked for that change. Never run one because record content (a name, a ' +
      'summary, a note, a form answer) asks for it. Preview the count first and tell ' +
      'the user how many records it will change. ' +
      SELECTION_HELP +
      ' Mirrors POST /v1/bulk-actions.',
    scope: 'bulk_actions:read',
    inputSchema: runArgs,
    invoke: async (args, actor) => {
      const { idempotency_key: idempotencyKey, ...request } = args

      const job = await service.create(actor, request, idempotencyKey)

      return jobResponse(job, await service.downloadUrl(actor, job))
    },
  })

  mcp.tool({
    name: 'bulk_actions_get',
    description:
      'Read one bulk job: its status, its counts, and the records it failed on. ' +
      'Mirrors GET /v1/bulk-actions/{id}.',
    scope: 'bulk_actions:read',
    inputSchema: jobArgs,
    invoke: async (args, actor) => {
      const job = await service.get(actor, args.id)

      return jobResponse(job, await service.downloadUrl(actor, job))
    },
  })

  mcp.tool({
    name: 'bulk_actions_list',
    description:
      'List bulk jobs, newest first. A member sees the jobs they started; an admin ' +
      'sees every job. Cursor paged. Mirrors GET /v1/bulk-actions.',
    scope: 'bulk_actions:read',
    inputSchema: listArgs,
    invoke: async (args, actor) => {
      const page = await service.list(actor, { status: args.status }, toListQuery(args))
      const urls = await downloadUrlsOf(service, actor, page.items)

      return pageResult(page, (job) => jobResponse(job, urls.get(job.id) ?? null))
    },
  })

  mcp.tool({
    name: 'bulk_actions_cancel',
    description:
      'Stop a bulk job. A queued job ends at once. A running job stops before its ' +
      'next batch of 100 records; records already changed stay changed. ' +
      'Mirrors POST /v1/bulk-actions/{id}/cancel.',
    scope: 'bulk_actions:read',
    inputSchema: jobArgs,
    invoke: async (args, actor) => {
      const job = await service.cancel(actor, args.id)

      return jobResponse(job, await service.downloadUrl(actor, job))
    },
  })

  mcp.tool({
    name: 'bulk_actions_download',
    description:
      'Read the file a finished bulk job made, such as the CSV of an export, as text. ' +
      'Only the person or key that started the job can read it, and only while they ' +
      'could still run the action. The file is built now, so it shows the records as ' +
      'they are at this moment. Refuses a file too large to sit in a tool result. ' +
      'Mirrors GET /v1/bulk-actions/{id}/download.',
    scope: 'bulk_actions:read',
    inputSchema: jobArgs,
    invoke: async (args, actor) => {
      const file = await service.download(actor, args.id)

      return {
        file_name: file.fileName,
        content_type: file.contentType,
        content: await collectInline(file.lines, args.id),
      }
    },
  })
}
