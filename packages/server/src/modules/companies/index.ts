import { z } from 'zod'

import type { KelpieModule } from '../../runtime/module.ts'
import { createActivityRecorder } from '../activities/index.ts'
import { createCustomFieldValues } from '../custom-fields/index.ts'
import {
  bulkIdFilter,
  bulkTermFilter,
  collectListIds,
  customFieldsThrough,
  existingTargetIds,
  tagsThrough,
  targetNames,
} from '../bulkActionTargets.ts'
import { registerCompaniesBulkActions } from './bulkActions.ts'
import { companiesEvents } from './events.ts'
import { companiesRoutes } from './openapi.ts'
import { mountCompaniesRoutes } from './routes.ts'
import * as schema from './schema.ts'
import { createCompaniesService } from './service.ts'
import { registerCompaniesTools } from './tools.ts'

/**
 * Companies: the organisations behind the people.
 *
 * Requires `workspace` only. People reach companies through Position, which is
 * its own module, so nothing here depends on `people`.
 */
export function createCompaniesModule(migrationsDirectory: string): KelpieModule {
  return {
    id: 'companies',
    requires: ['workspace', 'activities', 'custom-fields'],
    structural: true,
    events: companiesEvents,

    register(context) {
      const service = createCompaniesService({
        db: context.db,
        transaction: context.transaction,
        createId: context.createId,
        now: context.now,
        recordActivity: createActivityRecorder({
          createId: context.createId,
          now: context.now,
        }),
        customFields: createCustomFieldValues({ db: context.db }),
        entitlements: context.entitlements,
      })

      context.schema(schema, migrationsDirectory)

      context.routes((router) => {
        mountCompaniesRoutes(router, { db: context.db, now: context.now, service })
      })

      context.describeRoutes(companiesRoutes)

      registerCompaniesTools(context.mcp, service)

      context.bulkActions.target({
        targetType: 'company',
        resource: 'companies',
        filter: z.strictObject({
          q: bulkTermFilter.optional(),
          person_id: bulkIdFilter.optional(),
          is_own: z.boolean().optional(),
        }),
        listIds: (actor, filter, limit, except) =>
          collectListIds(
            (query) =>
              service.list(
                actor,
                {
                  term: filter.q,
                  personIds: filter.person_id,
                  isOwn: filter.is_own,
                },
                query,
              ),
            limit,
            except,
          ),
        existingIds: (actor, ids) => existingTargetIds(context.db, actor, 'company', ids),
        recordNames: (actor, ids) => targetNames(context.db, actor, 'company', ids),
        capabilities: {
          remove: (actor, id) => service.remove(actor, id),
          tags: tagsThrough(service),
          customFields: customFieldsThrough(service),
        },
      })

      registerCompaniesBulkActions(context.bulkActions, service)

      return Promise.resolve()
    },
  }
}
