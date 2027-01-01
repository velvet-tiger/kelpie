import {
  ATTENDANCE_STATUSES,
  EVENT_ASSOCIATION_TARGET_TYPES,
  EVENT_FORMATS,
  EVENT_STATUSES,
  attendanceSchema,
  eventAssociationRowSchema,
  eventSchema,
} from '@kelpie/schemas'
import { z } from 'zod'

import { crudRoutes, enumQuery, idQuery, pageQuery, termQuery } from '../../lib/routeDescriptions.ts'
import type { NamedSchema, RouteDescription } from '../../lib/routeDescriptions.ts'
import { ATTENDANCE_SORTS, DEFAULT_ATTENDANCE_SORT, DEFAULT_EVENT_SORT, EVENT_SORTS } from './repository.ts'
import {
  createAttendanceBody,
  createEventBody,
  nestedCreateAttendanceBody,
  updateAttendanceBody,
  updateEventBody,
} from './routes.ts'

const attendance: NamedSchema = { name: 'Attendance', schema: attendanceSchema }

const RANGE_RULE = '`ends_at` is not before `starts_at`.'

const attendanceStatus = enumQuery(
  'status',
  'Keeps the attendances in any of these states.',
  ATTENDANCE_STATUSES,
  { repeatable: true },
)

/** `/v1/events`, `/v1/attendances` and `/v1/event-associations`, as the OpenAPI document describes them. */
export const eventsRoutes: readonly RouteDescription[] = [
  ...crudRoutes({
    path: '/events',
    operations: 'events',
    tag: 'Events',
    one: 'an event',
    many: 'events',
    record: { name: 'Event', schema: eventSchema },
    create: createEventBody,
    update: updateEventBody,
    createErrors: [404],
    notes: { create: RANGE_RULE, update: RANGE_RULE },
    sorts: EVENT_SORTS,
    defaultSort: DEFAULT_EVENT_SORT,
    filters: [
      termQuery(),
      enumQuery('status', 'Keeps the events in any of these states.', EVENT_STATUSES, { repeatable: true }),
      enumQuery('format', 'Keeps the events of any of these formats.', EVENT_FORMATS, { repeatable: true }),
      idQuery('owner_id', 'Keeps the events any of these members own.'),
      { name: 'from', description: 'Keeps the events that start at or after this time.', schema: z.iso.datetime() },
      { name: 'to', description: 'Keeps the events that start at or before this time.', schema: z.iso.datetime() },
    ],
  }),
  {
    method: 'GET',
    path: '/events/:id/attendances',
    operationId: 'events_attendances_list',
    tag: 'Attendances',
    summary: 'List the attendances of an event',
    query: [attendanceStatus, ...pageQuery(ATTENDANCE_SORTS, DEFAULT_ATTENDANCE_SORT)],
    responses: [{ status: 200, description: 'A page of attendances.', page: attendance }],
  },
  {
    method: 'POST',
    path: '/events/:id/attendances',
    operationId: 'events_attendances_create',
    tag: 'Attendances',
    summary: 'Add a person to an event',
    body: { name: 'EventAttendanceCreate', schema: nestedCreateAttendanceBody },
    responses: [{ status: 201, description: 'Created.', json: attendance }],
  },
  ...crudRoutes({
    path: '/attendances',
    operations: 'attendances',
    tag: 'Attendances',
    one: 'an attendance',
    many: 'attendances',
    record: attendance,
    create: createAttendanceBody,
    update: updateAttendanceBody,
    createErrors: [404],
    sorts: ATTENDANCE_SORTS,
    defaultSort: DEFAULT_ATTENDANCE_SORT,
    filters: [
      idQuery('event_id', 'Keeps the attendances of any of these events.'),
      idQuery('person_id', 'Keeps the attendances of any of these people.'),
      attendanceStatus,
    ],
  }),
  {
    method: 'GET',
    path: '/event-associations',
    operationId: 'event_associations_list',
    tag: 'Events',
    summary: 'List the events associated with one record',
    description: 'Not paged: `next_cursor` is always null.',
    query: [
      enumQuery('target_type', 'The type of the record.', EVENT_ASSOCIATION_TARGET_TYPES, { required: true }),
      { ...idQuery('target_id', 'The record.'), repeatable: false, required: true },
    ],
    responses: [
      {
        status: 200,
        description: 'The associations.',
        page: { name: 'EventAssociation', schema: eventAssociationRowSchema },
      },
    ],
  },
]
