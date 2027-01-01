import { RECORD_TARGET_TYPES } from '@kelpie/schemas'
import { z } from 'zod'

import type { KelpieModule } from '../../runtime/module.ts'
import {
  bulkIdFilter,
  bulkTermFilter,
  collectListIds,
  existingTargetIds,
  targetNames,
} from '../bulkActionTargets.ts'
import { registerDecisionsBulkActions } from './bulkActions.ts'
import { decisionsEvents } from './events.ts'
import { decisionsRoutes } from './openapi.ts'
import { mountDecisionsRoutes } from './routes.ts'
import * as schema from './schema.ts'
import { createDecisionsService } from './service.ts'
import { registerDecisionsTools } from './tools.ts'

/**
 * Decisions: what the workspace decided or promised, on the record it is about
 * and on one workspace-wide list.
 *
 * No `activities` requirement: a decision write files no timeline entry,
 * because `ACTIVITY_KINDS` has no value that describes one (the plans
 * precedent).
 */
export function createDecisionsModule(migrationsDirectory: string): KelpieModule {
  return {
    id: 'decisions',
    requires: ['workspace'],
    structural: true,
    events: decisionsEvents,

    register(context) {
      const service = createDecisionsService({
        db: context.db,
        transaction: context.transaction,
        createId: context.createId,
        now: context.now,
      })

      context.schema(schema, migrationsDirectory)

      context.routes((router) => {
        mountDecisionsRoutes(router, { db: context.db, now: context.now, service })
      })

      context.describeRoutes(decisionsRoutes)

      registerDecisionsTools(context.mcp, service)

      context.bulkActions.target({
        targetType: 'decision',
        resource: 'decisions',
        filter: z.strictObject({
          target_type: z.enum(RECORD_TARGET_TYPES).optional(),
          target_id: bulkIdFilter.optional(),
          q: bulkTermFilter.optional(),
          confirmed: z.boolean().optional(),
        }),
        listIds: (actor, filter, limit, except) =>
          collectListIds(
            (query) =>
              service.list(
                actor,
                {
                  targetType: filter.target_type,
                  targetIds: filter.target_id,
                  term: filter.q,
                  confirmed: filter.confirmed,
                },
                query,
              ),
            limit,
            except,
          ),
        existingIds: (actor, ids) => existingTargetIds(context.db, actor, 'decision', ids),
        recordNames: (actor, ids) => targetNames(context.db, actor, 'decision', ids),
        capabilities: {
          remove: (actor, id) => service.remove(actor, id),
        },
      })

      registerDecisionsBulkActions(context.bulkActions, service)

      return Promise.resolve()
    },
  }
}
