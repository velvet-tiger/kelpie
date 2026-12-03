import { AppError } from '../../lib/errors.ts'
import type { BulkActionRegistry, BulkRecordOutcome } from '../../runtime/bulkActions.ts'
import { setFieldAction } from '../bulkActionTargets.ts'
import type { AttendancesService } from './attendances.ts'
import { createAttendanceBody, updateAttendanceBody, updateEventBody } from './routes.ts'
import type { EventsService } from './service.ts'

const ALREADY_INVITED: BulkRecordOutcome = { result: 'skipped', reason: 'already_attending' }

/** Bulk actions on events and attendances, through their own services. */
export function registerEventsBulkActions(
  registry: BulkActionRegistry,
  services: { readonly events: EventsService; readonly attendances: AttendancesService },
): void {
  registry.action(
    setFieldAction({
      key: 'events.set_status',
      label: 'Set status',
      targetType: 'event',
      params: updateEventBody.pick({ status: true }).required(),
      get: (actor, id) => services.events.get(actor, id),
      isSet: (event, params) => event.status === params.status,
      write: (actor, id, params) => services.events.update(actor, id, { status: params.status }),
    }),
  )

  registry.action(
    setFieldAction({
      key: 'events.set_rsvp',
      label: 'Set RSVP status',
      targetType: 'attendance',
      params: updateAttendanceBody.pick({ status: true }).required(),
      get: (actor, id) => services.attendances.get(actor, id),
      isSet: (attendance, params) => attendance.status === params.status,
      write: (actor, id, params) => services.attendances.update(actor, id, { status: params.status }),
    }),
  )

  // Creates an Attendance, so it needs the attendance write scope as well as
  // the person's: a key that may not register people for events may not do
  // it ten thousand at a time either.
  registry.action({
    key: 'events.invite',
    label: 'Invite to event',
    targetTypes: ['person'],
    params: createAttendanceBody.pick({ event_id: true }),
    scope: 'write',
    extraScopes: ['attendances:write'],
    destructive: false,
    // Once here, so an unknown event is one 404 at create, not a failure per person.
    check: async (actor, _targetType, params) => {
      await services.events.get(actor, params.event_id)
    },
    run: async (actor, _targetType, personId, params) => {
      const filters = { eventIds: [params.event_id], personIds: [personId] }
      const existing = await services.attendances.list(actor, filters, { limit: '1' })

      if (existing.items.length > 0) return ALREADY_INVITED

      try {
        await services.attendances.create(actor, {
          eventId: params.event_id,
          personId,
          status: 'registered',
          source: 'manual',
        })
      } catch (error: unknown) {
        // Registered by someone else since the read: the state the action asks for.
        if (error instanceof AppError && error.code === 'conflict') return ALREADY_INVITED

        throw error
      }

      return { result: 'succeeded' }
    },
  })
}
