import type {
  API_KEY_OBJECT_DATA_RESOURCES,
  ApiKeyGranularScope,
  BulkActionTargetType,
  CustomFieldValue,
  CustomFieldWireValue,
  MemberRole,
} from '@kelpie/schemas'
import type { ZodType } from 'zod'

import type { Actor } from '../lib/actor.ts'
import { AppError, toErrorDetails } from '../lib/errors.ts'
import { ModuleBootError } from './order.ts'

/**
 * The bulk-action registry: what record types a bulk job can run on, and what
 * it can do to them.
 *
 * Two kinds of registration. A record module registers a **target** for its
 * type: how a filter selection resolves to ids, which ids exist, and the
 * default capabilities (remove, tags, owner) as calls into its own service.
 * Any module registers an **action**: a namespaced key, a params schema, the
 * scope it needs, and a `run` that changes one record. The `bulk-actions`
 * module reads both at run time to answer the catalog and run jobs.
 *
 * The registry checks nothing about the caller. Scope, role and the module
 * switch are checked once when a job is created, and the owning service checks
 * again for each record, because `run` goes through it.
 */

/** A resource that holds records, so has a write and a delete scope. */
export type BulkActionResource = (typeof API_KEY_OBJECT_DATA_RESOURCES)[number]

/**
 * Which of the target resource's scopes an action needs. `read` is for an
 * action that changes no record of the type, such as an export.
 */
export type BulkActionScope = 'read' | 'write' | 'delete'

/**
 * What one record came to. A failure is not an outcome: `run` throws the
 * `AppError` the single-record call would give, and the job records it.
 */
export type BulkRecordOutcome =
  | { readonly result: 'succeeded' }
  | { readonly result: 'skipped'; readonly reason: string }

/**
 * What the job knows that one record's run may need. Generic on purpose:
 * an action reads the fields it needs and ignores the rest.
 */
export interface BulkRunContext {
  /**
   * When the job was created: when the caller chose these records. An
   * action that must not act on a record changed since then compares with it.
   */
  readonly jobCreatedAt: Date
}

/** The record's tags, read and written through the owning service. */
export interface BulkTagsCapability {
  read(actor: Actor, id: string): Promise<readonly string[]>
  write(actor: Actor, id: string, tags: readonly string[]): Promise<void>
}

/** The record's owner (a workspace member id), read and written through the owning service. */
export interface BulkOwnerCapability {
  read(actor: Actor, id: string): Promise<string | null>
  write(actor: Actor, id: string, ownerId: string | null): Promise<void>
}

/** The record's custom field values, read and written through the owning service. */
export interface BulkCustomFieldsCapability {
  /** The stored values, keyed by definition key. */
  read(actor: Actor, id: string): Promise<Readonly<Record<string, CustomFieldValue>>>
  /** Sets or, with null, clears one key, through the service's own update. */
  write(actor: Actor, id: string, key: string, value: CustomFieldWireValue | null): Promise<void>
}

/**
 * What core's default actions need from a type. A type without one of these
 * does not offer the matching action. Each is a call into the owning
 * service, so a bulk change runs the same rules, events and activities as a
 * single one.
 */
export interface BulkTargetCapabilities {
  /** Deletes one record. Throws the service's `404` or `409` as a single delete does. */
  readonly remove?: (actor: Actor, id: string) => Promise<void>
  readonly tags?: BulkTagsCapability
  readonly owner?: BulkOwnerCapability
  readonly customFields?: BulkCustomFieldsCapability
}

