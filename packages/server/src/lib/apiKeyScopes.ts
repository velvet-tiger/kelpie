import type { ApiKeyGranularScope, ApiKeyScope } from '@kelpie/schemas'
import { expandApiKeyScopes, satisfiesApiKeyScope } from '@kelpie/schemas'

import { isBearerActor, isOAuthActor } from './actor.ts'
import type { Actor } from './actor.ts'
import { AppError } from './errors.ts'

/**
 * REST scope enforcement for API keys. MCP tools declare their own scope.
 *
 * Sessions are never scoped. An empty scope list on a key means full access.
 *
 * Enforcement fails closed. A `/v1` route that has no rule here, none from a
 * module, and no exemption is refused to a scoped credential. A route that
 * nobody gave a scope must not be open to every scoped key.
 *
 * A route that deletes a record of an object-data resource needs that
 * resource's delete scope, whatever its HTTP method. A route that deletes
 * workspace admin or object config (a webhook, an API key, a custom field, a
 * pipeline stage, a consent purpose, a member, an invitation, an import job,
 * an agent registration, the AI settings) needs the write scope: those
 * resources have no delete scope.
 */

/** The scope one or more methods need on the paths a pattern matches. */
export interface RouteScopeRule {
  readonly methods: readonly string[]
  /** Tested against the whole request path, `/v1` included. */
  readonly pattern: RegExp
  readonly scope: ApiKeyGranularScope
}

/**
 * Paths that need no scope check (session-only or unauthenticated).
 *
 * Each prefix ends at a path segment. `/v1/account` must not also exempt a
 * later `/v1/accounts` or `/v1/accounting`.
 */
export function isScopeExemptRoute(method: string, path: string): boolean {
  if (path.startsWith('/v1/public/')) {
    return true
  }

  // The API description. It holds no workspace data, and a key with any scope may read it.
  if (method === 'GET' && path === '/v1/openapi.json') {
    return true
  }

  if (path.startsWith('/v1/auth/')) {
    return true
  }

  if (path === '/v1/account' || path.startsWith('/v1/account/')) {
    return true
  }

  // Session only: the service refuses every bearer credential with 403.
  if (path.startsWith('/v1/oauth/')) {
    return true
  }

  if (method === 'POST' && path === '/v1/workspaces') {
    return true
  }

  return method === 'POST' && path === '/v1/invites/accept'
}

