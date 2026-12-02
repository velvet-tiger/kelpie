import { API_KEY_SCOPES, MEMBER_ROLES } from '@kelpie/schemas'
import { z } from 'zod'

import type { Queryable } from '../../runtime/transaction.ts'
import * as apiKeyRepository from '../api-keys/repository.ts'
import { parseMemberRole } from '../workspace/roles.ts'
import type { MemberRole } from '../workspace/roles.ts'
import type { Actor } from './actor.ts'
import * as authRepository from './repository.ts'
import * as oauthRepository from '../oauth/repository.ts'

/**
 * Who a piece of queued work acts as, while it waits on the job queue.
 *
 * Work that runs later than the request that asked for it (a person-intake
 * run, a bulk job) acts with the caller's own actor, so a member or a scoped
 * key gets only what it could do with a direct call. The request is gone by
 * the time the job runs, so the work keeps a copy of the caller's identity
 * and builds the actor again at job start.
 *
 * Only identity is stored, never authority that can change. A member's role
 * is read again when the job starts. A key's scopes are kept as they were,
 * because a key's scopes do not change after it is made.
 *
 * In the auth module rather than with any one consumer: the lookups are the
 * ones credential resolution makes, and core must not import the optional
 * `ai` module.
 */

const id = z.string().min(1)

export const storedCallerSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('session'), user_id: id, session_id: id }),
  z.strictObject({
    kind: z.literal('api_key'),
    api_key_id: id,
    /** Null for a workspace key. */
    user_id: id.nullable(),
    /** A workspace key's role. A personal key takes its member's role at job start. */
    role: z.enum(MEMBER_ROLES),
    scopes: z.array(z.enum(API_KEY_SCOPES)),
  }),
  z.strictObject({
    kind: z.literal('oauth'),
    grant_id: id,
    connection_id: id,
    client_id: id,
    user_id: id,
    scopes: z.array(z.enum(API_KEY_SCOPES)),
  }),
])

export type StoredCaller = z.infer<typeof storedCallerSchema>

/** The caller's identity, to store on queued work. Undefined for an actor with no workspace. */
export function storeCaller(actor: Actor): StoredCaller | undefined {
  switch (actor.kind) {
    case 'session':
      return { kind: 'session', user_id: actor.userId, session_id: actor.sessionId }
    case 'api_key':
      return {
        kind: 'api_key',
        api_key_id: actor.apiKeyId,
        user_id: actor.userId,
        role: actor.role,
        scopes: [...actor.scopes],
      }
    case 'oauth':
      return {
        kind: 'oauth',
        grant_id: actor.grantId,
        connection_id: actor.connectionId,
        client_id: actor.clientId,
        user_id: actor.userId,
        scopes: [...actor.scopes],
      }
    case 'oauth_connection':
      return undefined
  }
}

/**
 * Who queued work belongs to, for deciding who may read it: `user:<id>` or
 * `api_key:<id>`. A person reads their work whichever credential they use: a
 * session, a personal key or an OAuth grant. A workspace key has no person
 * behind it, so only the same key reads its work.
 */
export function requesterKey(actor: Actor): string {
  switch (actor.kind) {
    case 'session':
    case 'oauth':
    case 'oauth_connection':
      return `user:${actor.userId}`
    case 'api_key':
      return actor.userId === null ? `api_key:${actor.apiKeyId}` : `user:${actor.userId}`
  }
}

/**
 * Why a stored caller no longer resolves. A code rather than a sentence, so
 * each consumer words it for its own kind of work ("this run", "this job").
 */
export type StoredCallerGone = 'left_workspace' | 'session_ended' | 'key_deleted' | 'grant_revoked'

export type ResolvedCaller =
  | { readonly ok: true; readonly actor: Actor }
  | { readonly ok: false; readonly cause: StoredCallerGone }

/**
 * The actor queued work acts as at job start, or why there is none.
 *
 * Built from the same lookups request-time credential resolution makes
 * (`modules/auth/credentials.ts`): the live session, the membership row by
 * workspace and user, the key row, the grant row. They are core's repository
 * functions, the existing port for these questions. There is no service in
 * the module context that answers "is this user a member, and with what role"
 * without already holding an actor for them. So the job decides on the same
 * rows a fresh request would, and a member removed since the start, a session
 * signed out or expired since, or a key or grant revoked since, does nothing.
 */
export async function resolveStoredCaller(
  db: Queryable,
  workspaceId: string,
  caller: StoredCaller,
  now: Date,
): Promise<ResolvedCaller> {
  switch (caller.kind) {
    case 'session': {
      const session = await authRepository.findLiveSessionById(db, caller.session_id, caller.user_id, now)
      if (session === undefined) return { ok: false, cause: 'session_ended' }

      const membership = await memberOf(db, workspaceId, caller.user_id)
      if (membership === undefined) return { ok: false, cause: 'left_workspace' }

      return {
        ok: true,
        actor: {
          kind: 'session',
          userId: caller.user_id,
          sessionId: caller.session_id,
          workspaceId,
          role: membership.role,
          memberId: membership.memberId,
        },
      }
    }
    case 'api_key': {
      const key = await apiKeyRepository.findApiKey(db, workspaceId, caller.api_key_id)
      if (key === undefined) return { ok: false, cause: 'key_deleted' }

      if (caller.user_id === null) {
        return {
          ok: true,
          actor: {
            kind: 'api_key',
            apiKeyId: caller.api_key_id,
            userId: null,
            workspaceId,
            role: caller.role,
            scopes: caller.scopes,
            memberId: null,
          },
        }
      }

      const membership = await memberOf(db, workspaceId, caller.user_id)
      if (membership === undefined) return { ok: false, cause: 'left_workspace' }

      return {
        ok: true,
        actor: {
          kind: 'api_key',
          apiKeyId: caller.api_key_id,
          userId: caller.user_id,
          workspaceId,
          role: membership.role,
          scopes: caller.scopes,
          memberId: membership.memberId,
        },
      }
    }
    case 'oauth': {
      const grant = await oauthRepository.findGrant(db, caller.grant_id)
      // Approving the client again moves the grant to a new connection with
      // the scopes chosen then. The stored caller's scopes are the old
      // approval's, so it no longer stands for what the user allows.
      if (
        grant === undefined ||
        grant.workspaceId !== workspaceId ||
        grant.userId !== caller.user_id ||
        grant.connectionId !== caller.connection_id
      ) {
        return { ok: false, cause: 'grant_revoked' }
      }

      const membership = await memberOf(db, workspaceId, caller.user_id)
      if (membership === undefined) return { ok: false, cause: 'left_workspace' }

      return {
        ok: true,
        actor: {
          kind: 'oauth',
          grantId: caller.grant_id,
          connectionId: caller.connection_id,
          clientId: caller.client_id,
          userId: caller.user_id,
          workspaceId,
          role: membership.role,
          scopes: caller.scopes,
          memberId: membership.memberId,
        },
      }
    }
  }
}

async function memberOf(
  db: Queryable,
  workspaceId: string,
  userId: string,
): Promise<{ readonly memberId: string; readonly role: MemberRole } | undefined> {
  const membership = await authRepository.findMembership(db, workspaceId, userId)
  if (membership === undefined) return undefined

  const role = parseMemberRole(membership.role)
  if (role === undefined) {
    throw new Error(`workspace_members.role holds "${membership.role}", which its check constraint forbids`)
  }

  return { memberId: membership.id, role }
}
