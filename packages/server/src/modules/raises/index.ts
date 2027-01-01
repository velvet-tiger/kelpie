import { z } from 'zod'

import type { KelpieModule } from '../../runtime/module.ts'
import { createActivityRecorder } from '../activities/index.ts'
import { createConversionsFromContext } from '../conversions/index.ts'
import { createCustomFieldValues } from '../custom-fields/index.ts'
import {
  bulkIdFilter,
  bulkTermFilter,
  collectListIds,
  customFieldsThrough,
  existingTargetIds,
  ownerThrough,
  tagsThrough,
  targetNames,
} from '../bulkActionTargets.ts'
import { registerRaisesBulkActions } from './bulkActions.ts'
import { raisesEvents } from './events.ts'
import { raisesRoutes } from './openapi.ts'
import { mountRaisesRoutes } from './routes.ts'
import * as schema from './schema.ts'
import { createRaisesService } from './service.ts'
import { registerRaisesTools } from './tools.ts'

/**
 * Raises: fundraising processes, one per firm per round.
 *
 * Requires its relations because creating one checks that the firm, stage,
 * owner, and key people are all in the caller's workspace before linking them,
 * and `activities` because every write leaves its timeline entry in the same
 * transaction.
 */
export function createRaisesModule(migrationsDirectory: string): KelpieModule {
  return {
    id: 'raises',
    requires: ['companies', 'people', 'pipelines', 'activities', 'custom-fields'],
    events: raisesEvents,

    register(context) {
      const conversions = createConversionsFromContext(context)
      const service = createRaisesService({
        db: context.db,
        transaction: context.transaction,
        createId: context.createId,
        now: context.now,
        recordActivity: createActivityRecorder({
          createId: context.createId,
          now: context.now,
        }),
        customFields: createCustomFieldValues({ db: context.db }),
      })

      context.schema(schema, migrationsDirectory)

      context.routes((router) => {
        mountRaisesRoutes(router, { db: context.db, now: context.now, service, conversions })
      })

      context.describeRoutes(raisesRoutes)

      registerRaisesTools(context.mcp, service, conversions)

      context.bulkActions.target({
        targetType: 'raise',
        resource: 'raises',
        filter: z.strictObject({
          q: bulkTermFilter.optional(),
          company_id: bulkIdFilter.optional(),
          stage_id: bulkIdFilter.optional(),
          person_id: bulkIdFilter.optional(),
        }),
        listIds: (actor, filter, limit, except) =>
          collectListIds(
            (query) =>
              service.list(
                actor,
                {
                  term: filter.q,
                  companyIds: filter.company_id,
                  stageIds: filter.stage_id,
                  personIds: filter.person_id,
                },
                query,
              ),
            limit,
            except,
          ),
        existingIds: (actor, ids) => existingTargetIds(context.db, actor, 'raise', ids),
        recordNames: (actor, ids) => targetNames(context.db, actor, 'raise', ids),
        capabilities: {
          remove: (actor, id) => service.remove(actor, id),
          tags: tagsThrough(service),
          owner: ownerThrough(service),
          customFields: customFieldsThrough(service),
        },
      })

      registerRaisesBulkActions(context.bulkActions, context.db, service)

      return Promise.resolve()
    },
  }
}
