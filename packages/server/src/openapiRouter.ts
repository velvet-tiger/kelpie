import { createHash } from 'node:crypto'

import { mcpToolSchema, publicConfigSchema } from '@kelpie/schemas'
import { Hono } from 'hono'
import { z } from 'zod'

import { matchesEtag } from './lib/http.ts'
import { buildOpenApiDocument } from './lib/openapi.ts'
import type { OpenApiDocument } from './lib/openapi.ts'
import type { RouteDescription } from './lib/routeDescriptions.ts'
import { SESSION_COOKIE } from './modules/auth/session.ts'
import type { ModuleContributions } from './runtime/registry.ts'

/** `GET /v1/openapi.json`: the OpenAPI document for the modules this deployment runs. */

/** The `/v1` routes the app mounts itself, which no module can describe. */
const appRoutes: readonly RouteDescription[] = [
  {
    method: 'GET',
    path: '/public/config',
    operationId: 'public_config_get',
    tag: 'Deployment',
    summary: 'Get the public settings of this deployment',
    access: 'anyone',
    responses: [{ status: 200, description: 'The settings.', json: { name: 'PublicConfig', schema: publicConfigSchema } }],
  },
  {
    method: 'GET',
    path: '/mcp/tools',
    operationId: 'mcp_tools_list',
    tag: 'Deployment',
    summary: 'List the MCP tools this deployment exposes',
    description: 'Not paged: `next_cursor` is always null.',
    responses: [{ status: 200, description: 'Every tool.', page: { name: 'McpTool', schema: mcpToolSchema } }],
  },
  {
    method: 'GET',
    path: '/openapi.json',
    operationId: 'openapi_get',
    tag: 'Deployment',
    summary: 'Get this OpenAPI document',
    access: 'anyone',
    responses: [
      {
        status: 200,
        description: 'An OpenAPI 3.1 document.',
        json: { name: 'OpenApiDocument', schema: z.record(z.string(), z.unknown()) },
      },
      { status: 304, description: 'The document has not changed since the `ETag` in `If-None-Match`.' },
    ],
  },
]

/** Builds the document for an assembly from what its modules contributed. */
export function describeApi(
  contributions: Pick<ModuleContributions, 'routeDescriptions' | 'routeScopeRules'>,
): OpenApiDocument {
  return buildOpenApiDocument({
    routes: [...appRoutes, ...contributions.routeDescriptions],
    scopeRules: contributions.routeScopeRules,
    sessionCookie: SESSION_COOKIE,
  })
}

interface ServedDocument {
  readonly text: string
  readonly etag: string
}

function renderDocument(document: OpenApiDocument): ServedDocument {
  const text = JSON.stringify(document)

  return { text, etag: `"${createHash('sha256').update(text).digest('base64url')}"` }
}

/** Runs `produce` once. Later calls get the same value, or the same error. */
function once<Value>(produce: () => Value): () => Value {
  let settled: { readonly value: Value } | { readonly error: unknown } | undefined

  return () => {
    if (settled === undefined) {
      try {
        settled = { value: produce() }
      } catch (error) {
        // Any error, because it is kept to be thrown again and not handled.
        settled = { error }
      }
    }

    if ('error' in settled) {
      throw settled.error
    }

    return settled.value
  }
}

/**
 * The router for the document. It is built and serialised on the first request
 * and then kept: the module list is fixed at boot, and most processes are never
 * asked. Anybody may call this, so a request must cost no more than sending the
 * text, also when two descriptions clash and there is no document.
 */
export function createOpenApiRouter(
  contributions: Pick<ModuleContributions, 'routeDescriptions' | 'routeScopeRules'>,
): Hono {
  const router = new Hono()
  const served = once(() => renderDocument(describeApi(contributions)))

  router.get('/openapi.json', (context) => {
    const { text, etag } = served()

    context.header('ETag', etag)
    context.header('Cache-Control', 'public, max-age=300')

    if (matchesEtag(context.req.header('If-None-Match'), etag)) {
      return context.body(null, 304)
    }

    context.header('Content-Type', 'application/json')

    return context.body(text)
  })

  return router
}
