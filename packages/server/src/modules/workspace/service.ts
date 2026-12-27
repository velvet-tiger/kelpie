import { UNIQUE_VIOLATION, isReferenceViolation, postgresErrorCode } from '../../lib/database.ts'
import type { Database } from '../../lib/database.ts'
import { isSingleEmailAddress } from '../../lib/emailAddress.ts'
import { AppError } from '../../lib/errors.ts'
import type { IdFactory } from '../../lib/ids.ts'
import type { JobHandle } from '../../lib/jobs.ts'
import { generateToken, hashToken } from '../../lib/tokens.ts'
import type { EntitlementRegistry } from '../../runtime/entitlements.ts'
import { limitFor } from '../../runtime/entitlements.ts'
import { moduleCapabilityName } from '../../runtime/moduleConfig.ts'
import type { Transaction, TransactionScope } from '../../runtime/transaction.ts'
import { isBearerActor, toEventActor } from '../../lib/actor.ts'
import { hasApiKeyScope, requireApiKeyScope } from '../../lib/apiKeyScopes.ts'
import type { Actor, SessionActor } from '../auth/actor.ts'
import './events.ts'
import * as authRepository from '../auth/repository.ts'
import { SEATS_LIMIT } from './capabilities.ts'
import { STARTER_CONSENT_PURPOSES } from '../consent-purposes/starters.ts'
import * as repository from './repository.ts'
import { seedStarterForms } from './seedStarterForms.ts'
import { INVITE_LIFETIME_MS } from './inviteEmailJob.ts'
import type { SendInviteEmailData } from './inviteEmailJob.ts'
import { parseInvitableRole, parseMemberRole, roleAllows } from './roles.ts'
import type { InvitableRole, InviteStatus, MemberRole } from './roles.ts'
import {
  getHandbookPagesForTemplate,
  isStarterHandbookBody,
  STARTER_PIPELINE_STAGES,
  starterHandbookBody,
} from './starters.ts'
import type { HandbookTemplateId } from './starters.ts'

/**
 * Workspaces and who belongs to them.
 *
 * Creating a workspace is the only place a member row appears without an invite,
 * and it is what turns a bare account into something that can hold data.
 */

const OWNER_NOT_REMOVABLE = 'The owner cannot be removed. Give ownership to another member first'

/**
 * The hash an invitation holds until its email job runs. It is the hash of a
 * token made here and kept nowhere, so no link matches it. The job replaces
 * it with the hash of the token it sends. See `inviteEmailJob.ts`.
 */
function unsentTokenHash(): string {
  return hashToken(generateToken())
}

export interface WorkspaceDependencies {
  readonly db: Database
  readonly transaction: TransactionScope
  readonly createId: IdFactory
  readonly now: () => Date
  readonly entitlements: EntitlementRegistry
  /**
   * The invitation email. This service sends none itself: `invite` and
   * `resendInvite` add this job inside their own transaction.
   */
  readonly sendInviteEmailJob: JobHandle<SendInviteEmailData>
  /** Every non-structural module id (`runtime/module.ts`'s `moduleCatalog`), in assembly order. */
  readonly toggleableModuleIds: readonly string[]
  /** The deploy-time module override, if this deployment has one. */
  readonly moduleConfigOverrides: Readonly<Record<string, boolean>> | undefined
}

export interface WorkspaceView {
  readonly id: string
  readonly name: string
  readonly timezone: string
}

export interface MemberView {
  readonly id: string
  readonly userId: string
  readonly role: MemberRole
  readonly joinedAt: Date
  readonly name: string
  readonly email: string | null
}

export interface InviteView {
  readonly id: string
  readonly email: string
  readonly role: InvitableRole
  readonly status: InviteStatus
  readonly expiresAt: Date
  /** When the invitation email failed for the last time, or null. */
  readonly emailFailedAt: Date | null
  /** Why the invitation email was not delivered, or null. */
  readonly emailFailure: string | null
  readonly createdAt: Date
}

export interface ModuleSettingView {
  readonly moduleId: string
  readonly enabled: boolean
  /** True when a deploy-time config file holds this module's value, not the workspace's own choice. */
  readonly locked: boolean
}

