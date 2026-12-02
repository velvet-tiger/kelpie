import { BULK_ACTION_TARGET_TYPES } from '@kelpie/schemas'
import type { BulkActionTargetType, MemberRole } from '@kelpie/schemas'

import { isOAuthActor } from '../../lib/actor.ts'
import type { Actor } from '../../lib/actor.ts'
import { hasApiKeyScope, isScopedCredential } from '../../lib/apiKeyScopes.ts'
import { AppError } from '../../lib/errors.ts'
import { bulkActionScopesFor } from '../../runtime/bulkActions.ts'
import type { BulkAction, BulkActionRegistry, BulkActionTarget } from '../../runtime/bulkActions.ts'
import { requireCapability } from '../../runtime/entitlements.ts'
import type { EntitlementRegistry } from '../../runtime/entitlements.ts'
import { moduleCapabilityName } from '../../runtime/moduleConfig.ts'
import { requesterKey } from '../auth/storedCaller.ts'
import { roleAllows } from '../workspace/roles.ts'
import type { BulkJobRecord } from './repository.ts'

/**
 * Who may do what with bulk actions and jobs. Read by the service when a
 * request arrives and by the worker when a job starts, so both decide the
 * same way.
 */

/** The actor's role in its workspace, or null when it has none. */
export function actorRole(actor: Actor): MemberRole | null {
  return actor.kind === 'oauth_connection' ? null : actor.role
}

function isAdmin(actor: Actor): boolean {
  const role = actorRole(actor)

  return role !== null && roleAllows(role, 'admin')
}

/** Whether the module that registered a target or an action is on for the workspace. */
export async function moduleEnabled(
  entitlements: EntitlementRegistry,
  workspaceId: string,
  entry: { readonly moduleId: string; readonly structural: boolean },
): Promise<boolean> {
  if (entry.structural) return true

  const entitlement = await entitlements.check(workspaceId, moduleCapabilityName(entry.moduleId))

  return entitlement.kind !== 'flag' || entitlement.granted
}

/** @throws AppError 403 `entitlement_required` when the module is switched off. */
export async function requireModuleEnabled(
  entitlements: EntitlementRegistry,
  workspaceId: string,
  entry: { readonly moduleId: string; readonly structural: boolean },
): Promise<void> {
  if (!entry.structural) {
    await requireCapability(entitlements, workspaceId, moduleCapabilityName(entry.moduleId))
  }
}

/** Why the actor may not run the action on the target, or null when it may. */
export function refusalFor(actor: Actor, target: BulkActionTarget, action: BulkAction): AppError | null {
  const role = actorRole(actor)

  if (role === null || !roleAllows(role, action.role)) {
    return new AppError('forbidden', `This action needs the ${action.role} role`)
  }

  const refused = action.refuses(actor)

  if (refused !== null) {
    return new AppError('forbidden', refused)
  }

  const missing = bulkActionScopesFor(target, action).find((scope) => !hasApiKeyScope(actor, scope))

  if (missing !== undefined) {
    // The wording `requireApiKeyScope` uses, so a refusal reads the same from every route.
    const credential = isOAuthActor(actor) ? 'OAuth token' : 'API key'

    return new AppError('forbidden', `This ${credential} does not have the ${missing} scope`)
  }

  return null
}

/**
 * @throws AppError 403 when a scoped credential lacks the target's read scope.
 *   Role is not checked: every member reads records.
 */
export function requireTargetReadable(actor: Actor, target: BulkActionTarget): void {
  const scope = `${target.resource}:read` as const

  if (!hasApiKeyScope(actor, scope)) {
    const credential = isOAuthActor(actor) ? 'OAuth token' : 'API key'

    throw new AppError('forbidden', `This ${credential} does not have the ${scope} scope`)
  }
}

/**
 * Finds the target and the action a request names, and checks the actor may
 * run it, before any record is read.
 *
 * @throws AppError 404 for an unknown action or one that does not apply to
 *   the type, 403 for a switched-off module, a missing role or scope.
 */
export async function resolveRunnable(
  registry: BulkActionRegistry,
  entitlements: EntitlementRegistry,
  actor: Actor,
  workspaceId: string,
  targetType: BulkActionTargetType,
  actionKey: string,
): Promise<{ readonly target: BulkActionTarget; readonly action: BulkAction }> {
  const target = registry.findTarget(targetType)
  const action = registry.findAction(actionKey)

  if (target === undefined || action === undefined || !action.appliesTo(target)) {
    throw AppError.notFound(`There is no bulk action "${actionKey}" for ${targetType} records`)
  }

  await requireModuleEnabled(entitlements, workspaceId, target)
  await requireModuleEnabled(entitlements, workspaceId, action)

  const refusal = refusalFor(actor, target, action)
  if (refusal !== null) throw refusal

  return { target, action }
}

/**
 * The types whose jobs the actor may read: those whose records it may read.
 * A job lists record ids and names, so it is no wider than the records.
 * A type no module registers any more is readable only to an unscoped caller.
 */
export function readableTargetTypes(registry: BulkActionRegistry, actor: Actor): readonly BulkActionTargetType[] {
  return BULK_ACTION_TARGET_TYPES.filter((targetType) => {
    const target = registry.findTarget(targetType)

    return target === undefined ? !isScopedCredential(actor) : hasApiKeyScope(actor, `${target.resource}:read`)
  })
}

/** Only this requester's jobs, or undefined for an admin, who reads every job. */
export function jobOwnerFilter(actor: Actor): string | undefined {
  return isAdmin(actor) ? undefined : requesterKey(actor)
}

/** The creator and workspace admins read a job, and only when they may read its records. */
export function canReadJob(registry: BulkActionRegistry, actor: Actor, job: BulkJobRecord): boolean {
  const owner = jobOwnerFilter(actor)

  return (
    (owner === undefined || owner === job.requestedBy) &&
    readableTargetTypes(registry, actor).some((targetType) => targetType === job.targetType)
  )
}
