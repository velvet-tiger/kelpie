import { ATTENDANCE_STATUSES, EVENT_FORMATS, EVENT_STATUSES } from '@kelpie/schemas'
import { z } from 'zod'

import type { KelpieModule } from '../../runtime/module.ts'
import { createActivityRecorder } from '../activities/index.ts'
import { createCustomFieldValues } from '../custom-fields/index.ts'
import {
  bulkEnumFilter,
  bulkIdFilter,
  bulkTermFilter,
  collectListIds,
  customFieldsThrough,
  existingTargetIds,
  ownerThrough,
  tagsThrough,
  targetNames,
} from '../bulkActionTargets.ts'
import { registerEventsBulkActions } from './bulkActions.ts'
import { createAttendancesService } from './attendances.ts'
import { crmEventsCatalog } from './catalog.ts'
import { eventsRoutes } from './openapi.ts'
import { mountEventsRoutes } from './routes.ts'
import * as schema from './schema.ts'
import { createEventsService } from './service.ts'
import { registerEventsTools } from './tools.ts'

/**
 * Events: dated gatherings, attendances, and Event-only associations.
 *
 * Requires people (attendees), activities (timeline), and custom-fields
 * (workspace-defined attributes on the Event). Associations resolve other
 * modules' tables directly, the way notes resolve polymorphic targets.
 */
export function createEventsModule(migrationsDirectory: string): KelpieModule {
  return {
    id: 'events',
    requires: ['people', 'activities', 'custom-fields'],
    events: crmEventsCatalog,

    register(context) {
      const recordActivity = createActivityRecorder({
        createId: context.createId,
        now: context.now,
      })
      const shared = {
        db: context.db,
        transaction: context.transaction,
        createId: context.createId,
        now: context.now,
        recordActivity,
      }

      context.schema(schema, migrationsDirectory)

      const events = createEventsService({
        ...shared,
        customFields: createCustomFieldValues({ db: context.db }),
      })
      const attendances = createAttendancesService(shared)

      context.routes((router) => {
        mountEventsRoutes(router, { db: context.db, now: context.now, events, attendances })
      })

      context.describeRoutes(eventsRoutes)

      registerEventsTools(context.mcp, { events, attendances })

      context.bulkActions.target({
        targetType: 'event',
        resource: 'events',
        filter: z.strictObject({
          q: bulkTermFilter.optional(),
          status: bulkEnumFilter(EVENT_STATUSES).optional(),
          format: bulkEnumFilter(EVENT_FORMATS).optional(),
          owner_id: bulkIdFilter.optional(),
          from: z.iso.datetime().optional(),
          to: z.iso.datetime().optional(),
        }),
        listIds: (actor, filter, limit, except) =>
          collectListIds(
            (query) =>
              events.list(
                actor,
                {
                  term: filter.q,
                  statuses: filter.status,
                  formats: filter.format,
                  ownerIds: filter.owner_id,
                  from: filter.from === undefined ? undefined : new Date(filter.from),
                  to: filter.to === undefined ? undefined : new Date(filter.to),
                },
                query,
              ),
            limit,
            except,
          ),
        existingIds: (actor, ids) => existingTargetIds(context.db, actor, 'event', ids),
        recordNames: (actor, ids) => targetNames(context.db, actor, 'event', ids),
        capabilities: {
          remove: (actor, id) => events.remove(actor, id),
          tags: tagsThrough(events),
          owner: ownerThrough(events),
          customFields: customFieldsThrough(events),
        },
      })

      context.bulkActions.target({
        targetType: 'attendance',
        resource: 'attendances',
        filter: z.strictObject({
          event_id: bulkIdFilter.optional(),
          person_id: bulkIdFilter.optional(),
          status: bulkEnumFilter(ATTENDANCE_STATUSES).optional(),
        }),
        listIds: (actor, filter, limit, except) =>
          collectListIds(
            (query) =>
              attendances.list(
                actor,
                {
                  eventIds: filter.event_id,
                  personIds: filter.person_id,
                  statuses: filter.status,
                },
                query,
              ),
            limit,
            except,
          ),
        existingIds: (actor, ids) => existingTargetIds(context.db, actor, 'attendance', ids),
        recordNames: (actor, ids) => targetNames(context.db, actor, 'attendance', ids),
        capabilities: {
          remove: (actor, id) => attendances.remove(actor, id),
        },
      })

      registerEventsBulkActions(context.bulkActions, { events, attendances })

      return Promise.resolve()
    },
  }
}
