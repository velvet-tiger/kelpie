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
import { registerOpportunitiesBulkActions } from './bulkActions.ts'
import { opportunitiesEvents } from './events.ts'
import { opportunitiesRoutes } from './openapi.ts'
import { mountOpportunitiesRoutes } from './routes.ts'
import * as schema from './schema.ts'
import { createOpportunitiesService } from './service.ts'
import { registerOpportunitiesTools } from './tools.ts'

/**
 * Opportunities: the non-sales pipeline.
 *
 * Requires its relations because creating one checks that the company, stage,
 * and owner are all in the caller's workspace before linking them, and
 * `activities` because every write leaves its timeline entry in the same
 * transaction.
 */
export function createOpportunitiesModule(migrationsDirectory: string): KelpieModule {
  return {
    id: 'opportunities',
    requires: ['companies', 'pipelines', 'activities', 'custom-fields'],
    events: opportunitiesEvents,

    register(context) {
      const conversions = createConversionsFromContext(context)
      const service = createOpportunitiesService({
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
        mountOpportunitiesRoutes(router, { db: context.db, now: context.now, service, conversions })
      })

      context.describeRoutes(opportunitiesRoutes)

      registerOpportunitiesTools(context.mcp, service, conversions)

      context.bulkActions.target({
        targetType: 'opportunity',
        resource: 'opportunities',
        filter: z.strictObject({
          q: bulkTermFilter.optional(),
          kind: bulkIdFilter.optional(),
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
                  kinds: filter.kind,
                  companyIds: filter.company_id,
                  stageIds: filter.stage_id,
                  personIds: filter.person_id,
                },
                query,
              ),
            limit,
            except,
          ),
        existingIds: (actor, ids) => existingTargetIds(context.db, actor, 'opportunity', ids),
        recordNames: (actor, ids) => targetNames(context.db, actor, 'opportunity', ids),
        capabilities: {
          remove: (actor, id) => service.remove(actor, id),
          tags: tagsThrough(service),
          owner: ownerThrough(service),
          customFields: customFieldsThrough(service),
        },
      })

      registerOpportunitiesBulkActions(context.bulkActions, context.db, service)

      return Promise.resolve()
    },
  }
}
