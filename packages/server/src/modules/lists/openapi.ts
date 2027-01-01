import {
  RECORD_TARGET_TYPES,
  listMemberSchema,
  listMembershipSchema,
  listSchema,
  listStatsSchema,
} from '@kelpie/schemas'

import { NO_CONTENT, crudRoutes, enumQuery, idQuery, pageQuery, termQuery } from '../../lib/routeDescriptions.ts'
import type { NamedSchema, RouteDescription } from '../../lib/routeDescriptions.ts'
import { DEFAULT_LIST_MEMBER_SORT, DEFAULT_LIST_SORT, LIST_MEMBER_SORTS, LIST_SORTS } from './repository.ts'
import { addMemberBody, createBody, updateBody } from './routes.ts'

const member: NamedSchema = { name: 'ListMember', schema: listMemberSchema }

/** `/v1/lists` and `/v1/list-memberships`, as the OpenAPI document describes them. */
export const listsRoutes: readonly RouteDescription[] = [
  {
    method: 'GET',
    path: '/list-memberships',
    operationId: 'list_memberships_for',
    tag: 'Lists',
    summary: 'List the lists one record is on',
    description: 'Not paged: `next_cursor` is always null.',
    query: [
      enumQuery('target_type', 'The type of the record.', RECORD_TARGET_TYPES, { required: true }),
      { ...idQuery('target_id', 'The record.'), repeatable: false, required: true },
    ],
    errors: [404],
    responses: [
      { status: 200, description: 'The memberships.', page: { name: 'ListMembership', schema: listMembershipSchema } },
    ],
  },
  ...crudRoutes({
    path: '/lists',
    operations: 'lists',
    tag: 'Lists',
    one: 'a list',
    many: 'lists',
    record: { name: 'List', schema: listSchema },
    create: createBody,
    update: updateBody,
    sorts: LIST_SORTS,
    defaultSort: DEFAULT_LIST_SORT,
    filters: [termQuery(), enumQuery('target_type', 'Keeps the lists of this record type.', RECORD_TARGET_TYPES)],
    notes: { update: 'The record type of a list cannot change.' },
  }),
  {
    method: 'GET',
    path: '/lists/:id/stats',
    operationId: 'lists_stats',
    tag: 'Lists',
    summary: 'Get the size and growth of a list',
    responses: [{ status: 200, description: 'The figures.', json: { name: 'ListStats', schema: listStatsSchema } }],
  },
  {
    method: 'GET',
    path: '/lists/:id/members',
    operationId: 'list_members_list',
    tag: 'Lists',
    summary: 'List the members of a list',
    query: pageQuery(LIST_MEMBER_SORTS, DEFAULT_LIST_MEMBER_SORT),
    responses: [{ status: 200, description: 'A page of members.', page: member }],
  },
  {
    method: 'POST',
    path: '/lists/:id/members',
    operationId: 'list_members_add',
    tag: 'Lists',
    summary: 'Add a record to a list',
    description: 'The record must be of the type the list holds.',
    body: { name: 'ListMemberAdd', schema: addMemberBody },
    responses: [{ status: 201, description: 'Added.', json: member }],
  },
  {
    method: 'DELETE',
    path: '/lists/:id/members/:memberId',
    operationId: 'list_members_remove',
    tag: 'Lists',
    summary: 'Take a record off a list',
    description: 'Ends the membership. The record stays.',
    responses: [NO_CONTENT],
  },
]
