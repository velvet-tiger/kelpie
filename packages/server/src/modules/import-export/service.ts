import {
  IMPORT_PREVIEW_ROWS,
  IMPORT_REPORTED_ERRORS,
  OBJECT_COLUMNS,
  SYNC_IMPORT_ROWS,
  customFieldObjectTypeForExport,
  findMatchKey,
  knownImportColumnKeys,
  pipelineKindForImport,
  requiredColumns,
} from '@kelpie/schemas'
import type {
  ImportColumnMap,
  ImportConflictMode,
  ImportCounts,
  ImportJobStatus,
  ImportObject,
  ExportObject,
  ImportPreviewRow,
  ImportRowError,
  ImportSource,
  MatchKeyOption,
  OnMissingCompany,
} from '@kelpie/schemas'

import {
  UNIQUE_VIOLATION,
  faultForLog,
  postgresErrorCode,
  unstorableTextRefusal,
  violatedConstraint,
} from '../../lib/database.ts'
import type { Database } from '../../lib/database.ts'
import { AppError } from '../../lib/errors.ts'
import type { IdFactory } from '../../lib/ids.ts'
import type { Logger } from '../../lib/logger.ts'
import { normaliseDomain, normaliseEmail } from '../../lib/normalisation.ts'
import { limitFor } from '../../runtime/entitlements.ts'
import type { EntitlementRegistry } from '../../runtime/entitlements.ts'
import type { BufferedEvents, Queryable, TransactionScope } from '../../runtime/transaction.ts'
import type { ActivityRecorder } from '../activities/recorder.ts'
import { definitionsForObject } from '../custom-fields/repository.ts'
import { baseColumnKeySet } from './customFieldImport.ts'
import { toEventActor } from '../../lib/actor.ts'
import type { Actor } from '../auth/actor.ts'
import { requireWorkspaceId } from '../auth/actor.ts'
import '../companies/events.ts'
import * as consentPurposesRepository from '../consent-purposes/repository.ts'
import '../deals/events.ts'
import '../enquiries/events.ts'
import '../opportunities/events.ts'
import '../partnerships/events.ts'
import '../people/events.ts'
import '../positions/events.ts'
import '../raises/events.ts'
import '../custom-fields/events.ts'
import { RECORDS_LIMIT } from '../workspace/capabilities.ts'
import { countRecordsInUse } from '../workspace/repository.ts'
import { roleAllows } from '../workspace/roles.ts'
import './events.ts'

/**
 * Fires the created event owned by the record's module for one imported row.
 * Split from the loop so TypeScript can correlate the object type with its
 * typed event name at each call site.
 */
function emitImportedRecordCreated(
  events: BufferedEvents,
  objectType: import('./writes.ts').ImportWrittenObjectType,
  recordId: string,
  writeObject?: ImportObject,
  draft?: { readonly objectType?: string; readonly key?: string },
): void {
  switch (objectType) {
    case 'person':
      events.emit('people.person.created', { type: 'person', id: recordId }, {})
      return
    case 'company':
      events.emit('companies.company.created', { type: 'company', id: recordId }, {})
      return
    case 'position':
      events.emit('positions.position.created', { type: 'position', id: recordId }, {})
      return
    case 'deal':
      events.emit('deals.deal.created', { type: 'deal', id: recordId }, {})
      return
    case 'opportunity':
      events.emit('opportunities.opportunity.created', { type: 'opportunity', id: recordId }, {})
      return
    case 'enquiry':
      events.emit('enquiries.enquiry.created', { type: 'enquiry', id: recordId }, {})
      return
    case 'partnership':
      events.emit('partnerships.partnership.created', { type: 'partnership', id: recordId }, {})
      return
    case 'raise':
      events.emit('raises.raise.created', { type: 'raise', id: recordId }, {})
      return
    case 'custom_field':
      if (writeObject === 'custom_fields' && draft?.objectType !== undefined && draft.key !== undefined) {
        events.emit(
          'custom_fields.field.created',
          { type: 'custom_field', id: recordId },
          { objectType: draft.objectType, key: draft.key },
        )
      }
      return
    default:
      throw new Error(`import produced an unexpected object type: ${objectType}`)
  }
}

function emitImportedRecordUpdated(
  events: BufferedEvents,
  objectType: import('./writes.ts').ImportWrittenObjectType,
  recordId: string,
  changed: readonly string[],
  draft?: { readonly objectType?: string; readonly key?: string },
): void {
  switch (objectType) {
    case 'person':
      events.emit('people.person.updated', { type: 'person', id: recordId }, { changed })
      return
    case 'company':
      events.emit(
        'companies.company.updated',
        { type: 'company', id: recordId },
        { changed },
      )
      return
    case 'position':
      events.emit(
        'positions.position.updated',
        { type: 'position', id: recordId },
        { changed },
      )
      return
    case 'deal':
      events.emit('deals.deal.updated', { type: 'deal', id: recordId }, { changed })
      return
    case 'opportunity':
      events.emit('opportunities.opportunity.updated', { type: 'opportunity', id: recordId }, { changed })
      return
    case 'enquiry':
      events.emit('enquiries.enquiry.updated', { type: 'enquiry', id: recordId }, { changed })
      return
    case 'partnership':
      events.emit('partnerships.partnership.updated', { type: 'partnership', id: recordId }, { changed })
      return
    case 'raise':
      events.emit('raises.raise.updated', { type: 'raise', id: recordId }, { changed })
      return
    case 'custom_field':
      if (draft?.objectType !== undefined && draft.key !== undefined) {
        events.emit(
          'custom_fields.field.updated',
          { type: 'custom_field', id: recordId },
          { objectType: draft.objectType, key: draft.key, changed },
        )
      }
      return
    default:
      throw new Error(`import produced an unexpected object type: ${objectType}`)
  }
}
import { CsvFormatError, csvLine, fileDigest, isStorableText, parseCsv } from './csv.ts'
import type { CsvRow, ParsedCsv } from './csv.ts'
import { templateHeadersFor } from './exportRows.ts'
import { buildMatchKey, columnsReading, mapRow, splitList } from './mapping.ts'
import { applyWrite } from './writes.ts'
import { countPlans, planRow, planRows } from './plan.ts'
import type { ImportLookups, MappedRow, PlanContext, PlannedRow } from './plan.ts'
import { defaultColumnMap } from './presets.ts'
import * as repository from './repository.ts'
import type { ImportJobRecord, KeyedRecord } from './repository.ts'
import { streamExport } from './streams.ts'