export interface CreateWorkspaceInput {
  readonly name: string
  readonly timezone: string
}

export interface SeedHandbookInput {
  readonly handbookTemplate: HandbookTemplateId
  readonly replace?: boolean | undefined
}

export interface SeedHandbookResult {
  readonly handbookPages: number
}

/**
 * A partial update: an absent field is not being changed,
 * and `null` clears one.
 *
 * Every field spells out `| undefined` because a caller reaches this with the
 * parsed request body, and Zod produces a key holding `undefined` rather than no
 * key at all. Under `exactOptionalPropertyTypes` those are different types, and
 * they are not different behaviour here: `update` spreads this into Drizzle's
 * `set`, which skips undefined values.
 */
export interface UpdateWorkspaceInput {
  readonly name?: string | undefined
  readonly timezone?: string | undefined
}

export interface WorkspaceService {
  /** Creates the workspace, makes the caller its owner, and seeds its starters. */
  create(actor: SessionActor, input: CreateWorkspaceInput): Promise<WorkspaceView>
  /** Seeds starter handbook pages for the chosen organisation template. */
  seedHandbook(actor: Actor, workspaceId: string, input: SeedHandbookInput): Promise<SeedHandbookResult>
  get(actor: Actor, workspaceId: string): Promise<WorkspaceView>
  update(actor: Actor, workspaceId: string, changes: UpdateWorkspaceInput): Promise<WorkspaceView>
  /**
   * Deletes the workspace and everything in it.
   *
   * @param confirmName The workspace's own name. The caller has to name what it
   *   is destroying, so an unintended `DELETE` at the right id does nothing.
   */
  remove(actor: Actor, workspaceId: string, confirmName: string): Promise<void>
  /** Every member. `email` is null for a credential without `members:read`. */
  listMembers(actor: Actor, workspaceId: string): Promise<readonly MemberView[]>
  /** Changes a member's role, or transfers ownership when `role` is `owner`. */
  setMemberRole(actor: Actor, workspaceId: string, memberId: string, role: MemberRole): Promise<MemberView>
  removeMember(actor: Actor, workspaceId: string, memberId: string): Promise<void>
  invite(actor: Actor, workspaceId: string, email: string, role: InvitableRole): Promise<InviteView>
  listInvites(actor: Actor, workspaceId: string): Promise<readonly InviteView[]>
  /** Retires the old link, sets a fresh expiry, and queues the email again. */
  resendInvite(actor: Actor, workspaceId: string, inviteId: string): Promise<InviteView>
  revokeInvite(actor: Actor, workspaceId: string, inviteId: string): Promise<void>
  /** Joins the invited workspace as the calling account. */
  acceptInvite(actor: SessionActor, token: string): Promise<WorkspaceView>
  listModuleSettings(actor: Actor, workspaceId: string): Promise<readonly ModuleSettingView[]>
  /**
   * @throws AppError 'not_found' for a structural or unknown module id.
   * @throws AppError 'conflict' when a deploy-time config file locks this module.
   */
  setModuleEnabled(actor: Actor, workspaceId: string, moduleId: string, enabled: boolean): Promise<ModuleSettingView>
}

function toWorkspaceView(record: repository.WorkspaceRecord): WorkspaceView {
  return {
    id: record.id,
    name: record.name,
    timezone: record.timezone,
  }
}

/**
 * An invitation as a reader sees it.
 *
 * `status` is computed from `expires_at` rather than read from the column.
 * Expiry is a function of the clock, so a stored value would only be true until
 * the moment it passed, and keeping it true would mean a sweeper. `acceptInvite`
 * already decides the same way, and this keeps the list agreeing with it.
 */
function toInviteView(record: repository.InviteRecord, now: Date): InviteView {
  const role = parseInvitableRole(record.role)

  if (role === undefined) {
    throw new Error(`invites.role holds "${record.role}", which its check constraint forbids`)
  }

  return {
    id: record.id,
    email: record.email,
    role,
    status: record.expiresAt > now ? 'pending' : 'expired',
    expiresAt: record.expiresAt,
    emailFailedAt: record.emailFailedAt,
    emailFailure: record.emailFailure,
    createdAt: record.createdAt,
  }
}

