import { z } from 'zod'

import { isAiAuthor } from '../../lib/actor.ts'
import type { Actor } from '../../lib/actor.ts'
import { AppError } from '../../lib/errors.ts'
import type { BulkActionRegistry } from '../../runtime/bulkActions.ts'
import { unlessGone } from '../bulkActionTargets.ts'
import type { DecisionsService } from './service.ts'

const EDITED_SINCE_SELECTED =
  'This decision changed after the job was started. Review it and confirm it on its own.'

/**
 * Who may confirm decisions in bulk: the people `confirm` accepts, a
 * signed-in member and never a model. No API key or OAuth token confirms
 * one, whatever its scopes, so the catalog hides the action from them.
 */
function refusesConfirm(actor: Actor): string | null {
  return actor.kind !== 'session' || isAiAuthor(actor) ? 'Only a signed-in member can confirm a decision' : null
}

/**
 * Bulk actions on decisions, through the decisions service's own confirm.
 *
 * A member confirms the text they chose. A decision edited after the job was
 * created holds text they never saw, so it fails with a conflict and stays a
 * proposal. The text read here is passed to `confirm` as the version the
 * member read, so an edit between this read and the write is refused by the
 * service's own check, with the same conflict.
 */
export function registerDecisionsBulkActions(registry: BulkActionRegistry, service: DecisionsService): void {
  registry.action({
    key: 'decisions.confirm',
    label: 'Confirm',
    targetTypes: ['decision'],
    params: z.strictObject({}),
    scope: 'write',
    destructive: false,
    refuses: refusesConfirm,
    run: (actor, _targetType, recordId, _params, context) =>
      unlessGone(async () => {
        const decision = await service.get(actor, recordId)

        if (decision.confirmedAt !== null) return { result: 'skipped', reason: 'unchanged' }

        if (decision.updatedAt.getTime() > context.jobCreatedAt.getTime()) {
          throw AppError.conflict(EDITED_SINCE_SELECTED)
        }

        try {
          await service.confirm(actor, recordId, { updatedAt: decision.updatedAt })
        } catch (error: unknown) {
          // The service's stale-text refusal, worded for a job.
          if (error instanceof AppError && error.code === 'conflict') throw AppError.conflict(EDITED_SINCE_SELECTED)
          throw error
        }

        return { result: 'succeeded' }
      }),
  })
}
