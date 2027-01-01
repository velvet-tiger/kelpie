import type { KelpieModule } from '../../runtime/module.ts'
import { registerDefaultActions } from './defaultActions.ts'
import { bulkActionsEvents } from './events.ts'
import { bulkActionsRoutes } from './openapi.ts'
import { mountBulkActionsRoutes } from './routes.ts'
import { defineRunBulkJob } from './runner.ts'
import * as schema from './schema.ts'
import { createBulkActionsService } from './service.ts'
import { registerBulkActionsTools } from './tools.ts'

/**
 * Bulk actions: one action over many records of one type, as a background job.
 *
 * Owns the `bulk_jobs` table, the runner, and the six core actions. It runs
 * no record logic of its own: each record type is a target its module
 * registers on `context.bulkActions`, and each action calls that module's
 * service. Requires `auth` for the stored caller and `lists` for the list
 * actions. A module that registers a target needs no dependency on this one.
 */
export function createBulkActionsModule(migrationsDirectory: string): KelpieModule {
  return {
    id: 'bulk-actions',
    requires: ['workspace', 'auth', 'lists'],
    structural: true,
    events: bulkActionsEvents,

    register(context) {
      context.schema(schema, migrationsDirectory)

      const runJob = context.jobs.define(
        defineRunBulkJob({
          db: context.db,
          transaction: context.transaction,
          now: context.now,
          registry: context.bulkActions,
          entitlements: context.entitlements,
        }),
      )

      const service = createBulkActionsService({
        db: context.db,
        transaction: context.transaction,
        createId: context.createId,
        now: context.now,
        registry: context.bulkActions,
        entitlements: context.entitlements,
        runJob,
      })

      context.routes((router) => {
        mountBulkActionsRoutes(router, { db: context.db, now: context.now, service })
      })

      context.describeRoutes(bulkActionsRoutes)

      registerBulkActionsTools(context.mcp, service)

      registerDefaultActions({
        db: context.db,
        transaction: context.transaction,
        createId: context.createId,
        registry: context.bulkActions,
      })

      return Promise.resolve()
    },
  }
}
