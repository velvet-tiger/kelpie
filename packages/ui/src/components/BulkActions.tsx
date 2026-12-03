import { BULK_ACTION_MAX_RECORDS } from '@kelpie/schemas'
import type {
  BulkActionCatalogEntry,
  BulkActionInput,
  BulkActionTargetType,
  BulkJob,
} from '@kelpie/schemas'
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Link } from 'react-router'

import { ApiError } from '../api/client.ts'
import {
  isBulkJobFinal,
  useBulkActionCatalog,
  useBulkActionPreview,
  useBulkJob,
  useBulkSelectionCount,
  useCancelBulkJob,
  useCreateBulkJob,
  useDownloadBulkJob,
  useRefreshAfterBulkJob,
} from '../api/resources/bulkActions.ts'
import { saveCsv } from '../api/resources/importJobs.ts'
import type { BulkSelectionController } from '../lib/bulkSelection.ts'
import { BulkParamFields } from './BulkParamFields.tsx'
import { initialParamValues, paramFieldsFor, paramsFromValues } from './bulkActionParams.ts'
import type { ParamField, ParamValues } from './bulkActionParams.ts'
import { runSummary } from './bulkActionSummary.ts'
import { STATUS_TEXT } from './bulkJobStatus.ts'
import { ErrorPanel } from './QueryState.tsx'

/**
 * Bulk actions on a list page: the action bar, the "select all that match"
 * banner, the form and confirmation for one action, and the running job.
 *
 * While anything is selected the bar takes the place of the page's filter
 * bar, which the page passes as `children`. Choosing "Run" starts a job and
 * clears the selection: the server fixed the set of records when it accepted
 * the job, so the ticks have done their work.
 */

/** Over this many records, a destructive action also asks for the count to be typed. */
export const TYPED_CONFIRM_THRESHOLD = 100

/** The action that exports a selection, offered before a destructive one. */
const EXPORT_ACTION = 'core.export'

/** An export started before a destructive action, and where the reader is with its file. */
interface ExportRun {
  readonly jobId: string
  readonly outcome: 'waiting' | 'saved' | 'waiving' | 'waived'
}

export interface RecordNoun {
  readonly one: string
  readonly many: string
}

export interface BulkActionsProps {
  readonly targetType: BulkActionTargetType
  readonly selection: BulkSelectionController
  /** The ids of the rows on screen. */
  readonly pageIds: readonly string[]
  readonly hasNextPage: boolean
  readonly noun: RecordNoun
  /** The page's filter bar, shown while nothing is selected. */
  readonly children?: ReactNode
  /** Params the page fixes for an action, by action key. */
  readonly presets?: Readonly<Record<string, BulkActionPreset>> | undefined
}

/**
 * An action whose params the page already knows, such as the list a List
 * page shows for "Remove from this list". Those params are not asked for.
 */
export interface BulkActionPreset {
  /** Replaces the catalog's label in the menu and on the form. */
  readonly label?: string
  readonly params: Readonly<Record<string, string>>
  /** How the confirm step names each preset value, by param name. */
  readonly choices?: Readonly<Record<string, string>>
}

interface RenderableAction {
  readonly entry: BulkActionCatalogEntry
  /** The fields the form asks for: every param the preset does not fix. */
  readonly fields: readonly ParamField[]
  /** Every param's field, for the confirm sentence. */
  readonly allFields: readonly ParamField[]
  readonly preset: BulkActionPreset | undefined
}

/** The catalog entry as this page offers it, or nothing when its form cannot be drawn. */
function renderable(
  entry: BulkActionCatalogEntry,
  targetType: BulkActionTargetType,
  preset: BulkActionPreset | undefined,
): RenderableAction | undefined {
  const allFields = paramFieldsFor(entry, targetType)

  if (allFields === undefined) {
    return undefined
  }

  if (preset === undefined) {
    return { entry, fields: allFields, allFields, preset }
  }

  return {
    entry: { ...entry, label: preset.label ?? entry.label },
    fields: allFields.filter((field) => !(field.name in preset.params)),
    allFields,
    preset,
  }
}

interface StartedJob {
  readonly id: string
  readonly label: string
}

