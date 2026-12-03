import { z } from 'zod'

import { AppError } from '../../lib/errors.ts'
import { MAX_ID_LENGTH } from '../../lib/fieldLimits.ts'
import type { BulkActionRegistry, BulkRecordOutcome } from '../../runtime/bulkActions.ts'
import { setFieldAction } from '../bulkActionTargets.ts'
import type { CandidatesService } from './candidates.ts'
import type { RolesService } from './roles.ts'
import { updateCandidateBody } from './routes.ts'
import { IN_PROCESS } from './schema.ts'

const ALREADY_CANDIDATE: BulkRecordOutcome = { result: 'skipped', reason: 'already_candidate' }

/**
 * Bulk actions on candidates, through the candidates service. Its rule that
 * an interview stage exists only while a candidate is in process holds per
 * record: setting a stage on a candidate who is not in process fails that
 * record with the single edit's 422.
 */
export function registerHiringBulkActions(
  registry: BulkActionRegistry,
  services: { readonly roles: RolesService; readonly candidates: CandidatesService },
): void {
  const { candidates } = services

  registry.action(
    setFieldAction({
      key: 'hiring.set_status',
      label: 'Set status',
      targetType: 'candidate',
      params: updateCandidateBody.pick({ status: true }).required(),
      get: (actor, id) => candidates.get(actor, id),
      isSet: (candidate, params) => candidate.status === params.status,
      write: (actor, id, params) => candidates.update(actor, id, { status: params.status }),
    }),
  )

  registry.action(
    setFieldAction({
      key: 'hiring.set_interview_stage',
      label: 'Set interview stage',
      targetType: 'candidate',
      // Not null: clearing a stage is a status change, which the service does.
      params: z.strictObject({ interview_stage: updateCandidateBody.shape.interview_stage.unwrap().unwrap() }),
      get: (actor, id) => candidates.get(actor, id),
      isSet: (candidate, params) => candidate.interviewStage === params.interview_stage,
      write: (actor, id, params) => candidates.update(actor, id, { interviewStage: params.interview_stage }),
    }),
  )

  // Creates a Candidate, so it needs the candidate write scope as well as the
  // person's. A new candidacy starts in process, as "Add candidate" does.
  registry.action({
    key: 'hiring.add_candidate',
    label: 'Add as candidate',
    targetTypes: ['person'],
    params: z.strictObject({ role_id: z.string().min(1).max(MAX_ID_LENGTH) }),
    scope: 'write',
    extraScopes: ['candidates:write'],
    destructive: false,
    // Once here, so an unknown role is one 404 at create, not a failure per person.
    check: async (actor, _targetType, params) => {
      await services.roles.get(actor, params.role_id)
    },
    run: async (actor, _targetType, personId, params) => {
      const filters = { roleIds: [params.role_id], personIds: [personId] }
      const existing = await candidates.list(actor, filters, { limit: '1' })

      if (existing.items.length > 0) return ALREADY_CANDIDATE

      try {
        await candidates.create(actor, {
          roleId: params.role_id,
          personId,
          status: IN_PROCESS,
          interviewStage: undefined,
          referrerPersonId: null,
        })
      } catch (error: unknown) {
        // Added by someone else since the read: the state the action asks for.
        if (error instanceof AppError && error.code === 'conflict') return ALREADY_CANDIDATE

        throw error
      }

      return { result: 'succeeded' }
    },
  })
}
