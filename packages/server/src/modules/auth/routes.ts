import { THEME_PREFERENCES } from '@kelpie/schemas'
import type { ListViewPreference } from '@kelpie/schemas'
import { getCookie } from 'hono/cookie'
import type { Context, Hono } from 'hono'
import { z } from 'zod'

import { AppError, toErrorDetails } from '../../lib/errors.ts'
import { timezoneSchema } from '../../lib/timezones.ts'
import { requireSessionActor } from './actor.ts'
import type { SessionActor } from './actor.ts'
import { resolveActorFrom } from './credentials.ts'
import type { CredentialDependencies } from './credentials.ts'
import type { PreferenceValues } from './preferences.ts'
import type { AccountView, AuthService, IssuedSession, MeView, RotatedSession, SessionView } from './service.ts'
import { SESSION_COOKIE, clearSessionCookie, describeClient, writeSessionCookie } from './session.ts'
import type { SessionCookieOptions } from './session.ts'
import {
  MAX_ID_LENGTH,
  MAX_LIST_ITEMS,
  MAX_PASSWORD_LENGTH,
  MAX_SHORT_TEXT_LENGTH,
  MAX_TOKEN_LENGTH,
} from '../../lib/fieldLimits.ts'

/**
 * Wire shapes for `/v1/auth/*`. Bodies are `snake_case` per
 * `docs/agents/api-and-webhooks.md`; the service
 * layer speaks `camelCase`. The mapping happens here and nowhere else.
 */

export const signUpBody = z.object({
  email: z.string().min(1).max(MAX_SHORT_TEXT_LENGTH),
  name: z.string().min(1).max(MAX_SHORT_TEXT_LENGTH),
  password: z.string().min(1).max(MAX_PASSWORD_LENGTH),
})

export const logInBody = z.object({
  email: z.string().min(1).max(MAX_SHORT_TEXT_LENGTH),
  password: z.string().min(1).max(MAX_PASSWORD_LENGTH),
})

export const resetRequestBody = z.object({
  email: z.string().min(1).max(MAX_SHORT_TEXT_LENGTH),
})

export const resetConfirmBody = z.object({
  token: z.string().min(1).max(MAX_TOKEN_LENGTH),
  password: z.string().min(1).max(MAX_PASSWORD_LENGTH),
})

export const changePasswordBody = z.object({
  current_password: z.string().min(1).max(MAX_PASSWORD_LENGTH),
  new_password: z.string().min(1).max(MAX_PASSWORD_LENGTH),
})

export const switchWorkspaceBodySchema = z.object({
  workspace_id: z.string().min(1).max(MAX_ID_LENGTH),
})

export const verifyEmailConfirmBody = z.object({
  token: z.string().min(1).max(MAX_TOKEN_LENGTH),
})

export const updateAccountBody = z
  .strictObject({
    name: z.string().min(1).max(MAX_SHORT_TEXT_LENGTH),
    email: z.string().min(1).max(MAX_SHORT_TEXT_LENGTH),
    current_password: z.string().min(1).max(MAX_PASSWORD_LENGTH),
  })
  .partial()
  .refine((body) => body.email === undefined || body.current_password !== undefined, {
    message: 'Current password is required to change email',
    path: ['current_password'],
  })

export const deleteAccountBodySchema = z.strictObject({
  current_password: z.string().min(1).max(MAX_PASSWORD_LENGTH),
})

const listViewBody: z.ZodType<ListViewPreference, unknown> = z
  .strictObject({
    columns: z.array(z.string().max(MAX_SHORT_TEXT_LENGTH)).max(MAX_LIST_ITEMS).optional(),
    mode: z.enum(['list', 'columns']).optional(),
    grouping: z.string().max(MAX_SHORT_TEXT_LENGTH).optional(),
    scope: z.string().max(MAX_SHORT_TEXT_LENGTH).optional(),
    sort: z.string().max(MAX_SHORT_TEXT_LENGTH).optional(),
  })
  .transform(
    (wire): ListViewPreference => ({
      ...(wire.columns === undefined ? {} : { columns: wire.columns }),
      ...(wire.mode === undefined ? {} : { mode: wire.mode }),
      ...(wire.grouping === undefined ? {} : { grouping: wire.grouping }),
      ...(wire.scope === undefined ? {} : { scope: wire.scope }),
      ...(wire.sort === undefined ? {} : { sort: wire.sort }),
    }),
  )

export const updatePreferencesBody = z
  .strictObject({
    timezone: timezoneSchema,
    theme: z.enum(THEME_PREFERENCES),
    email_digest: z.boolean(),
    mention_emails: z.boolean(),
    product_updates: z.boolean(),
    list_views: z.record(z.string().max(MAX_ID_LENGTH), listViewBody),
  })
  .partial()

