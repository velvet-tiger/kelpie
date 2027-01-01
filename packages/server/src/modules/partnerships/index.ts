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
import { registerPartnershipsBulkActions } from './bulkActions.ts'
import { partnershipsEvents } from './events.ts'
import { partnershipsRoutes } from './openapi.ts'
import { mountPartnershipsRoutes } from './routes.ts'
import * as schema from './schema.ts'
import { createPartnershipsService } from './service.ts'
import { registerPartnershipsTools } from './tools.ts'

/**
 * Partnerships: ongoing two-way relationships.
 *
 * Requires its relations because creating one checks that the company, stage,
 * owner, and key people are all in the caller's workspace before linking them,
 * and `activities` because every write leaves its timeline entry in the same
 * transaction.
 */
export function createPartnershipsModule(migrationsDirectory: string): KelpieModule {
  return {
    id: 'partnerships',
    requires: ['companies', 'people', 'pipelines', 'activities', 'custom-fields'],
    events: partnershipsEvents,

    register(context) {
      const conversions = createConversionsFromContext(context)
      const service = createPartnershipsService({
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
        mountPartnershipsRoutes(router, { db: context.db, now: context.now, service, conversions })
      })

      context.describeRoutes(partnershipsRoutes)

      registerPartnershipsTools(context.mcp, service, conversions)

      context.bulkActions.target({
        targetType: 'partnership',
        resource: 'partnerships',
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
        existingIds: (actor, ids) => existingTargetIds(context.db, actor, 'partnership', ids),
        recordNames: (actor, ids) => targetNames(context.db, actor, 'partnership', ids),
        capabilities: {
          remove: (actor, id) => service.remove(actor, id),
          tags: tagsThrough(service),
          owner: ownerThrough(service),
          customFields: customFieldsThrough(service),
        },
      })

      registerPartnershipsBulkActions(context.bulkActions, context.db, service)

      return Promise.resolve()
    },
  }
}
