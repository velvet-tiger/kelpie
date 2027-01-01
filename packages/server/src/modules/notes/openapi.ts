import { RECORD_TARGET_TYPES, noteSchema } from '@kelpie/schemas'

import { booleanQuery, crudRoutes, enumQuery, idQuery } from '../../lib/routeDescriptions.ts'
import type { RouteDescription } from '../../lib/routeDescriptions.ts'
import { DEFAULT_NOTE_SORT, NOTE_SORTS } from './repository.ts'
import { createBody, updateBody } from './routes.ts'

/** `/v1/notes`, as the OpenAPI document describes it. */
export const notesRoutes: readonly RouteDescription[] = crudRoutes({
  path: '/notes',
  operations: 'notes',
  tag: 'Notes',
  one: 'a note',
  many: 'notes',
  record: { name: 'Note', schema: noteSchema },
  create: createBody,
  update: updateBody,
  listErrors: [404],
  createErrors: [404],
  sorts: NOTE_SORTS,
  defaultSort: DEFAULT_NOTE_SORT,
  filters: [
    enumQuery('target_type', 'The type of the records to read notes for.', RECORD_TARGET_TYPES, { required: true }),
    { ...idQuery('target_id', 'The records to read notes for.'), required: true },
    booleanQuery('pinned', 'True keeps the pinned notes. False keeps the others.'),
  ],
  notes: {
    list: 'A note list always names the records it is for.',
  },
})
