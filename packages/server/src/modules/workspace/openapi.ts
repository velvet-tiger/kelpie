import {
  inviteSchema,
  memberSchema,
  moduleSettingSchema,
  seedHandbookResultSchema,
  workspaceSchema,
} from '@kelpie/schemas'
import { z } from 'zod'

import { NO_CONTENT } from '../../lib/routeDescriptions.ts'
import type { NamedSchema, RouteDescription } from '../../lib/routeDescriptions.ts'
import {
  acceptBody,
  createBody,
  inviteBody,
  memberRoleBody,
  moduleSettingBody,
  seedHandbookBodySchema,
  updateBody,
} from './routes.ts'

const workspace: NamedSchema = { name: 'Workspace', schema: workspaceSchema }
const member: NamedSchema = { name: 'Member', schema: memberSchema }
const invite: NamedSchema = { name: 'Invite', schema: inviteSchema }
const moduleSetting: NamedSchema = { name: 'ModuleSetting', schema: moduleSettingSchema }

const NOT_PAGED = 'Not paged: `next_cursor` is always null.'

/** The workspace itself and its modules. */
const settingsRoutes: readonly RouteDescription[] = [
  {
    method: 'POST',
    path: '/workspaces',
    operationId: 'workspaces_create',
    tag: 'Workspaces',
    summary: 'Create a workspace',
    description: 'The address of the account must be verified.',
    access: 'session',
    body: { name: 'WorkspaceCreate', schema: createBody },
    // The key belongs to the active workspace of the session, and a person's first
    // call here has none. It is then ignored, so the document does not promise it.
    idempotencyKey: false,
    responses: [{ status: 201, description: 'Created.', json: workspace }],
  },
  {
    method: 'POST',
    path: '/workspaces/:id/handbook/seed',
    operationId: 'workspaces_seed_handbook',
    tag: 'Workspaces',
    summary: 'Fill the handbook from a template',
    description:
      'Needs a member who is an admin, so a workspace key is refused. With `replace`, a scoped key also needs `handbook:delete`.',
    body: { name: 'HandbookSeed', schema: seedHandbookBodySchema },
    responses: [
      {
        status: 201,
        description: 'How many pages were written.',
        json: { name: 'HandbookSeedResult', schema: seedHandbookResultSchema },
      },
    ],
  },
  {
    method: 'GET',
    path: '/workspaces/:id',
    operationId: 'workspaces_get',
    tag: 'Workspaces',
    summary: 'Get a workspace',
    responses: [{ status: 200, description: 'The workspace.', json: workspace }],
  },
  {
    method: 'PATCH',
    path: '/workspaces/:id',
    operationId: 'workspaces_update',
    tag: 'Workspaces',
    summary: 'Update a workspace',
    description: 'A field that is absent is left as it is.',
    body: { name: 'WorkspaceUpdate', schema: updateBody },
    responses: [{ status: 200, description: 'The workspace after the change.', json: workspace }],
  },
  {
    method: 'DELETE',
    path: '/workspaces/:id',
    operationId: 'workspaces_delete',
    tag: 'Workspaces',
    summary: 'Delete a workspace and everything in it',
    description: 'Only the owner can do this, so a workspace key is refused.',
    query: [
      {
        name: 'name',
        description: 'The name of the workspace, as a confirmation.',
        schema: z.string(),
        required: true,
      },
    ],
    responses: [NO_CONTENT],
  },
  {
    method: 'GET',
    path: '/workspaces/:id/modules',
    operationId: 'workspace_modules_list',
    tag: 'Workspaces',
    summary: 'List which modules are on',
    description: NOT_PAGED,
    responses: [{ status: 200, description: 'The modules.', page: moduleSetting }],
  },
  {
    method: 'PATCH',
    path: '/workspaces/:id/modules/:moduleId',
    operationId: 'workspace_modules_update',
    tag: 'Workspaces',
    summary: 'Turn a module on or off',
    body: { name: 'ModuleSettingUpdate', schema: moduleSettingBody },
    responses: [{ status: 200, description: 'The module after the change.', json: moduleSetting }],
  },
]

/** Who belongs to the workspace, and who is invited. */
const membershipRoutes: readonly RouteDescription[] = [
  {
    method: 'GET',
    path: '/workspaces/:id/members',
    operationId: 'workspace_members_list',
    tag: 'Members',
    summary: 'List the members of a workspace',
    description: `${NOT_PAGED} \`email\` is null for a key without \`members:read\`.`,
    responses: [{ status: 200, description: 'The members.', page: member }],
  },
  {
    method: 'PATCH',
    path: '/workspaces/:id/members/:memberId',
    operationId: 'workspace_members_set_role',
    tag: 'Members',
    summary: 'Change the role of a member',
    body: { name: 'MemberRoleUpdate', schema: memberRoleBody },
    responses: [{ status: 200, description: 'The member after the change.', json: member }],
  },
  {
    method: 'DELETE',
    path: '/workspaces/:id/members/:memberId',
    operationId: 'workspace_members_remove',
    tag: 'Members',
    summary: 'Remove a member',
    responses: [NO_CONTENT],
  },
  {
    method: 'POST',
    path: '/workspaces/:id/invites',
    operationId: 'workspace_invites_create',
    tag: 'Members',
    summary: 'Invite a person by email',
    body: { name: 'InviteCreate', schema: inviteBody },
    responses: [{ status: 201, description: 'The invitation.', json: invite }],
  },
  {
    method: 'GET',
    path: '/workspaces/:id/invites',
    operationId: 'workspace_invites_list',
    tag: 'Members',
    summary: 'List invitations',
    description: NOT_PAGED,
    responses: [{ status: 200, description: 'The invitations.', page: invite }],
  },
  {
    method: 'POST',
    path: '/workspaces/:id/invites/:inviteId/resend',
    operationId: 'workspace_invites_resend',
    tag: 'Members',
    summary: 'Send an invitation again',
    responses: [{ status: 200, description: 'The invitation.', json: invite }],
  },
  {
    method: 'DELETE',
    path: '/workspaces/:id/invites/:inviteId',
    operationId: 'workspace_invites_revoke',
    tag: 'Members',
    summary: 'Revoke an invitation',
    responses: [NO_CONTENT],
  },
  {
    method: 'POST',
    path: '/invites/accept',
    operationId: 'invites_accept',
    tag: 'Members',
    summary: 'Accept an invitation',
    access: 'session',
    body: { name: 'InviteAccept', schema: acceptBody },
    // The key belongs to the active workspace of the session, and a person's first
    // call here has none. It is then ignored, so the document does not promise it.
    idempotencyKey: false,
    responses: [{ status: 200, description: 'The workspace that was joined.', json: workspace }],
  },
]

/** `/v1/workspaces` and `/v1/invites`, as the OpenAPI document describes them. */
export const workspaceRoutes: readonly RouteDescription[] = [...settingsRoutes, ...membershipRoutes]
