import type { BulkActionTargetType } from '@kelpie/schemas'
import { and, eq, inArray } from 'drizzle-orm'
import { z } from 'zod'

import type { Actor } from '../lib/actor.ts'
import { requireWorkspaceId } from '../lib/actor.ts'
import { MAX_FILTER_IDS } from '../lib/http.ts'
import { MAX_SHORT_TEXT_LENGTH } from '../lib/fieldLimits.ts'
import { MAX_PAGE_SIZE } from '../lib/pagination.ts'
import type { ListQueryParameters, Page } from '../lib/pagination.ts'
import type { BulkOwnerCapability, BulkTagsCapability } from '../runtime/bulkActions.ts'
import type { Queryable } from '../runtime/transaction.ts'
import { decisions } from './decisions/schema.ts'
import { planItems } from './plans/schema.ts'
import { isRecordTargetType, missingTargets, resolveTargetNames } from './recordTargets.ts'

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
 * The ids a list answers for a filter, page by page, until there are `limit`
 * of them or the list ends.
 *
 * Through the module's own `list`, not a query of its own, so a filter
 * selection holds exactly the records the list page shows for that filter.
 */
export async function collectListIds(
  listPage: (query: ListQueryParameters) => Promise<Page<{ readonly id: string }>>,
  limit: number,
): Promise<readonly string[]> {
  const ids: string[] = []
  let cursor: string | undefined

  while (ids.length < limit) {
    const page = await listPage({
      limit: String(Math.min(MAX_PAGE_SIZE, limit - ids.length)),
      ...(cursor === undefined ? {} : { cursor }),
    })

    ids.push(...page.items.map((item) => item.id))

    if (page.nextCursor === null) {
      break
    }

    cursor = page.nextCursor
  }

  return ids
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
