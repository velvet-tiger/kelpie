import type { BulkActionTargetType, CustomFieldValue, CustomFieldWireValue, PipelineKind } from '@kelpie/schemas'
import { and, eq, inArray } from 'drizzle-orm'
import { z } from 'zod'

import type { Actor } from '../lib/actor.ts'
import { requireWorkspaceId } from '../lib/actor.ts'
import { AppError } from '../lib/errors.ts'
import { MAX_FILTER_IDS } from '../lib/http.ts'
import { MAX_SHORT_TEXT_LENGTH } from '../lib/fieldLimits.ts'
import { MAX_PAGE_SIZE } from '../lib/pagination.ts'
import type { ListQueryParameters, Page } from '../lib/pagination.ts'
import type {
  BulkActionDefinition,
  BulkCustomFieldsCapability,
  BulkOwnerCapability,
  BulkRecordOutcome,
  BulkTagsCapability,
} from '../runtime/bulkActions.ts'
import type { Queryable } from '../runtime/transaction.ts'
import { decisions } from './decisions/schema.ts'
import * as pipelineRepository from './pipelines/repository.ts'
import { planItems } from './plans/schema.ts'
import { isRecordTargetType, missingTargets, resolveTargetNames } from './recordTargets.ts'
import * as workspaceRepository from './workspace/repository.ts'

/**
 * Pieces each record module uses to register its bulk-action target
 * (`runtime/bulkActions.ts`). The module still writes its own filter schema
 * and passes its own service: these only save every module the same paging
 * loop and the same two capability adapters.
 */

/** A repeatable id filter on the wire, as `?company_id=` takes on a list `GET`. */
export const bulkIdFilter = z.array(z.string().min(1)).min(1).max(MAX_FILTER_IDS)

/** `q`, the free-text filter every list takes. */
export const bulkTermFilter = z.string().max(MAX_SHORT_TEXT_LENGTH)

/** A repeatable enum filter, as `?status=` takes on a list `GET`. */
export function bulkEnumFilter<const Value extends string>(
  values: readonly [Value, ...Value[]],
): z.ZodArray<z.ZodEnum<{ [K in Value]: K }>> {
  return z.array(z.enum(values)).min(1).max(values.length)
}

/**
 * The ids a list answers for a filter, page by page, leaving out `except`,
 * until there are `limit` of them or the list ends.
 *
 * Through the module's own `list`, not a query of its own, so a filter
 * selection holds exactly the records the list page shows for that filter.
 * The exceptions are dropped while paging, so they never take room under
 * the limit, and the paging stops as soon as the limit is reached.
 */
export async function collectListIds(
  listPage: (query: ListQueryParameters) => Promise<Page<{ readonly id: string }>>,
  limit: number,
  except: ReadonlySet<string>,
): Promise<readonly string[]> {
  const ids = new Set<string>()
  let cursor: string | undefined

  while (ids.size < limit) {
    const page = await listPage({
      limit: String(Math.min(MAX_PAGE_SIZE, limit - ids.size)),
      ...(cursor === undefined ? {} : { cursor }),
    })

    for (const item of page.items) {
      if (ids.size < limit && !except.has(item.id)) ids.add(item.id)
    }

    if (page.nextCursor === null) {
      break
    }

    cursor = page.nextCursor
  }

  return [...ids]
}

/** Which of `ids` are records of `targetType` in the actor's workspace. One query. */
export async function existingTargetIds(
  db: Queryable,
  actor: Actor,
  targetType: BulkActionTargetType,
  ids: readonly string[],
): Promise<ReadonlySet<string>> {
  const workspaceId = requireWorkspaceId(actor)

  if (ids.length === 0) {
    return new Set()
  }

  if (isRecordTargetType(targetType)) {
    const missing = new Set(await missingTargets(db, workspaceId, targetType, ids))

    return new Set(ids.filter((id) => !missing.has(id)))
  }

  const table = targetType === 'decision' ? decisions : planItems
  const rows = await db
    .select({ id: table.id })
    .from(table)
    .where(and(eq(table.workspaceId, workspaceId), inArray(table.id, [...ids])))

  return new Set(rows.map((row) => row.id))
}

/**
 * A display name for each of `ids`, for a failure report. Record types read
 * through `resolveTargetNames`; a Plan item is its title. A Decision has no
 * short name (its body is prose), so it gets none.
 */
