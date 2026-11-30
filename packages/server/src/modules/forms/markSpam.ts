import type { ApiKeyGranularScope, FormSubmissionLinkTarget } from '@kelpie/schemas'

import { toEventActor } from '../../lib/actor.ts'
import { requireApiKeyScope } from '../../lib/apiKeyScopes.ts'
import type { ErrorDetail } from '../../lib/errors.ts'
import { AppError } from '../../lib/errors.ts'
import type { IdFactory } from '../../lib/ids.ts'
import type { BufferedEvents, Transaction, TransactionScope } from '../../runtime/transaction.ts'
import type { ActivityRecorder } from '../activities/recorder.ts'
import type { Actor } from '../auth/actor.ts'
import { actorUserId, requireWorkspaceId } from '../auth/actor.ts'
import { deleteCompanyInTransaction } from '../companies/service.ts'
import { deleteDealInTransaction } from '../deals/service.ts'
import { deleteEnquiryInTransaction } from '../enquiries/service.ts'
import { deleteOpportunityInTransaction } from '../opportunities/service.ts'
import { deletePartnershipInTransaction } from '../partnerships/service.ts'
import { deletePersonInTransaction } from '../people/service.ts'
import { deletePositionInTransaction } from '../positions/service.ts'
import * as blockedSenderRepository from './blockedSenderRepository.ts'
import type { BlockedSenderRecord } from './blockedSenderRepository.ts'
import { senderEmail } from './blockedSenders.ts'
import * as repository from './repository.ts'
import type { FormSubmissionRecord } from './repository.ts'

/**
 * Marking an accepted submission as spam.
 *
 * The submission becomes `spam` with the reason `marked_by_member`, and its
 * links are cleared, so a later release runs the submit rules on a clean row.
 * The request may name linked records to delete, and may block the sender.
 *
 * Everything happens in one transaction: the claim on the row, the deletes and
 * the block. Each delete runs its owning module's own delete on that
 * transaction, so the cleanup, the refusals and the events are those of a
 * delete over the API, and a refused delete leaves nothing written.
 *
 * What it cannot undo: emails a submit sent, and changes a submit made to a
 * record it matched rather than created (a merged tag, a list membership, a
 * stamped `last_contacted_at`).
 */

export interface MarkSpamDependencies {
  readonly transaction: TransactionScope
  readonly createId: IdFactory
  readonly recordActivity: ActivityRecorder
}

export interface MarkSpamInput {
  /** Linked records of the submission to delete. Each must be one of its linked ids. */
  readonly deleteRecordIds: readonly string[]
  /** Add the submission's email answer to the workspace's block list. */
  readonly blockSender: boolean
}

export interface MarkSpamOutcome {
  /** The submission, now `spam`, with no links. */
  readonly submission: FormSubmissionRecord
  /** The linked records that were deleted, in the order they went. */
  readonly deletedRecordIds: readonly string[]
  /** The block list row for the sender, or null when the request did not ask for one. */
  readonly blockedSender: BlockedSenderRecord | null
}

export interface FormSpamMarker {
  /**
   * @throws AppError 404 unknown form or submission; 409 when the submission
   *   is already held as spam, including when another mark won a race; 422 for
   *   an id that is not one of the submission's linked records, or
   *   `blockSender` on a submission with no email answer; 403 when the caller
   *   lacks the delete scope of a record type it names; whatever a record's own
   *   delete refuses with, such as 409 for a person a pipeline record still
   *   links. Nothing is written on any of these.
   */
  markSpam(
    actor: Actor,
    formId: string,
    submissionId: string,
    input: MarkSpamInput,
  ): Promise<MarkSpamOutcome>
}

/** One record a submission links, and the kind of record it is. */
interface LinkedRecord {
  readonly target: FormSubmissionLinkTarget
  readonly id: string
}

/**
 * The scope a caller needs to delete each kind of linked record. The same
 * scope the record's own `DELETE` route needs.
 */
const DELETE_SCOPES: Readonly<Record<FormSubmissionLinkTarget, ApiKeyGranularScope>> = {
  person: 'people:delete',
  company: 'companies:delete',
  position: 'positions:delete',
  deal: 'deals:delete',
  opportunity: 'opportunities:delete',
  partnership: 'partnerships:delete',
  enquiry: 'enquiries:delete',
}

/**
 * The order the deletes run in. A position goes before its person and company,
 * so its own unlink activity is written. The pipeline records go before the
 * person, whose delete is refused while a pipeline record links them, and
 * before the company, whose delete is refused while a deal or a partnership
 * belongs to it.
 */
const DELETE_ORDER: readonly FormSubmissionLinkTarget[] = [
  'position',
  'deal',
  'opportunity',
  'partnership',
  'enquiry',
  'person',
  'company',
]