/**
 * CSV import jobs and CSV export.
 *
 * The shape of a job is: upload, which stores the file; a dry run, which plans
 * each line against the workspace and reports what would happen; then a commit,
 * which applies the file while re-resolving every match. Re-resolving is the
 * point — the workspace can change between the two calls, and lines earlier in
 * the same file create records later lines must match against. It is also what
 * makes a commit idempotent: run it twice and the second pass finds the records
 * the first one made.
 *
 * Only the commit writes `import_job_rows`. A dry run plans from the stored file
 * in memory and keeps nothing but its counts, its first errors and its preview,
 * because a forecast nobody committed is not a thing to store ten thousand rows
 * for. That is also why a corrected mapping — which is a new job over the same
 * file — costs one row rather than the file again.
 */

export interface ImportExportDependencies {
  readonly db: Database
  readonly transaction: TransactionScope
  readonly createId: IdFactory
  readonly now: () => Date
  readonly recordActivity: ActivityRecorder
  readonly log: Logger
  readonly entitlements: EntitlementRegistry
}

/** A job as the API returns one: the stored row minus tenancy, with its errors and preview. */
export interface ImportJobView {
  readonly id: string
  readonly source: ImportSource
  readonly object: ImportObject
  readonly status: string
  readonly conflictMode: ImportConflictMode
  readonly onMissingCompany: OnMissingCompany
  readonly matchKey: string
  readonly columnMap: ImportColumnMap
  readonly consentPurposeId: string | null
  readonly sourceHeaders: readonly string[]
  readonly fileName: string | null
  readonly counts: ImportCounts
  readonly errors: readonly ImportRowError[]
  readonly warnings: readonly ImportRowError[]
  readonly preview: readonly ImportPreviewRow[]
  readonly createdAt: Date
  readonly updatedAt: Date
}

export interface CreateImportJobInput {
  readonly source: ImportSource
  readonly object: ImportObject
  readonly conflictMode: ImportConflictMode
  readonly onMissingCompany: OnMissingCompany
  readonly matchKeyId: string
  /** Absent means "derive one from the source preset and the file's own headers". */
  readonly columnMap: ImportColumnMap | undefined
  /**
   * People imports only. Required whenever the mapping names `consent_status`
   * or `consent_at`, refused with `422` for any other object.
   */
  readonly consentPurposeId: string | null
  readonly fileName: string | null
  readonly csv: string
}

export interface ImportExportService {
  createJob(actor: Actor, input: CreateImportJobInput): Promise<ImportJobView>
  getJob(actor: Actor, id: string): Promise<ImportJobView>
  /**
   * @param csv The same file the dry run read. A job holds only its digest, so
   *   the caller brings the bytes back and a different file is refused.
   */
  commit(actor: Actor, id: string, csv: string): Promise<ImportJobView>
  deleteJob(actor: Actor, id: string): Promise<void>
  /**
   * CSV lines for a whole object, a page of records at a time.
   *
   * @param only The records of a selection, for a bulk export. Undefined
   *   exports every record. The admin rule is the same either way.
   * @throws AppError 403 before the first line, for a caller who is not an admin.
   */
  exportCsv(actor: Actor, object: ExportObject, only?: readonly string[]): AsyncGenerator<string>
  templateCsv(actor: Actor, object: ExportObject): Promise<string>
}

const EMPTY_COUNTS: ImportCounts = { total: 0, create: 0, update: 0, skip: 0, error: 0 }

/**
 * The statuses a job may be deleted in: everything except the two a background
 * pass is working through.
 *
 * `pending` is here because a job stranded in it by a crash is exactly the
 * unreachable garbage this delete exists to clear. `validating` and
 * `committing` are not, because the detached pass holds the rows and would carry
 * on writing records against a job that is no longer there.
 */
const DELETABLE_STATUSES: readonly ImportJobStatus[] = [
  'pending',
  'ready',
  'completed',
  'failed',
]

/** Rows committed between two writes of the job's running counts, so polling shows progress. */
const COMMIT_PROGRESS_INTERVAL = 100

/** What a caller reads for a row that failed for a reason not written for them. */
const ROW_SERVER_ERROR = 'This row could not be saved because of a server error'

/** The same for a whole job. */
const JOB_SERVER_ERROR = 'The import failed because of a server error'

/** One problem with a row, as the caller reads it. */
interface RowIssue {
  readonly field: string
  readonly message: string
}

/**
 * What a row reads when it would duplicate a record, by the unique constraint
 * that refused it.
 *
 * The dry run checks each row against the records already there, not against
 * the rows before it in the same file, so two rows with one domain both
 * forecast a create and the second is refused here. That is the caller's to
 * correct, so it is not a server error.
 */
const DUPLICATE_ROW_ERRORS: Readonly<Record<string, RowIssue>> = {
  companies_workspace_domain_key: {
    field: 'domain',
    message: 'Another company in this workspace already has this domain, perhaps from an earlier row of this file',
  },
  people_workspace_email_key: {
    field: 'email',
    message: 'Another person in this workspace already has this email, perhaps from an earlier row of this file',
  },
  positions_person_company_title_key: {
    field: 'title',
    message: 'This person already has a position with this title at this company, perhaps from an earlier row of this file',
  },
  custom_field_definitions_workspace_object_key_key: {
    field: 'key',
    message: 'A custom field with this key already exists for this object, perhaps from an earlier row of this file',
  },
}

/** The same for a unique constraint the table above does not name. */
const DUPLICATE_ROW_ERROR: RowIssue = {
  field: '',
  message: 'This row repeats a value that must be unique, perhaps one an earlier row of this file used',
}

/**
 * The errors a caller reads on a row that failed.
 *
 * An `AppError` is written for a caller, and its `details` name the fields;
 * the message stands alone only when it has none. A unique violation is a
 * duplicate the caller can correct. Anything else is a fault on this side, and
 * the row says only that.
 */
function rowErrors(error: unknown): readonly RowIssue[] {
  if (error instanceof AppError) {
    return error.details !== undefined && error.details.length > 0
      ? error.details
      : [{ field: '', message: error.message }]
  }

  if (isDuplicate(error)) {
    return [DUPLICATE_ROW_ERRORS[violatedConstraint(error) ?? ''] ?? DUPLICATE_ROW_ERROR]
  }

  return [{ field: '', message: ROW_SERVER_ERROR }]
}