const ROUTE_SCOPE_RULES: readonly RouteScopeRule[] = [
  { methods: ['GET'], pattern: /^\/v1\/people(?:\/[^/]+)?$/u, scope: 'people:read' },
  { methods: ['POST', 'PATCH'], pattern: /^\/v1\/people(?:\/[^/]+)?$/u, scope: 'people:write' },
  { methods: ['DELETE'], pattern: /^\/v1\/people(?:\/[^/]+)?$/u, scope: 'people:delete' },
  { methods: ['GET'], pattern: /^\/v1\/companies(?:\/[^/]+)?$/u, scope: 'companies:read' },
  { methods: ['POST', 'PATCH'], pattern: /^\/v1\/companies(?:\/[^/]+)?$/u, scope: 'companies:write' },
  { methods: ['DELETE'], pattern: /^\/v1\/companies(?:\/[^/]+)?$/u, scope: 'companies:delete' },
  { methods: ['GET'], pattern: /^\/v1\/positions(?:\/[^/]+)?$/u, scope: 'positions:read' },
  { methods: ['POST', 'PATCH'], pattern: /^\/v1\/positions(?:\/[^/]+)?$/u, scope: 'positions:write' },
  { methods: ['DELETE'], pattern: /^\/v1\/positions(?:\/[^/]+)?$/u, scope: 'positions:delete' },
  { methods: ['GET'], pattern: /^\/v1\/deals(?:\/[^/]+(?:\/convert)?)?$/u, scope: 'deals:read' },
  { methods: ['POST', 'PATCH'], pattern: /^\/v1\/deals(?:\/[^/]+(?:\/convert)?)?$/u, scope: 'deals:write' },
  { methods: ['DELETE'], pattern: /^\/v1\/deals(?:\/[^/]+(?:\/convert)?)?$/u, scope: 'deals:delete' },
  { methods: ['GET'], pattern: /^\/v1\/enquiries(?:\/[^/]+(?:\/convert)?)?$/u, scope: 'enquiries:read' },
  { methods: ['POST', 'PATCH'], pattern: /^\/v1\/enquiries(?:\/[^/]+(?:\/convert)?)?$/u, scope: 'enquiries:write' },
  { methods: ['DELETE'], pattern: /^\/v1\/enquiries(?:\/[^/]+(?:\/convert)?)?$/u, scope: 'enquiries:delete' },
  { methods: ['GET'], pattern: /^\/v1\/opportunities(?:\/[^/]+(?:\/convert)?)?$/u, scope: 'opportunities:read' },
  { methods: ['POST', 'PATCH'], pattern: /^\/v1\/opportunities(?:\/[^/]+(?:\/convert)?)?$/u, scope: 'opportunities:write' },
  { methods: ['DELETE'], pattern: /^\/v1\/opportunities(?:\/[^/]+(?:\/convert)?)?$/u, scope: 'opportunities:delete' },
  { methods: ['GET'], pattern: /^\/v1\/partnerships(?:\/[^/]+(?:\/convert)?)?$/u, scope: 'partnerships:read' },
  { methods: ['POST', 'PATCH'], pattern: /^\/v1\/partnerships(?:\/[^/]+(?:\/convert)?)?$/u, scope: 'partnerships:write' },
  { methods: ['DELETE'], pattern: /^\/v1\/partnerships(?:\/[^/]+(?:\/convert)?)?$/u, scope: 'partnerships:delete' },
  { methods: ['GET'], pattern: /^\/v1\/raises(?:\/[^/]+(?:\/convert)?)?$/u, scope: 'raises:read' },
  { methods: ['POST', 'PATCH'], pattern: /^\/v1\/raises(?:\/[^/]+(?:\/convert)?)?$/u, scope: 'raises:write' },
  { methods: ['DELETE'], pattern: /^\/v1\/raises(?:\/[^/]+(?:\/convert)?)?$/u, scope: 'raises:delete' },
  { methods: ['GET'], pattern: /^\/v1\/roles(?:\/[^/]+)?$/u, scope: 'roles:read' },
  { methods: ['POST', 'PATCH'], pattern: /^\/v1\/roles(?:\/[^/]+)?$/u, scope: 'roles:write' },
  { methods: ['DELETE'], pattern: /^\/v1\/roles(?:\/[^/]+)?$/u, scope: 'roles:delete' },
  { methods: ['GET'], pattern: /^\/v1\/candidates(?:\/[^/]+)?$/u, scope: 'candidates:read' },
  { methods: ['POST', 'PATCH'], pattern: /^\/v1\/candidates(?:\/[^/]+)?$/u, scope: 'candidates:write' },
  { methods: ['DELETE'], pattern: /^\/v1\/candidates(?:\/[^/]+)?$/u, scope: 'candidates:delete' },
  { methods: ['GET'], pattern: /^\/v1\/(?:events(?:\/[^/]+(?:\/attendances)?)?|event-associations)$/u, scope: 'events:read' },
  { methods: ['POST', 'PATCH'], pattern: /^\/v1\/(?:events(?:\/[^/]+(?:\/attendances)?)?|event-associations)$/u, scope: 'events:write' },
  { methods: ['DELETE'], pattern: /^\/v1\/(?:events(?:\/[^/]+(?:\/attendances)?)?|event-associations)$/u, scope: 'events:delete' },
  { methods: ['GET'], pattern: /^\/v1\/attendances(?:\/[^/]+)?$/u, scope: 'attendances:read' },
  { methods: ['POST', 'PATCH'], pattern: /^\/v1\/attendances(?:\/[^/]+)?$/u, scope: 'attendances:write' },
  { methods: ['DELETE'], pattern: /^\/v1\/attendances(?:\/[^/]+)?$/u, scope: 'attendances:delete' },
  { methods: ['GET'], pattern: /^\/v1\/decisions(?:\/[^/]+)?$/u, scope: 'decisions:read' },
  { methods: ['POST', 'PATCH'], pattern: /^\/v1\/decisions(?:\/[^/]+)?$/u, scope: 'decisions:write' },
  { methods: ['DELETE'], pattern: /^\/v1\/decisions(?:\/[^/]+)?$/u, scope: 'decisions:delete' },
  // The service refuses every bearer credential with 403. The scope is here so
  // that a key without `decisions:write` is refused for that reason first.
  { methods: ['POST'], pattern: /^\/v1\/decisions\/[^/]+\/confirm$/u, scope: 'decisions:write' },
  { methods: ['GET'], pattern: /^\/v1\/plan_items(?:\/[^/]+)?$/u, scope: 'plan_items:read' },
  { methods: ['POST', 'PATCH'], pattern: /^\/v1\/plan_items(?:\/[^/]+)?$/u, scope: 'plan_items:write' },
  { methods: ['DELETE'], pattern: /^\/v1\/plan_items(?:\/[^/]+)?$/u, scope: 'plan_items:delete' },
  { methods: ['GET'], pattern: /^\/v1\/notes(?:\/[^/]+)?$/u, scope: 'notes:read' },
  { methods: ['POST', 'PATCH'], pattern: /^\/v1\/notes(?:\/[^/]+)?$/u, scope: 'notes:write' },
  { methods: ['DELETE'], pattern: /^\/v1\/notes(?:\/[^/]+)?$/u, scope: 'notes:delete' },
  { methods: ['GET'], pattern: /^\/v1\/(?:lists(?:\/[^/]+(?:\/(?:members(?:\/[^/]+)?|stats))?)?|list-memberships)$/u, scope: 'lists:read' },
  { methods: ['POST', 'PATCH'], pattern: /^\/v1\/(?:lists(?:\/[^/]+(?:\/members(?:\/[^/]+)?)?)?|list-memberships)$/u, scope: 'lists:write' },
  // Taking a record off a list ends a membership. It deletes no record, so
  // it is a write to the list. This rule must stay above the next one.
  { methods: ['DELETE'], pattern: /^\/v1\/lists\/[^/]+\/members\/[^/]+$/u, scope: 'lists:write' },
  { methods: ['DELETE'], pattern: /^\/v1\/(?:lists(?:\/[^/]+(?:\/members(?:\/[^/]+)?)?)?|list-memberships)$/u, scope: 'lists:delete' },
  // Bulk actions: every route needs `bulk_actions:read`, including the POSTs
  // that run and cancel a job. What a job may change is checked by the service
  // against the record type's own scopes (`people:delete` to delete people),
  // which one route rule cannot know: the type and action are in the body.
  { methods: ['GET'], pattern: /^\/v1\/bulk-actions(?:\/[^/]+)?$/u, scope: 'bulk_actions:read' },
  { methods: ['POST'], pattern: /^\/v1\/bulk-actions(?:\/(?:preview|[^/]+\/cancel))?$/u, scope: 'bulk_actions:read' },
  // A finished job's file. The service also checks what running the action
  // checks (for an export: the admin role, `import_export:read` and the
  // record type's read scope), and answers 404 to anyone but the requester.
  { methods: ['GET'], pattern: /^\/v1\/bulk-actions\/[^/]+\/download$/u, scope: 'bulk_actions:read' },
  { methods: ['GET'], pattern: /^\/v1\/handbook_pages(?:\/[^/]+)?$/u, scope: 'handbook:read' },
  { methods: ['POST', 'PATCH'], pattern: /^\/v1\/handbook_pages(?:\/[^/]+)?$/u, scope: 'handbook:write' },
  { methods: ['DELETE'], pattern: /^\/v1\/handbook_pages(?:\/[^/]+)?$/u, scope: 'handbook:delete' },
  { methods: ['GET'], pattern: /^\/v1\/(?:forms(?:\/[^/]+(?:\/(?:submissions(?:\/[^/]+)?|embed))?)?|form-submissions)$/u, scope: 'forms:read' },
  { methods: ['POST', 'PATCH'], pattern: /^\/v1\/forms(?:\/[^/]+)?$/u, scope: 'forms:write' },
  { methods: ['DELETE'], pattern: /^\/v1\/forms(?:\/[^/]+)?$/u, scope: 'forms:delete' },
  { methods: ['DELETE'], pattern: /^\/v1\/forms\/[^/]+\/submissions\/[^/]+$/u, scope: 'forms:delete' },
  // A bulk delete. It is a POST because it takes a list of ids in a body.
  { methods: ['POST'], pattern: /^\/v1\/forms\/[^/]+\/submissions\/delete$/u, scope: 'forms:delete' },
  { methods: ['POST'], pattern: /^\/v1\/forms\/[^/]+\/regenerate-slug$/u, scope: 'forms:write' },
  { methods: ['POST'], pattern: /^\/v1\/forms\/[^/]+\/duplicate$/u, scope: 'forms:write' },
  { methods: ['POST'], pattern: /^\/v1\/forms\/[^/]+\/submissions\/[^/]+\/release$/u, scope: 'forms:write' },
  // The route needs forms write. Each record the body asks to delete also
  // needs its own delete scope, which the service checks before it writes.
  { methods: ['POST'], pattern: /^\/v1\/forms\/[^/]+\/submissions\/[^/]+\/mark-spam$/u, scope: 'forms:write' },
  // The block list is form configuration, so it has no delete scope.
  { methods: ['GET'], pattern: /^\/v1\/form-blocked-senders$/u, scope: 'forms:read' },
  { methods: ['POST'], pattern: /^\/v1\/form-blocked-senders$/u, scope: 'forms:write' },
  { methods: ['DELETE'], pattern: /^\/v1\/form-blocked-senders\/[^/]+$/u, scope: 'forms:write' },
  { methods: ['GET'], pattern: /^\/v1\/activities$/u, scope: 'activities:read' },
  { methods: ['GET'], pattern: /^\/v1\/search$/u, scope: 'search:read' },
  { methods: ['GET'], pattern: /^\/v1\/dashboard$/u, scope: 'dashboard:read' },
  { methods: ['GET'], pattern: /^\/v1\/tags$/u, scope: 'tags:read' },
  { methods: ['GET'], pattern: /^\/v1\/custom_fields(?:\/[^/]+)?$/u, scope: 'custom_fields:read' },
  { methods: ['POST', 'PATCH', 'DELETE'], pattern: /^\/v1\/custom_fields(?:\/[^/]+)?$/u, scope: 'custom_fields:write' },
  { methods: ['GET'], pattern: /^\/v1\/pipeline_stages(?:\/[^/]+)?$/u, scope: 'pipeline_stages:read' },
  { methods: ['POST', 'PATCH', 'DELETE'], pattern: /^\/v1\/pipeline_stages(?:\/[^/]+)?$/u, scope: 'pipeline_stages:write' },
  { methods: ['GET'], pattern: /^\/v1\/consent_purposes(?:\/[^/]+)?$/u, scope: 'consent_purposes:read' },
  { methods: ['POST', 'PATCH', 'DELETE'], pattern: /^\/v1\/consent_purposes(?:\/[^/]+)?$/u, scope: 'consent_purposes:write' },
  { methods: ['GET'], pattern: /^\/v1\/export(?:\/|$)/u, scope: 'import_export:read' },
  { methods: ['GET'], pattern: /^\/v1\/import\/jobs(?:\/[^/]+)?$/u, scope: 'import_export:read' },
  { methods: ['POST', 'DELETE'], pattern: /^\/v1\/import\/jobs(?:\/[^/]+(?:\/commit)?)?$/u, scope: 'import_export:write' },
  { methods: ['GET'], pattern: /^\/v1\/webhooks(?:\/[^/]+(?:\/deliveries)?)?$/u, scope: 'webhooks:read' },
  { methods: ['POST', 'PATCH', 'DELETE'], pattern: /^\/v1\/webhooks(?:\/[^/]+(?:\/rotate_secret)?)?$/u, scope: 'webhooks:write' },
  { methods: ['GET'], pattern: /^\/v1\/api-keys(?:\/[^/]+)?$/u, scope: 'api_keys:read' },
  { methods: ['POST', 'DELETE'], pattern: /^\/v1\/api-keys(?:\/[^/]+)?$/u, scope: 'api_keys:write' },
  { methods: ['GET'], pattern: /^\/v1\/agent-tasks(?:\/[^/]+(?:\/(?:resolve|run))?)?$/u, scope: 'agent_tasks:read' },
  { methods: ['POST'], pattern: /^\/v1\/agent-tasks\/[^/]+(?:\/(?:resolve|run))?$/u, scope: 'agent_tasks:write' },
  { methods: ['GET'], pattern: /^\/v1\/agent-runs(?:\/[^/]+)?$/u, scope: 'agent_runs:read' },
  { methods: ['GET'], pattern: /^\/v1\/agents(?:\/[^/]+)?$/u, scope: 'agents:read' },
  { methods: ['POST', 'PATCH', 'DELETE'], pattern: /^\/v1\/agents(?:\/[^/]+)?$/u, scope: 'agents:write' },
  { methods: ['GET'], pattern: /^\/v1\/workspaces\/[^/]+$/u, scope: 'workspace:read' },
  { methods: ['PATCH'], pattern: /^\/v1\/workspaces\/[^/]+$/u, scope: 'workspace:write' },
  // The service leaves the emails out unless the caller holds `members:read`.
  { methods: ['GET'], pattern: /^\/v1\/workspaces\/[^/]+\/members(?:\/[^/]+)?$/u, scope: 'member_names:read' },
  { methods: ['PATCH', 'DELETE'], pattern: /^\/v1\/workspaces\/[^/]+\/members(?:\/[^/]+)?$/u, scope: 'members:write' },
  { methods: ['GET'], pattern: /^\/v1\/workspaces\/[^/]+\/invites(?:\/[^/]+(?:\/resend)?)?$/u, scope: 'invitations:read' },
  { methods: ['POST', 'DELETE'], pattern: /^\/v1\/workspaces\/[^/]+\/invites(?:\/[^/]+(?:\/resend)?)?$/u, scope: 'invitations:write' },
  { methods: ['GET'], pattern: /^\/v1\/workspaces\/[^/]+\/modules(?:\/[^/]+)?$/u, scope: 'modules:read' },
  { methods: ['PATCH'], pattern: /^\/v1\/workspaces\/[^/]+\/modules(?:\/[^/]+)?$/u, scope: 'modules:write' },
  { methods: ['POST'], pattern: /^\/v1\/workspaces\/[^/]+\/sample-data$/u, scope: 'sample_data:write' },
  { methods: ['POST'], pattern: /^\/v1\/workspaces\/[^/]+\/handbook\/seed$/u, scope: 'handbook:write' },
  { methods: ['POST'], pattern: /^\/v1\/workspaces\/[^/]+\/relink-email-domains$/u, scope: 'workspace:write' },
  { methods: ['GET'], pattern: /^\/v1\/mcp\/tools$/u, scope: 'search:read' },
  { methods: ['GET'], pattern: /^\/v1\/ai\/(?:settings|runs(?:\/[^/]+)?)$/u, scope: 'ai:read' },
  { methods: ['POST', 'DELETE'], pattern: /^\/v1\/ai\/settings$/u, scope: 'ai:write' },
  // Person intake spends the workspace's AI budget. Every record it reads or
  // writes also needs that record's own scope, which the tools check.
  { methods: ['POST'], pattern: /^\/v1\/ai\/person-intake\/(?:identify|research|apply)$/u, scope: 'ai:write' },
  // Reading a run is part of the same work, and its result is what identify
  // or research would have answered, so it needs the same scope.
  { methods: ['GET'], pattern: /^\/v1\/ai\/person-intake\/runs\/[^/]+$/u, scope: 'ai:write' },
]

