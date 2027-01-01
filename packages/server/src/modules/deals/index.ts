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
import { registerDealsBulkActions } from './bulkActions.ts'
import { dealsEvents } from './events.ts'
import { dealsRoutes } from './openapi.ts'
import { mountDealsRoutes } from './routes.ts'
import * as schema from './schema.ts'
import { createDealsService } from './service.ts'
import { registerDealsTools } from './tools.ts'

/**
 * Deals: the sales pipeline.
 *
 * Requires its relations because creating one checks that the company, stage,
 * owner, and people are all in the caller's workspace before linking them, and
 * `activities` because every write leaves its timeline entry in the same
 * transaction. Also requires `custom-fields` so the validator is present when
 * this service constructs.
 */
export function createDealsModule(migrationsDirectory: string): KelpieModule {
  return {
    id: 'deals',
    requires: ['companies', 'people', 'pipelines', 'activities', 'custom-fields'],
    events: dealsEvents,

    register(context) {
      const conversions = createConversionsFromContext(context)
      const service = createDealsService({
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
        mountDealsRoutes(router, { db: context.db, now: context.now, service, conversions })
      })

      context.describeRoutes(dealsRoutes)

      registerDealsTools(context.mcp, service, conversions)

      context.bulkActions.target({
        targetType: 'deal',
        resource: 'deals',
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
        existingIds: (actor, ids) => existingTargetIds(context.db, actor, 'deal', ids),
        recordNames: (actor, ids) => targetNames(context.db, actor, 'deal', ids),
        capabilities: {
          remove: (actor, id) => service.remove(actor, id),
          tags: tagsThrough(service),
          owner: ownerThrough(service),
          customFields: customFieldsThrough(service),
        },
      })

      registerDealsBulkActions(context.bulkActions, context.db, service)

      return Promise.resolve()
    },
  }
}
