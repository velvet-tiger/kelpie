import { CANDIDATE_STATUSES } from '@kelpie/schemas'
import { z } from 'zod'

import type { KelpieModule } from '../../runtime/module.ts'
import { createActivityRecorder } from '../activities/index.ts'
import {
  bulkEnumFilter,
  bulkIdFilter,
  collectListIds,
  existingTargetIds,
  targetNames,
} from '../bulkActionTargets.ts'
import { registerHiringBulkActions } from './bulkActions.ts'
import { createCandidatesService } from './candidates.ts'
import { hiringEvents } from './events.ts'
import { createRolesService } from './roles.ts'
import { hiringRoutes } from './openapi.ts'
import { mountHiringRoutes } from './routes.ts'
import * as schema from './schema.ts'
import { registerHiringTools } from './tools.ts'

/**
 * Hiring: the roles a workspace is filling, and the people up for them.
 *
 * Two resources rather than one, because they have different lives. A Role
 * outlives the candidacies on it, and a Candidate is the link that carries the
 * pipeline state — a shape Person cannot hold, since one person can be in
 * process for one role and in the nurture pile for another.
 *
 * Requires `people` because both ends of a candidacy are checked against the
 * caller's workspace before it is linked, and `activities` because every write
 * leaves its entry on the person's timeline in the same transaction.
 */
export function createHiringModule(migrationsDirectory: string): KelpieModule {
  return {
    id: 'hiring',
    requires: ['people', 'activities'],
    events: hiringEvents,

    register(context) {
      const recordActivity = createActivityRecorder({
        createId: context.createId,
        now: context.now,
      })
      const services = {
        db: context.db,
        transaction: context.transaction,
        createId: context.createId,
        now: context.now,
        recordActivity,
      }

      context.schema(schema, migrationsDirectory)

      const hiring = {
        roles: createRolesService(services),
        candidates: createCandidatesService(services),
      }

      context.routes((router) => {
        mountHiringRoutes(router, { db: context.db, now: context.now, ...hiring })
      })

      context.describeRoutes(hiringRoutes)

      registerHiringTools(context.mcp, hiring)

      context.bulkActions.target({
        targetType: 'candidate',
        resource: 'candidates',
        filter: z.strictObject({
          role_id: bulkIdFilter.optional(),
          person_id: bulkIdFilter.optional(),
          status: bulkEnumFilter(CANDIDATE_STATUSES).optional(),
        }),
        listIds: (actor, filter, limit, except) =>
          collectListIds(
            (query) =>
              hiring.candidates.list(
                actor,
                {
                  roleIds: filter.role_id,
                  personIds: filter.person_id,
                  statuses: filter.status,
                },
                query,
              ),
            limit,
            except,
          ),
        existingIds: (actor, ids) => existingTargetIds(context.db, actor, 'candidate', ids),
        recordNames: (actor, ids) => targetNames(context.db, actor, 'candidate', ids),
        capabilities: {
          remove: (actor, id) => hiring.candidates.remove(actor, id),
        },
      })

      registerHiringBulkActions(context.bulkActions, hiring)

      return Promise.resolve()
    },
  }
}
