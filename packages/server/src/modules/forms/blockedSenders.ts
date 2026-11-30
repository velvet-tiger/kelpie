import type { Database } from '../../lib/database.ts'
import { isSingleEmailAddress } from '../../lib/emailAddress.ts'
import { AppError } from '../../lib/errors.ts'
import type { IdFactory } from '../../lib/ids.ts'
import { normaliseEmail } from '../../lib/normalisation.ts'
import { mapPage, readListWindow, toPage } from '../../lib/pagination.ts'
import type { ListQueryParameters, Page } from '../../lib/pagination.ts'
import type { Actor } from '../auth/actor.ts'
import { actorUserId, requireWorkspaceId } from '../auth/actor.ts'
import * as repository from './blockedSenderRepository.ts'
import type { BlockedSenderRecord } from './blockedSenderRepository.ts'
import { BLOCKED_SENDER_SORTS, DEFAULT_BLOCKED_SENDER_SORT } from './blockedSenderRepository.ts'
import { checkMappedAnswers } from './mappedValueChecks.ts'
import { mapAnswers, readIntent } from './mapping.ts'
import type { Answers } from './mapping.ts'
import type { FormFieldRecord } from './repository.ts'

/**
 * The block list for public form submits: addresses a member does not want to
 * hear from again, on any form of the workspace.
 *
 * A submit from a blocked address is not refused. It is held as spam with the
 * reason `blocked_sender` and gets the ordinary `201`, so the sender learns
 * nothing (`submission.ts`).
 */

export interface BlockedSendersDependencies {
  readonly db: Database
  readonly createId: IdFactory
}

export type BlockedSenderView = Omit<BlockedSenderRecord, 'workspaceId'>

/** What adding an address answers with: the row, and whether this call made it. */
export interface BlockedSenderAdded {
  readonly blockedSender: BlockedSenderView
  readonly created: boolean
}

export interface BlockedSendersService {
  list(actor: Actor, query: ListQueryParameters): Promise<Page<BlockedSenderView>>
  /**
   * Blocks an address. An address the workspace already blocks gives the row
   * that blocks it, not a second one.
   *
   * @throws AppError 422 when `email` is not one email address.
   */
  create(actor: Actor, email: string): Promise<BlockedSenderAdded>
  /** @throws AppError 404 when the id is not one of the workspace's. */
  remove(actor: Actor, id: string): Promise<void>
  /** Whether a submit from `email`, already normalised, is held. */
  isBlocked(workspaceId: string, email: string): Promise<boolean>
}

export function toBlockedSenderView(record: BlockedSenderRecord): BlockedSenderView {
  const { workspaceId: _workspaceId, ...view } = record

  return view
}

/**
 * The address a set of answers submits from, normalised as a submit normalises
 * it before it matches a person.
 *
 * The same steps as the submit itself (`readAnswers` in `submission.ts`), so
 * the address a member blocks is the address a later submit is matched on.
 *
 * @returns undefined when the answers carry no usable `person.email` answer
 *   for these fields.
 */
export function senderEmail(
  fields: readonly FormFieldRecord[],
  answers: Answers,
): string | undefined {
  return readIntent(checkMappedAnswers(mapAnswers(fields, answers)).accepted)?.email
}

/** @returns The normalised address, or undefined when `raw` is not exactly one address. */
export function normaliseBlockedAddress(raw: string): string | undefined {
  const email = normaliseEmail(raw)

  return email === null || !isSingleEmailAddress(email) ? undefined : email
}

export function createBlockedSendersService(
  dependencies: BlockedSendersDependencies,
): BlockedSendersService {
  return {
    async list(actor, query) {
      const workspaceId = requireWorkspaceId(actor)
      const window = readListWindow(query, BLOCKED_SENDER_SORTS, DEFAULT_BLOCKED_SENDER_SORT)
      const rows = await repository.listBlockedSenders(dependencies.db, workspaceId, window)

      return mapPage(
        toPage(rows, window, (row) => row.id),
        toBlockedSenderView,
      )
    },

    async create(actor, raw) {
      const workspaceId = requireWorkspaceId(actor)
      const email = normaliseBlockedAddress(raw)

      if (email === undefined) {
        throw AppError.validationFailed('That is not an email address', [
          { field: 'email', message: 'Use one email address' },
        ])
      }

      const added = await repository.insertBlockedSenderIfAbsent(dependencies.db, {
        id: dependencies.createId('formBlockedSender'),
        workspaceId,
        email,
        createdBy: actorUserId(actor),
        sourceSubmissionId: null,
      })

      return { blockedSender: toBlockedSenderView(added.record), created: added.created }
    },

    async remove(actor, id) {
      const workspaceId = requireWorkspaceId(actor)
      const removed = await repository.deleteBlockedSender(dependencies.db, workspaceId, id)

      // A row in another workspace reads as missing, the same as one that never was.
      if (removed === 0) {
        throw AppError.notFound('Blocked sender not found')
      }
    },

    async isBlocked(workspaceId, email) {
      return (await repository.findBlockedSenderByEmail(dependencies.db, workspaceId, email)) !== undefined
    },
  }
}