function countOf(count: number, noun: RecordNoun): string {
  return `${count.toLocaleString()} ${count === 1 ? noun.one : noun.many}`
}

export function BulkActions({
  targetType,
  selection,
  pageIds,
  hasNextPage,
  noun,
  children,
  presets,
}: BulkActionsProps): React.JSX.Element {
  const [chosenKey, setChosenKey] = useState<string | undefined>(undefined)
  const [job, setJob] = useState<StartedJob | undefined>(undefined)
  const catalog = useBulkActionCatalog(targetType, selection.hasSelection)
  const actions: readonly RenderableAction[] = catalog.actions.flatMap((entry) => {
    const action = renderable(entry, targetType, presets?.[entry.key])

    return action === undefined ? [] : [action]
  })
  const chosen = actions.find((action) => action.entry.key === chosenKey)
  const canExport = actions.some((action) => action.entry.key === EXPORT_ACTION)

  // The API has no list totals, so a filter selection is counted by a
  // preview with no action. A refusal (a key without the type's read scope)
  // leaves the banner without a number rather than showing an error.
  const matching = useBulkSelectionCount(
    selection.state.mode === 'filter' && selection.selection !== undefined
      ? { targetType, selection: selection.selection }
      : undefined,
  )
  // Over the cap the preview answers the cap plus one, which is not a count to show.
  const matchingCount = matching.preview?.overLimit === true ? undefined : matching.preview?.count
  const matchingOverLimit = matching.preview?.overLimit === true

  if (!selection.hasSelection && chosenKey !== undefined) {
    setChosenKey(undefined)
  }

  return (
    <>
      {job !== undefined && (
        <BulkJobProgress
          jobId={job.id}
          label={job.label}
          targetType={targetType}
          onDismiss={() => {
            setJob(undefined)
          }}
        />
      )}
      {selection.hasSelection ? (
        <div className="mb-3 space-y-2">
          <ActionBar
            countLabel={
              selection.idCount !== undefined
                ? `${countOf(selection.idCount, noun)} selected`
                : matchingCount !== undefined
                  ? `All ${countOf(matchingCount, noun)} selected`
                  : `All matching ${noun.many} selected`
            }
            actions={actions}
            catalogLoading={catalog.isLoading}
            onChoose={setChosenKey}
            onClear={selection.clear}
          />
          {catalog.error !== null && <BulkError error={catalog.error} />}
          <SelectAllBanner
            selection={selection}
            pageIds={pageIds}
            hasNextPage={hasNextPage}
            matchingCount={matchingCount}
            overLimit={matchingOverLimit}
            noun={noun}
          />
          {chosen !== undefined && selection.selection !== undefined && (
            <BulkActionPanel
              // A new action starts a new form.
              key={chosen.entry.key}
              targetType={targetType}
              action={chosen}
              selection={selection}
              noun={noun}
              canExport={canExport}
              onCancel={() => {
                setChosenKey(undefined)
              }}
              onStarted={(started) => {
                setJob({ id: started.id, label: chosen.entry.label })
                setChosenKey(undefined)
                selection.clear()
              }}
            />
          )}
        </div>
      ) : (
        children
      )}
    </>
  )
}