/** The records a submission links, in `DELETE_ORDER`. */
function linkedRecords(submission: FormSubmissionRecord): LinkedRecord[] {
  const columns: Readonly<Record<FormSubmissionLinkTarget, string | null>> = {
    person: submission.personId,
    company: submission.companyId,
    position: submission.positionId,
    deal: submission.dealId,
    opportunity: submission.opportunityId,
    partnership: submission.partnershipId,
    enquiry: submission.enquiryId,
  }

  return DELETE_ORDER.flatMap((target) => {
    const id = columns[target]

    return id === null ? [] : [{ target, id }]
  })
}

/**
 * The linked records a request asks to delete.
 *
 * @throws AppError 422 with one detail per id that is not a linked record.
 */
function chooseRecords(
  linked: readonly LinkedRecord[],
  requested: readonly string[],
): LinkedRecord[] {
  const linkedIds = new Set(linked.map((record) => record.id))
  const problems: ErrorDetail[] = requested.flatMap((id, index) =>
    linkedIds.has(id)
      ? []
      : [{ field: `delete_record_ids.${String(index)}`, message: 'This record is not linked to the submission' }],
  )

  if (problems.length > 0) {
    throw AppError.validationFailed('Only records the submission links can be deleted', problems)
  }

  const chosen = new Set(requested)

  return linked.filter((record) => chosen.has(record.id))
}

export function createFormSpamMarker(dependencies: MarkSpamDependencies): FormSpamMarker {
  /** Runs the owning module's delete for one record, on the caller's transaction. */
  async function deleteRecord(
    tx: Transaction,
    events: BufferedEvents,
    actor: Actor,
    workspaceId: string,
    record: LinkedRecord,
  ): Promise<void> {
    switch (record.target) {
      case 'person':
        return deletePersonInTransaction(tx, events, workspaceId, record.id)
      case 'company':
        return deleteCompanyInTransaction(tx, events, workspaceId, record.id)
      case 'position':
        return deletePositionInTransaction(
          tx,
          events,
          dependencies.recordActivity,
          actor,
          workspaceId,
          record.id,
        )
      case 'deal':
        return deleteDealInTransaction(tx, events, workspaceId, record.id)
      case 'opportunity':
        return deleteOpportunityInTransaction(tx, events, workspaceId, record.id)
      case 'partnership':
        return deletePartnershipInTransaction(tx, events, workspaceId, record.id)
      case 'enquiry':
        return deleteEnquiryInTransaction(tx, events, workspaceId, record.id)
    }
  }

  return {
    async markSpam(actor, formId, submissionId, input) {
      const workspaceId = requireWorkspaceId(actor)

      return dependencies.transaction(async ({ tx, events }) => {
        const form = await repository.findForm(tx, workspaceId, formId)

        // A form in another workspace is indistinguishable from one that never
        // existed.
        if (form === undefined) {
          throw AppError.notFound('Form not found')
        }

        // Locked, so the links read here are the links cleared below. A second
        // mark of the same submission waits here, then finds it held.
        const submission = await repository.lockSubmission(tx, workspaceId, formId, submissionId)

        if (submission === undefined) {
          throw AppError.notFound('Submission not found')
        }

        if (submission.status === 'spam') {
          throw AppError.conflict('This submission is already held as spam')
        }

        const chosen = chooseRecords(linkedRecords(submission), input.deleteRecordIds)
        const email = input.blockSender
          ? senderEmail(await repository.listFields(tx, form.id), submission.answers)
          : undefined

        if (input.blockSender && email === undefined) {
          throw AppError.validationFailed('This submission has no email address to block', [
            { field: 'block_sender', message: 'The submission has no email answer' },
          ])
        }

        // Before any write, so a caller missing one scope changes nothing.
        for (const record of chosen) {
          requireApiKeyScope(actor, DELETE_SCOPES[record.target])
        }

        // The row is locked, so this only fails if the status check above is
        // wrong. It stays a compare-and-set, like the release's claim.
        const marked = await repository.markSubmissionSpam(tx, workspaceId, formId, submissionId)

        if (marked === undefined) {
          throw AppError.conflict('This submission is already held as spam')
        }

        for (const record of chosen) {
          await deleteRecord(tx, events, actor, workspaceId, record)
        }

        const blocked =
          email === undefined
            ? null
            : (
                await blockedSenderRepository.insertBlockedSenderIfAbsent(tx, {
                  id: dependencies.createId('formBlockedSender'),
                  workspaceId,
                  email,
                  createdBy: actorUserId(actor),
                  sourceSubmissionId: submission.id,
                })
              ).record

        return {
          submission: marked,
          deletedRecordIds: chosen.map((record) => record.id),
          blockedSender: blocked,
        }
      }, { workspaceId, actor: toEventActor(actor) })
    },
  }
}
