import type { ApiKeyGranularScope, FormSubmissionLinkTarget, PipelineKind } from '@kelpie/schemas'

import { toEventActor } from '../../lib/actor.ts'
import { requireApiKeyScope } from '../../lib/apiKeyScopes.ts'
import { isTransientTransactionFailure } from '../../lib/database.ts'
import type { ErrorDetail } from '../../lib/errors.ts'
import { AppError } from '../../lib/errors.ts'
import type { IdFactory } from '../../lib/ids.ts'
import { requireCapability } from '../../runtime/entitlements.ts'
import type { EntitlementRegistry } from '../../runtime/entitlements.ts'
import { moduleCapabilityName } from '../../runtime/moduleConfig.ts'
import type { BufferedEvents, Transaction, TransactionScope } from '../../runtime/transaction.ts'
import type { ActivityRecorder } from '../activities/recorder.ts'
import { describeUnlink } from '../activities/wording.ts'
import type { Actor } from '../auth/actor.ts'
import { actorUserId, requireWorkspaceId } from '../auth/actor.ts'
import { deleteCompanyInTransaction } from '../companies/service.ts'
import { isPipelineKind } from '../conversions/repoint.ts'
import * as dealRepository from '../deals/repository.ts'
import { deleteDealInTransaction } from '../deals/service.ts'
import * as enquiryRepository from '../enquiries/repository.ts'
import * as opportunityRepository from '../opportunities/repository.ts'
import * as partnershipRepository from '../partnerships/repository.ts'
import * as raiseRepository from '../raises/repository.ts'
import { deleteEnquiryInTransaction } from '../enquiries/service.ts'
import { deleteOpportunityInTransaction } from '../opportunities/service.ts'
import { deletePartnershipInTransaction } from '../partnerships/service.ts'
import * as peopleRepository from '../people/repository.ts'
import { deletePersonInTransaction } from '../people/service.ts'
import * as personLinks from '../personLinks.ts'
import type { PipelineTarget } from '../personLinks.ts'
import { deletePositionInTransaction } from '../positions/service.ts'
import '../raises/events.ts'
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
  readonly now: () => Date
  readonly recordActivity: ActivityRecorder
  /** A record whose module the workspace switched off is refused, as its own `DELETE` route refuses it. */
  readonly entitlements: EntitlementRegistry
}

/**
 * How many times a mark runs again after Postgres aborts it as a deadlock or a
 * serialization conflict. The deletes take row locks across several tables
 * (people, links, other submissions linked to the same records), so two marks
 * or a mark and an ordinary delete can lock in opposite orders. Postgres
 * breaks the deadlock by aborting one transaction, which rolls everything
 * back, so running it again is safe. The same bound account deletion uses.
 */
export const MARK_SPAM_RETRIES = 2

/** What a mark answers when every run was aborted. The caller can try again. */
export const MARK_SPAM_CONTENDED_MESSAGE =
  'The submission or its records changed while it was being marked as spam. Try again'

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

/** The module that owns each kind of linked record, for its on-or-off switch. */
const OWNING_MODULES: Readonly<Record<FormSubmissionLinkTarget, string>> = {
  person: 'people',
  company: 'companies',
  position: 'positions',
  deal: 'deals',
  opportunity: 'opportunities',
  partnership: 'partnerships',
  enquiry: 'enquiries',
}

/** The module that owns each pipeline kind a person link can point at. */
const PIPELINE_MODULES: Readonly<Record<PipelineKind, string>> = {
  enquiry: 'enquiries',
  deal: 'deals',
  opportunity: 'opportunities',
  raise: 'raises',
  partnership: 'partnerships',
}

/**
 * The scope that removing a person from a pipeline record needs: the record's
 * write scope, the same one its `PATCH` of `person_ids` needs.
 */
const LINK_WRITE_SCOPES: Readonly<Record<PipelineKind, ApiKeyGranularScope>> = {
  enquiry: 'enquiries:write',
  deal: 'deals:write',
  opportunity: 'opportunities:write',
  raise: 'raises:write',
  partnership: 'partnerships:write',
}

const ATTACH_ENTRY = /^attach:([a-z]+):(.+)$/u

/**
 * The person links this submission's attach actions inserted.
 *
 * The attach runner logs `attach:<type>:<id>` with the detail `linked` when it
 * inserted the row, and `already linked` when the row was there before. Only
 * the first kind is this submission's. An event attach makes an attendance,
 * which goes with the person, so it is not here.
 */
