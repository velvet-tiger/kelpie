import {
  accountPreferencesSchema,
  accountSchema,
  accountSessionSchema,
  accountWorkspaceSchema,
  sessionSchema,
  signedInAccountSchema,
} from '@kelpie/schemas'

import { NO_CONTENT } from '../../lib/routeDescriptions.ts'
import type { NamedSchema, RouteDescription } from '../../lib/routeDescriptions.ts'
import {
  changePasswordBody,
  deleteAccountBodySchema,
  logInBody,
  resetConfirmBody,
  resetRequestBody,
  signUpBody,
  switchWorkspaceBodySchema,
  updateAccountBody,
  updatePreferencesBody,
  verifyEmailConfirmBody,
} from './routes.ts'

const signedIn: NamedSchema = { name: 'SignedInAccount', schema: signedInAccountSchema }
const session: NamedSchema = { name: 'Session', schema: sessionSchema }
const account: NamedSchema = { name: 'Account', schema: accountSchema }
const preferences: NamedSchema = { name: 'AccountPreferences', schema: accountPreferencesSchema }

/** Signing in and out, and the session it makes. */
const sessionRoutes: readonly RouteDescription[] = [
  {
    method: 'POST',
    path: '/auth/signup',
    operationId: 'auth_signup',
    tag: 'Authentication',
    summary: 'Create an account',
    description: 'Sets the session cookie.',
    access: 'anyone',
    body: { name: 'SignUp', schema: signUpBody },
    responses: [{ status: 201, description: 'Signed in to the new account.', json: signedIn }],
  },
  {
    method: 'POST',
    path: '/auth/login',
    operationId: 'auth_login',
    tag: 'Authentication',
    summary: 'Sign in with a password',
    description: 'Sets the session cookie. A wrong address or password is a `401`.',
    access: 'anyone',
    body: { name: 'LogIn', schema: logInBody },
    errors: [401],
    responses: [{ status: 200, description: 'Signed in.', json: signedIn }],
  },
  {
    method: 'POST',
    path: '/auth/logout',
    operationId: 'auth_logout',
    tag: 'Authentication',
    summary: 'Sign out',
    access: 'session',
    responses: [NO_CONTENT],
  },
  {
    method: 'GET',
    path: '/auth/me',
    operationId: 'auth_me',
    tag: 'Authentication',
    summary: 'Get the current session',
    access: 'session',
    responses: [{ status: 200, description: 'The session.', json: session }],
  },
  {
    method: 'GET',
    path: '/auth/workspaces',
    operationId: 'auth_workspaces_list',
    tag: 'Authentication',
    summary: 'List the workspaces of the signed-in account',
    description: 'Not paged: `next_cursor` is always null.',
    access: 'session',
    responses: [
      {
        status: 200,
        description: 'The workspaces.',
        page: { name: 'AccountWorkspace', schema: accountWorkspaceSchema },
      },
    ],
  },
  {
    method: 'POST',
    path: '/auth/workspace',
    operationId: 'auth_workspace_switch',
    tag: 'Authentication',
    summary: 'Move the session to another workspace',
    access: 'session',
    body: { name: 'WorkspaceSwitch', schema: switchWorkspaceBodySchema },
    errors: [404],
    responses: [{ status: 200, description: 'The session after the move.', json: session }],
  },
  {
    method: 'GET',
    path: '/auth/sessions',
    operationId: 'auth_sessions_list',
    tag: 'Authentication',
    summary: 'List the live sessions of the account',
    description: 'Not paged: `next_cursor` is always null.',
    access: 'session',
    responses: [
      { status: 200, description: 'The sessions.', page: { name: 'AccountSession', schema: accountSessionSchema } },
    ],
  },
  {
    method: 'DELETE',
    path: '/auth/sessions/:id',
    operationId: 'auth_sessions_delete',
    tag: 'Authentication',
    summary: 'End a session',
    access: 'session',
    responses: [NO_CONTENT],
  },
]