function ActionBar({
  countLabel,
  actions,
  catalogLoading,
  onChoose,
  onClear,
}: {
  readonly countLabel: string
  readonly actions: readonly RenderableAction[]
  readonly catalogLoading: boolean
  readonly onChoose: (key: string) => void
  readonly onClear: () => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  // A menu, with a menu's keys: focus starts on the first item, the arrows,
  // Home and End move it, Escape closes and hands focus back to the button,
  // and Tab closes and moves on.
  function items(): HTMLElement[] {
    return Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])
  }

  function moveFocus(step: 'next' | 'previous' | 'first' | 'last'): void {
    const all = items()
    const current = all.findIndex((item) => item === document.activeElement)
    const index =
      step === 'first'
        ? 0
        : step === 'last'
          ? all.length - 1
          : step === 'next'
            ? (current + 1) % all.length
            : (current - 1 + all.length) % all.length

    all[index]?.focus()
  }

  function closeToButton(): void {
    setOpen(false)
    buttonRef.current?.focus()
  }

  useEffect(() => {
    if (!open) {
      return undefined
    }

    items()[0]?.focus()

    function close(event: MouseEvent): void {
      if (rootRef.current !== null && !rootRef.current.contains(event.target as Node)) {
        setOpen(false)
      }
    }

    document.addEventListener('mousedown', close)

    return () => {
      document.removeEventListener('mousedown', close)
    }
  }, [open])

  return (
    <div
      role="toolbar"
      aria-label="Bulk actions"
      className="flex min-h-[34px] flex-wrap items-center gap-2 rounded-md border border-accent/40 bg-accent-soft px-3 py-1.5"
    >
      <span className="text-[13px] font-medium text-ink" aria-live="polite">
        {countLabel}
      </span>
      <div ref={rootRef} className="relative">
        <button
          ref={buttonRef}
          type="button"
          aria-haspopup="menu"
          aria-expanded={open}
          disabled={catalogLoading}
          onClick={() => {
            setOpen((current) => !current)
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              setOpen(true)
            }
          }}
          className="rounded-md border border-border bg-surface-raised px-2.5 py-1 text-[12px] font-medium text-ink transition hover:border-border-strong disabled:opacity-50"
        >
          {catalogLoading ? 'Loading actions…' : 'Actions'}
        </button>
        {open && (
          <div
            ref={menuRef}
            role="menu"
            aria-label="Actions"
            onKeyDown={(event) => {
              const moves: Readonly<Record<string, 'next' | 'previous' | 'first' | 'last'>> = {
                ArrowDown: 'next',
                ArrowUp: 'previous',
                Home: 'first',
                End: 'last',
              }
              const move = moves[event.key]

              if (move !== undefined) {
                event.preventDefault()
                moveFocus(move)
              } else if (event.key === 'Escape') {
                event.preventDefault()
                closeToButton()
              } else if (event.key === 'Tab') {
                setOpen(false)
              }
            }}
            className="absolute left-0 z-20 mt-1 min-w-[200px] rounded-md border border-border bg-surface-raised py-1 shadow-lg"
          >
            {actions.length === 0 ? (
              <p className="px-3 py-1.5 text-[12px] text-ink-faint">No actions you can run here</p>
            ) : (
              actions.map((action) => (
                <button
                  key={action.entry.key}
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  onClick={() => {
                    setOpen(false)
                    onChoose(action.entry.key)
                  }}
                  className={`block w-full px-3 py-1.5 text-left text-[13px] transition hover:bg-surface-sunken ${
                    action.entry.destructive ? 'text-danger' : 'text-ink'
                  }`}
                >
                  {action.entry.label}
                </button>
              ))
            )}
          </div>
        )}
      </div>
      <button
        type="button"
        onClick={onClear}
        className="ml-auto rounded-md px-2 py-1 text-[12px] font-medium text-ink-muted hover:text-ink"
      >
        Clear
      </button>
    </div>
  )
}

function SelectAllBanner({
  selection,
  pageIds,
  hasNextPage,
  matchingCount,
  overLimit,
  noun,
}: {
  readonly selection: BulkSelectionController
  readonly pageIds: readonly string[]
  readonly hasNextPage: boolean
  readonly matchingCount: number | undefined
  readonly overLimit: boolean
  readonly noun: RecordNoun
}): React.JSX.Element | null {
  const linkClass = 'font-medium text-accent hover:underline'

  if (selection.state.mode === 'filter') {
    return (
      <p className="text-[12px] text-ink-muted">
        {overLimit
          ? `More than ${BULK_ACTION_MAX_RECORDS.toLocaleString()} ${noun.many} match. One action runs on at most that many, so narrow the filter.`
          : matchingCount === undefined
          ? `All matching ${noun.many} are selected.`
          : `All ${matchingCount.toLocaleString()} matching ${matchingCount === 1 ? noun.one : noun.many} are selected.`}{' '}
        <button type="button" onClick={selection.clear} className={linkClass}>
          Clear selection
        </button>
      </p>
    )
  }

  const wholePage = pageIds.length > 0 && pageIds.every(selection.isSelected)

  if (!wholePage || !hasNextPage) {
    return null
  }

  return (
    <p className="text-[12px] text-ink-muted">
      All {countOf(pageIds.length, noun)} on this page are selected.{' '}
      <button type="button" onClick={selection.selectAllMatching} className={linkClass}>
        Select all that match this filter
      </button>
    </p>
  )
}