/** True when the database refused a write because it would duplicate a unique value. */
function isDuplicate(error: unknown): boolean {
  return postgresErrorCode(error) === UNIQUE_VIOLATION
}

/**
 * The text of a failure that a caller may read.
 *
 * An `AppError` is written for a caller. Any other error is not: the message
 * of a query error holds the SQL and the cells of the row. So the caller gets
 * `fallback`, and `faultForLog` gives the server log the cause.
 */
function callerMessage(error: unknown, fallback: string): string {
  return error instanceof AppError ? error.message : fallback
}

/**
 * The `500` for a fault that is not the caller's.
 *
 * An `AppError`, because the handler in `app.ts` returns one as it is and logs
 * nothing. It logs the message of any other error, and the message of a query
 * error holds the SQL and its parameters.
 */
function serverFault(message: string): AppError {
  return new AppError('internal_error', message)
}

/** The stored job minus tenancy, the failure reason, and the file digest. */
function toView(job: ImportJobRecord): ImportJobView {
  const {
    workspaceId: _workspaceId,
    failureReason: _failureReason,
    fileSha256: _fileSha256,
    ...rest
  } = job

  return {
    ...rest,
    source: rest.source as ImportSource,
    object: rest.object as ImportObject,
    conflictMode: rest.conflictMode as ImportConflictMode,
    onMissingCompany: rest.onMissingCompany as OnMissingCompany,
  }
}

/**
 * True when a column map reads `consent_status` or `consent_at`.
 *
 * An explicit map may leave the consent keys out, which reads as `undefined`,
 * and that maps no column just as `null` does.
 */
function mapsConsentColumn(columnMap: ImportColumnMap): boolean {
  return (columnMap.consent_status ?? null) !== null || (columnMap.consent_at ?? null) !== null
}

/**
 * Refuses to commit a People job whose consent purpose was deleted after the
 * dry run.
 *
 * The job's reference to the purpose is set to null by that delete, and the
 * plan then grants nothing. Without this check the commit would write every
 * person and drop every consent cell with no word to the caller.
 *
 * @throws AppError 409 so the caller can dry-run again with another purpose.
 */
function requireConsentPurposeKept(job: ImportJobRecord): void {
  if (job.object === 'people' && job.consentPurposeId === null && mapsConsentColumn(job.columnMap)) {
    throw AppError.conflict('The consent purpose this job grants was deleted after the dry run', [
      { field: 'consent_purpose_id', message: 'Create a new job with a consent purpose that exists' },
    ])
  }
}

/** The distinct non-null values of one column across a file, for a lookup's `in (…)`. */
function distinct(values: readonly (string | null)[]): readonly string[] {
  return [...new Set(values.filter((value): value is string => value !== null))]
}

