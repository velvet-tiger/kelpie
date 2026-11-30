import { z } from 'zod'

import { FORM_ACTION_STATUSES, FORM_SPAM_REASONS, FORM_SUBMISSION_STATUSES } from './values.ts'
import type { FormActionStatus, FormSpamReason, FormSubmissionStatus } from './values.ts'
import { definedFields, idSchema, nullableTimestampSchema, timestampSchema } from './wire.ts'

/**
 * The record types a submission can name through its FK columns. Used by
 * `GET /v1/form-submissions?target_type=…` so the query, the server, and the
 * UI hook agree on the seven values.
 */
export const FORM_SUBMISSION_LINK_TARGETS = [
  'person',
  'company',
  'position',
  'deal',
  'opportunity',
  'partnership',
  'enquiry',
] as const

export type FormSubmissionLinkTarget = (typeof FORM_SUBMISSION_LINK_TARGETS)[number]

/**
 * The most ids one `POST /v1/forms/:id/submissions/delete` takes. The same as
 * the largest page, so a client can delete every row it has on screen at once.
 */
export const FORM_SUBMISSION_DELETE_MAX_IDS = 200

/**
 * Wire shape for `/v1/forms/:id/submissions`, and for what the public submit
 * endpoint answers with.
 *
 * Read-only over the API: a submission is evidence of what arrived, so there is
 * no create body here (the public endpoint takes an answer map, not a
 * submission) and no update. The writes are the release of a `spam`
 * submission, which is an action and takes no body, marking an `accepted`
 * submission as spam, and the delete of one submission or of several.
 */

/**
 * One post-submit action's outcome. The submission's `actionLog` carries these
 * in the order the runner attempted them, so a reader can see what ran, what
 * was skipped, and what rolled back.
 */
export interface FormSubmissionActionEntry {
  /** A machine name for the action ('create_deal', 'tag_person', 'add_list'…). */
  readonly action: string
  readonly status: FormActionStatus
  /** Human-readable message. Never a stack trace; safe for the Submissions UI. */
  readonly detail: string
}

export interface FormSubmission {
  readonly id: string
  readonly formId: string
  readonly submittedAt: Date
  /**
   * `spam` when the submission is held: the spam check caught the submit, the
   * sender is blocked, or a member marked it. A `spam` submission has its
   * answers and no linked records. Its `actionLog` is empty, except on one a
   * member marked: that keeps the log of what ran before, until a release
   * replaces it.
   */
  readonly status: FormSubmissionStatus
  /**
   * Why it is held. Null when it never was. Kept after a release, so an
   * `accepted` submission with a reason is one a person released.
   */
  readonly spamReason: FormSpamReason | null
  /** Field id to the answer given: a select option's `key`, or free text. */
  readonly answers: Readonly<Record<string, string>>
  /**
   * What the submit created or matched. Each is null when the rule did not
   * apply, and each becomes null again if that record is later deleted: the
   * submission outlives what it produced.
   */
  readonly personId: string | null
  readonly companyId: string | null
  readonly positionId: string | null
  readonly dealId: string | null
  readonly opportunityId: string | null
  readonly partnershipId: string | null
  readonly enquiryId: string | null
  /**
   * The linked ids above that this submission created, as opposed to matched
   * an existing record. Null on a submission stored before Kelpie recorded
   * this, which means unknown. Empty on a held submission.
   */
  readonly createdRecordIds: readonly string[] | null
  /**
   * When the submission was last held: by the submit, or by a member marking
   * it. Null once released, and on a submission held before this was
   * recorded. A held submission is deleted 30 days after it.
   */
  readonly heldAt: Date | null
  /**
   * The user who marked it as spam. Kept after a release. Null when no member
   * marked it, or a workspace key did, or that user's account was deleted.
   */
  readonly markedBy: string | null
  /**
   * Per-action outcome from the post-submit runner, in the order attempted.
   * Only actions the form was configured to run appear; a form with no
   * post-actions has an empty log.
   */
  readonly actionLog: readonly FormSubmissionActionEntry[]
  readonly createdAt: Date
}

const actionEntrySchema = z
  .object({
    action: z.string(),
    status: z.enum(FORM_ACTION_STATUSES),
    detail: z.string(),
  })
  .transform(
    (wire): FormSubmissionActionEntry => ({
      action: wire.action,
      status: wire.status,
      detail: wire.detail,
    }),
  )

export const formSubmissionSchema: z.ZodType<FormSubmission, unknown> = z
  .object({
    id: idSchema,
    form_id: idSchema,
    submitted_at: timestampSchema,
    status: z.enum(FORM_SUBMISSION_STATUSES),
    spam_reason: z.enum(FORM_SPAM_REASONS).nullable(),
    answers: z.record(z.string(), z.string()),
    person_id: idSchema.nullable(),
    company_id: idSchema.nullable(),
    position_id: idSchema.nullable(),
    deal_id: idSchema.nullable(),
    opportunity_id: idSchema.nullable(),
    partnership_id: idSchema.nullable(),
    enquiry_id: idSchema.nullable(),
    created_record_ids: z.array(idSchema).nullable(),
    held_at: nullableTimestampSchema,
    marked_by: idSchema.nullable(),
    action_log: z.array(actionEntrySchema),
    created_at: timestampSchema,
  })
  .transform(
    (wire): FormSubmission => ({
      id: wire.id,
      formId: wire.form_id,
      submittedAt: wire.submitted_at,
      status: wire.status,
      spamReason: wire.spam_reason,
      answers: wire.answers,
      personId: wire.person_id,
      companyId: wire.company_id,
      positionId: wire.position_id,
      dealId: wire.deal_id,
      opportunityId: wire.opportunity_id,
      partnershipId: wire.partnership_id,
      enquiryId: wire.enquiry_id,
      createdRecordIds: wire.created_record_ids,
      heldAt: wire.held_at,
      markedBy: wire.marked_by,
      actionLog: wire.action_log,
      createdAt: wire.created_at,
    }),
  )

