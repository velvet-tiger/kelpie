import { and, arrayContains, asc, eq, ilike, inArray, or, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'
import type {
  FormSubmissionLinkTarget,
  FormAttachTargetType,
  FormSubmissionStatus,
} from '@kelpie/schemas'

import { keysetCondition, orderByWindow, textSort, timestampSort } from '../../lib/pagination.ts'
import type { ListWindow, SortableFields } from '../../lib/pagination.ts'
import { containsPattern } from '../../lib/search.ts'
import type { Queryable } from '../../runtime/transaction.ts'
import { lists } from '../lists/schema.ts'
import type { RecordTargetType } from '../recordTargets.ts'
import { formAttachTargets, formFields, formLists, formSubmissions, forms } from './schema.ts'

export type FormRecord = typeof forms.$inferSelect
export type FormFieldRecord = typeof formFields.$inferSelect
export type FormSubmissionRecord = typeof formSubmissions.$inferSelect

/** The writable column shapes. Services build these; nothing else knows the column names. */
export type FormColumns = typeof forms.$inferInsert
export type FormFieldColumns = typeof formFields.$inferInsert
export type FormSubmissionColumns = typeof formSubmissions.$inferInsert

export const FORM_SORTS: SortableFields<FormRecord> = {
  name: textSort(forms.name, (form) => form.name),
  created_at: timestampSort(forms.createdAt, (form) => form.createdAt),
  updated_at: timestampSort(forms.updatedAt, (form) => form.updatedAt),
}

export const DEFAULT_FORM_SORT = '-created_at'

/**
 * Submissions sort newest-first and by nothing else.
 *
 * `submitted_at` rather than `created_at`, even though a submit writes both at
 * once: the two come apart the moment an import backfills historical
 * submissions, and the question a reader asks is when the form was filled in.
 */
export const FORM_SUBMISSION_SORTS: SortableFields<FormSubmissionRecord> = {
  submitted_at: timestampSort(formSubmissions.submittedAt, (row) => row.submittedAt),
  created_at: timestampSort(formSubmissions.createdAt, (row) => row.createdAt),
}

export const DEFAULT_FORM_SUBMISSION_SORT = '-submitted_at'

export interface FormFilters {
  /** `?q=`: name and description. */
  readonly term?: string | undefined
  /** `?status=`: `active` or `paused`. */
  readonly status?: string | undefined
}

function conditionsFor(workspaceId: string, filters: FormFilters): (SQL | undefined)[] {
  const pattern = filters.term === undefined ? undefined : containsPattern(filters.term)

  return [
    eq(forms.workspaceId, workspaceId),
    pattern === undefined ? undefined : or(ilike(forms.name, pattern), ilike(forms.description, pattern)),
    filters.status === undefined ? undefined : eq(forms.status, filters.status),
  ]
}

/** @returns Up to `window.fetchLimit` rows: one more than the page, so the caller can tell there is a next one. */
export function listForms(
  db: Queryable,
  workspaceId: string,
  filters: FormFilters,
  window: ListWindow<FormRecord>,
): Promise<FormRecord[]> {
  return db
    .select()
    .from(forms)
    .where(and(...conditionsFor(workspaceId, filters), keysetCondition(window, forms.id)))
    .orderBy(...orderByWindow(window, forms.id))
    .limit(window.fetchLimit)
}

export async function findForm(
  db: Queryable,
  workspaceId: string,
  id: string,
): Promise<FormRecord | undefined> {
  const [found] = await db
    .select()
    .from(forms)
    .where(and(eq(forms.workspaceId, workspaceId), eq(forms.id, id)))
    .limit(1)

  return found
}

/**
 * The lookup the public routes resolve a form with.
 *
 * The workspace id comes from the URL, not from an actor: a public request has
 * none. `slug` is unique per workspace (`schema.ts`), so this answers with at
 * most one row.
 */
export async function findFormBySlug(
  db: Queryable,
  workspaceId: string,
  slug: string,
): Promise<FormRecord | undefined> {
  const [found] = await db
    .select()
    .from(forms)
    .where(and(eq(forms.workspaceId, workspaceId), eq(forms.slug, slug)))
    .limit(1)

  return found
}

export async function insertForm(db: Queryable, values: FormColumns): Promise<FormRecord> {
  const [created] = await db.insert(forms).values(values).returning()

  if (created === undefined) {
    throw new Error(`Inserting form ${values.id} returned no row`)
  }

  return created
}

export async function updateForm(
  db: Queryable,
  workspaceId: string,
  id: string,
  changes: Partial<FormColumns>,
): Promise<FormRecord | undefined> {
  const [updated] = await db
    .update(forms)
    .set(changes)
    .where(and(eq(forms.workspaceId, workspaceId), eq(forms.id, id)))
    .returning()

  return updated
}

/** Fields and submissions die with the form through their foreign keys. */
export async function deleteForm(db: Queryable, workspaceId: string, id: string): Promise<number> {
  const deleted = await db
    .delete(forms)
    .where(and(eq(forms.workspaceId, workspaceId), eq(forms.id, id)))
    .returning({ id: forms.id })

  return deleted.length
}

/** One form's fields, in the order the embed renders them. */
export function listFields(db: Queryable, formId: string): Promise<FormFieldRecord[]> {
  return db
    .select()
    .from(formFields)
    .where(eq(formFields.formId, formId))
    .orderBy(asc(formFields.sortOrder), asc(formFields.id))
}

/**
 * The fields of a page of forms, in one query.
 *
 * A list of forms renders each one's field count and mapping summary, and
 * the API has no `include` expansion (`docs/api-reference.md`), so the
 * alternative is one query per row.
 */
export function listFieldsFor(
  db: Queryable,
  formIds: readonly string[],
): Promise<FormFieldRecord[]> {
  if (formIds.length === 0) {
    return Promise.resolve([])
  }

  return db
    .select()
    .from(formFields)
    .where(inArray(formFields.formId, formIds))
    .orderBy(asc(formFields.sortOrder), asc(formFields.id))
}

export async function insertFields(
  db: Queryable,
  values: readonly FormFieldColumns[],
): Promise<FormFieldRecord[]> {
  if (values.length === 0) {
    return []
  }

  return db.insert(formFields).values([...values]).returning()
}

/**
 * Takes a deleted list off every "Add to list" field in the workspace, with its
 * checkbox label. Idempotent, because the `lists.list.deleted` subscriber that
 * calls it may run twice. A field left with no lists stays stored; the embed
 * shows nothing for it, and the next save of that form asks for a list.
 *
 * @returns How many fields changed.
 */
export async function removeListFromFields(
  db: Queryable,
  workspaceId: string,
  listId: string,
): Promise<number> {
  const updated = await db
    .update(formFields)
    .set({
      listIds: sql`array_remove(${formFields.listIds}, ${listId})`,
      listLabels: sql`${formFields.listLabels} - ${listId}`,
    })
    .where(and(eq(formFields.workspaceId, workspaceId), arrayContains(formFields.listIds, [listId])))
    .returning({ id: formFields.id })

  return updated.length
}

/** What an update of one field can change: everything but its id and its tenancy. */
export type FormFieldChanges = Omit<FormFieldColumns, 'id' | 'workspaceId' | 'formId' | 'createdAt'>

/**
 * Rewrites one field in place, which is what keeps its id.
 *
 * Scoped to the form as well as the id, so a field id from another form
 * updates nothing even if a caller's own check were ever skipped.
 */
export async function updateField(
  db: Queryable,
  formId: string,
  id: string,
  changes: FormFieldChanges,
): Promise<void> {
  await db
    .update(formFields)
    .set(changes)
    .where(and(eq(formFields.formId, formId), eq(formFields.id, id)))
}

/** Drops the fields a written list no longer has. The other fields keep their ids. */
export async function deleteFieldsById(
  db: Queryable,
  formId: string,
  ids: readonly string[],
): Promise<void> {
  if (ids.length === 0) {
    return
  }

  await db
    .delete(formFields)
    .where(and(eq(formFields.formId, formId), inArray(formFields.id, [...ids])))
}

/**
 * One form's submissions of one status. `accepted` and `spam` are two lists,
 * never one: a reader of what arrived does not want what is held as spam,
 * and the quarantine is read on its own.
 */
export function listSubmissions(
  db: Queryable,
  workspaceId: string,
  formId: string,
  status: FormSubmissionStatus,
  window: ListWindow<FormSubmissionRecord>,
): Promise<FormSubmissionRecord[]> {
  return db
    .select()
    .from(formSubmissions)
    .where(
      and(
        eq(formSubmissions.workspaceId, workspaceId),
        eq(formSubmissions.formId, formId),
        eq(formSubmissions.status, status),
        keysetCondition(window, formSubmissions.id),
      ),
    )
    .orderBy(...orderByWindow(window, formSubmissions.id))
    .limit(window.fetchLimit)
}

/**
 * Maps each `FormSubmissionLinkTarget` (declared in `@kelpie/schemas`) to the
 * drizzle column that names the record. Keeping the enum in schemas keeps the
 * wire shape one source of truth; the column mapping lives here because it
 * references types the schemas package cannot see.
 */
const SUBMISSION_LINK_COLUMNS: Readonly<Record<FormSubmissionLinkTarget, AnyPgColumn>> = {
  person: formSubmissions.personId,
  company: formSubmissions.companyId,
  position: formSubmissions.positionId,
  deal: formSubmissions.dealId,
  opportunity: formSubmissions.opportunityId,
  partnership: formSubmissions.partnershipId,
  enquiry: formSubmissions.enquiryId,
}

/**
 * Lists submissions whose {target}_id points at `targetId`.
 *
 * The record itself is not checked here — the workspace scope and the FK
 * filter are enough for a read. A caller reaching for a target from another
 * workspace or one that no longer exists gets an empty page, which mirrors
 * the answer any other cross-workspace read gives.
 */
export function listSubmissionsLinkedTo(
  db: Queryable,
  workspaceId: string,
  target: FormSubmissionLinkTarget,
  targetId: string,
  window: ListWindow<FormSubmissionRecord>,
): Promise<FormSubmissionRecord[]> {
  return db
    .select()
    .from(formSubmissions)
    .where(
      and(
        eq(formSubmissions.workspaceId, workspaceId),
        eq(SUBMISSION_LINK_COLUMNS[target], targetId),
        keysetCondition(window, formSubmissions.id),
      ),
    )
    .orderBy(...orderByWindow(window, formSubmissions.id))
    .limit(window.fetchLimit)
}

export async function findSubmission(
  db: Queryable,
  workspaceId: string,
  formId: string,
  id: string,
): Promise<FormSubmissionRecord | undefined> {
  const [row] = await db
    .select()
    .from(formSubmissions)
    .where(
      and(
        eq(formSubmissions.workspaceId, workspaceId),
        eq(formSubmissions.formId, formId),
        eq(formSubmissions.id, id),
      ),
    )
    .limit(1)

  return row
}

export async function insertSubmission(
  db: Queryable,
  values: FormSubmissionColumns,
): Promise<FormSubmissionRecord> {
  const [created] = await db.insert(formSubmissions).values(values).returning()

  if (created === undefined) {
    throw new Error(`Inserting form submission ${values.id} returned no row`)
  }

  return created
}

/**
 * Takes a `spam` submission out of quarantine, for the release that follows.
 *
 * The status is the lock. Two releases of one submission race on this update,
 * and the one that finds the row already `accepted` gets undefined, so the
 * submit rules run once.
 */
export async function claimSpamSubmission(
  db: Queryable,
  workspaceId: string,
  formId: string,
  id: string,
): Promise<FormSubmissionRecord | undefined> {
  const [claimed] = await db
    .update(formSubmissions)
    .set({ status: 'accepted' })
    .where(
      and(
        eq(formSubmissions.workspaceId, workspaceId),
        eq(formSubmissions.formId, formId),
        eq(formSubmissions.id, id),
        eq(formSubmissions.status, 'spam'),
      ),
    )
    .returning()

  return claimed
}

/**
 * Reads one submission and locks its row until the transaction ends.
 *
 * Marking a submission as spam reads its links, checks the request against
 * them, and then clears them. The lock keeps a second mark or a release from
 * changing the row between the read and the write.
 */
export async function lockSubmission(
  db: Queryable,
  workspaceId: string,
  formId: string,
  id: string,
): Promise<FormSubmissionRecord | undefined> {
  const [row] = await db
    .select()
    .from(formSubmissions)
    .where(
      and(
        eq(formSubmissions.workspaceId, workspaceId),
        eq(formSubmissions.formId, formId),
        eq(formSubmissions.id, id),
      ),
    )
    .limit(1)
    .for('update')

  return row
}

/**
 * Puts an `accepted` submission into quarantine, as a member marking it spam.
 *
 * The links and `created_record_ids` are cleared, so a later release runs the
 * submit rules on a clean row. The records themselves are not touched here.
 * `action_log` stays as the evidence of what ran and what was sent, until a
 * release replaces it.
 *
 * The status is the lock, as in `claimSpamSubmission`: a row that is not
 * `accepted` any more gives undefined.
 */
export async function markSubmissionSpam(
  db: Queryable,
  workspaceId: string,
  formId: string,
  id: string,
  marked: { readonly at: Date; readonly by: string | null },
): Promise<FormSubmissionRecord | undefined> {
  const [row] = await db
    .update(formSubmissions)
    .set({
      status: 'spam',
      spamReason: 'marked_by_member',
      heldAt: marked.at,
      markedBy: marked.by,
      personId: null,
      companyId: null,
      positionId: null,
      dealId: null,
      opportunityId: null,
      partnershipId: null,
      enquiryId: null,
      createdRecordIds: [],
    })
    .where(
      and(
        eq(formSubmissions.workspaceId, workspaceId),
        eq(formSubmissions.formId, formId),
        eq(formSubmissions.id, id),
        eq(formSubmissions.status, 'accepted'),
      ),
    )
    .returning()

  return row
}

export async function updateSubmission(
  db: Queryable,
  workspaceId: string,
  id: string,
  changes: Partial<FormSubmissionColumns>,
): Promise<FormSubmissionRecord> {
  const [updated] = await db
    .update(formSubmissions)
    .set(changes)
    .where(and(eq(formSubmissions.workspaceId, workspaceId), eq(formSubmissions.id, id)))
    .returning()

  if (updated === undefined) {
    throw new Error(`Form submission ${id} disappeared during an update`)
  }

  return updated
}

/**
 * Deletes the named submissions of one form, of either status.
 *
 * An id that is not a submission of this form in this workspace is skipped, so
 * the answer names only the rows that went. The records a submission linked
 * stay: the links are columns on this row, not rows of their own.
 *
 * @returns The ids of the rows that went.
 */
export async function deleteSubmissions(
  db: Queryable,
  workspaceId: string,
  formId: string,
  ids: readonly string[],
): Promise<string[]> {
  if (ids.length === 0) {
    return []
  }

  const deleted = await db
    .delete(formSubmissions)
    .where(
      and(
        eq(formSubmissions.workspaceId, workspaceId),
        eq(formSubmissions.formId, formId),
        inArray(formSubmissions.id, [...ids]),
      ),
    )
    .returning({ id: formSubmissions.id })

  return deleted.map((row) => row.id)
}

/**
 * Deletes one form's `spam` submissions held since before `before`.
 *
 * Counted from `held_at`, so a submission a member marked today is kept for
 * the full period however long ago it arrived. A row held before `held_at`
 * existed falls back to `submitted_at`, which was when it was held.
 *
 * @returns How many rows went.
 */
export async function deleteSpamSubmissionsBefore(
  db: Queryable,
  formId: string,
  before: Date,
): Promise<number> {
  const deleted = await db
    .delete(formSubmissions)
    .where(
      and(
        eq(formSubmissions.formId, formId),
        eq(formSubmissions.status, 'spam'),
        // An ISO string with a cast: a raw `sql` parameter does not serialise a Date.
        sql`coalesce(${formSubmissions.heldAt}, ${formSubmissions.submittedAt}) < ${before.toISOString()}::timestamptz`,
      ),
    )
    .returning({ id: formSubmissions.id })

  return deleted.length
}

/** One form's configured list memberships, joined to the list for target-type. */
export interface FormListRow {
  readonly listId: string
  readonly targetType: RecordTargetType
}

export async function listFormLists(db: Queryable, formId: string): Promise<FormListRow[]> {
  const rows = await db
    .select({
      listId: formLists.listId,
      targetType: lists.targetType,
    })
    .from(formLists)
    .innerJoin(lists, eq(lists.id, formLists.listId))
    .where(eq(formLists.formId, formId))
    .orderBy(asc(formLists.listId))

  return rows.map((row) => ({
    listId: row.listId,
    targetType: row.targetType as RecordTargetType,
  }))
}

export async function replaceFormLists(
  db: Queryable,
  workspaceId: string,
  formId: string,
  listIds: readonly string[],
): Promise<void> {
  await db.delete(formLists).where(eq(formLists.formId, formId))

  if (listIds.length === 0) {
    return
  }

  await db.insert(formLists).values(listIds.map((listId) => ({ workspaceId, formId, listId })))
}

/** One form's configured attach targets, ordered so a resent identical set is not a write. */
export interface FormAttachTargetRow {
  readonly targetType: FormAttachTargetType
  readonly targetId: string
}

export async function listAttachTargets(
  db: Queryable,
  formId: string,
): Promise<FormAttachTargetRow[]> {
  const rows = await db
    .select({ targetType: formAttachTargets.targetType, targetId: formAttachTargets.targetId })
    .from(formAttachTargets)
    .where(eq(formAttachTargets.formId, formId))
    .orderBy(asc(formAttachTargets.targetType), asc(formAttachTargets.targetId))

  return rows.map((row) => ({
    targetType: row.targetType as FormAttachTargetType,
    targetId: row.targetId,
  }))
}

export async function replaceAttachTargets(
  db: Queryable,
  workspaceId: string,
  formId: string,
  targets: readonly FormAttachTargetRow[],
): Promise<void> {
  await db.delete(formAttachTargets).where(eq(formAttachTargets.formId, formId))

  if (targets.length === 0) {
    return
  }

  await db
    .insert(formAttachTargets)
    .values(
      targets.map((target) => ({
        workspaceId,
        formId,
        targetType: target.targetType,
        targetId: target.targetId,
      })),
    )
}
