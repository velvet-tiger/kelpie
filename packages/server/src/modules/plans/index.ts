import { PLAN_ITEM_STATUSES, PLAN_ITEM_TARGET_TYPES } from '@kelpie/schemas'
import { z } from 'zod'

import { isoDateSchema } from '../../lib/dates.ts'
import type { KelpieModule } from '../../runtime/module.ts'
import {
  bulkEnumFilter,
  bulkIdFilter,
  collectListIds,
  existingTargetIds,
  targetNames,
} from '../bulkActionTargets.ts'
import { registerPlansBulkActions } from './bulkActions.ts'
import { plansEvents } from './events.ts'
import { plansRoutes } from './openapi.ts'
import { mountPlansRoutes } from './routes.ts'
import * as schema from './schema.ts'
import { createPlansService } from './service.ts'
import { registerPlansTools } from './tools.ts'

/**
 * Plan items: the dated next steps on the four pipelines.
 *
 * Requires `workspace` for the owner reference. It does not require
 * `activities`: a plan item writes no timeline entry, because `ACTIVITY_KINDS`
 * has no value that describes one.
 */
export function createPlansModule(migrationsDirectory: string): KelpieModule {
  return {
    id: 'plans',
    requires: ['workspace'],
    structural: true,
    events: plansEvents,

    register(context) {
      const service = createPlansService({
        db: context.db,
        transaction: context.transaction,
        createId: context.createId,
        now: context.now,
      })

      context.schema(schema, migrationsDirectory)

      context.routes((router) => {
        mountPlansRoutes(router, { db: context.db, now: context.now, service })
      })

      context.describeRoutes(plansRoutes)

      registerPlansTools(context.mcp, service)

      context.bulkActions.target({
        targetType: 'plan_item',
        resource: 'plan_items',
        filter: z.strictObject({
          target_type: z.enum(PLAN_ITEM_TARGET_TYPES).optional(),
          target_id: bulkIdFilter.optional(),
          status: bulkEnumFilter(PLAN_ITEM_STATUSES).optional(),
          from: isoDateSchema.optional(),
          to: isoDateSchema.optional(),
        }),
        listIds: (actor, filter, limit, except) =>
          collectListIds(
            (query) =>
              service.list(
                actor,
                {
                  targetType: filter.target_type,
                  targetIds: filter.target_id,
                  statuses: filter.status,
                  from: filter.from,
                  to: filter.to,
                },
                query,
              ),
            limit,
            except,
          ),
        existingIds: (actor, ids) => existingTargetIds(context.db, actor, 'plan_item', ids),
        recordNames: (actor, ids) => targetNames(context.db, actor, 'plan_item', ids),
        capabilities: {
          remove: (actor, id) => service.remove(actor, id),
        },
      })

      registerPlansBulkActions(context.bulkActions, context.db, service)

      return Promise.resolve()
    },
  }
}
