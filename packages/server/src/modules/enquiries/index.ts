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
import { registerEnquiriesBulkActions } from './bulkActions.ts'
import { enquiriesEvents } from './events.ts'
import { enquiriesRoutes } from './openapi.ts'
import { mountEnquiriesRoutes } from './routes.ts'
import * as schema from './schema.ts'
import { createEnquiriesService } from './service.ts'
import { registerEnquiriesTools } from './tools.ts'

/**
 * Enquiries: the top-of-funnel pipeline.
 *
 * Requires its relations because creating one checks that the company, stage,
 * and owner are all in the caller's workspace before linking them, and
 * `activities` because every write leaves its timeline entry in the same
 * transaction. `deals` is required for `convertToDeal`, which inserts into
 * the deals table directly (the standard cross-module write pattern).
 */
export function createEnquiriesModule(migrationsDirectory: string): KelpieModule {
  return {
    id: 'enquiries',
    requires: ['companies', 'pipelines', 'activities', 'custom-fields', 'deals'],
    events: enquiriesEvents,

    register(context) {
      const conversions = createConversionsFromContext(context)
      const service = createEnquiriesService({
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
        mountEnquiriesRoutes(router, { db: context.db, now: context.now, service, conversions })
      })

      context.describeRoutes(enquiriesRoutes)

      registerEnquiriesTools(context.mcp, service, conversions)

      context.bulkActions.target({
        targetType: 'enquiry',
        resource: 'enquiries',
        filter: z.strictObject({
          q: bulkTermFilter.optional(),
          source: bulkIdFilter.optional(),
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
                  sources: filter.source,
                  companyIds: filter.company_id,
                  stageIds: filter.stage_id,
                  personIds: filter.person_id,
                },
                query,
              ),
            limit,
            except,
          ),
        existingIds: (actor, ids) => existingTargetIds(context.db, actor, 'enquiry', ids),
        recordNames: (actor, ids) => targetNames(context.db, actor, 'enquiry', ids),
        capabilities: {
          remove: (actor, id) => service.remove(actor, id),
          tags: tagsThrough(service),
          owner: ownerThrough(service),
          customFields: customFieldsThrough(service),
        },
      })

      registerEnquiriesBulkActions(context.bulkActions, context.db, service, conversions)

      return Promise.resolve()
    },
  }
}
