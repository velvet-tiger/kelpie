import { z } from 'zod'

import { isAiAuthor } from '../../lib/actor.ts'
import type { Actor } from '../../lib/actor.ts'
import type { BulkActionRegistry } from '../../runtime/bulkActions.ts'
import { setFieldAction } from '../bulkActionTargets.ts'
import type { DecisionsService } from './service.ts'

/**
 * Who may confirm decisions in bulk: the people `confirm` accepts, a
 * signed-in member and never a model. No API key or OAuth token confirms
 * one, whatever its scopes, so the catalog hides the action from them.
 */
function refusesConfirm(actor: Actor): string | null {
  return actor.kind !== 'session' || isAiAuthor(actor) ? 'Only a signed-in member can confirm a decision' : null
}

/** Bulk actions on decisions, through the decisions service's own confirm. */
export function registerDecisionsBulkActions(registry: BulkActionRegistry, service: DecisionsService): void {
  registry.action(
    setFieldAction({
      key: 'decisions.confirm',
      label: 'Confirm',
      targetType: 'decision',
      params: z.strictObject({}),
      refuses: refusesConfirm,
      get: (actor, id) => service.get(actor, id),
      isSet: (decision) => decision.confirmedAt !== null,
      // No version check: the job confirms whatever text each decision holds
      // when its turn comes, as a confirm without `updated_at` does.
      write: (actor, id) => service.confirm(actor, id, { updatedAt: undefined }),
    }),
  )
}