function insertedAttachLinks(submission: FormSubmissionRecord): PipelineTarget[] {
  return submission.actionLog.flatMap((entry): PipelineTarget[] => {
    const match = ATTACH_ENTRY.exec(entry.action)
    const targetType = match?.[1]
    const targetId = match?.[2]

    if (
      entry.status !== 'ok' ||
      entry.detail !== 'linked' ||
      targetType === undefined ||
      targetId === undefined ||
      !isPipelineKind(targetType)
    ) {
      return []
    }

    return [{ targetType, targetId }]
  })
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

  /**
   * Refuses a write to a module the workspace switched off, with the error the
   * module's own routes give. A module that cannot be switched off declares no
   * capability, so it is not asked.
   */
  async function requireModulesOn(workspaceId: string, moduleIds: readonly string[]): Promise<void> {
    const declared = new Set(dependencies.entitlements.capabilities().map((capability) => capability.name))

    for (const moduleId of new Set(moduleIds)) {
      const name = moduleCapabilityName(moduleId)

      if (declared.has(name)) {
        await requireCapability(dependencies.entitlements, workspaceId, name)
      }
    }
  }

  /**
   * Takes the person off one pipeline record, recorded as a `PATCH` of that
   * record's `person_ids` records it: a new `updated_at` on the record, an
   * `unlinked` activity on its timeline naming the person, and its `updated`
   * event with `personIds` changed.
   */
  async function unlinkFromPipeline(
    tx: Transaction,
    events: BufferedEvents,
    actor: Actor,
    workspaceId: string,
    person: { readonly id: string; readonly name: string },
    target: PipelineTarget,
  ): Promise<void> {
    await personLinks.unlinkPeople(tx, workspaceId, target, [person.id])
    await dependencies.recordActivity(tx, workspaceId, actor, {
      targetType: target.targetType,
      targetId: target.targetId,
      kind: 'unlinked',
      ...describeUnlink('person', person.name),
      subject: { type: 'person', id: person.id },
    })

    const record = { type: target.targetType, id: target.targetId }
    const data = { changed: ['personIds'] }
    const touched = { updatedAt: dependencies.now() }
    const { targetId } = target

    switch (target.targetType) {
      case 'deal':
        await dealRepository.updateDeal(tx, workspaceId, targetId, touched)
        events.emit('deals.deal.updated', record, data)
        return
      case 'opportunity':
        await opportunityRepository.updateOpportunity(tx, workspaceId, targetId, touched)
        events.emit('opportunities.opportunity.updated', record, data)
        return
      case 'partnership':
        await partnershipRepository.updatePartnership(tx, workspaceId, targetId, touched)
        events.emit('partnerships.partnership.updated', record, data)
        return
      case 'enquiry':
        await enquiryRepository.updateEnquiry(tx, workspaceId, targetId, touched)
        events.emit('enquiries.enquiry.updated', record, data)
        return
      case 'raise':
        await raiseRepository.updateRaise(tx, workspaceId, targetId, touched)
        events.emit('raises.raise.updated', record, data)
        return
    }
  }

  return {
    async markSpam(actor, formId, submissionId, input) {
      for (let attempt = 0; ; attempt += 1) {
        try {
          return await markOnce(actor, formId, submissionId, input)
        } catch (error: unknown) {
          if (!isTransientTransactionFailure(error)) {
            throw error
          }

          if (attempt >= MARK_SPAM_RETRIES) {
            throw AppError.conflict(MARK_SPAM_CONTENDED_MESSAGE)
          }
        }
      }
    },
  }

  /** One run of the mark, in one transaction. */
  async function markOnce(
    actor: Actor,
    formId: string,
    submissionId: string,
    input: MarkSpamInput,
  ): Promise<MarkSpamOutcome> {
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

      const person = chosen.find((record) => record.target === 'person')
      const personRecord =
        person === undefined ? undefined : await peopleRepository.findPerson(tx, workspaceId, person.id)

      // The links this submission's attach actions made hold the person to
      // records the request keeps, and a person delete is refused while any
      // link remains. They are this submission's doing, so they go with it,
      // but each is still a change to a record the caller keeps. Only links
      // that are still there: one somebody already removed is nobody's change.
      const held =
        personRecord === undefined
          ? []
          : await personLinks.listTargetsOfPerson(tx, workspaceId, personRecord.id)
      const unlinks = insertedAttachLinks(submission).filter((target) =>
        held.some(
          (link) => link.targetType === target.targetType && link.targetId === target.targetId,
        ),
      )

      // Before any write, so a caller missing one scope, or a record whose
      // module is off, changes nothing. Removing the person from a kept record
      // needs that record's write scope, as its own `PATCH` would.
      for (const record of chosen) {
        requireApiKeyScope(actor, DELETE_SCOPES[record.target])
      }

      for (const target of unlinks) {
        requireApiKeyScope(actor, LINK_WRITE_SCOPES[target.targetType])
      }

      await requireModulesOn(workspaceId, [
        ...chosen.map((record) => OWNING_MODULES[record.target]),
        ...unlinks.map((target) => PIPELINE_MODULES[target.targetType]),
      ])

      // The row is locked, so this only fails if the status check above is
      // wrong. It stays a compare-and-set, like the release's claim.
      const marked = await repository.markSubmissionSpam(tx, workspaceId, formId, submissionId, {
        at: dependencies.now(),
        by: actorUserId(actor),
      })

      if (marked === undefined) {
        throw AppError.conflict('This submission is already held as spam')
      }

      if (personRecord !== undefined) {
        for (const target of unlinks) {
          await unlinkFromPipeline(tx, events, actor, workspaceId, personRecord, target)
        }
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
  }
}
