import { BULK_ACTION_MAX_RECORDS, BULK_SELECTION_PAGE_KEYS } from '@kelpie/schemas'
import type { BulkSelectionRequest } from '@kelpie/schemas'

import type { Actor } from '../../lib/actor.ts'
import { AppError } from '../../lib/errors.ts'
import type { BulkActionTarget } from '../../runtime/bulkActions.ts'

/**
 * Turns a selection into the fixed list of ids a job runs on.
 *
 * An id selection is checked against the workspace: an id that names no
 * record of the type is dropped and counted as skipped, not refused, so a
 * retry after a partial run is safe. A filter selection is read through the
 * type's own list, so it holds what the list page shows for that filter.
 */

export interface ResolvedSelection {
  /** The records to run on, deduplicated, in selection order. */
  readonly recordIds: readonly string[]
  /** Ids the caller named that are not records of the type here. */
  readonly unknownCount: number
  /** True when the selection holds more than `BULK_ACTION_MAX_RECORDS` records. */
  readonly overLimit: boolean
}

/** What the job will count: the records plus the ids skipped as unknown. */
export function selectionSize(selection: ResolvedSelection): number {
  return selection.recordIds.length + selection.unknownCount
}

/** @throws AppError 422 when the filter names a page key, or a key or value the type's list does not take. */
export async function resolveSelection(
  actor: Actor,
  target: BulkActionTarget,
  selection: BulkSelectionRequest,
): Promise<ResolvedSelection> {
  if ('ids' in selection) {
    const ids = [...new Set(selection.ids)]
    const existing = await target.existingIds(actor, ids)
    const recordIds = ids.filter((id) => existing.has(id))

    return { recordIds, unknownCount: ids.length - recordIds.length, overLimit: false }
  }

  const pageKeys = BULK_SELECTION_PAGE_KEYS.filter((key) => Object.hasOwn(selection.filter, key))

  if (pageKeys.length > 0) {
    throw AppError.validationFailed('A filter selection names a set of records, not a page', [
      ...pageKeys.map((key) => ({ field: `selection.filter.${key}`, message: 'Not allowed in a selection' })),
    ])
  }

  const except = new Set(selection.except_ids ?? [])
  // One over the cap after the exceptions, so a selection just over it is seen to be.
  const matched = await target.matchingIds(actor, selection.filter, BULK_ACTION_MAX_RECORDS + except.size + 1)
  const recordIds = [...new Set(matched)].filter((id) => !except.has(id))

  return {
    recordIds: recordIds.slice(0, BULK_ACTION_MAX_RECORDS + 1),
    unknownCount: 0,
    overLimit: recordIds.length > BULK_ACTION_MAX_RECORDS,
  }
}

/** @throws AppError 422 for a selection over the cap, or one that resolves to nothing. */
export function requireRunnableSize(selection: ResolvedSelection): void {
  if (selection.overLimit) {
    throw AppError.validationFailed(
      `The selection holds more than ${String(BULK_ACTION_MAX_RECORDS)} records. Narrow the filter`,
      [{ field: 'selection', message: `Resolves to more than ${String(BULK_ACTION_MAX_RECORDS)} records` }],
    )
  }

  if (selectionSize(selection) === 0) {
    throw AppError.validationFailed('The selection holds no records', [
      { field: 'selection', message: 'Resolves to 0 records' },
    ])
  }
}