function storedScopes(actor: Actor): readonly ApiKeyScope[] {
  if (!isBearerActor(actor)) {
    return []
  }

  return actor.scopes
}

/**
 * Sessions are never scoped. For an API key an empty list means full access;
 * for an OAuth grant it means nothing, because a grant is always issued with
 * at least one scope and an empty one can only be a defect.
 */
export function hasApiKeyScope(actor: Actor, required: ApiKeyGranularScope): boolean {
  if (!isBearerActor(actor)) {
    return true
  }

  if (isOAuthActor(actor) && actor.scopes.length === 0) {
    return false
  }

  return satisfiesApiKeyScope(actor.scopes, required)
}

export function requireApiKeyScope(actor: Actor, required: ApiKeyGranularScope): void {
  if (hasApiKeyScope(actor, required)) {
    return
  }

  const credential = isOAuthActor(actor) ? 'OAuth token' : 'API key'

  throw new AppError('forbidden', `This ${credential} does not have the ${required} scope`)
}

/**
 * Refuses a new key that would reach more than the credential that creates it.
 *
 * Without this, a key with `api_keys:write` and nothing else is a full-access
 * key in two requests: it creates a key with no scopes, and no scopes means
 * everything. A session and an unscoped API key can give any scopes.
 *
 * `requested` is the list to store, so an empty one is a request for full
 * access. The default scopes of a request that named none are in it already.
 *
 * Write implies read here as it does at enforcement, so a caller with
 * `people:write` can give `people:read`. Nothing implies delete, so a caller
 * gives `people:delete` only when it holds that scope, by name or through
 * `delete:objects`.
 */