export interface AuthRoutesDependencies extends CredentialDependencies {
  readonly service: AuthService
  readonly cookie: SessionCookieOptions
}

/** Parses a body into `T` or throws a `422`. */
async function readBody<T>(context: Context, schema: z.ZodType<T>): Promise<T> {
  const raw: unknown = await context.req.json().catch(() => {
    throw new AppError('bad_request', 'Body must be valid JSON')
  })
  const parsed = schema.safeParse(raw)

  if (!parsed.success) {
    throw AppError.validationFailed('Request body is invalid', toErrorDetails(parsed.error.issues))
  }

  return parsed.data
}

function accountResponse(issued: IssuedSession): Record<string, unknown> {
  return {
    account: accountBody(issued.account),
    active_workspace_id: issued.activeWorkspaceId,
  }
}

function accountBody(account: AccountView): Record<string, unknown> {
  return {
    id: account.id,
    email: account.email,
    name: account.name,
    email_verified: account.emailVerified,
  }
}

function preferencesResponse(preferences: PreferenceValues): Record<string, unknown> {
  return {
    timezone: preferences.timezone,
    theme: preferences.theme,
    email_digest: preferences.emailDigest,
    mention_emails: preferences.mentionEmails,
    product_updates: preferences.productUpdates,
    list_views: preferences.listViews,
  }
}

function sessionMeResponse(session: MeView): Record<string, unknown> {
  return {
    user_id: session.userId,
    session_id: session.sessionId,
    workspace_id: session.workspaceId,
    role: session.role,
    email_verified: session.emailVerified,
  }
}

function accountWorkspaceResponse(workspace: {
  readonly id: string
  readonly name: string
  readonly timezone: string
  readonly role: string
}): Record<string, unknown> {
  return {
    id: workspace.id,
    name: workspace.name,
    timezone: workspace.timezone,
    role: workspace.role,
  }
}

function sessionResponse(session: SessionView): Record<string, unknown> {
  return {
    id: session.id,
    device: session.device,
    location: session.location,
    last_active_at: session.lastActiveAt.toISOString(),
    current: session.current,
    signed_in_via: session.signedInVia,
  }
}

