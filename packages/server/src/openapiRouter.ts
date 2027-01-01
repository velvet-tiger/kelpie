import { mcpToolSchema, publicConfigSchema } from '@kelpie/schemas'
import { Hono } from 'hono'
import { z } from 'zod'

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

/**
 * The router for the document. It is built on the first request and then kept:
 * the module list is fixed at boot, and most processes are never asked.
 */
export function createOpenApiRouter(
  contributions: Pick<ModuleContributions, 'routeDescriptions' | 'routeScopeRules'>,
): Hono {
  const router = new Hono()
  let document: OpenApiDocument | undefined

  router.get('/openapi.json', (context) => {
    document ??= describeApi(contributions)

    return context.json(document)
  })

  return router
}