/**
 * The params form, then the count and the confirmation, then Run.
 *
 * The count comes from a preview of the exact request Run will send, so a
 * `200` there means the job will be accepted unless the data changes first.
 */
function BulkActionPanel({
  targetType,
  action,
  selection,
  noun,
  canExport,
  onCancel,
  onStarted,
}: {
  readonly targetType: BulkActionTargetType
  readonly action: RenderableAction
  readonly selection: BulkSelectionController
  readonly noun: RecordNoun
  /** The catalog offers `core.export` on this type to this reader. */
  readonly canExport: boolean
  readonly onCancel: () => void
  readonly onStarted: (job: BulkJob) => void
}): React.JSX.Element {
  const { entry, fields, allFields, preset } = action
  const [values, setValues] = useState<ParamValues>(() => initialParamValues(fields))
  const [choices, setChoices] = useState<Readonly<Record<string, string>>>(() => preset?.choices ?? {})
  const headingRef = useRef<HTMLHeadingElement>(null)

  // The reader chose this action from the menu, so the focus follows it here.
  useEffect(() => {
    headingRef.current?.focus()
  }, [])
  const [reviewing, setReviewing] = useState(fields.length === 0)
  const [typed, setTyped] = useState('')
  // An export started from here holds Run until its file is saved, or until
  // the reader says to go on without it: the file is built when it is
  // downloaded, so after the delete it would hold nothing.
  //
  // The export's job and outcome live here, beside the hold they decide, so
  // Back and Continue redraw the export panel as it was, release button
  // included, rather than leaving Run held with no way to free it.
  const [exportRun, setExportRun] = useState<ExportRun | undefined>(undefined)
  const exportHeld = exportRun !== undefined && (exportRun.outcome === 'waiting' || exportRun.outcome === 'waiving')
  const create = useCreateBulkJob()
  const asked = paramsFromValues(fields, values)
  const params = asked === undefined ? undefined : { ...preset?.params, ...asked }
  const request =
    reviewing && params !== undefined && selection.selection !== undefined
      ? { targetType, action: entry.key, params, selection: selection.selection }
      : undefined
  const preview = useBulkActionPreview(request)
  const count = preview.preview?.count
  const needsTypedCount = entry.destructive && count !== undefined && count > TYPED_CONFIRM_THRESHOLD
  const canRun =
    request !== undefined &&
    count !== undefined &&
    count > 0 &&
    preview.preview?.overLimit === false &&
    (!needsTypedCount || typed.trim() === String(count)) &&
    !exportHeld &&
    !create.isPending

  function run(): void {
    if (!canRun || request === undefined) {
      return
    }

    create
      .runAsync(request)
      .then(onStarted)
      // The failure is shown from `create.error` below.
      .catch(() => undefined)
  }

  return (
    <section
      aria-label={entry.label}
      className="max-w-lg rounded-md border border-border bg-surface-raised p-4"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !create.isPending) {
          onCancel()
        }
      }}
    >
      <h2 ref={headingRef} tabIndex={-1} className="text-[13px] font-semibold text-ink outline-none">
        {entry.label}
      </h2>

      {!reviewing ? (
        <form
          className="mt-3 space-y-3"
          onSubmit={(event) => {
            event.preventDefault()

            if (params !== undefined) {
              setReviewing(true)
            }
          }}
        >
          <BulkParamFields
            fields={fields}
            values={values}
            onChange={(name, value, choice) => {
              setValues((current) => ({ ...current, [name]: value }))
              setChoices((current) => {
                const next = { ...current }

                if (choice === undefined) {
                  delete next[name]
                } else {
                  next[name] = choice
                }

                return next
              })
            }}
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="rounded-md px-2.5 py-1 text-[12px] font-medium text-ink-muted hover:text-ink"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={params === undefined}
              className="rounded-md bg-accent px-3 py-1.5 text-[12px] font-semibold text-accent-fg hover:bg-accent-hover disabled:opacity-50"
            >
              Continue
            </button>
          </div>
        </form>
      ) : (
        <div className="mt-3 space-y-3">
          {preview.isLoading && <p className="text-[12px] text-ink-muted">Counting records…</p>}
          {preview.error !== null && <BulkError error={preview.error} />}
          {preview.preview !== undefined &&
            (preview.preview.overLimit ? (
              <p className="text-[13px] text-danger">
                This selection is over the limit of {BULK_ACTION_MAX_RECORDS.toLocaleString()} records. Narrow
                the filter and try again.
              </p>
            ) : preview.preview.count === 0 ? (
              <p className="text-[13px] text-ink-muted">None of the selected records can be changed.</p>
            ) : (
              <p className="text-[13px] text-ink">
                {params === undefined
                  ? `${entry.label}: ${countOf(preview.preview.count, noun)}.`
                  : runSummary({
                      actionKey: entry.key,
                      actionLabel: entry.label,
                      fields: allFields,
                      params,
                      choices,
                      records: countOf(preview.preview.count, noun),
                    })}
              </p>
            ))}
          {entry.destructive && count !== undefined && count > 0 && (
            <div className="rounded-md border border-danger/40 bg-danger-soft px-3 py-2 text-[12px] text-danger">
              <p>This cannot be undone.</p>
              {canExport && request !== undefined && entry.key !== EXPORT_ACTION && (
                <ExportFirst
                  targetType={targetType}
                  selection={request.selection}
                  run={exportRun}
                  onChange={setExportRun}
                />
              )}
              {needsTypedCount && (
                <label className="mt-2 block font-medium">
                  Type {count} to confirm
                  <input
                    value={typed}
                    inputMode="numeric"
                    onChange={(event) => {
                      setTyped(event.target.value)
                    }}
                    className="mt-1 block w-32 rounded-md border border-danger/40 bg-surface px-2 py-1 text-[13px] text-ink outline-none focus:border-danger"
                  />
                </label>
              )}
            </div>
          )}
          {create.error !== null && <BulkError error={create.error} />}
          {exportHeld && (
            <p className="text-[12px] text-ink-muted">
              Download the export, or choose to go on without it, before you run this.
            </p>
          )}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                if (fields.length === 0) {
                  onCancel()
                } else {
                  setReviewing(false)
                }
              }}
              disabled={create.isPending}
              className="rounded-md px-2.5 py-1 text-[12px] font-medium text-ink-muted hover:text-ink disabled:opacity-50"
            >
              {fields.length === 0 ? 'Cancel' : 'Back'}
            </button>
            <button
              type="button"
              onClick={run}
              disabled={!canRun}
              className={`rounded-md px-3 py-1.5 text-[12px] font-semibold disabled:opacity-50 ${
                entry.destructive
                  ? 'bg-danger text-danger-fg hover:opacity-90'
                  : 'bg-accent text-accent-fg hover:bg-accent-hover'
              }`}
            >
              {create.isPending ? 'Starting…' : count === undefined ? 'Run' : `Run on ${countOf(count, noun)}`}
            </button>
          </div>
        </div>
      )}
    </section>
  )
}