export interface BulkActionTargetDefinition<Filter> {
  readonly targetType: BulkActionTargetType
  /** The resource whose `read`, `write` and `delete` scopes guard this type. */
  readonly resource: BulkActionResource
  /**
   * The filter a selection may give, with the same snake_case keys as the
   * type's list `GET`. Make it strict: an unknown key is a `422`.
   */
  readonly filter: ZodType<Filter>
  /**
   * The ids of the records matching `filter`, less those in `except`, at
   * most `limit` of them, in the list's default order. Read through the
   * module's own list, so a filter selects exactly what the list page shows.
   * `collectListIds` does the paging.
   */
  readonly listIds: (
    actor: Actor,
    filter: Filter,
    limit: number,
    except: ReadonlySet<string>,
  ) => Promise<readonly string[]>
  /** Which of `ids` are records of this type in the actor's workspace. */
  readonly existingIds: (actor: Actor, ids: readonly string[]) => Promise<ReadonlySet<string>>
  /**
   * A display name for each of `ids` that has one. Optional: a type without
   * a cheap name reports its failures with `record_name: null`.
   */
  readonly recordNames?: (actor: Actor, ids: readonly string[]) => Promise<ReadonlyMap<string, string>>
  readonly capabilities?: BulkTargetCapabilities
}

/** A target as the registry holds it. */
export interface BulkActionTarget {
  readonly targetType: BulkActionTargetType
  readonly resource: BulkActionResource
  /** The module that registered it, for the module switch. */
  readonly moduleId: string
  readonly structural: boolean
  /**
   * The ids matching a filter as the caller sent it.
   *
   * @throws AppError 422 when the filter does not parse.
   */
  matchingIds(actor: Actor, rawFilter: unknown, limit: number, except: ReadonlySet<string>): Promise<readonly string[]>
  existingIds(actor: Actor, ids: readonly string[]): Promise<ReadonlySet<string>>
  recordNames(actor: Actor, ids: readonly string[]): Promise<ReadonlyMap<string, string>>
  readonly capabilities: BulkTargetCapabilities
}

export interface BulkActionDefinition<Params> {
  /** Namespaced by module: `core.delete`, `slack.post`. Two registrations of one key fail boot. */
  readonly key: string
  readonly label: string
  /** The types it may run on. A type with no registered target is left out at run time. */
  readonly targetTypes: readonly BulkActionTargetType[]
  readonly params: ZodType<Params>
  readonly scope: BulkActionScope
  /**
   * Scopes the action needs besides the target's own, such as `lists:write`
   * for a change of list membership. Checked with `scope`, and hidden from
   * the catalog the same way.
   */
  readonly extraScopes?: readonly ApiKeyGranularScope[]
  /**
   * The lowest workspace role that may run it. Never lower than the role the
   * single-record call needs. Defaults to `member`.
   */
  readonly role?: MemberRole
  /** Shown with a confirmation in the UI. */
  readonly destructive: boolean
  /**
   * A rule on the caller that role and scopes cannot say, such as "only a
   * signed-in member". Answers why the caller may not run the action, or
   * null. Read with the role and scopes, so the catalog hides the action
   * and a create or a running job refuses it the same way.
   */
  readonly refuses?: (actor: Actor) => string | null
  /** Narrows `targetTypes` by what a target offers, such as a capability. */
  readonly appliesTo?: (target: BulkActionTarget) => boolean
  /**
   * Checks the params against the workspace before a job is accepted, such
   * as that a list exists and holds this type. Throw an `AppError`.
   */
  readonly check?: (actor: Actor, targetType: BulkActionTargetType, params: Params) => Promise<void>
  /**
   * A file the job's requester downloads once the job has finished, such as
   * the CSV of an export. Built at download time from the job's records, so
   * nothing is stored. The bulk-actions module checks the caller first: only
   * the requester, and only while they may still run the action.
   */
  readonly download?: BulkActionDownload<Params>
  /**
   * Runs the action on one record, through the owning service. Must be safe
   * to run again on a record it already changed: answer `skipped` then.
   * Must not decide on its own whether the actor may act; the service does.
   *
   * @throws AppError when the service refuses. The job records it as a failure.
   */
  readonly run: (
    actor: Actor,
    targetType: BulkActionTargetType,
    recordId: string,
    params: Params,
    context: BulkRunContext,
  ) => Promise<BulkRecordOutcome>
}