/**
 * What the public submit endpoint answers with.
 *
 * It carries no upserted record ids. The caller is an unauthenticated website,
 * and a Kelpie id is a ULID whose timestamp would tell that caller whether the
 * person or company it named was already in the CRM. The stored submission
 * (`formSubmissionSchema`), read over the authenticated API, still holds them.
 */
export interface FormSubmitResult {
  readonly id: string
  readonly formId: string
  readonly submittedAt: Date
  /** The form's configured confirmation, so an embed can render it without a second request. */
  readonly thankYouMessage: string
}

export const formSubmitResultSchema: z.ZodType<FormSubmitResult, unknown> = z
  .object({
    id: idSchema,
    form_id: idSchema,
    submitted_at: timestampSchema,
    thank_you_message: z.string(),
  })
  .transform(
    (wire): FormSubmitResult => ({
      id: wire.id,
      formId: wire.form_id,
      submittedAt: wire.submitted_at,
      thankYouMessage: wire.thank_you_message,
    }),
  )

/**
 * What `POST /v1/forms/:id/submissions/delete` answers with: the ids that were
 * deleted. An id the request named that is not here was not one of the form's
 * submissions.
 */
export interface FormSubmissionsDeleted {
  readonly deletedIds: readonly string[]
}

export const formSubmissionsDeletedSchema: z.ZodType<FormSubmissionsDeleted, unknown> = z
  .object({ deleted_ids: z.array(idSchema) })
  .transform((wire): FormSubmissionsDeleted => ({ deletedIds: wire.deleted_ids }))

/**
 * A workspace's block list for public form submits. A submit whose email
 * address is on it is held as spam with the reason `blocked_sender`, on every
 * form of the workspace.
 */
export interface FormBlockedSender {
  readonly id: string
  /** Trimmed and lowercased, as a submit's address is before it is matched. */
  readonly email: string
  /** The user who blocked it. Null for a workspace API key, or a user whose account was deleted. */
  readonly createdBy: string | null
  /** The submission it was blocked from. Null when it was added by hand, or that submission was deleted. */
  readonly sourceSubmissionId: string | null
  readonly createdAt: Date
}

export const formBlockedSenderSchema: z.ZodType<FormBlockedSender, unknown> = z
  .object({
    id: idSchema,
    email: z.string(),
    created_by: idSchema.nullable(),
    source_submission_id: idSchema.nullable(),
    created_at: timestampSchema,
  })
  .transform(
    (wire): FormBlockedSender => ({
      id: wire.id,
      email: wire.email,
      createdBy: wire.created_by,
      sourceSubmissionId: wire.source_submission_id,
      createdAt: wire.created_at,
    }),
  )

/** `POST /v1/form-blocked-senders`. */
export interface FormBlockedSenderInput {
  readonly email: string
}

export function formBlockedSenderBody(input: FormBlockedSenderInput): Record<string, unknown> {
  return { email: input.email }
}

/**
 * `POST /v1/forms/:id/submissions/:submissionId/mark-spam`.
 *
 * `deleteRecordIds` names linked records of the submission to delete. An id
 * that is not one of its linked ids is refused. `blockSender` adds the
 * submission's email answer to the block list.
 */
export interface MarkFormSubmissionSpamInput {
  readonly deleteRecordIds?: readonly string[] | undefined
  readonly blockSender?: boolean | undefined
}

export function markFormSubmissionSpamBody(
  input: MarkFormSubmissionSpamInput,
): Record<string, unknown> {
  return definedFields({
    delete_record_ids: input.deleteRecordIds,
    block_sender: input.blockSender,
  })
}

/** What marking a submission as spam answers with. */
export interface FormSubmissionMarkedSpam {
  /** The submission, now `spam` with the reason `marked_by_member` and no links. */
  readonly submission: FormSubmission
  /** The linked records that were deleted. */
  readonly deletedRecordIds: readonly string[]
  /** The block list entry for the sender, or null when the request did not ask for one. */
  readonly blockedSender: FormBlockedSender | null
}

export const formSubmissionMarkedSpamSchema: z.ZodType<FormSubmissionMarkedSpam, unknown> = z
  .object({
    submission: formSubmissionSchema,
    deleted_record_ids: z.array(idSchema),
    blocked_sender: formBlockedSenderSchema.nullable(),
  })
  .transform(
    (wire): FormSubmissionMarkedSpam => ({
      submission: wire.submission,
      deletedRecordIds: wire.deleted_record_ids,
      blockedSender: wire.blocked_sender,
    }),
  )