/** Passwords and address verification. */
const credentialRoutes: readonly RouteDescription[] = [
  {
    method: 'PATCH',
    path: '/auth/password',
    operationId: 'auth_password_change',
    tag: 'Authentication',
    summary: 'Change the password',
    description: 'Gives the session a new cookie.',
    access: 'session',
    body: { name: 'PasswordChange', schema: changePasswordBody },
    responses: [NO_CONTENT],
  },
  {
    method: 'POST',
    path: '/auth/password-reset',
    operationId: 'auth_password_reset_request',
    tag: 'Authentication',
    summary: 'Ask for a password reset email',
    description: 'The answer is the same whether or not an account has the address.',
    access: 'anyone',
    body: { name: 'PasswordResetRequest', schema: resetRequestBody },
    responses: [{ status: 202, description: 'Accepted. No body.' }],
  },
  {
    method: 'POST',
    path: '/auth/password-reset/confirm',
    operationId: 'auth_password_reset_confirm',
    tag: 'Authentication',
    summary: 'Set a new password with a reset token',
    access: 'anyone',
    body: { name: 'PasswordResetConfirm', schema: resetConfirmBody },
    errors: [401],
    responses: [NO_CONTENT],
  },
  {
    method: 'POST',
    path: '/auth/verify-email',
    operationId: 'auth_verify_email_request',
    tag: 'Authentication',
    summary: 'Send a new address verification email',
    access: 'session',
    responses: [{ status: 202, description: 'Accepted. No body.' }],
  },
  {
    method: 'POST',
    path: '/auth/verify-email/confirm',
    operationId: 'auth_verify_email_confirm',
    tag: 'Authentication',
    summary: 'Verify an address with its token',
    access: 'anyone',
    body: { name: 'EmailVerificationConfirm', schema: verifyEmailConfirmBody },
    errors: [401],
    responses: [NO_CONTENT],
  },
]

/** The signed-in person's own account. */
const accountRoutes: readonly RouteDescription[] = [
  {
    method: 'GET',
    path: '/account',
    operationId: 'account_get',
    tag: 'Account',
    summary: 'Get the signed-in account',
    access: 'session',
    responses: [{ status: 200, description: 'The account.', json: account }],
  },
  {
    method: 'PATCH',
    path: '/account',
    operationId: 'account_update',
    tag: 'Account',
    summary: 'Update the signed-in account',
    description: 'A change of `email` needs `current_password`.',
    access: 'session',
    body: { name: 'AccountUpdate', schema: updateAccountBody },
    responses: [{ status: 200, description: 'The account after the change.', json: account }],
  },
  {
    method: 'POST',
    path: '/account/delete',
    operationId: 'account_delete',
    tag: 'Account',
    summary: 'Delete the signed-in account',
    access: 'session',
    idempotencyKey: false,
    body: { name: 'AccountDelete', schema: deleteAccountBodySchema },
    responses: [NO_CONTENT],
  },
  {
    method: 'GET',
    path: '/account/preferences',
    operationId: 'account_preferences_get',
    tag: 'Account',
    summary: 'Get the preferences of the signed-in account',
    access: 'session',
    responses: [{ status: 200, description: 'The preferences.', json: preferences }],
  },
  {
    method: 'PATCH',
    path: '/account/preferences',
    operationId: 'account_preferences_update',
    tag: 'Account',
    summary: 'Update the preferences of the signed-in account',
    access: 'session',
    body: { name: 'AccountPreferencesUpdate', schema: updatePreferencesBody },
    responses: [{ status: 200, description: 'The preferences after the change.', json: preferences }],
  },
]

/** `/v1/auth` and `/v1/account`, as the OpenAPI document describes them. */
export const authRoutes: readonly RouteDescription[] = [...sessionRoutes, ...credentialRoutes, ...accountRoutes]
