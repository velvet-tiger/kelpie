import { CANDIDATE_STATUSES, ROLE_STATUSES, candidateSchema, roleSchema } from '@kelpie/schemas'

import { crudRoutes, enumQuery, idQuery, termQuery } from '../../lib/routeDescriptions.ts'
import type { RouteDescription } from '../../lib/routeDescriptions.ts'
import { CANDIDATE_SORTS, DEFAULT_CANDIDATE_SORT, DEFAULT_ROLE_SORT, ROLE_SORTS } from './repository.ts'
import { createCandidateBody, createRoleBody, updateCandidateBody, updateRoleBody } from './routes.ts'

/** What `interview_stage` must meet, which the schema cannot say. */
const STAGE_RULE =
  '`interview_stage` is only for a candidate who is in process, and such a candidate always has one.'

/** `/v1/roles` and `/v1/candidates`, as the OpenAPI document describes them. */
export const hiringRoutes: readonly RouteDescription[] = [
  ...crudRoutes({
    path: '/roles',
    operations: 'roles',
    tag: 'Roles',
    one: 'a role',
    many: 'roles',
    record: { name: 'Role', schema: roleSchema },
    create: createRoleBody,
    update: updateRoleBody,
    sorts: ROLE_SORTS,
    defaultSort: DEFAULT_ROLE_SORT,
    filters: [
      termQuery(),
      enumQuery('status', 'Keeps the roles in any of these states.', ROLE_STATUSES, { repeatable: true }),
    ],
  }),
  ...crudRoutes({
    path: '/candidates',
    operations: 'candidates',
    tag: 'Candidates',
    one: 'a candidate',
    many: 'candidates',
    record: { name: 'Candidate', schema: candidateSchema },
    create: createCandidateBody,
    update: updateCandidateBody,
    createErrors: [404],
    notes: { create: STAGE_RULE, update: STAGE_RULE },
    sorts: CANDIDATE_SORTS,
    defaultSort: DEFAULT_CANDIDATE_SORT,
    filters: [
      idQuery('role_id', 'Keeps the candidates for any of these roles.'),
      idQuery('person_id', 'Keeps the candidacies of any of these people.'),
      enumQuery('status', 'Keeps the candidates in any of these states.', CANDIDATE_STATUSES, { repeatable: true }),
    ],
  }),
]