function toMemberView(record: repository.MemberWithUser): MemberView {
  const role = parseMemberRole(record.role)

  if (role === undefined) {
    throw new Error(`workspace_members.role holds "${record.role}", which its check forbids`)
  }

  return {
    id: record.id,
    userId: record.userId,
    role,
    joinedAt: record.joinedAt,
    name: record.name,
    email: record.email,
  }
}

export function createWorkspaceService(dependencies: WorkspaceDependencies): WorkspaceService {

  /**
   * A workspace the actor does not belong to is indistinguishable from one that
   * does not exist.
   *
   * A workspace key has no member row: it is bound to its workspace at creation,
   * and that binding is the membership. `memberId` is null for it, so anything
   * needing a member to attribute the action to must say so.
   */
  async function requireMembership(
    actor: Actor,
    workspaceId: string,
    required: MemberRole,
    db: repository.Queryable = dependencies.db,
  ): Promise<{ memberId: string | null; role: MemberRole }> {
    // A key or an OAuth grant is bound to one workspace. Its user may belong to
    // others, but this credential reaches only the one it was issued for.
    if (isBearerActor(actor)) {
      if (actor.workspaceId !== workspaceId) {
        throw AppError.notFound('Workspace not found')
      }

      if (actor.userId === null) {
        if (!roleAllows(actor.role, required)) {
          throw new AppError('forbidden', `This action needs the ${required} role`)
        }

        return { memberId: null, role: actor.role }
      }

      return membershipFor(actor.userId, workspaceId, required, db)
    }

    return membershipFor(actor.userId, workspaceId, required, db)
  }

  async function membershipFor(
    userId: string,
    workspaceId: string,
    required: MemberRole,
    db: repository.Queryable,
  ): Promise<{ memberId: string; role: MemberRole }> {
    const membership = await authRepository.findMembership(db, workspaceId, userId)

    if (membership === undefined) {
      throw AppError.notFound('Workspace not found')
    }

    const role = parseMemberRole(membership.role)

    if (role === undefined) {
      throw new Error(`workspace_members.role holds "${membership.role}", which its check forbids`)
    }

    if (!roleAllows(role, required)) {
      throw new AppError('forbidden', `This action needs the ${required} role`)
    }

    return { memberId: membership.id, role }
  }

  /**
   * Refuses a new invitation once the workspace is at its seat limit.
   *
   * Open source has no grant provider, so the limit is null and this never
   * refuses. The cloud billing module is what makes it bite.
   */
  async function requireSeat(workspaceId: string): Promise<void> {
    const limit = await limitFor(dependencies.entitlements, workspaceId, SEATS_LIMIT.name)

    if (limit === null) {
      return
    }

    const inUse = await repository.countSeatsInUse(dependencies.db, workspaceId, dependencies.now())

    if (inUse >= limit) {
      throw new AppError(
        'entitlement_required',
        `This workspace has ${String(limit)} seats and all of them are taken`,
      )
    }
  }

  /**
   * Refuses an address that already belongs to a member of this workspace.
   *
   * The question has to be asked through `users`, because membership is held by
   * account and an account is identified by its address; `invites` has never met
   * the member. Without this the Team page lists one person twice, once as a
   * member and once as an invitation whose emailed link works right up until an
   * accept that can only ever fail.
   */
  async function requireStranger(workspaceId: string, address: string): Promise<void> {
    const user = await authRepository.findUserByEmail(dependencies.db, address)

    if (user === undefined) {
      return
    }

    const membership = await authRepository.findMembership(dependencies.db, workspaceId, user.id)

    if (membership !== undefined) {
      throw AppError.conflict('That address already belongs to a member of this workspace', [
        { field: 'email', message: 'Already a member' },
      ])
    }
  }

  /**
   * Refuses an actor whose account has not verified its email address.
   *
   * Creating a workspace is the one action that turns a bare account into
   * something with real access, so it is where the gate lives:
   * every CRM endpoint already refuses an actor with no workspace, which means
   * blocking this one call is enough to block the rest.
   */
  async function requireVerifiedEmail(actor: SessionActor): Promise<void> {
    const user = await authRepository.findUserById(dependencies.db, actor.userId)

    if (user === undefined) {
      throw new Error(`Session ${actor.sessionId} outlived the user row behind it`)
    }

    if (user.emailVerifiedAt === null) {
      throw new AppError('forbidden', 'Verify your email before creating a workspace')
    }
  }

  /**
   * The membership being acted on.
   *
   * A member of another workspace is not found rather than forbidden, for the
   * same reason as for records: an id that answers differently when
   * it exists elsewhere tells the caller it exists elsewhere.
   */
  async function requireTarget(
    workspaceId: string,
    memberId: string,
    db: repository.Queryable = dependencies.db,
  ): Promise<repository.MemberRecord> {
    const target = await repository.findMember(db, workspaceId, memberId)

    if (target === undefined) {
      throw AppError.notFound('Member not found')
    }

    return target
  }

  /** The same membership with the name and email a reader needs, after a write. */
  async function requireMemberWithUser(
    workspaceId: string,
    memberId: string,
    db: repository.Queryable,
  ): Promise<repository.MemberWithUser> {
    const member = await repository.findMemberWithUser(db, workspaceId, memberId)

    if (member === undefined) {
      throw new Error(`Member ${memberId} has no user row, which the join makes impossible`)
    }

    return member
  }

  async function requireInvite(workspaceId: string, inviteId: string): Promise<repository.InviteRecord> {
    const invite = await repository.findInvite(dependencies.db, workspaceId, inviteId)

    if (invite === undefined) {
      throw AppError.notFound('Invitation not found')
    }

    return invite
  }

  /**
   * Moves ownership to `target` and leaves the outgoing owner an admin.
   *
   * The caller holds the membership lock and read `target` under it. The owner
   * is demoted before the target is promoted: the one-owner index is checked
   * after each statement, and the other order would have two owners for one
   * statement.
   */
  async function transferOwnership(
    tx: Transaction,
    workspaceId: string,
    target: repository.MemberRecord,
    now: Date,
  ): Promise<void> {
    const currentOwner = await repository.findOwner(tx, workspaceId)

    if (currentOwner === undefined) {
      throw new Error(`Workspace ${workspaceId} has an owner-role caller but no owner row`)
    }

    if (currentOwner.id === target.id) {
      return
    }

    await repository.updateMemberRole(tx, currentOwner.id, 'admin', now)
    await repository.updateMemberRole(tx, target.id, 'owner', now)
  }

  return {
    async create(actor, input) {
      await requireVerifiedEmail(actor)

      const now = dependencies.now()
      const workspaceId = dependencies.createId('workspace')
      const memberId = dependencies.createId('teamMember')

      return dependencies.transaction(async ({ tx, events }) => {
        const workspace = await repository.insertWorkspace(tx, {
          id: workspaceId,
          name: input.name,
          timezone: input.timezone,
        })

        await repository.insertMember(tx, {
          id: memberId,
          workspaceId,
          userId: actor.userId,
          role: 'owner',
          joinedAt: now,
        })

        await repository.insertPipelineStages(
          tx,
          Object.entries(STARTER_PIPELINE_STAGES).flatMap(([kind, stages]) =>
            stages.map((stage, index) => ({
              id: dependencies.createId('pipelineStage'),
              workspaceId,
              kind,
              slug: stage.slug,
              label: stage.label,
              open: stage.open,
              sortOrder: index,
            })),
          ),
        )

        const consentPurposeIdsBySlug: Partial<Record<string, string>> = {}

        await repository.insertConsentPurposes(
          tx,
          STARTER_CONSENT_PURPOSES.map((purpose, index) => {
            const id = dependencies.createId('consentPurpose')
            consentPurposeIdsBySlug[purpose.slug] = id
            return {
              id,
              workspaceId,
              slug: purpose.slug,
              label: purpose.label,
              description: purpose.description,
              statement: purpose.statement,
              defaultStatus: purpose.defaultStatus,
              sortOrder: index,
            }
          }),
        )

        await seedStarterForms(tx, {
          workspaceId,
          createId: dependencies.createId,
          consentPurposeIdsBySlug,
        })

        // The session that created the workspace should land in it.
        await authRepository.setActiveWorkspace(tx, actor.sessionId, workspaceId)

        events.emit(
          'workspace.workspace.created',
          { type: 'workspace', id: workspaceId },
          { name: workspace.name },
        )
        events.emit(
          'workspace.member.joined',
          { type: 'member', id: memberId },
          { userId: actor.userId },
        )

        return toWorkspaceView(workspace)
      }, { workspaceId, actor: toEventActor(actor) })
    },

    async seedHandbook(actor, workspaceId, input) {
      // A replace deletes every page before it writes the new ones. The route
      // rule asks for `handbook:write`; the delete needs its own scope too.
      if (input.replace === true) {
        requireApiKeyScope(actor, 'handbook:delete')
      }

      const { memberId } = await requireMembership(actor, workspaceId, 'admin')

      if (memberId === null) {
        throw new AppError('forbidden', 'This action needs a workspace member')
      }

      const existing = await repository.listHandbookPages(dependencies.db, workspaceId)

      if (existing.length > 0) {
        if (input.replace !== true) {
          throw AppError.conflict('This workspace already has handbook pages', [
            { field: 'replace', message: 'Set replace to true to replace starter pages' },
          ])
        }

        if (!existing.every((page) => isStarterHandbookBody(page))) {
          throw AppError.conflict('Handbook pages have been edited and cannot be replaced')
        }
      }

      const templatePages = getHandbookPagesForTemplate(input.handbookTemplate)

      return dependencies.transaction(async ({ tx }) => {
        if (existing.length > 0) {
          await repository.deleteAllHandbookPages(tx, workspaceId)
        }

        await repository.insertHandbookPages(
          tx,
          templatePages.map((page, index) => ({
            id: dependencies.createId('handbookPage'),
            workspaceId,
            title: page.title,
            slug: page.slug,
            sortOrder: index,
            body: starterHandbookBody(page),
            updatedBy: memberId,
          })),
        )

        return { handbookPages: templatePages.length }
      })
    },

    async get(actor, workspaceId) {
      await requireMembership(actor, workspaceId, 'member')
      const workspace = await repository.findWorkspace(dependencies.db, workspaceId)

      if (workspace === undefined) {
        throw AppError.notFound('Workspace not found')
      }

      return toWorkspaceView(workspace)
    },

    async update(actor, workspaceId, changes) {
      await requireMembership(actor, workspaceId, 'admin')

      const updated = await repository.updateWorkspace(dependencies.db, workspaceId, {
        ...changes,
        updatedAt: dependencies.now(),
      })

      if (updated === undefined) {
        throw AppError.notFound('Workspace not found')
      }

      return toWorkspaceView(updated)
    },

    async remove(actor, workspaceId, confirmName) {
      // Owner only. A workspace key resolves as an admin and can never reach
      // this, which is deliberate: an agent's credential does not get to end the
      // workspace it lives in.
      await requireMembership(actor, workspaceId, 'owner')

      const workspace = await repository.findWorkspace(dependencies.db, workspaceId)

      if (workspace === undefined) {
        throw AppError.notFound('Workspace not found')
      }

      if (confirmName !== workspace.name) {
        throw AppError.validationFailed('Confirm the deletion by naming the workspace', [
          { field: 'name', message: `Expected "${workspace.name}"` },
        ])
      }

      await dependencies.transaction(async ({ tx, events }) => {
        await repository.deleteWorkspace(tx, workspaceId)

        events.emit(
          'workspace.workspace.deleted',
          { type: 'workspace', id: workspaceId },
          { name: workspace.name },
        )
      }, { workspaceId, actor: toEventActor(actor) })
    },

    async listMembers(actor, workspaceId) {
      await requireMembership(actor, workspaceId, 'member')
      const records = await repository.listMembers(dependencies.db, workspaceId)
      const views = records.map(toMemberView)

      return hasApiKeyScope(actor, 'members:read') ? views : views.map((view) => ({ ...view, email: null }))
    },

    async setMemberRole(actor, workspaceId, memberId, role) {
      // Before the lock, so a caller with no right to change a role is refused
      // without it. The same checks run again under the lock, and those decide.
      await requireMembership(actor, workspaceId, 'admin')
      await requireTarget(workspaceId, memberId)

      const now = dependencies.now()

      const updated = await dependencies.transaction(async ({ tx }) => {
        await repository.lockMembershipChanges(tx, workspaceId)

        const caller = await requireMembership(actor, workspaceId, 'admin', tx)
        const target = await requireTarget(workspaceId, memberId, tx)

        if (role === 'owner') {
          if (caller.role !== 'owner') {
            throw new AppError('forbidden', 'Only the owner can hand ownership to somebody else')
          }

          await transferOwnership(tx, workspaceId, target, now)
        } else {
          // Demoting the owner by naming their row would leave the workspace
          // without one. Transferring is the only way ownership moves, and it
          // fills the seat in the same transaction that empties it.
          if (target.role === 'owner') {
            throw AppError.conflict(
              'The owner cannot be demoted. Give ownership to another member instead',
            )
          }

          await repository.updateMemberRole(tx, target.id, role, now)
        }

        return requireMemberWithUser(workspaceId, target.id, tx)
      })

      return toMemberView(updated)
    },

    async removeMember(actor, workspaceId, memberId) {
      await requireMembership(actor, workspaceId, 'admin')
      const target = await requireTarget(workspaceId, memberId)

      if (target.role === 'owner') {
        throw AppError.conflict(OWNER_NOT_REMOVABLE)
      }

      // Removing a member is restricted while they own records someone can
      // reassign. Reported before the delete so every referencing type can be
      // named, which is what the caller needs to know what to reassign. Notes
      // they wrote are not counted: nobody can change a note's author, so
      // they are cleared below instead.
      const references = await repository.countMemberReferences(dependencies.db, workspaceId, target.id)

      if (references.length > 0) {
        throw AppError.conflict(
          'This member still owns records. Reassign them first',
          references.map((reference) => ({
            field: reference.type,
            message: `Owns ${String(reference.count)}`,
          })),
        )
      }

      try {
        await dependencies.transaction(async ({ tx, events }) => {
          await repository.lockMembershipChanges(tx, workspaceId)

          // Read again under the lock. A role change that finished after the
          // checks above can have taken the caller's right to remove a
          // member, or made this member the owner.
          await requireMembership(actor, workspaceId, 'admin', tx)

          const current = await requireTarget(workspaceId, memberId, tx)

          if (current.role === 'owner') {
            throw AppError.conflict(OWNER_NOT_REMOVABLE)
          }

          // Locked first, so nobody can name them on a new note between the
          // clear and the delete. The notes stay, written by a former member.
          await repository.findMemberForUpdate(tx, current.id)
          await repository.clearNoteAuthorship(tx, workspaceId, current.id)
          await repository.deleteMember(tx, current.id)

          events.emit(
            'workspace.member.removed',
            { type: 'member', id: current.id },
            { userId: current.userId },
          )
        }, { workspaceId, actor: toEventActor(actor) })
      } catch (error: unknown) {
        // A record assigned to them between the count and this delete. The
        // constraint answers the same question the count did, so the caller gets
        // the same refusal rather than a 500; it just cannot name the type.
        if (isReferenceViolation(error)) {
          throw AppError.conflict('This member owns records that were assigned while removing them')
        }

        throw error
      }
    },

    async invite(actor, workspaceId, email, role) {
      const inviter = await requireMembership(actor, workspaceId, 'admin')
      const address = email.trim().toLowerCase()
      const now = dependencies.now()

      // The invitation is mailed to this value, and a list of addresses would
      // send one token to every address in it.
      if (!isSingleEmailAddress(address)) {
        throw AppError.validationFailed('Use a valid email address', [
          { field: 'email', message: 'Must be one email address' },
        ])
      }

      // Both refusals come before the seat check, so an address that could never
      // be invited is told that rather than told the workspace is full.
      await requireStranger(workspaceId, address)

      const existing = await repository.listInvitesForEmail(dependencies.db, workspaceId, address)

      // Open, not merely present: an expired invitation cannot be accepted, so
      // refusing on one would leave an address permanently un-invitable by
      // anyone who did not think to look for the Resend button.
      if (existing.some((invitation) => invitation.expiresAt > now)) {
        throw AppError.conflict('That address has already been invited to this workspace', [
          { field: 'email', message: 'Already invited' },
        ])
      }

      await requireSeat(workspaceId)

      const invite = await dependencies.transaction(async ({ tx, events, jobs }) => {
        // The expired invitations this one replaces. Kept to one row per address
        // so the list never shows the same person twice, which is the confusion
        // the guards above exist to remove.
        if (existing.length > 0) {
          await repository.deleteInvitesForEmail(tx, workspaceId, address)
        }

        const created = await repository.insertInvite(tx, {
          id: dependencies.createId('invite'),
          workspaceId,
          email: address,
          role,
          invitedBy: inviter.memberId,
          status: 'pending',
          tokenHash: unsentTokenHash(),
          expiresAt: new Date(now.getTime() + INVITE_LIFETIME_MS),
        })

        // On the same transaction, so a rolled-back invite never reaches an
        // inbox and a committed one cannot lose its email.
        await jobs.enqueue(dependencies.sendInviteEmailJob, {
          workspaceId,
          inviteId: created.id,
          request: created.emailRequest,
        })

        events.emit(
          'workspace.member.invited',
          { type: 'invite', id: created.id },
          { inviteId: created.id, email: created.email },
        )

        return created
      }, { workspaceId, actor: toEventActor(actor) })

      return toInviteView(invite, now)
    },

    async listInvites(actor, workspaceId) {
      await requireMembership(actor, workspaceId, 'admin')
      const records = await repository.listInvites(dependencies.db, workspaceId)
      const now = dependencies.now()

      return records.map((record) => toInviteView(record, now))
    },

    async resendInvite(actor, workspaceId, inviteId) {
      await requireMembership(actor, workspaceId, 'admin')
      const invite = await requireInvite(workspaceId, inviteId)

      // The row may predate the guard `invite()` applies at creation: somebody
      // who joined since then would get a fresh, working-looking link whose
      // accept can only answer 409.
      await requireStranger(workspaceId, invite.email)

      // A new token, not the old one again: the address in the first email may
      // have been forwarded anywhere, and reissuing retires it. The old link
      // stops here, at once; the job puts the new token on the row and in the
      // email when it runs. A recorded failure of the earlier email is
      // removed: it does not apply to the email the new job sends.
      //
      // This is a new email request, with the next number. The new job
      // carries that number. A job of an earlier request that is still in
      // the queue finds a number that is not its own: it sends nothing and
      // records nothing, so only the new job can change the invitation.
      const now = dependencies.now()
      const updated = await dependencies.transaction(async ({ tx, jobs }) => {
        const saved = await repository.beginInviteEmailRequest(tx, invite.id, {
          tokenHash: unsentTokenHash(),
          expiresAt: new Date(now.getTime() + INVITE_LIFETIME_MS),
          status: 'pending',
          emailFailedAt: null,
          emailFailure: null,
          updatedAt: now,
        })

        if (saved === undefined) {
          throw AppError.notFound('Invitation not found')
        }

        await jobs.enqueue(dependencies.sendInviteEmailJob, {
          workspaceId,
          inviteId: saved.id,
          request: saved.emailRequest,
        })

        return saved
      })

      return toInviteView(updated, now)
    },

    async revokeInvite(actor, workspaceId, inviteId) {
      await requireMembership(actor, workspaceId, 'admin')
      const invite = await requireInvite(workspaceId, inviteId)

      // Deleted rather than marked: the row is what the token resolves through,
      // so removing it is what actually stops the link in the sent email.
      await repository.deleteInvite(dependencies.db, invite.id)
    },

    async acceptInvite(actor, token) {
      const now = dependencies.now()
      const tokenHash = hashToken(token)
      const invite = await repository.findInviteByTokenHash(dependencies.db, tokenHash)

      if (invite === undefined || invite.status !== 'pending' || invite.expiresAt <= now) {
        throw AppError.unauthorized('That invitation is invalid or has expired')
      }

      const existing = await authRepository.findMembership(
        dependencies.db,
        invite.workspaceId,
        actor.userId,
      )

      // The invitation is left alone rather than deleted: the caller already
      // belongs, so this token cannot be theirs, and deleting somebody else's
      // invitation because a different account presented it would strand the
      // person it was actually sent to.
      if (existing !== undefined) {
        throw AppError.conflict('You already belong to that workspace')
      }

      const joiner = await authRepository.findUserById(dependencies.db, actor.userId)

      if (joiner === undefined) {
        throw new Error(`Session ${actor.sessionId} outlived the user row behind it`)
      }

      // An invitation names an address, not a person. Accepting it with a
      // different account would let a leaked or forwarded token seat anyone,
      // and would let that account claim credit for controlling an address
      // it never proved control of.
      if (joiner.email !== invite.email) {
        throw AppError.unauthorized('That invitation is invalid or has expired')
      }

      // Ownership is never invited, only created or transferred. The column's
      // check constraint says the same; this is the service-side half of it.
      const role: MemberRole = invite.role === 'admin' ? 'admin' : 'member'
      const memberId = dependencies.createId('teamMember')

      return dependencies.transaction(async ({ tx, events }) => {
        try {
          await repository.insertMember(tx, {
            id: memberId,
            workspaceId: invite.workspaceId,
            userId: actor.userId,
            role,
            joinedAt: now,
          })
        } catch (error: unknown) {
          // The membership check above answers this for every caller who is not
          // racing a second accept of their own. This is what catches that one.
          if (postgresErrorCode(error) === UNIQUE_VIOLATION) {
            throw AppError.conflict('You already belong to that workspace')
          }

          throw error
        }

        // The checks above read the invitation before this transaction. It can
        // have been revoked, resent with a new token, or accepted since then,
        // so it is spent in one statement that holds those conditions. The
        // throw rolls the membership back.
        if (!(await repository.spendInvite(tx, invite.id, tokenHash, now))) {
          throw AppError.unauthorized('That invitation is invalid or has expired')
        }

        // The token was mailed to the invited address and to nowhere else, so
        // holding it is proof of that mailbox: the same proof a verification
        // link gives. It is proof of no other address. The address is part of
        // the statement, so an account that has moved to a different address
        // since the comparison above stays unverified. A no-op if the account
        // was already verified, and then nothing is published.
        if (await authRepository.markEmailAddressVerified(tx, actor.userId, invite.email, now)) {
          events.emitAccountEvent('auth.user.email_verified', { type: 'user', id: actor.userId }, {
            userId: actor.userId,
            email: invite.email,
          })
        }

        await authRepository.setActiveWorkspace(tx, actor.sessionId, invite.workspaceId)

        const workspace = await repository.findWorkspace(tx, invite.workspaceId)

        if (workspace === undefined) {
          throw AppError.notFound('Workspace not found')
        }

        events.emit(
          'workspace.member.joined',
          { type: 'member', id: memberId },
          { userId: actor.userId },
        )

        return toWorkspaceView(workspace)
      }, { workspaceId: invite.workspaceId, actor: toEventActor(actor) })
    },

    async listModuleSettings(actor, workspaceId) {
      await requireMembership(actor, workspaceId, 'member')

      return Promise.all(
        dependencies.toggleableModuleIds.map(async (moduleId) => {
          const entitlement = await dependencies.entitlements.check(workspaceId, moduleCapabilityName(moduleId))

          return {
            moduleId,
            enabled: entitlement.kind === 'flag' ? entitlement.granted : true,
            locked: dependencies.moduleConfigOverrides?.[moduleId] !== undefined,
          }
        }),
      )
    },

    async setModuleEnabled(actor, workspaceId, moduleId, enabled) {
      await requireMembership(actor, workspaceId, 'admin')

      if (!dependencies.toggleableModuleIds.includes(moduleId)) {
        throw AppError.notFound('Module not found')
      }

      if (dependencies.moduleConfigOverrides?.[moduleId] !== undefined) {
        throw AppError.conflict('This module is locked by the deployment configuration')
      }

      await repository.upsertModuleSetting(dependencies.db, {
        id: dependencies.createId('moduleSetting'),
        workspaceId,
        moduleId,
        enabled,
        updatedAt: dependencies.now(),
      })

      return { moduleId, enabled, locked: false }
    },
  }
}