/** What an action's finished job offers to download. */
export interface BulkActionDownload<Params> {
  /** The file name the browser saves, such as `kelpie-people.csv`. */
  readonly fileName: (targetType: BulkActionTargetType) => string
  /** The `Content-Type` of the file. */
  readonly contentType: string
  /**
   * The file, a chunk at a time. Throws before the first chunk when the
   * owning service refuses the caller.
   */
  readonly stream: (
    actor: Actor,
    targetType: BulkActionTargetType,
    recordIds: readonly string[],
    params: Params,
  ) => AsyncGenerator<string>
}

/** An action as the registry holds it. Params arrive unparsed and are parsed on every call. */
export interface BulkAction {
  readonly key: string
  readonly label: string
  readonly targetTypes: readonly BulkActionTargetType[]
  readonly scope: BulkActionScope
  readonly extraScopes: readonly ApiKeyGranularScope[]
  readonly role: MemberRole
  readonly destructive: boolean
  readonly moduleId: string
  readonly structural: boolean
  /** For the catalog's JSON Schema. */
  readonly paramsSchema: ZodType
  appliesTo(target: BulkActionTarget): boolean
  /** Why the caller may not run it beyond role and scopes, or null. */
  refuses(actor: Actor): string | null
  /** @throws AppError 422 when the params fail the action's schema. */
  parseParams(rawParams: unknown): unknown
  check(actor: Actor, targetType: BulkActionTargetType, rawParams: unknown): Promise<void>
  /** Present when a finished job of this action offers a file. */
  readonly download: BulkActionDownload<unknown> | undefined
  run(
    actor: Actor,
    targetType: BulkActionTargetType,
    recordId: string,
    rawParams: unknown,
    context: BulkRunContext,
  ): Promise<BulkRecordOutcome>
}

export interface BulkActionRegistry {
  /** Registers this module's record type. Once per type across the assembly. */
  target<Filter>(definition: BulkActionTargetDefinition<Filter>): void
  /** Registers an action. Once per key across the assembly. */
  action<Params>(definition: BulkActionDefinition<Params>): void
  /** Every target, from every module. Complete only after registration: call at run time. */
  listTargets(): readonly BulkActionTarget[]
  findTarget(targetType: string): BulkActionTarget | undefined
  /** Every action, from every module. Complete only after registration: call at run time. */
  listActions(): readonly BulkAction[]
  findAction(key: string): BulkAction | undefined
}

/**
 * Every granular scope an action needs on a target: the target's read
 * scope, its write or delete scope (`people:delete`), then the action's
 * extra ones.
 */
export function bulkActionScopesFor(target: BulkActionTarget, action: BulkAction): readonly ApiKeyGranularScope[] {
  const read: ApiKeyGranularScope = `${target.resource}:read`

  // Read too, for every action: a selection reads the records, a preview
  // counts them, and the job lists them. A delete scope does not imply it.
  if (action.scope === 'read') return [read, ...action.extraScopes]

  const own: ApiKeyGranularScope = action.scope === 'delete' ? `${target.resource}:delete` : `${target.resource}:write`

  return [read, own, ...action.extraScopes]
}

/** `module.action`, lowercase, so a key says which module owns it. */
const ACTION_KEY = /^[a-z][a-z0-9-]*\.[a-z][a-z0-9_]*$/u

/** Every registration from every module, shared by the per-module registries. */
export interface BulkActionStore {
  readonly targets: Map<string, BulkActionTarget>
  readonly actions: Map<string, BulkAction>
}

export function createBulkActionStore(): BulkActionStore {
  return { targets: new Map(), actions: new Map() }
}

function parseOrRefuse<T>(schema: ZodType<T>, raw: unknown, what: string): T {
  const parsed = schema.safeParse(raw)

  if (!parsed.success) {
    throw AppError.validationFailed(`Invalid ${what}`, toErrorDetails(parsed.error.issues))
  }

  return parsed.data
}