export function createImportExportService(
  dependencies: ImportExportDependencies,
): ImportExportService {
  async function requireJob(workspaceId: string, id: string): Promise<ImportJobRecord> {
    // An id the database cannot hold names no job, and the query for it would
    // fail rather than find nothing.
    const job = isStorableText(id) ? await repository.findJob(dependencies.db, workspaceId, id) : undefined

    // A job in another workspace is indistinguishable from one that never
    // existed, per `docs/self-hosting/security.md`.
    if (job === undefined) {
      throw AppError.notFound('Import job not found')
    }

    return job
  }

  function requireMatchKey(object: ImportObject, matchKeyId: string): MatchKeyOption {
    const matchKey = findMatchKey(object, matchKeyId)

    if (matchKey === undefined) {
      throw AppError.validationFailed(`"${matchKeyId}" is not a match key for ${object}`, [
        { field: 'match_key', message: 'Use one of the keys this object declares' },
      ])
    }

    return matchKey
  }

  /**
   * Checks that the purpose a job names is one of this workspace's own.
   *
   * An id that does not exist would break the foreign key on the job. An id
   * from another workspace would satisfy it, and the commit would then find no
   * purpose and grant nothing. Both get the same answer, so the refusal does
   * not say which ids exist in other workspaces.
   *
   * @throws AppError 422 when no purpose in this workspace has the id.
   */
  async function requireOwnConsentPurpose(workspaceId: string, id: string): Promise<void> {
    // An id the database cannot hold names no purpose, and the query for it
    // would fail and not answer.
    const [purpose] = isStorableText(id)
      ? await consentPurposesRepository.listPurposesByIds(dependencies.db, workspaceId, [id])
      : []

    if (purpose === undefined) {
      throw AppError.validationFailed('consent_purpose_id does not name a consent purpose', [
        { field: 'consent_purpose_id', message: 'No consent purpose in this workspace has that id' },
      ])
    }
  }

  /**
   * Parses an upload, and answers `422` for a file the parser refuses.
   *
   * The message of a `CsvFormatError` is written for the caller, so it goes out
   * as it is.
   */
  function readCsv(csv: string): ParsedCsv {
    try {
      return parseCsv(csv)
    } catch (error: unknown) {
      if (error instanceof CsvFormatError) {
        throw AppError.validationFailed(error.message, [{ field: 'file', message: error.message }])
      }

      throw error
    }
  }

  /**
   * Refuses a file name the job could not store.
   *
   * The name goes on the job and into the timeline entry of every record the
   * import writes, so it is refused here and not at the first of those writes.
   *
   * @throws AppError 422 when the name holds a NUL or half of a surrogate pair.
   */
  function requireStorableFileName(fileName: string | null): void {
    if (fileName !== null && !isStorableText(fileName)) {
      throw AppError.validationFailed('The name of the file cannot be stored', [
        { field: 'file_name', message: 'Holds a character that cannot be stored, such as a NUL' },
      ])
    }
  }

  /**
   * Runs the work of one request, and turns a refused character into an answer.
   *
   * A NUL in a value the request sent reaches Postgres as a parameter and is
   * refused there; that is the caller's to correct, so it leaves as a `422`.
   * Any other error leaves as it is. Both callers of this service, the routes
   * and the MCP tools, log it through `faultForLog`, which keeps the SQL out
   * and the stack in, and the route's log line carries the request id.
   */
  async function answering<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work()
    } catch (error: unknown) {
      throw unstorableTextRefusal(error) ?? error
    }
  }

  /**
   * Checks a column map against the object it claims to describe and the file it
   * will be applied to.
   *
   * All three problems are reported at once, and a mapping mistake is the one a
   * caller is most likely to make twice.
   */
  function requireUsableColumnMap(
    object: ImportObject,
    matchKey: MatchKeyOption,
    columnMap: ImportColumnMap,
    headers: readonly string[],
    customFieldKeys: readonly string[] = [],
  ): void {
    const known = new Set(knownImportColumnKeys(object, customFieldKeys))
    const present = new Set(headers)
    const problems = [
      ...Object.keys(columnMap)
        .filter((column) => !known.has(column))
        .map((column) => ({
          field: `column_map.${column}`,
          message: `${object} has no column called "${column}"`,
        })),
      ...Object.entries(columnMap)
        .filter(([, header]) => header !== null && !present.has(header))
        .map(([column, header]) => ({
          field: `column_map.${column}`,
          message: `The file has no column headed "${String(header)}"`,
        })),
      ...requiredColumns(object, matchKey)
        .filter((column) => (columnMap[column] ?? null) === null)
        .map((column) => ({
          field: `column_map.${column}`,
          message: 'Required, and required columns must be mapped',
        })),
    ]

    if (problems.length > 0) {
      throw AppError.validationFailed('That column map cannot read this file', problems)
    }
  }

  /**
   * The stored records that already hold any of the match keys this file uses.
   *
   * Both sides of a comparison go through `buildMatchKey`, so a row and the
   * record it should match reduce to the same string by construction rather than
   * by two implementations agreeing.
   */
  async function findExistingKeys(
    db: Queryable,
    workspaceId: string,
    object: ImportObject,
    matchKey: MatchKeyOption,
    rows: readonly MappedRow[],
  ): Promise<ReadonlyMap<string, string>> {
    const column = (name: string): readonly string[] =>
      distinct(rows.map((row) => (row.mapped[name] ?? '').trim() || null))
    const emails = distinct(rows.map((row) => normaliseEmail(row.mapped.person_email ?? '')))
    const domains = distinct(rows.map((row) => normaliseDomain(row.mapped.company_domain ?? '')))

    const records: readonly KeyedRecord[] = await (async (): Promise<readonly KeyedRecord[]> => {
      switch (object) {
        case 'companies':
          return repository.findCompanyKeys(
            db,
            workspaceId,
            distinct(rows.map((row) => normaliseDomain(row.mapped.domain ?? ''))),
            matchKey.id === 'name' ? column('name').map((name) => name.toLowerCase()) : [],
          )
        case 'people':
          return repository.findPeopleKeys(
            db,
            workspaceId,
            distinct(rows.map((row) => normaliseEmail(row.mapped.email ?? ''))),
          )
        case 'positions':
          return repository.findPositionKeys(db, workspaceId, emails)
        case 'deals':
          return matchKey.id === 'external_id'
            ? repository.findDealKeysByExternalId(db, workspaceId, column('external_id'))
            : repository.findDealKeysByCompany(db, workspaceId, domains)
        case 'opportunities':
          return matchKey.id === 'name'
            ? repository.findOpportunityKeysByName(
                db,
                workspaceId,
                column('name').map((name) => name.toLowerCase()),
              )
            : repository.findOpportunityKeysByCompany(db, workspaceId, domains)
        case 'enquiries':
          return matchKey.id === 'name'
            ? repository.findEnquiryKeysByName(
                db,
                workspaceId,
                column('name').map((name) => name.toLowerCase()),
              )
            : repository.findEnquiryKeysByCompany(db, workspaceId, domains)
        case 'partnerships':
          return repository.findPartnershipKeysByCompany(db, workspaceId, domains)
        case 'raises':
          return repository.findRaiseKeysByCompany(db, workspaceId, domains)
        case 'custom_fields':
          return repository.findCustomFieldDefinitionKeys(
            db,
            workspaceId,
            column('object_type'),
            column('key'),
          )
      }
    })()

    const keys = new Map<string, string>()

    for (const record of records) {
      const key = buildMatchKey(matchKey, record.parts)

      // First writer wins, so a workspace holding two records under one key
      // matches the same one every time rather than following whichever the
      // planner saw last.
      if (key !== null && !keys.has(key)) {
        keys.set(key, record.id)
      }
    }

    return keys
  }

  /** The references a plan resolves: people, companies, members, and deal stages. */
  async function buildLookups(
    db: Queryable,
    workspaceId: string,
    object: ImportObject,
    matchKey: MatchKeyOption,
    rows: readonly MappedRow[],
  ): Promise<ImportLookups> {
    const existing = await findExistingKeys(db, workspaceId, object, matchKey, rows)

    if (object === 'companies' || object === 'custom_fields') {
      return {
        existing,
        personIdByEmail: new Map(),
        companyIdByDomain: new Map(),
        companyIdByName: new Map(),
        memberIdByEmail: new Map(),
        stageIdByName: new Map(),
      }
    }

    // People only need companies, and only when a row carries an affiliation.
    // Both a domain map and a name map, because a row may identify its company
    // either way.
    if (object === 'people') {
      const domains = distinct(rows.map((row) => normaliseDomain(row.mapped.company_domain ?? '')))
      const names = distinct(
        rows.map((row) => (row.mapped.company_name ?? '').trim().toLowerCase() || null),
      )
      const [byDomain, byName] = await Promise.all([
        repository.findCompanyIdsByDomain(db, workspaceId, domains),
        repository.findCompanyIdsByName(db, workspaceId, names),
      ])

      return {
        existing,
        personIdByEmail: new Map(),
        companyIdByDomain: new Map(
          byDomain.flatMap((row) => (row.domain === null ? [] : [[row.domain, row.id] as const])),
        ),
        companyIdByName: new Map(byName.map((row) => [row.name.toLowerCase(), row.id] as const)),
        memberIdByEmail: new Map(),
        stageIdByName: new Map(),
      }
    }

    const pipelineKind = pipelineKindForImport(object)
    const emails = distinct([
      ...rows.map((row) => normaliseEmail(row.mapped.person_email ?? '')),
      ...rows.flatMap((row) =>
        splitList(row.mapped.person_emails).map((address) => normaliseEmail(address)),
      ),
    ])
    const domains = distinct(rows.map((row) => normaliseDomain(row.mapped.company_domain ?? '')))
    const [peopleRows, companyRows] = await Promise.all([
      repository.findPersonIdsByEmail(db, workspaceId, emails),
      repository.findCompanyIdsByDomain(db, workspaceId, domains),
    ])

    if (object === 'positions') {
      return {
        existing,
        personIdByEmail: new Map(
          peopleRows.flatMap((row) => (row.email === null ? [] : [[row.email, row.id] as const])),
        ),
        companyIdByDomain: new Map(
          companyRows.flatMap((row) => (row.domain === null ? [] : [[row.domain, row.id] as const])),
        ),
        companyIdByName: new Map(),
        memberIdByEmail: new Map(),
        stageIdByName: new Map(),
      }
    }

    if (pipelineKind !== null) {
      const [members, stages] = await Promise.all([
        repository.listMemberEmails(db, workspaceId),
        repository.listPipelineStages(db, workspaceId, pipelineKind),
      ])
      const stagesByName = new Map<string, string>()

      for (const stage of stages) {
        stagesByName.set(stage.slug.toLowerCase(), stage.id)
        stagesByName.set(stage.label.toLowerCase(), stage.id)
      }

      return {
        existing,
        personIdByEmail: new Map(
          peopleRows.flatMap((row) => (row.email === null ? [] : [[row.email, row.id] as const])),
        ),
        companyIdByDomain: new Map(
          companyRows.flatMap((row) => (row.domain === null ? [] : [[row.domain, row.id] as const])),
        ),
        companyIdByName: new Map(),
        memberIdByEmail: new Map(members.map((member) => [member.email.toLowerCase(), member.id])),
        stageIdByName: stagesByName,
      }
    }

    throw new Error(`No lookup builder for import object ${object}`)
  }

  async function customFieldContext(
    workspaceId: string,
    object: ImportObject,
  ): Promise<{
    readonly definitions: Awaited<ReturnType<typeof definitionsForObject>>
    readonly keys: readonly string[]
  }> {
    const objectType = customFieldObjectTypeForExport(object)

    if (objectType === null) {
      return { definitions: [], keys: [] }
    }

    const definitions = await definitionsForObject(dependencies.db, workspaceId, objectType)

    return { definitions, keys: definitions.map((definition) => definition.key) }
  }

  function augmentColumnMap(
    _object: ImportObject,
    headers: readonly string[],
    columnMap: ImportColumnMap,
    customFieldKeys: readonly string[],
  ): ImportColumnMap {
    const map = { ...columnMap }

    for (const key of customFieldKeys) {
      // The map's own keys only. A field keyed `constructor` is not mapped
      // already because every object has a property of that name.
      if (Object.hasOwn(map, key)) {
        continue
      }

      const match = headers.find((header) => header.toLowerCase() === key.toLowerCase())

      if (match !== undefined) {
        map[key] = match
      }
    }

    return map
  }

  function contextFor(
    job: ImportJobRecord,
    lookups: ImportLookups,
    customFieldDefinitions: Awaited<ReturnType<typeof definitionsForObject>>,
  ): PlanContext {
    const object = job.object as ImportObject

    return {
      object,
      matchKey: requireMatchKey(object, job.matchKey),
      conflictMode: job.conflictMode as ImportConflictMode,
      onMissingCompany: job.onMissingCompany as OnMissingCompany,
      consentPurposeId: job.consentPurposeId,
      lookups,
      customFieldDefinitions,
      baseColumnKeys: baseColumnKeySet(OBJECT_COLUMNS[object]),
    }
  }

  /** A parsed file, mapped to Kelpie columns through the job's own column map. */
  function readFile(
    job: ImportJobRecord,
    parsed: ParsedCsv,
  ): { rows: MappedRow[]; values: Map<number, CsvRow> } {
    return {
      rows: parsed.rows.map((row) => ({
        row: row.number,
        mapped: mapRow(row.values, job.columnMap),
        unstorable: columnsReading(row.unstorable, job.columnMap),
      })),
      values: new Map(parsed.rows.map((row) => [row.number, row])),
    }
  }

  /**
   * Checks a file handed back at commit against the one the dry run forecast.
   *
   * The counts a caller approved describe one particular file. Without this the
   * commit would apply whatever arrived and report it under a forecast taken
   * from something else.
   *
   * @throws AppError 409 when it is a different file, or when the job predates
   *   the digest and there is nothing to compare against.
   */
  function requireForecastFile(job: ImportJobRecord, csv: string): void {
    if (job.fileSha256 === null) {
      throw AppError.conflict('This job was created before its file was fingerprinted', [
        { field: 'file', message: 'Upload the file again as a new job' },
      ])
    }

    if (fileDigest(csv) !== job.fileSha256) {
      throw AppError.conflict('That is not the file this job dry-ran', [
        {
          field: 'file',
          message: 'Commit the file the dry run read, or upload this one as a new job',
        },
      ])
    }
  }

  /**
   * Refuses a commit that would take the workspace past its record limit.
   *
   * Only a People or a Companies job is checked, because only there is the dry
   * run's `create` count a count of records. The count is the forecast the
   * caller approved, so the answer is all or nothing: a commit that does not
   * fit writes no rows. A job with nothing to create is never refused, so an
   * update-only import still works above the limit.
   *
   * A company that a People row creates through `on_missing_company: create`
   * is not in the forecast, so it is not in this check. Such a commit can end
   * above the limit, and the next create by hand is then refused.
   *
   * @throws AppError 403 `entitlement_required` when the forecast is more than
   *   the room left. The message carries both numbers.
   */
  async function requireRecordHeadroom(workspaceId: string, job: ImportJobRecord): Promise<void> {
    if (job.object !== 'people' && job.object !== 'companies') {
      return
    }

    const willCreate = job.counts.create

    if (willCreate === 0) {
      return
    }

    const limit = await limitFor(dependencies.entitlements, workspaceId, RECORDS_LIMIT.name)

    if (limit === null) {
      return
    }

    const inUse = await countRecordsInUse(dependencies.db, workspaceId)
    const headroom = Math.max(0, limit - inUse)

    if (willCreate > headroom) {
      const records = `${String(willCreate)} record${willCreate === 1 ? '' : 's'}`
      const inUseOfLimit = `${String(inUse)} of ${String(limit)} in use`

      throw new AppError(
        'entitlement_required',
        `This import would create ${records} and your plan has room for ${String(headroom)} more (${inUseOfLimit})`,
      )
    }
  }

  function toOutcome(planned: PlannedRow): repository.RowOutcome {
    const { plan } = planned

    return {
      rowNumber: planned.row,
      action: plan.action,
      errors: plan.action === 'error' ? plan.errors : [],
      warnings: plan.action === 'create' || plan.action === 'update' ? (plan.warnings ?? []) : [],
    }
  }

  /**
   * The first errors and the first preview rows, as a caller reads them off a
   * job.
   *
   * Takes outcomes rather than plans, because the dry run and the commit produce
   * the same three facts about a line and the job reports whichever ran last.
   */
  function reportOf(
    outcomes: readonly repository.RowOutcome[],
    mapped: readonly MappedRow[],
  ): {
    errors: readonly ImportRowError[]
    warnings: readonly ImportRowError[]
    preview: readonly ImportPreviewRow[]
  } {
    const byRow = new Map(mapped.map((row) => [row.row, row.mapped]))

    return {
      errors: outcomes
        .filter((outcome) => outcome.action === 'error')
        .slice(0, IMPORT_REPORTED_ERRORS)
        .flatMap((outcome) =>
          outcome.errors.map((problem) => ({
            row: outcome.rowNumber,
            field: problem.field,
            message: problem.message,
          })),
        ),
      warnings: outcomes
        .filter((outcome) => outcome.warnings.length > 0)
        .slice(0, IMPORT_REPORTED_ERRORS)
        .flatMap((outcome) =>
          outcome.warnings.map((problem) => ({
            row: outcome.rowNumber,
            field: problem.field,
            message: problem.message,
          })),
        ),
      preview: outcomes.slice(0, IMPORT_PREVIEW_ROWS).map((outcome) => ({
        row: outcome.rowNumber,
        action: outcome.action,
        values: byRow.get(outcome.rowNumber) ?? {},
      })),
    }
  }

  /**
   * Plans every line of a job's file and records the forecast on the job.
   *
   * Writes no `import_job_rows`: a dry run is a forecast, and the three things a
   * caller reads off it are the counts, the first errors and the preview. Runs
   * inside the request for a small file and detached for a large one, which is
   * the only difference between the two paths.
   *
   * Takes the parse rather than reading it back, because the job does not hold
   * the file. The detached path closes over it for as long as it runs, which is
   * the same lifetime the request would have had.
   */
  async function runDryRun(workspaceId: string, jobId: string, parsed: ParsedCsv): Promise<void> {
    const job = await requireJob(workspaceId, jobId)
    const { rows } = readFile(job, parsed)
    const object = job.object as ImportObject
    const { definitions } = await customFieldContext(workspaceId, object)
    const lookups = await buildLookups(
      dependencies.db,
      workspaceId,
      object,
      requireMatchKey(object, job.matchKey),
      rows,
    )
    const planned = planRows(contextFor(job, lookups, definitions), rows)

    await repository.updateJob(dependencies.db, workspaceId, jobId, {
      status: 'ready',
      counts: countPlans(planned),
      ...reportOf(planned.map(toOutcome), rows),
      updatedAt: dependencies.now(),
    })
  }

  /**
   * Marks a job failed with the reason.
   *
   * A background pass has nobody to throw to: the request that started it has
   * already answered. The job is where the caller looks next, so that is where
   * the failure has to land. The job keeps a reason a caller may read, and the
   * cause goes to the server log.
   */
  async function failJob(workspaceId: string, jobId: string, error: unknown): Promise<void> {
    dependencies.log.error('import job failed', { jobId, ...faultForLog(error) })

    // A job that completed keeps that status: its records are written, and a
    // fault after the last row, such as the completion event failing, does not
    // undo them.
    await repository
      .failUnlessCompleted(dependencies.db, workspaceId, jobId, {
        failureReason: callerMessage(error, JOB_SERVER_ERROR),
        updatedAt: dependencies.now(),
      })
      .catch((writeError: unknown) => {
        dependencies.log.error('could not record an import failure', {
          jobId,
          ...faultForLog(writeError),
        })
      })
  }

  /**
   * Runs work detached from the request that asked for it.
   *
   * The same shape `runtime/transaction.ts` uses to publish events: not awaited,
   * and a rejection is logged rather than lost. A crash between here and the
   * final status leaves the job in its transient status with nothing to move it
   * on — stated in the README, because there is no durable queue to fix it with.
   */
  function detach(workspaceId: string, jobId: string, work: () => Promise<void>): void {
    void work().catch((error: unknown) => failJob(workspaceId, jobId, error))
  }

  /**
   * Runs work on a job inside the request that asked for it.
   *
   * It ends the way `detach` ends: a throw fails the job, so no job stays in
   * `pending`, `validating` or `committing` with nothing to move it on. The
   * difference is that there is a caller to answer. An `AppError` goes to them
   * as it is. Any other error becomes a `500` with the reason the job keeps,
   * because its own message is not for a caller or for the log of one.
   */
  async function attach<T>(workspaceId: string, jobId: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work()
    } catch (error: unknown) {
      await failJob(workspaceId, jobId, error)

      throw error instanceof AppError ? error : serverFault(JOB_SERVER_ERROR)
    }
  }

  /** Applies one line, in its own transaction, and returns what it did. */
  async function commitRow(
    workspaceId: string,
    actor: Actor,
    job: ImportJobRecord,
    line: CsvRow,
  ): Promise<repository.RowOutcome> {
    const object = job.object as ImportObject
    const matchKey = requireMatchKey(object, job.matchKey)
    const mapped = mapRow(line.values, job.columnMap)
    const unstorable = columnsReading(line.unstorable, job.columnMap)
    const row: MappedRow = { row: line.number, mapped, unstorable }

    return dependencies.transaction(async ({ tx, events }) => {
      // Resolved inside the transaction, against the rows this commit has
      // already written. That is what makes a file listing one company twice
      // create it once, and what lets an interrupted commit be re-run.
      const { definitions } = await customFieldContext(workspaceId, object)
      const lookups = await buildLookups(tx, workspaceId, object, matchKey, [row])
      const plan = planRow(contextFor(job, lookups, definitions), mapped, unstorable)

      const outcome: repository.RowOutcome = {
        rowNumber: line.number,
        action: plan.action,
        errors: plan.action === 'error' ? plan.errors : [],
        warnings:
          plan.action === 'create' || plan.action === 'update' ? (plan.warnings ?? []) : [],
      }

      if (plan.action !== 'error' && plan.action !== 'skip') {
        const written = await applyWrite(
          {
            tx,
            workspaceId,
            createId: dependencies.createId,
            now: dependencies.now(),
            actor,
            recordActivity: dependencies.recordActivity,
            sourceName: job.fileName ?? 'a CSV import',
          },
          plan,
        )

        if (plan.action === 'create') {
          emitImportedRecordCreated(
            events,
            written.objectType,
            written.recordId,
            object,
            plan.write.object === 'custom_fields' ? plan.write.draft : undefined,
          )
        } else if (written.changedFields.length > 0) {
          // An update that moved nothing publishes nothing. Re-running the same
          // file must not wake every consumer watching for a change.
          emitImportedRecordUpdated(
            events,
            written.objectType,
            written.recordId,
            written.changedFields,
            plan.write.object === 'custom_fields' ? plan.write.draft : undefined,
          )
        }

        // A People affiliation makes a Position, and maybe a Company. Each is its
        // own record with its own module event, whatever the person row did.
        for (const side of written.sideRecords ?? []) {
          if (side.created) {
            emitImportedRecordCreated(events, side.objectType, side.recordId)
          } else if (side.changedFields.length > 0) {
            emitImportedRecordUpdated(events, side.objectType, side.recordId, side.changedFields)
          }
        }
      }

      // In the same transaction as the record it wrote, so the account of the
      // line and the record it made either both land or neither does.
      await repository.recordRowOutcome(
        tx,
        workspaceId,
        job.id,
        line.values,
        outcome,
        dependencies.now(),
      )

      return outcome
    }, { workspaceId, actor: toEventActor(actor) })
  }

  /**
   * Applies every row of a job.
   *
   * One transaction per row rather than one per batch. A batch would be fewer
   * round trips, and a single row hitting a unique constraint would abort the
   * transaction it shares with ninety-nine others, turning one bad row into a
   * hundred. Containment is worth the commits here: this already runs in the
   * background for anything large.
   */
  async function runCommit(
    workspaceId: string,
    actor: Actor,
    jobId: string,
    parsed: ParsedCsv,
  ): Promise<void> {
    const job = await requireJob(workspaceId, jobId)
    const { rows, values } = readFile(job, parsed)
    const counts = { ...EMPTY_COUNTS, total: rows.length }
    const outcomes: repository.RowOutcome[] = []
    let sinceProgress = 0

    for (const row of rows) {
      const line = values.get(row.row)

      if (line === undefined) {
        throw new Error(`unreachable: line ${String(row.row)} is missing from its own parse`)
      }

      // A line that throws is a row error, not the end of the import. The other
      // nine thousand have nothing to do with it.
      const outcome = await commitRow(workspaceId, actor, job, line).catch(
        async (error: unknown): Promise<repository.RowOutcome> => {
          // An `AppError` or a duplicate is a refusal the caller reads on the
          // row. Anything else is a fault on this side, and the log is where
          // its cause goes.
          if (!(error instanceof AppError) && !isDuplicate(error)) {
            dependencies.log.error('import row failed', {
              jobId,
              row: row.row,
              ...faultForLog(error),
            })
          }

          const failure = {
            rowNumber: row.row,
            action: 'error' as const,
            errors: rowErrors(error),
            warnings: [],
          }

          // Its own statement: the transaction that would have carried this one
          // is the one that just rolled back. When this fails too, the row has
          // no account of itself, so the throw leaves the loop and ends the job.
          await repository.recordRowOutcome(
            dependencies.db,
            workspaceId,
            jobId,
            line.values,
            failure,
            dependencies.now(),
          )

          return failure
        },
      )

      outcomes.push({ ...outcome })
      counts[outcome.action] += 1
      sinceProgress += 1

      if (sinceProgress >= COMMIT_PROGRESS_INTERVAL) {
        sinceProgress = 0
        await repository.updateJob(dependencies.db, workspaceId, jobId, {
          counts,
          updatedAt: dependencies.now(),
        })
      }
    }

    await repository.updateJob(dependencies.db, workspaceId, jobId, {
      status: 'completed',
      counts,
      // Replaced with what actually happened. A dry run's forecast and a
      // commit's outcome can differ, and the job reports the later one.
      ...reportOf(outcomes, rows),
      updatedAt: dependencies.now(),
    })

    await dependencies.transaction(({ events }) => {
      events.emit(
        'imports.job.completed',
        { type: 'import_job', id: jobId },
        { object: job.object },
      )

      return Promise.resolve()
    }, { workspaceId, actor: toEventActor(actor) })
  }

  /**
   * The job body.
   *
   * Everything a caller reads is on the job itself, so this is one row and no
   * query over `import_job_rows`. A job with no pass behind it yet reports empty
   * errors and an empty preview, which is what its columns default to.
   */
  function viewOf(job: ImportJobRecord): ImportJobView {
    return toView(job)
  }

  /**
   * An import is admin work: it writes records in bulk, can overwrite the ones
   * already there, and makes custom field definitions, which need the admin
   * role in their own module. Reading a job and deleting one take the same
   * role, because a job holds a preview of the file. Export and the template
   * take it too: the whole of Admin is for admins, and a file of every record
   * is not the same as reading them one page at a time. The check is here, not
   * in the routes, so the MCP tools get it too.
   */
  function requireAdminWorkspace(actor: Actor): string {
    const workspaceId = requireWorkspaceId(actor)

    if (actor.role === null || !roleAllows(actor.role, 'admin')) {
      throw new AppError('forbidden', 'This action needs the admin role')
    }

    return workspaceId
  }

  /**
   * The service before `answering` is put around it. Kept apart so that the
   * rule about faults is in one place, below, and no method can leave it out.
   */
  const unguarded: ImportExportService = {
    async createJob(actor, input) {
      const workspaceId = requireAdminWorkspace(actor)
      const parsed = readCsv(input.csv)

      requireStorableFileName(input.fileName)

      const matchKey = requireMatchKey(input.object, input.matchKeyId)
      const { keys: customFieldKeys } = await customFieldContext(workspaceId, input.object)
      let columnMap =
        input.columnMap ??
        augmentColumnMap(
          input.object,
          parsed.headers,
          defaultColumnMap(input.source, input.object, parsed.headers),
          customFieldKeys,
        )

      if (input.columnMap !== undefined) {
        columnMap = augmentColumnMap(input.object, parsed.headers, columnMap, customFieldKeys)
      }

      requireUsableColumnMap(input.object, matchKey, columnMap, parsed.headers, customFieldKeys)

      // Consent is a People-only feature. A purpose on any other object is
      // refused up front; mapping the consent columns without one is refused
      // too — the writer would have no purpose to grant against.
      if (input.consentPurposeId !== null && input.object !== 'people') {
        throw AppError.validationFailed(
          'consent_purpose_id is only accepted on people imports',
          [{ field: 'consent_purpose_id', message: 'People imports only' }],
        )
      }
      if (input.object === 'people' && mapsConsentColumn(columnMap) && input.consentPurposeId === null) {
        throw AppError.validationFailed(
          'Mapping consent_status or consent_at needs a consent_purpose_id on the job',
          [{ field: 'consent_purpose_id', message: 'Required when consent columns are mapped' }],
        )
      }
      if (input.consentPurposeId !== null) {
        await requireOwnConsentPurpose(workspaceId, input.consentPurposeId)
      }

      const id = dependencies.createId('importJob')
      const now = dependencies.now()

      // One row, and no part of the file in it. A caller correcting a mapping
      // over a ten thousand line file leaves one row per attempt rather than ten
      // thousand rows or ten megabytes.
      const job = await repository.insertJob(dependencies.db, {
        id,
        workspaceId,
        source: input.source,
        object: input.object,
        status: 'pending',
        conflictMode: input.conflictMode,
        onMissingCompany: input.onMissingCompany,
        matchKey: matchKey.id,
        columnMap,
        consentPurposeId: input.consentPurposeId,
        sourceHeaders: parsed.headers,
        counts: { ...EMPTY_COUNTS, total: parsed.rows.length },
        errors: [],
        warnings: [],
        preview: [],
        fileSha256: fileDigest(input.csv),
        fileName: input.fileName,
        failureReason: null,
        createdAt: now,
        updatedAt: now,
      })

      if (parsed.rows.length <= SYNC_IMPORT_ROWS) {
        await attach(workspaceId, id, () => runDryRun(workspaceId, id, parsed))

        return viewOf(await requireJob(workspaceId, id))
      }

      const validating = await attach(workspaceId, id, () =>
        repository.updateJob(dependencies.db, workspaceId, id, {
          status: 'validating',
          updatedAt: dependencies.now(),
        }),
      )

      detach(workspaceId, id, () => runDryRun(workspaceId, id, parsed))

      return viewOf(validating ?? job)
    },

    async getJob(actor, id) {
      return viewOf(await requireJob(requireAdminWorkspace(actor), id))
    },

    /**
     * Commits a job that a dry run left `ready`, applying the file handed back.
     *
     * Re-committing a `completed` job answers with it and writes nothing, per
     * `docs/guides/import-and-export.md`, and does not need the file to do so. Anything else is
     * a conflict: a job still validating has no plan to apply, one already
     * committing is being applied by somebody else, and a failed one has nothing
     * to apply.
     */
    async commit(actor, id, csv) {
      const workspaceId = requireAdminWorkspace(actor)
      const job = await requireJob(workspaceId, id)

      // Checked before the file, so a caller re-POSTing a finished job gets the
      // documented no-op whether or not they still have it.
      if (job.status === 'completed') {
        return viewOf(job)
      }

      requireForecastFile(job, csv)
      requireConsentPurposeKept(job)

      // Before the claim below, so a refused job stays `ready` and the same
      // file can be committed once the workspace has room.
      await requireRecordHeadroom(workspaceId, job)

      // The digest matched, so this is the file the dry run read. The parser
      // can still refuse it when the job is from a release that read more.
      const parsed = readCsv(csv)

      // Compare-and-set rather than a check followed by a write: two commits
      // arriving together both read `ready`, and only the one whose update
      // matched a row may proceed.
      const claimed = await repository.moveJobStatus(dependencies.db, workspaceId, id, 'ready', {
        status: 'committing',
        updatedAt: dependencies.now(),
      })

      if (claimed === undefined) {
        throw AppError.conflict(`An import job in status "${job.status}" cannot be committed`, [
          { field: 'status', message: 'Only a job a dry run left ready can be committed' },
        ])
      }

      if (claimed.counts.total <= SYNC_IMPORT_ROWS) {
        await attach(workspaceId, id, () => runCommit(workspaceId, actor, id, parsed))

        return viewOf(await requireJob(workspaceId, id))
      }

      detach(workspaceId, id, () => runCommit(workspaceId, actor, id, parsed))

      return viewOf(claimed)
    },

    /**
     * Deletes a job and its stored rows.
     *
     * The delete carries the status predicate rather than checking first, so a
     * commit arriving in between claims the job and this finds nothing to
     * remove. Only then is the job read again, to answer with the reason: gone
     * is a `404` and in-flight is a `409`, and one query on the happy path tells
     * neither of those stories wrongly.
     */
    async deleteJob(actor, id) {
      const workspaceId = requireAdminWorkspace(actor)
      const removed = await repository.deleteJob(
        dependencies.db,
        workspaceId,
        id,
        DELETABLE_STATUSES,
      )

      if (removed > 0) {
        return
      }

      const job = await requireJob(workspaceId, id)

      throw AppError.conflict(`An import job in status "${job.status}" cannot be deleted`, [
        {
          field: 'status',
          message: 'Wait for the pass working through it to finish, then delete it',
        },
      ])
    },

    exportCsv(actor, object, only) {
      return streamExport(dependencies.db, requireAdminWorkspace(actor), object, only)
    },

    templateCsv(actor, object) {
      const workspaceId = requireAdminWorkspace(actor)
      const objectType = customFieldObjectTypeForExport(object)

      if (objectType === null) {
        return Promise.resolve(csvLine(templateHeadersFor(object)))
      }

      return definitionsForObject(dependencies.db, workspaceId, objectType).then((definitions) =>
        csvLine(templateHeadersFor(object, definitions)),
      )
    },
  }

  return {
    createJob: (actor, input) =>
      answering(() => unguarded.createJob(actor, input)),
    getJob: (actor, id) =>
      answering(() => unguarded.getJob(actor, id)),
    commit: (actor, id, csv) =>
      answering(() => unguarded.commit(actor, id, csv)),
    deleteJob: (actor, id) =>
      answering(() => unguarded.deleteJob(actor, id)),
    // Not wrapped: it is a stream, and a fault in it comes after the answer has
    // started. Its queries carry a workspace id and a record id, and no cell.
    exportCsv: (actor, object, only) => unguarded.exportCsv(actor, object, only),
    templateCsv: (actor, object) =>
      answering(() => unguarded.templateCsv(actor, object)),
  }
}
