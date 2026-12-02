import { RECORD_TARGET_TYPES } from '@kelpie/schemas'
import type { BulkActionTargetType } from '@kelpie/schemas'
import { z } from 'zod'

import type { Actor } from '../../lib/actor.ts'
import { requireWorkspaceId, toEventActor } from '../../lib/actor.ts'
import type { Database } from '../../lib/database.ts'
import { AppError } from '../../lib/errors.ts'
import { MAX_TAG_LENGTH, MAX_TAGS } from '../../lib/fieldLimits.ts'
import type { IdFactory } from '../../lib/ids.ts'
import type { BulkActionRegistry, BulkActionTarget, BulkRecordOutcome } from '../../runtime/bulkActions.ts'
import type { TransactionScope } from '../../runtime/transaction.ts'
import { addListMemberByTarget, removeListMemberByTarget } from '../lists/index.ts'
import * as listsRepository from '../lists/repository.ts'
import { typeMismatch } from '../lists/service.ts'
import { isRecordTargetType } from '../recordTargets.ts'
import * as workspaceRepository from '../workspace/repository.ts'

/**
 * Core's default actions: delete, list membership, tags and owner. Each
 * applies to the types whose target offers what it needs, and calls the
 * owning module through that target, so the rules, events and activities are
 * those of a single change.
 *
 * Every `run` is safe to repeat. A record already in the state the action
 * asks for is `skipped`, and so is a record that no longer exists, so a job
 * the queue restarts in the middle of a batch changes nothing twice.
 */

export interface DefaultActionDependencies {
  readonly db: Database
  readonly transaction: TransactionScope
  readonly createId: IdFactory
  readonly registry: BulkActionRegistry
}

const NOT_FOUND: BulkRecordOutcome = { result: 'skipped', reason: 'not_found' }
const SUCCEEDED: BulkRecordOutcome = { result: 'succeeded' }

const TAGGED_TYPES: readonly BulkActionTargetType[] = [
  'person',
  'company',
  'deal',
  'opportunity',
  'partnership',
  'raise',
  'enquiry',
  'event',
]

const OWNED_TYPES: readonly BulkActionTargetType[] = ['deal', 'opportunity', 'partnership', 'raise', 'enquiry', 'event']

/** Runs `step`, answering `not_found` when the record went away since the job was created. */
async function unlessGone(step: () => Promise<BulkRecordOutcome>): Promise<BulkRecordOutcome> {
  try {
    return await step()
  } catch (error: unknown) {
    if (error instanceof AppError && error.code === 'not_found') {
      return NOT_FOUND
    }

    throw error
  }
}

function targetOf(registry: BulkActionRegistry, targetType: BulkActionTargetType): BulkActionTarget {
  const target = registry.findTarget(targetType)

  if (target === undefined) {
    throw new Error(`no bulk-action target is registered for "${targetType}"`)
  }

  return target
}

const tagsParams = z.strictObject({
  tags: z.array(z.string().trim().min(1).max(MAX_TAG_LENGTH)).min(1).max(MAX_TAGS),
})

function registerTagActions(registry: BulkActionRegistry): void {
  registry.action({
    key: 'core.add_tags',
    label: 'Add tags',
    targetTypes: TAGGED_TYPES,
    params: tagsParams,
    scope: 'write',
    destructive: false,
    appliesTo: (target) => target.capabilities.tags !== undefined,
    run: (actor, targetType, recordId, params) =>
      unlessGone(async () => {
        const tags = targetOf(registry, targetType).capabilities.tags
        if (tags === undefined) throw new Error(`"${targetType}" has no tags`)

        const current = await tags.read(actor, recordId)
        const missing = [...new Set(params.tags)].filter((tag) => !current.includes(tag))
        if (missing.length === 0) return { result: 'skipped', reason: 'already_tagged' }

        if (current.length + missing.length > MAX_TAGS) {
          throw AppError.validationFailed(`A record holds at most ${String(MAX_TAGS)} tags`, [
            { field: 'tags', message: `It has ${String(current.length)} already` },
          ])
        }

        await tags.write(actor, recordId, [...current, ...missing])
        return SUCCEEDED
      }),
  })

  registry.action({
    key: 'core.remove_tags',
    label: 'Remove tags',
    targetTypes: TAGGED_TYPES,
    params: tagsParams,
    scope: 'write',
    destructive: false,
    appliesTo: (target) => target.capabilities.tags !== undefined,
    run: (actor, targetType, recordId, params) =>
      unlessGone(async () => {
        const tags = targetOf(registry, targetType).capabilities.tags
        if (tags === undefined) throw new Error(`"${targetType}" has no tags`)

        const current = await tags.read(actor, recordId)
        const kept = current.filter((tag) => !params.tags.includes(tag))
        if (kept.length === current.length) return { result: 'skipped', reason: 'not_tagged' }

        await tags.write(actor, recordId, kept)
        return SUCCEEDED
      }),
  })
}

