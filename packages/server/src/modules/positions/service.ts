import { UNIQUE_VIOLATION, postgresErrorCode } from '../../lib/database.ts'
import type { Database } from '../../lib/database.ts'
import { AppError } from '../../lib/errors.ts'
import type { IdFactory } from '../../lib/ids.ts'
import { mapPage, readListWindow, toPage } from '../../lib/pagination.ts'
import type { ListQueryParameters, Page } from '../../lib/pagination.ts'
import type { BufferedEvents, Queryable, Transaction, TransactionScope } from '../../runtime/transaction.ts'
import type { ActivityAuthor, ActivityRecorder } from '../activities/recorder.ts'
import { describeLink, describeUnlink } from '../activities/wording.ts'
import { toEventActor } from '../../lib/actor.ts'
import type { Actor } from '../auth/actor.ts'
import { requireWorkspaceId } from '../auth/actor.ts'
import './events.ts'
import * as companyRepository from '../companies/repository.ts'
import * as personRepository from '../people/repository.ts'
import * as repository from './repository.ts'
import { DEFAULT_POSITION_SORT, POSITION_SORTS } from './repository.ts'
import type { PositionFilters, PositionRecord } from './repository.ts'

/**
 * Position: the person-to-company link, and the only place a job title lives.
 *
 * A bare company id on Person would force one title per person, which is wrong
 * for advisors, founders, and anyone mid-move.
 *
 * A pure dependent. It dies with either side through its foreign keys, and
 * nothing restricts on it, so deleting one is always allowed.
 */

export interface PositionsDependencies {
  readonly db: Database
  readonly transaction: TransactionScope
  readonly createId: IdFactory
  readonly now: () => Date
  readonly recordActivity: ActivityRecorder
}

/** A position as the API returns one: the stored row minus the tenancy column. */
export type PositionView = Omit<PositionRecord, 'workspaceId'>

/** The two records a position joins. Both the create input and a stored row satisfy it. */
export interface PositionEnds {
  readonly personId: string
  readonly companyId: string
}

export interface CreatePositionInput extends PositionEnds {
  readonly title: string
}

/** Only the title can move. Repointing a link at a different person is a delete and a create. */
export interface UpdatePositionInput {
  readonly title?: string | undefined
}

export interface PositionsService {
  list(
    actor: Actor,
    filters: PositionFilters,
    query: ListQueryParameters,
  ): Promise<Page<PositionView>>
  get(actor: Actor, id: string): Promise<PositionView>
  create(actor: Actor, input: CreatePositionInput): Promise<PositionView>
  update(actor: Actor, id: string, changes: UpdatePositionInput): Promise<PositionView>
  remove(actor: Actor, id: string): Promise<void>
}

function toView(record: PositionRecord): PositionView {
  const { workspaceId: _workspaceId, ...view } = record

  return view
}

function duplicatePosition(): AppError {
  return AppError.conflict('That person already holds that title at that company', [
    { field: 'title', message: 'Already held at this company' },
  ])
}