export function requireScopesWithinActor(actor: Actor, requested: readonly ApiKeyScope[]): void {
  if (!isBearerActor(actor)) {
    return
  }

  if (!isOAuthActor(actor) && actor.scopes.length === 0) {
    return
  }

  const credential = isOAuthActor(actor) ? 'OAuth token' : 'API key'

  if (requested.length === 0) {
    throw new AppError(
      'forbidden',
      `This ${credential} is scoped and cannot create a key with full access. Give the new key scopes`,
    )
  }

  const beyond = [...expandApiKeyScopes(requested)].filter(
    (scope) => !satisfiesApiKeyScope(actor.scopes, scope),
  )

  if (beyond.length > 0) {
    throw new AppError(
      'forbidden',
      `This ${credential} cannot give scopes it does not have: ${beyond.join(', ')}`,
    )
  }
}

/**
 * The scope a request needs, or null when no rule names one.
 *
 * Null has two meanings, which `isScopeExemptRoute` tells apart: the route is
 * exempt, or nobody declared a scope for it. Core's rules are read before
 * `moduleRules`, so a module cannot change the scope of a core route.
 */
export function resolveRestScope(
  method: string,
  path: string,
  moduleRules: readonly RouteScopeRule[] = [],
): ApiKeyGranularScope | null {
  if (isScopeExemptRoute(method, path)) {
    return null
  }

  if (method === 'DELETE' && /^\/v1\/workspaces\/[^/]+$/u.test(path)) {
    return 'workspace:write'
  }

  for (const rule of [...ROUTE_SCOPE_RULES, ...moduleRules]) {
    if (rule.methods.includes(method) && rule.pattern.test(path)) {
      return rule.scope
    }
  }

  return null
}