function registerOwnerAction(dependencies: DefaultActionDependencies): void {
  const { registry } = dependencies

  registry.action({
    key: 'core.set_owner',
    label: 'Change owner',
    targetTypes: OWNED_TYPES,
    params: z.strictObject({ owner_id: z.string().min(1).nullable() }),
    scope: 'write',
    destructive: false,
    appliesTo: (target) => target.capabilities.owner !== undefined,
    // Checked once here so a bad id is one 404 at create, not a failure per record.
    check: async (actor, _targetType, params) => {
      if (params.owner_id === null) return

      const member = await workspaceRepository.findMember(dependencies.db, requireWorkspaceId(actor), params.owner_id)
      if (member === undefined) throw AppError.notFound('Team member not found')
    },
    run: (actor, targetType, recordId, params) =>
      unlessGone(async () => {
        const owner = targetOf(registry, targetType).capabilities.owner
        if (owner === undefined) throw new Error(`"${targetType}" has no owner`)

        if ((await owner.read(actor, recordId)) === params.owner_id) {
          return { result: 'skipped', reason: 'unchanged' }
        }

        await owner.write(actor, recordId, params.owner_id)
        return SUCCEEDED
      }),
  })
}

function registerDeleteAction(registry: BulkActionRegistry): void {
  registry.action({
    key: 'core.delete',
    label: 'Delete',
    targetTypes: [...RECORD_TARGET_TYPES, 'decision', 'plan_item'],
    params: z.strictObject({}),
    scope: 'delete',
    destructive: true,
    appliesTo: (target) => target.capabilities.remove !== undefined,
    // A `409` (still referenced) is not caught: the job records it as a failure.
    run: (actor, targetType, recordId) =>
      unlessGone(async () => {
        const remove = targetOf(registry, targetType).capabilities.remove
        if (remove === undefined) throw new Error(`"${targetType}" cannot be removed`)

        await remove(actor, recordId)
        return SUCCEEDED
      }),
  })
}

const listParams = z.strictObject({ list_id: z.string().min(1) })

/**
 * A list holds one type, so the list must be of the job's type. Checked at
 * create, so a wrong list is one `422`, not a failure per record.
 */
async function checkList(db: Database, actor: Actor, targetType: BulkActionTargetType, listId: string): Promise<void> {
  const list = await listsRepository.findList(db, requireWorkspaceId(actor), listId)
  if (list === undefined) throw AppError.notFound('List not found')

  if (!isRecordTargetType(targetType) || !isRecordTargetType(list.targetType)) {
    throw new Error(`a list cannot hold "${targetType}"`)
  }

  if (list.targetType !== targetType) throw typeMismatch(list.targetType, targetType)
}

function registerListActions(dependencies: DefaultActionDependencies): void {
  const { registry } = dependencies

  registry.action({
    key: 'core.add_to_list',
    label: 'Add to list',
    targetTypes: RECORD_TARGET_TYPES,
    params: listParams,
    scope: 'write',
    // Changing membership is a write to the list as well as to the record.
    extraScopes: ['lists:write'],
    destructive: false,
    check: (actor, targetType, params) => checkList(dependencies.db, actor, targetType, params.list_id),
    run: async (actor, targetType, recordId, params) => {
      if (!isRecordTargetType(targetType)) throw new Error(`a list cannot hold "${targetType}"`)

      const exists = await targetOf(registry, targetType).existingIds(actor, [recordId])
      if (!exists.has(recordId)) return NOT_FOUND

      const added = await addListMemberByTarget(dependencies, {
        workspaceId: requireWorkspaceId(actor),
        listId: params.list_id,
        targetType,
        targetId: recordId,
        actor: toEventActor(actor),
      })

      return added ? SUCCEEDED : { result: 'skipped', reason: 'already_on_list' }
    },
  })

  registry.action({
    key: 'core.remove_from_list',
    label: 'Remove from list',
    targetTypes: RECORD_TARGET_TYPES,
    params: listParams,
    scope: 'write',
    // Changing membership is a write to the list as well as to the record.
    extraScopes: ['lists:write'],
    destructive: false,
    check: (actor, targetType, params) => checkList(dependencies.db, actor, targetType, params.list_id),
    run: async (actor, targetType, recordId, params) => {
      if (!isRecordTargetType(targetType)) throw new Error(`a list cannot hold "${targetType}"`)

      const removed = await removeListMemberByTarget(dependencies, {
        workspaceId: requireWorkspaceId(actor),
        listId: params.list_id,
        targetType,
        targetId: recordId,
        actor: toEventActor(actor),
      })

      return removed ? SUCCEEDED : { result: 'skipped', reason: 'not_on_list' }
    },
  })
}

export function registerDefaultActions(dependencies: DefaultActionDependencies): void {
  registerDeleteAction(dependencies.registry)
  registerListActions(dependencies)
  registerTagActions(dependencies.registry)
  registerOwnerAction(dependencies)
}