function eraseTarget<Filter>(
  definition: BulkActionTargetDefinition<Filter>,
  moduleId: string,
  structural: boolean,
): BulkActionTarget {
  const recordNames = definition.recordNames

  return {
    targetType: definition.targetType,
    resource: definition.resource,
    moduleId,
    structural,
    matchingIds: (actor, rawFilter, limit, except) =>
      definition.listIds(
        actor,
        parseOrRefuse(definition.filter, rawFilter, `filter for ${definition.targetType}`),
        limit,
        except,
      ),
    existingIds: (actor, ids) => definition.existingIds(actor, ids),
    recordNames: (actor, ids) =>
      recordNames === undefined ? Promise.resolve(new Map<string, string>()) : recordNames(actor, ids),
    capabilities: definition.capabilities ?? {},
  }
}

function eraseAction<Params>(
  definition: BulkActionDefinition<Params>,
  moduleId: string,
  structural: boolean,
): BulkAction {
  const parseParams = (rawParams: unknown): Params =>
    parseOrRefuse(definition.params, rawParams, `params for ${definition.key}`)

  return {
    key: definition.key,
    label: definition.label,
    targetTypes: definition.targetTypes,
    scope: definition.scope,
    extraScopes: definition.extraScopes ?? [],
    role: definition.role ?? 'member',
    destructive: definition.destructive,
    moduleId,
    structural,
    paramsSchema: definition.params,
    appliesTo: (target) =>
      definition.targetTypes.includes(target.targetType) &&
      (definition.appliesTo === undefined || definition.appliesTo(target)),
    refuses: (actor) => (definition.refuses === undefined ? null : definition.refuses(actor)),
    parseParams,
    check: async (actor, targetType, rawParams) => {
      const params = parseParams(rawParams)

      if (definition.check !== undefined) {
        await definition.check(actor, targetType, params)
      }
    },
    download: eraseDownload(definition.download, parseParams),
    run: (actor, targetType, recordId, rawParams, context) =>
      definition.run(actor, targetType, recordId, parseParams(rawParams), context),
  }
}

function eraseDownload<Params>(
  download: BulkActionDownload<Params> | undefined,
  parseParams: (rawParams: unknown) => Params,
): BulkActionDownload<unknown> | undefined {
  if (download === undefined) return undefined

  return {
    fileName: download.fileName,
    contentType: download.contentType,
    stream: (actor, targetType, recordIds, rawParams) =>
      download.stream(actor, targetType, recordIds, parseParams(rawParams)),
  }
}

/**
 * The registry one module receives as `context.bulkActions`. Its registrations
 * carry the module's id, so the catalog can hide what a switched-off module
 * added.
 *
 * @throws ModuleBootError on a second target for a type, a second action for
 *   a key, or a key that is not namespaced.
 */
export function bindBulkActionRegistry(
  store: BulkActionStore,
  moduleId: string,
  structural: boolean,
): BulkActionRegistry {
  return {
    target(definition) {
      const existing = store.targets.get(definition.targetType)

      if (existing !== undefined) {
        throw new ModuleBootError([
          `module "${moduleId}" registers bulk-action target "${definition.targetType}", but module "${existing.moduleId}" already did`,
        ])
      }

      store.targets.set(definition.targetType, eraseTarget(definition, moduleId, structural))
    },

    action(definition) {
      if (!ACTION_KEY.test(definition.key)) {
        throw new ModuleBootError([
          `module "${moduleId}" registers bulk action "${definition.key}". A key is "<module>.<action>", lowercase`,
        ])
      }

      const existing = store.actions.get(definition.key)

      if (existing !== undefined) {
        throw new ModuleBootError([
          `module "${moduleId}" registers bulk action "${definition.key}", but module "${existing.moduleId}" already did`,
        ])
      }

      if (definition.targetTypes.length === 0) {
        throw new ModuleBootError([`module "${moduleId}" registers bulk action "${definition.key}" with no target types`])
      }

      store.actions.set(definition.key, eraseAction(definition, moduleId, structural))
    },

    // Read at run time, so a module registered after the caller is found.
    listTargets: () => [...store.targets.values()],
    findTarget: (targetType) => store.targets.get(targetType),
    listActions: () => [...store.actions.values()],
    findAction: (key) => store.actions.get(key),
  }
}
