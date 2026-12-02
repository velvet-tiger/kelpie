import { API_KEY_SCOPES, expandApiKeyScopes, satisfiesApiKeyScope } from '@kelpie/schemas'
import type { ApiKeyScope } from '@kelpie/schemas'
import { z } from 'zod'

import { isScopedCredential } from '../../lib/apiKeyScopes.ts'

import type { Queryable } from '../../runtime/transaction.ts'
import { isOAuthActor } from '../auth/actor.ts'
import type { Actor } from '../auth/actor.ts'
import { resolveStoredCaller } from '../auth/storedCaller.ts'
import type { StoredCaller, StoredCallerGone } from '../auth/storedCaller.ts'

/**
 * Who a person-intake run acts as, while it waits on the job queue.
 *
 * The run reads the CRM for the model with the caller's own actor, so a
 * viewer or a scoped key gets only what it could read with a direct call.
 * Kelpie AI's admin actor is never used for intake. The stored identity and
 * its resolution are the auth module's (`auth/storedCaller.ts`); what is here
 * is the part only a run needs: who may read it, and how a failure reads.
 */

export { requesterKey, storeCaller, storedCallerSchema } from '../auth/storedCaller.ts'
export type { StoredCaller } from '../auth/storedCaller.ts'

/**
 * The scopes a run's reader must hold, from the credential that started it
 * (`ai_runs.requested_scopes`). Null for a session or a key with full access,
 * which reach everything.
 */
export function startingScopes(actor: Actor): readonly ApiKeyScope[] | null {
  return actor.kind !== 'session' && isScopedCredential(actor) ? [...actor.scopes] : null
}

const storedScopesSchema = z.array(z.enum(API_KEY_SCOPES))

/**
 * Whether `reader` may see what a run started with `starting` read.
 *
 * The result holds records the run read with the starter's scopes. A person
 * may read their run with another credential, but only one that reaches at
 * least as far: otherwise a narrow key of theirs would see, through the run,
 * records it cannot read directly. A session or a full-access key reads
 * every run. A scoped reader needs every scope the starter held; a run a
 * session or a full-access key started needs an unscoped reader. A stored
 * value that does not parse counts as covering nothing.
 */
export function readerCovers(reader: Actor, starting: readonly string[] | null): boolean {
  if (reader.kind === 'session' || !isScopedCredential(reader)) return true
  if (starting === null) return false
  if (isOAuthActor(reader) && reader.scopes.length === 0) return false

  const parsed = storedScopesSchema.safeParse(starting)
  if (!parsed.success) return false

  return [...expandApiKeyScopes(parsed.data)].every((scope) => satisfiesApiKeyScope(reader.scopes, scope))
}

export type ResolvedCaller =
  | { readonly ok: true; readonly actor: Actor }
  | { readonly ok: false; readonly reason: string }

const GONE_REASONS: Readonly<Record<StoredCallerGone, string>> = {
  left_workspace: 'The person who started this run is no longer a member of the workspace',
  session_ended: 'The session that started this run has ended.',
  key_deleted: 'The API key that started this run was deleted',
  grant_revoked: 'The OAuth access that started this run was revoked',
}

/** The actor a run acts as at job start, or why there is none, worded for a run. */
export async function resolveRunCaller(
  db: Queryable,
  workspaceId: string,
  caller: StoredCaller,
  now: Date,
): Promise<ResolvedCaller> {
  const resolved = await resolveStoredCaller(db, workspaceId, caller, now)

  return resolved.ok ? resolved : { ok: false, reason: GONE_REASONS[resolved.cause] }
}