/**
 * A running job, polled until it ends. On the end, the page's list and what
 * else the job may have changed are read again.
 */
function BulkJobProgress({
  jobId,
  label,
  targetType,
  onDismiss,
}: {
  readonly jobId: string
  readonly label: string
  readonly targetType: BulkActionTargetType
  readonly onDismiss: () => void
}): React.JSX.Element {
  const watched = useBulkJob(jobId)
  const cancel = useCancelBulkJob()
  const refresh = useRefreshAfterBulkJob()
  const job = watched.record
  const ended = job !== undefined && isBulkJobFinal(job.status)

  const actionKey = job?.action

  useEffect(() => {
    if (ended && actionKey !== undefined) {
      refresh(targetType, actionKey)
    }
  }, [ended, refresh, targetType, actionKey])

  return (
    <section
      aria-label={`${label} progress`}
      className="mb-3 rounded-md border border-border bg-surface-raised px-4 py-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-[13px] font-semibold text-ink">{label}</p>
        {job !== undefined && (
          <span className="text-[12px] text-ink-muted" aria-live="polite">
            {STATUS_TEXT[job.status]}
          </span>
        )}
        <div className="ml-auto flex items-center gap-2">
          {job !== undefined && job.downloadUrl !== null && <BulkJobDownload job={job} />}
          <Link
            to={`/bulk-jobs/${jobId}`}
            className="rounded-md px-2 py-1 text-[12px] font-medium text-accent hover:underline"
          >
            Open in Bulk jobs
          </Link>
          {job !== undefined && !ended && (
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
          {(ended || watched.error !== null) && (
            <button
              type="button"
              onClick={onDismiss}
              className="rounded-md px-2 py-1 text-[12px] font-medium text-ink-muted hover:text-ink"
            >
              Dismiss
            </button>
          )}
        </div>
      </div>

      {watched.error !== null && (
        <div className="mt-2">
          <BulkError error={watched.error} />
        </div>
      )}
      {cancel.error !== null && (
        <div className="mt-2">
          <BulkError error={cancel.error} />
        </div>
      )}

      {job !== undefined && <JobCounts job={job} />}
    </section>
  )
}

/**
 * Before a destructive action: a link that starts an export of the same
 * selection, then offers its file once the export job has run.
 *
 * The file is built from the records when it is downloaded, not when the
 * export runs. So from the start of the export until its file is saved, the
 * panel holds the destructive action. Saving the file, or saying outright
 * to go on without it, lets it run.
 */
function ExportFirst({
  targetType,
  selection,
  run,
  onChange,
}: {
  readonly targetType: BulkActionTargetType
  readonly selection: BulkActionInput['selection']
  /** The export started from this panel, if any. The panel holds Run while its outcome is open. */
  readonly run: ExportRun | undefined
  readonly onChange: (run: ExportRun) => void
}): React.JSX.Element {
  const create = useCreateBulkJob()
  const watched = useBulkJob(run?.jobId)
  const job = watched.record

  if (run === undefined) {
    return (
      <div className="mt-2 text-ink">
        <button
          type="button"
          disabled={create.isPending}
          onClick={() => {
            create
              .runAsync({ targetType, action: EXPORT_ACTION, params: {}, selection })
              .then((started) => {
                onChange({ jobId: started.id, outcome: 'waiting' })
              })
              // The failure is shown from `create.error` below.
              .catch(() => undefined)
          }}
          className="font-medium text-accent hover:underline disabled:opacity-50"
        >
          {create.isPending ? 'Starting the export…' : 'Export these first'}
        </button>
        {create.error !== null && (
          <div className="mt-1">
            <BulkError error={create.error} />
          </div>
        )}
      </div>
    )
  }

  return (
    <section aria-label="Export" className="mt-2 space-y-1.5 text-ink">
      <div className="flex flex-wrap items-center gap-2" aria-live="polite">
        <span>Export: {job === undefined ? 'Starting' : STATUS_TEXT[job.status]}</span>
        {job !== undefined && job.downloadUrl !== null && (
          <BulkJobDownload
            job={job}
            onSaved={() => {
              onChange({ jobId: run.jobId, outcome: 'saved' })
            }}
          />
        )}
      </div>
      {watched.error !== null && <BulkError error={watched.error} />}
      <p className="text-ink-muted">
        The file shows the records as they are when you download it. Download it before you run this.
      </p>
      {run.outcome === 'saved' && <p>The file is saved. You can run this now.</p>}
      {run.outcome === 'waived' && <p>You chose to go on without the file.</p>}
      {run.outcome === 'waiting' && (
        <button
          type="button"
          onClick={() => {
            onChange({ jobId: run.jobId, outcome: 'waiving' })
          }}
          className="font-medium text-ink-muted hover:text-ink hover:underline"
        >
          Go on without the file
        </button>
      )}
      {run.outcome === 'waiving' && (
        <div className="flex flex-wrap items-center gap-2">
          <span>Run this without the exported file?</span>
          <button
            type="button"
            onClick={() => {
              onChange({ jobId: run.jobId, outcome: 'waived' })
            }}
            className="font-medium text-danger hover:underline"
          >
            Yes, go on without it
          </button>
          <button
            type="button"
            onClick={() => {
              onChange({ jobId: run.jobId, outcome: 'waiting' })
            }}
            className="font-medium text-ink-muted hover:text-ink"
          >
            Keep waiting
          </button>
        </div>
      )}
    </section>
  )
}

/** The file a finished job made, saved by the browser when asked. */
export function BulkJobDownload({
  job,
  onSaved,
}: {
  readonly job: BulkJob
  /** Called once the browser has been handed the file. */
  readonly onSaved?: (() => void) | undefined
}): React.JSX.Element {
  const download = useDownloadBulkJob()

  return (
    <>
      <button
        type="button"
        disabled={download.isPending}
        onClick={() => {
          download
            .runAsync(job)
            .then((file) => {
              saveCsv(file)
              onSaved?.()
            })
            // The failure is shown from `download.error` below.
            .catch(() => undefined)
        }}
        className="rounded-md border border-border px-2.5 py-1 text-[12px] font-medium text-ink transition hover:border-accent hover:text-accent disabled:opacity-50"
      >
        {download.isPending ? 'Downloading…' : 'Download CSV'}
      </button>
      {download.error !== null && <BulkError error={download.error} />}
    </>
  )
}

export function JobCounts({ job }: { readonly job: BulkJob }): React.JSX.Element {
  const unlisted = job.failedCount - job.failures.length

  return (
    <>
      <div
        role="progressbar"
        aria-label="Records processed"
        aria-valuemin={0}
        aria-valuemax={job.totalCount}
        aria-valuenow={job.processedCount}
        className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-surface-sunken"
      >
        <div
          className="h-full bg-accent transition-[width]"
          style={{ width: `${String(job.totalCount === 0 ? 100 : (job.processedCount / job.totalCount) * 100)}%` }}
        />
      </div>
      <p className="mt-1 text-[12px] text-ink-muted">
        {job.processedCount.toLocaleString()} of {job.totalCount.toLocaleString()} processed ·{' '}
        {job.succeededCount.toLocaleString()} succeeded · {job.skippedCount.toLocaleString()} skipped ·{' '}
        {job.failedCount.toLocaleString()} failed
      </p>
      {job.failureReason !== null && <p className="mt-1 text-[12px] text-danger">{job.failureReason}</p>}
      {job.failures.length > 0 && (
        <div className="mt-2">
          <p className="text-[12px] font-medium text-ink">Records that failed</p>
          <ul className="mt-1 max-h-48 space-y-0.5 overflow-y-auto">
            {job.failures.map((failure) => (
              <li key={failure.recordId} className="text-[12px] text-ink-muted">
                <span className="font-medium text-ink">{failure.recordName ?? failure.recordId}</span>:{' '}
                {failure.message}
              </li>
            ))}
          </ul>
          {unlisted > 0 && (
            <p className="mt-1 text-[11px] text-ink-faint">
              {unlisted.toLocaleString()} more failed and are not listed.
            </p>
          )}
        </div>
      )}
    </>
  )
}

/**
 * A refusal in the server's own words. `ErrorPanel` turns every `403` into
 * "not available to your account", which is right for a page and wrong here:
 * a bulk `403` names the missing scope or role, and a `409` says why the job
 * cannot start or stop.
 */
export function BulkError({ error }: { readonly error: Error }): React.JSX.Element {
  if (!(error instanceof ApiError) || error.code === 'service_unreachable') {
    return <ErrorPanel error={error} />
  }

  return (
    <div role="alert" className="rounded-md border border-danger/40 bg-danger-soft px-3 py-2">
      <p className="text-[12px] font-medium text-danger">{error.message}</p>
      {error.details.length > 0 && (
        <ul className="mt-1 space-y-0.5">
          {error.details.map((detail) => (
            <li key={`${detail.field}-${detail.message}`} className="text-[12px] text-danger">
              {detail.message}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