export async function targetNames(
  db: Queryable,
  actor: Actor,
  targetType: BulkActionTargetType,
  ids: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  const workspaceId = requireWorkspaceId(actor)

  if (ids.length === 0 || targetType === 'decision') {
    return new Map()
  }

  if (isRecordTargetType(targetType)) {
    const names = await resolveTargetNames(
      db,
      workspaceId,
      ids.map((targetId) => ({ targetType, targetId })),
    )

    return new Map(
      ids.flatMap((id): [string, string][] => {
        const name = names.get(`${targetType}:${id}`)

        return name === undefined ? [] : [[id, name]]
      }),
    )
  }

  const rows = await db
    .select({ id: planItems.id, title: planItems.title })
    .from(planItems)
    .where(and(eq(planItems.workspaceId, workspaceId), inArray(planItems.id, [...ids])))

  return new Map(rows.map((row) => [row.id, row.title]))
}

/** A service whose records carry `tags`, read with `get` and written with `update`. */
interface TaggedService {
  get(actor: Actor, id: string): Promise<{ readonly tags: readonly string[] }>
  update(actor: Actor, id: string, changes: { readonly tags: readonly string[] }): Promise<unknown>
}

export function tagsThrough(service: TaggedService): BulkTagsCapability {
  return {
    read: async (actor, id) => (await service.get(actor, id)).tags,
    write: async (actor, id, tags) => {
      await service.update(actor, id, { tags })
    },
  }
}

/** A service whose records carry `ownerId`, read with `get` and written with `update`. */
interface OwnedService {
  get(actor: Actor, id: string): Promise<{ readonly ownerId: string | null | undefined }>
  update(actor: Actor, id: string, changes: { readonly ownerId: string | null }): Promise<unknown>
}

export function ownerThrough(service: OwnedService): BulkOwnerCapability {
  return {
    read: async (actor, id) => (await service.get(actor, id)).ownerId ?? null,
    write: async (actor, id, ownerId) => {
      await service.update(actor, id, { ownerId })
    },
  }
}

/** A service whose records carry custom field values, read with `get` and merged with `update`. */
interface CustomFieldService {
  get(actor: Actor, id: string): Promise<{ readonly customFields: Readonly<Record<string, CustomFieldValue>> }>
  update(
    actor: Actor,
    id: string,
    changes: { readonly customFields: Readonly<Record<string, CustomFieldWireValue | null>> },
  ): Promise<unknown>
}

/**
 * One key at a time, through the service's merge `PATCH`, so the value is
 * checked against the definition and the change is filed as a single edit is.
 */
export function customFieldsThrough(service: CustomFieldService): BulkCustomFieldsCapability {
  return {
    read: async (actor, id) => (await service.get(actor, id)).customFields,
    write: async (actor, id, key, value) => {
      await service.update(actor, id, { customFields: { [key]: value } })
    },
  }
}

const UNCHANGED: BulkRecordOutcome = { result: 'skipped', reason: 'unchanged' }

/** What a module states to get an action that sets fields on one type of record. */
export interface SetFieldActionSpec<Params, View> {
  readonly key: string
  readonly label: string
  readonly targetType: BulkActionTargetType
  /** Built from the type's own update body, so the wire and the action cannot drift. */
  readonly params: z.ZodType<Params>
  readonly destructive?: boolean
  readonly refuses?: (actor: Actor) => string | null
  readonly check?: (actor: Actor, params: Params) => Promise<void>
  /** The record as the service answers it. */
  readonly get: (actor: Actor, id: string) => Promise<View>
  /** True when the record already holds what the params ask for. */
  readonly isSet: (view: View, params: Params) => boolean
  /** The change, through the service's own update or action. */
  readonly write: (actor: Actor, id: string, params: Params) => Promise<unknown>
}

/**
 * An action that changes fields of one record type through its service.
 * A record that already holds the value is `skipped`, so a rerun changes
 * nothing twice. A record that is gone answers the service's `not_found`,
 * which the runner counts as skipped once it sees the record is gone.
 */