export function createPositionsService(dependencies: PositionsDependencies): PositionsService {
  async function require(workspaceId: string, id: string): Promise<PositionRecord> {
    const position = await repository.findPosition(dependencies.db, workspaceId, id)

    if (position === undefined) {
      throw AppError.notFound('Position not found')
    }

    return position
  }

  /**
   * Both ends must be in the caller's workspace.
   *
   * The foreign keys alone would let a request link to a record in another
   * workspace, because they are global. Checking here is what makes the tenancy
   * boundary hold, and a record on the far side of it reports as missing rather
   * than as forbidden.
   *
   * @returns Both names. The link activity names the far side on each end's
   *   timeline, and re-reading two rows that were just read to say so would be
   *   two queries spent on something already in hand.
   */
  async function requireEnds(
    workspaceId: string,
    input: PositionEnds,
  ): Promise<{ personName: string; companyName: string }> {
    const person = await personRepository.findPerson(dependencies.db, workspaceId, input.personId)

    if (person === undefined) {
      throw AppError.notFound('Person not found')
    }

    const company = await companyRepository.findCompany(
      dependencies.db,
      workspaceId,
      input.companyId,
    )

    if (company === undefined) {
      throw AppError.notFound('Company not found')
    }

    return { personName: person.name, companyName: company.name }
  }

  /**
   * Titles a blank Position. A unique violation means a concurrent create holds
   * that title already, which is a duplicate. An `undefined` means a concurrent
   * create titled the blank first, so the caller inserts a new row instead.
   */
  async function fillBlank(
    db: Queryable,
    workspaceId: string,
    blankId: string,
    title: string,
  ): Promise<PositionRecord | undefined> {
    try {
      return await repository.fillBlankPosition(db, workspaceId, blankId, {
        title,
        updatedAt: dependencies.now(),
      })
    } catch (error: unknown) {
      if (postgresErrorCode(error) === UNIQUE_VIOLATION) {
        throw duplicatePosition()
      }

      throw error
    }
  }

  return {
    async list(actor, filters, query) {
      const workspaceId = requireWorkspaceId(actor)
      const window = readListWindow(query, POSITION_SORTS, DEFAULT_POSITION_SORT)
      const rows = await repository.listPositions(dependencies.db, workspaceId, filters, window)

      return mapPage(toPage(rows, window, (position) => position.id), toView)
    },

    async get(actor, id) {
      return toView(await require(requireWorkspaceId(actor), id))
    },

    async create(actor, input) {
      const workspaceId = requireWorkspaceId(actor)
      const ends = await requireEnds(workspaceId, input)
      const id = dependencies.createId('position')

      return dependencies.transaction(async ({ tx, events }) => {
        const held = await repository.listPositionsAt(tx, workspaceId, input.personId, input.companyId)
        const blank = held.find((position) => position.title === '')

        // A repeated blank create has nothing to write: the link is already there.
        if (blank !== undefined && input.title === '') {
          return toView(blank)
        }

        if (held.some((position) => position.title === input.title)) {
          throw duplicatePosition()
        }

        // The email-domain match leaves a blank link. The first real title fills
        // it, so the same job is not held on the company page twice.
        const filled =
          blank === undefined ? undefined : await fillBlank(tx, workspaceId, blank.id, input.title)

        if (filled !== undefined) {
          events.emit('positions.position.updated', { type: 'position', id: filled.id }, { changed: ['title'] })

          return toView(filled)
        }

        let created: PositionRecord

        try {
          created = await repository.insertPosition(tx, {
            id,
            workspaceId,
            personId: input.personId,
            companyId: input.companyId,
            title: input.title,
          })
        } catch (error: unknown) {
          if (postgresErrorCode(error) === UNIQUE_VIOLATION) {
            throw duplicatePosition()
          }

          throw error
        }

        // Both ends. A position is the link itself and has no timeline of its
        // own, so the event that matters is "this person is now at that
        // company", which is news on each of their pages.
        await dependencies.recordActivity(tx, workspaceId, actor, {
          targetType: 'person',
          targetId: input.personId,
          kind: 'linked',
          ...describeLink('company', ends.companyName),
          subject: { type: 'company', id: input.companyId },
        })
        await dependencies.recordActivity(tx, workspaceId, actor, {
          targetType: 'company',
          targetId: input.companyId,
          kind: 'linked',
          ...describeLink('person', ends.personName),
          subject: { type: 'person', id: input.personId },
        })

        events.emit('positions.position.created', { type: 'position', id: created.id }, {})

        return toView(created)
      }, { workspaceId, actor: toEventActor(actor) })
    },

    async update(actor, id, changes) {
      const workspaceId = requireWorkspaceId(actor)
      const existing = await require(workspaceId, id)

      if (changes.title === undefined || changes.title === existing.title) {
        return toView(existing)
      }

      const title = changes.title

      return dependencies.transaction(async ({ tx, events }) => {
        let updated: PositionRecord | undefined

        try {
          updated = await repository.updatePosition(tx, workspaceId, id, {
            title,
            updatedAt: dependencies.now(),
          })
        } catch (error: unknown) {
          if (postgresErrorCode(error) === UNIQUE_VIOLATION) {
            throw duplicatePosition()
          }

          throw error
        }

        if (updated === undefined) {
          throw AppError.notFound('Position not found')
        }

        events.emit('positions.position.updated', { type: 'position', id }, { changed: ['title'] })

        return toView(updated)
      }, { workspaceId, actor: toEventActor(actor) })
    },

    async remove(actor, id) {
      const workspaceId = requireWorkspaceId(actor)

      await dependencies.transaction(async ({ tx, events }) => {
        await deletePositionInTransaction(
          tx,
          events,
          dependencies.recordActivity,
          actor,
          workspaceId,
          id,
        )
      }, { workspaceId, actor: toEventActor(actor) })
    },
  }
}

/**
 * The position delete, on the caller's transaction.
 *
 * `remove` runs it in a transaction of its own. Another module that must
 * delete a position as part of a larger write, such as marking a form
 * submission as spam, runs it on its transaction, so the unlink activities and
 * the `positions.position.deleted` event are the same as for a delete over the
 * API. The caller checks the scope.
 *
 * @param author Who the unlink activities name.
 * @throws AppError 404 when the position, or either of its ends, is not in the
 *   workspace.
 */
export async function deletePositionInTransaction(
  tx: Transaction,
  events: BufferedEvents,
  recordActivity: ActivityRecorder,
  author: ActivityAuthor,
  workspaceId: string,
  id: string,
): Promise<void> {
  const position = await repository.findPosition(tx, workspaceId, id)

  if (position === undefined) {
    throw AppError.notFound('Position not found')
  }

  const person = await personRepository.findPerson(tx, workspaceId, position.personId)
  const company = await companyRepository.findCompany(tx, workspaceId, position.companyId)

  if (person === undefined) {
    throw AppError.notFound('Person not found')
  }

  if (company === undefined) {
    throw AppError.notFound('Company not found')
  }

  await repository.deletePosition(tx, workspaceId, id)

  // Both ends, mirroring the link. Only this route files the unlink: the
  // foreign keys take positions with either end, and that path never
  // reaches a service.
  await recordActivity(tx, workspaceId, author, {
    targetType: 'person',
    targetId: position.personId,
    kind: 'unlinked',
    ...describeUnlink('company', company.name),
    subject: { type: 'company', id: position.companyId },
  })
  await recordActivity(tx, workspaceId, author, {
    targetType: 'company',
    targetId: position.companyId,
    kind: 'unlinked',
    ...describeUnlink('person', person.name),
    subject: { type: 'person', id: position.personId },
  })

  events.emit('positions.position.deleted', { type: 'position', id }, {})
}
