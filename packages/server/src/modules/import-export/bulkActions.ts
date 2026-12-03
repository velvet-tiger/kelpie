import type { BulkActionTargetType, ExportObject } from '@kelpie/schemas'
import { z } from 'zod'

import type { BulkActionRegistry, BulkRecordOutcome } from '../../runtime/bulkActions.ts'
import type { ImportExportService } from './service.ts'

/**
 * `core.export`: the CSV export of a selection.
 *
 * The job only checks that each record still exists. The file is built when
 * the requester downloads it, through the same export the Admin page streams,
 * narrowed to the job's records: same header, same columns, same rows. No
 * file is stored.
 *
 * Admin only, as the whole export is. The action's `admin` role is the rule
 * `requireAdminWorkspace` applies, and the export path applies it again when
 * the file is read. It needs `import_export:read` as `/v1/export` does, and
 * the record type's read scope, but no write scope: it changes no record.
 */

/** The record types a bulk export covers. */
const EXPORTABLE_TYPES = [
  'person',
  'company',
  'deal',
  'opportunity',
  'enquiry',
  'partnership',
  'raise',
] as const satisfies readonly BulkActionTargetType[]

type ExportableType = (typeof EXPORTABLE_TYPES)[number]

/** The export each exportable type reads. */
const EXPORT_OBJECT_OF: Readonly<Record<ExportableType, ExportObject>> = {
  person: 'people',
  company: 'companies',
  deal: 'deals',
  opportunity: 'opportunities',
  enquiry: 'enquiries',
  partnership: 'partnerships',
  raise: 'raises',
}

function isExportable(targetType: BulkActionTargetType): targetType is ExportableType {
  return EXPORTABLE_TYPES.some((exportable) => exportable === targetType)
}

/** The file name of an export, as `GET /v1/export/{object}.csv` names it. */
const DOWNLOAD_PREFIX = 'kelpie'

function exportObjectOf(targetType: BulkActionTargetType): ExportObject {
  if (!isExportable(targetType)) {
    throw new Error(`"${targetType}" records have no export`)
  }

  return EXPORT_OBJECT_OF[targetType]
}

export function registerImportExportBulkActions(registry: BulkActionRegistry, service: ImportExportService): void {
  registry.action({
    key: 'core.export',
    label: 'Export to CSV',
    targetTypes: EXPORTABLE_TYPES,
    params: z.strictObject({}),
    scope: 'read',
    extraScopes: ['import_export:read'],
    role: 'admin',
    destructive: false,
    run: async (actor, targetType, recordId): Promise<BulkRecordOutcome> => {
      const target = registry.findTarget(targetType)

      if (target === undefined) throw new Error(`no bulk-action target is registered for "${targetType}"`)

      const exists = await target.existingIds(actor, [recordId])

      return exists.has(recordId) ? { result: 'succeeded' } : { result: 'skipped', reason: 'not_found' }
    },
    download: {
      fileName: (targetType) => `${DOWNLOAD_PREFIX}-${exportObjectOf(targetType)}-selection.csv`,
      contentType: 'text/csv; charset=utf-8',
      stream: (actor, targetType, recordIds) => service.exportCsv(actor, exportObjectOf(targetType), recordIds),
    },
  })
}