export function setFieldAction<Params, View>(spec: SetFieldActionSpec<Params, View>): BulkActionDefinition<Params> {
  const check = spec.check

  return {
    key: spec.key,
    label: spec.label,
    targetTypes: [spec.targetType],
    params: spec.params,
    scope: 'write',
    destructive: spec.destructive ?? false,
    ...(spec.refuses === undefined ? {} : { refuses: spec.refuses }),
    ...(check === undefined ? {} : { check: (actor: Actor, _targetType: BulkActionTargetType, params: Params) => check(actor, params) }),
    run: async (actor, _targetType, recordId, params) => {
      if (spec.isSet(await spec.get(actor, recordId), params)) return UNCHANGED

      await spec.write(actor, recordId, params)
      return { result: 'succeeded' }
    },
  }
}

/**
 * Finds a stage of one pipeline, so a stage move names a bad stage once at
 * create, not once per record.
 *
 * @throws AppError 404 when no such stage is in the workspace, 422 when it
 *   belongs to another pipeline. The wording a single stage move uses.
 */
export async function requirePipelineStage(
  db: Queryable,
  actor: Actor,
  kind: PipelineKind,
  stageId: string,
): Promise<pipelineRepository.PipelineStageRecord> {
  const stage = await pipelineRepository.findStage(db, requireWorkspaceId(actor), stageId)

  if (stage === undefined) {
    throw AppError.notFound('Pipeline stage not found')
  }

  if (stage.kind !== kind) {
    throw AppError.validationFailed(`That stage is not part of the ${kind} pipeline`, [
      { field: 'stage_id', message: `It belongs to the ${stage.kind} pipeline` },
    ])
  }

  return stage
}

/**
 * The pipeline's first stage with this slug, for an action named after a
 * seeded stage ("passed", "closed"). Stages are the workspace's to rename,
 * so a pipeline without one answers 422 at create.
 */
export async function requireStageWithSlug(
  db: Queryable,
  actor: Actor,
  kind: PipelineKind,
  slug: string,
): Promise<pipelineRepository.PipelineStageRecord> {
  const stages = await pipelineRepository.listStagesOfKind(db, requireWorkspaceId(actor), kind)
  const stage = stages.find((row) => row.slug === slug)

  if (stage === undefined) {
    throw AppError.validationFailed(`The ${kind} pipeline has no "${slug}" stage`, [
      { field: 'stage', message: `Add a stage with the slug "${slug}"` },
    ])
  }

  return stage
}

/** The pipeline's first closed stage, where a single close or a conversion puts a record. */
export async function requireFirstClosedStage(
  db: Queryable,
  actor: Actor,
  kind: PipelineKind,
): Promise<pipelineRepository.PipelineStageRecord> {
  const stages = await pipelineRepository.listStagesOfKind(db, requireWorkspaceId(actor), kind)
  const stage = stages.find((row) => !row.open)

  if (stage === undefined) {
    throw AppError.validationFailed(`The ${kind} pipeline has no closed stage`, [
      { field: 'stage', message: 'Add a stage that is not open' },
    ])
  }

  return stage
}

/** @throws AppError 404 when `memberId` is not a member of the actor's workspace. */
export async function requireTeamMember(db: Queryable, actor: Actor, memberId: string | null): Promise<void> {
  if (memberId === null) return

  const member = await workspaceRepository.findMember(db, requireWorkspaceId(actor), memberId)
  if (member === undefined) throw AppError.notFound('Team member not found')
}

/** What a pipeline module states to get its "move to stage" action. */
export interface StageMoveSpec {
  readonly db: Queryable
  readonly key: string
  readonly targetType: BulkActionTargetType
  readonly kind: PipelineKind
  readonly params: z.ZodType<{ readonly stage_id: string }>
  readonly get: (actor: Actor, id: string) => Promise<{ readonly stageId: string }>
  readonly write: (actor: Actor, id: string, stageId: string) => Promise<unknown>
}

/** Moves records to one stage of their own pipeline, won and lost included. */
export function stageMoveAction(spec: StageMoveSpec): BulkActionDefinition<{ readonly stage_id: string }> {
  return setFieldAction({
    key: spec.key,
    label: 'Move to stage',
    targetType: spec.targetType,
    params: spec.params,
    check: async (actor, params) => {
      await requirePipelineStage(spec.db, actor, spec.kind, params.stage_id)
    },
    get: spec.get,
    isSet: (view, params) => view.stageId === params.stage_id,
    write: (actor, id, params) => spec.write(actor, id, params.stage_id),
  })
}
