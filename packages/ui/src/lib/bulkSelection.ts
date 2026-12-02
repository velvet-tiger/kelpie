import type { BulkSelection } from '@kelpie/schemas'
import { useState } from 'react'

/**
 * Which rows of a list page a bulk action applies to.
 *
 * Two modes, matching the two selections the API takes. `ids` is rows ticked
 * one by one, on this page or others. `filter` is every record matching the
 * page's filter, less the rows unticked since.
 *
 * Changing the filter, the sort or the view clears the selection: the rows
 * the reader ticked may no longer be the rows on screen. Paging does not, so
 * a reader can tick rows on several pages.
 */

/** The page's filter, with the keys its list `GET` takes. */
export type BulkFilter = Readonly<Record<string, string | boolean | readonly string[]>>

export type BulkSelectionState =
  | { readonly mode: 'ids'; readonly ids: ReadonlySet<string> }
  | { readonly mode: 'filter'; readonly exceptIds: ReadonlySet<string> }

const EMPTY: BulkSelectionState = { mode: 'ids', ids: new Set() }

export interface BulkSelectionController {
  readonly state: BulkSelectionState
  /** The filter a filter selection names. The page's current filter. */
  readonly filter: BulkFilter
  readonly hasSelection: boolean
  /** Ticked rows in id mode. Undefined in filter mode, where only a preview knows the count. */
  readonly idCount: number | undefined
  /** The selection as the API takes it, or undefined when nothing is selected. */
  readonly selection: BulkSelection | undefined
  readonly isSelected: (id: string) => boolean
  readonly onToggle: (id: string) => void
  readonly onTogglePage: (ids: readonly string[], selected: boolean) => void
  readonly selectAllMatching: () => void
  readonly clear: () => void
}

export interface BulkSelectionOptions {
  readonly filter: BulkFilter
  /** Other values whose change clears the selection: the sort, the view. */
  readonly resetOn?: readonly unknown[]
}

function toggled(set: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const next = new Set(set)

  if (next.has(id)) {
    next.delete(id)
  } else {
    next.add(id)
  }

  return next
}

function withPage(set: ReadonlySet<string>, ids: readonly string[], add: boolean): ReadonlySet<string> {
  const next = new Set(set)

  for (const id of ids) {
    if (add) {
      next.add(id)
    } else {
      next.delete(id)
    }
  }

  return next
}

export function useBulkSelection({ filter, resetOn = [] }: BulkSelectionOptions): BulkSelectionController {
  const [state, setState] = useState<BulkSelectionState>(EMPTY)
  const resetKey = JSON.stringify([filter, resetOn])
  const [seenKey, setSeenKey] = useState(resetKey)

  // Reset during render, not in an effect, so no frame draws the old ticks
  // against the new rows.
  if (seenKey !== resetKey) {
    setSeenKey(resetKey)
    setState(EMPTY)
  }

  const isSelected = (id: string): boolean =>
    state.mode === 'ids' ? state.ids.has(id) : !state.exceptIds.has(id)

  const hasSelection = state.mode === 'filter' || state.ids.size > 0

  const selection: BulkSelection | undefined =
    state.mode === 'filter'
      ? {
          filter,
          ...(state.exceptIds.size > 0 ? { exceptIds: [...state.exceptIds] } : {}),
        }
      : state.ids.size > 0
        ? { ids: [...state.ids] }
        : undefined

  return {
    state,
    filter,
    hasSelection,
    idCount: state.mode === 'ids' ? state.ids.size : undefined,
    selection,
    isSelected,
    onToggle: (id) => {
      setState((current) =>
        current.mode === 'ids'
          ? { mode: 'ids', ids: toggled(current.ids, id) }
          : { mode: 'filter', exceptIds: toggled(current.exceptIds, id) },
      )
    },
    onTogglePage: (ids, selected) => {
      setState((current) =>
        current.mode === 'ids'
          ? { mode: 'ids', ids: withPage(current.ids, ids, selected) }
          : { mode: 'filter', exceptIds: withPage(current.exceptIds, ids, !selected) },
      )
    },
    selectAllMatching: () => {
      setState({ mode: 'filter', exceptIds: new Set() })
    },
    clear: () => {
      setState(EMPTY)
    },
  }
}
