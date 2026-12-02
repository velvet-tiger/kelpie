import type { BulkActionRegistry } from '../../runtime/bulkActions.ts'
import { setFieldAction } from '../bulkActionTargets.ts'
import type { AttendancesService } from './attendances.ts'
import { updateAttendanceBody, updateEventBody } from './routes.ts'
import type { EventsService } from './service.ts'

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
}
