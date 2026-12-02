import { z } from 'zod'

import type { BulkActionRegistry } from '../../runtime/bulkActions.ts'
import { setFieldAction } from '../bulkActionTargets.ts'
import type { CandidatesService } from './candidates.ts'
import { updateCandidateBody } from './routes.ts'

/**
 * Bulk actions on candidates, through the candidates service. Its rule that
 * an interview stage exists only while a candidate is in process holds per
 * record: setting a stage on a candidate who is not in process fails that
 * record with the single edit's 422.
 */
export function registerHiringBulkActions(registry: BulkActionRegistry, candidates: CandidatesService): void {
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
}