const LITERAL_SEGMENT = /^[A-Za-z0-9._~-]+$/u
const PARAMETER_SEGMENT = /^:[A-Za-z0-9_]+$/u

/**
 * Builds a rule from a route path as a module gives it to its router:
 * `/invoices/:id`. A `:name` segment matches one path segment. A last segment
 * of `*` matches the path before it and everything below. The path is under
 * `/v1`, as the router is.
 *
 * @throws Error for a path this reader does not understand. A pattern read
 *   wrongly would give a scope to routes its author did not mean.
 */
export function routeScopeRuleFor(
  methods: readonly string[],
  path: string,
  scope: ApiKeyGranularScope,
): RouteScopeRule {
  if (methods.length === 0) {
    throw new Error(`the scope rule for "${path}" names no method`)
  }

  if (!path.startsWith('/') || path.length === 1) {
    throw new Error(`the scope rule path "${path}" must start with "/" and name a route`)
  }

  const segments = path.slice(1).split('/')
  const parts = segments.map((segment, index) => {
    if (LITERAL_SEGMENT.test(segment)) {
      return `/${segment.replaceAll('.', '\\.')}`
    }

    if (PARAMETER_SEGMENT.test(segment)) {
      return '/[^/]+'
    }

    if (segment === '*' && index === segments.length - 1 && index > 0) {
      return '(?:/.*)?'
    }

    throw new Error(
      `the scope rule path "${path}" has the segment "${segment}". Use a name, ":param", or a last "*"`,
    )
  })

  return { methods, pattern: new RegExp(`^/v1${parts.join('')}$`, 'u'), scope }
}

/**
 * True for a bearer credential that is limited to its scopes. A session is
 * not, and an API key with an empty list is not: that list means full access.
 * An OAuth grant always is, whatever its list holds.
 */
export function isScopedCredential(actor: Actor): boolean {
  if (!isBearerActor(actor)) {
    return false
  }

  return isOAuthActor(actor) || actor.scopes.length > 0
}

export function actorHasStoredScopes(actor: Actor): boolean {
  return storedScopes(actor).length > 0
}