export function mountAuthRoutes(router: Hono, dependencies: AuthRoutesDependencies): void {
  /** Every endpoint here manages a human's own credentials, so a key cannot call them. */
  const requireActor = async (context: Context): Promise<SessionActor> =>
    requireSessionActor(await resolveActorFrom(dependencies, context))

  /**
   * The token a session actor authenticated with. A session actor only ever
   * comes from this cookie, so a missing one means the request changed under
   * the resolver, and nothing is changed.
   */
  const presentedSessionToken = (context: Context): string => {
    const token = getCookie(context, SESSION_COOKIE)

    if (token === undefined || token.length === 0) {
      throw AppError.unauthorized('Sign in to continue')
    }

    return token
  }

  /** The rotated token, on a cookie that ends when the session does. */
  const writeRotatedCookie = (context: Context, rotated: RotatedSession): void => {
    writeSessionCookie(context, rotated.sessionToken, dependencies.cookie, {
      expiresAt: rotated.expiresAt,
      now: dependencies.now(),
    })
  }

  router.post('/auth/signup', async (context) => {
    const body = await readBody(context, signUpBody)
    const issued = await dependencies.service.signUp({
      email: body.email,
      name: body.name,
      password: body.password,
      ...describeClient(context),
    })

    writeSessionCookie(context, issued.sessionToken, dependencies.cookie)

    return context.json(accountResponse(issued), 201)
  })

  router.post('/auth/login', async (context) => {
    const body = await readBody(context, logInBody)
    const issued = await dependencies.service.logIn({ ...body, ...describeClient(context) })

    writeSessionCookie(context, issued.sessionToken, dependencies.cookie)

    return context.json(accountResponse(issued), 200)
  })

  router.post('/auth/logout', async (context) => {
    await dependencies.service.logOut(await requireActor(context))
    clearSessionCookie(context, dependencies.cookie)

    return context.body(null, 204)
  })

  router.get('/auth/me', async (context) => {
    const actor = await requireActor(context)
    const account = await dependencies.service.getAccount(actor)

    return context.json({
      user_id: actor.userId,
      session_id: actor.sessionId,
      workspace_id: actor.workspaceId,
      role: actor.role,
      email_verified: account.emailVerified,
    })
  })

  router.get('/auth/workspaces', async (context) => {
    const workspaces = await dependencies.service.listWorkspaces(await requireActor(context))

    return context.json({ data: workspaces.map(accountWorkspaceResponse), next_cursor: null })
  })

  router.post('/auth/workspace', async (context) => {
    const body = await readBody(context, switchWorkspaceBodySchema)
    const session = await dependencies.service.switchWorkspace(await requireActor(context), body.workspace_id)

    return context.json(sessionMeResponse(session))
  })

  /**
   * `/account` rather than `/auth/account`: `/auth/*` is how a browser gets a
   * session, and this is the person that session belongs to. The auth module
   * owns both because it owns the `users` table.
   */
  router.get('/account', async (context) =>
    context.json(accountBody(await dependencies.service.getAccount(await requireActor(context)))),
  )

  router.patch('/account', async (context) => {
    const body = await readBody(context, updateAccountBody)
    const actor = await requireActor(context)
    const updated = await dependencies.service.updateAccount(actor, presentedSessionToken(context), {
      ...(body.name === undefined ? {} : { name: body.name }),
      ...(body.email === undefined ? {} : { email: body.email }),
      ...(body.current_password === undefined ? {} : { currentPassword: body.current_password }),
    })

    if (updated.rotated !== null) {
      writeRotatedCookie(context, updated.rotated)
    }

    return context.json(accountBody(updated.account))
  })

  /**
   * A `POST` with the current password in its body, not a `DELETE`: a client
   * or a proxy may drop a `DELETE` body, and the password must not go in the
   * URL, where logs keep it.
   *
   * Session only, like every route here. The actor is resolved before the
   * body is read, so an API key or an OAuth token gets its `403` whatever it
   * sent. The cookie is cleared because the session behind it went with the
   * account. The idempotency middleware leaves this route alone
   * (`idempotencyMiddleware.ts`).
   */
  router.post('/account/delete', async (context) => {
    const actor = await requireActor(context)
    const body = await readBody(context, deleteAccountBodySchema)
    await dependencies.service.deleteAccount(actor, body.current_password)
    clearSessionCookie(context, dependencies.cookie)

    return context.body(null, 204)
  })

  router.get('/account/preferences', async (context) =>
    context.json(
      preferencesResponse(await dependencies.service.getPreferences(await requireActor(context))),
    ),
  )

  router.patch('/account/preferences', async (context) => {
    const body = await readBody(context, updatePreferencesBody)
    const preferences = await dependencies.service.updatePreferences(await requireActor(context), {
      ...(body.timezone === undefined ? {} : { timezone: body.timezone }),
      ...(body.theme === undefined ? {} : { theme: body.theme }),
      ...(body.email_digest === undefined ? {} : { emailDigest: body.email_digest }),
      ...(body.mention_emails === undefined ? {} : { mentionEmails: body.mention_emails }),
      ...(body.product_updates === undefined ? {} : { productUpdates: body.product_updates }),
      ...(body.list_views === undefined ? {} : { listViews: body.list_views }),
    })

    return context.json(preferencesResponse(preferences))
  })

  router.get('/auth/sessions', async (context) => {
    const sessions = await dependencies.service.listSessions(await requireActor(context))

    return context.json({ data: sessions.map(sessionResponse), next_cursor: null })
  })

  router.delete('/auth/sessions/:id', async (context) => {
    await dependencies.service.revokeSession(await requireActor(context), context.req.param('id'))

    return context.body(null, 204)
  })

  router.patch('/auth/password', async (context) => {
    const body = await readBody(context, changePasswordBody)
    const actor = await requireActor(context)
    const rotated = await dependencies.service.changePassword(
      actor,
      presentedSessionToken(context),
      body.current_password,
      body.new_password,
    )

    writeRotatedCookie(context, rotated)

    return context.body(null, 204)
  })

  /**
   * Answers 202 whether or not the address is registered. A different answer
   * would turn this endpoint into an account-existence oracle.
   */
  router.post('/auth/password-reset', async (context) => {
    const body = await readBody(context, resetRequestBody)
    await dependencies.service.requestPasswordReset(body.email)

    return context.body(null, 202)
  })

  router.post('/auth/password-reset/confirm', async (context) => {
    const body = await readBody(context, resetConfirmBody)
    await dependencies.service.confirmPasswordReset(body.token, body.password)

    return context.body(null, 204)
  })

  /** Also what a "resend" button calls: a fresh token each time, and a no-op once verified. */
  router.post('/auth/verify-email', async (context) => {
    await dependencies.service.requestEmailVerification(await requireActor(context))

    return context.body(null, 202)
  })

  /**
   * Needs no session. A session cookie is read only to give it a new token when
   * it belongs to the account the link verifies. It is never resolved to an
   * actor, because a bad cookie must not turn this answer into a `401`.
   */
  router.post('/auth/verify-email/confirm', async (context) => {
    const body = await readBody(context, verifyEmailConfirmBody)
    const rotated = await dependencies.service.confirmEmailVerification(
      body.token,
      getCookie(context, SESSION_COOKIE),
    )

    if (rotated !== null) {
      writeRotatedCookie(context, rotated)
    }

    return context.body(null, 204)
  })
}
