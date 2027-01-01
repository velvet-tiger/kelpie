import { z } from 'zod'

import { resolveRestScope } from './apiKeyScopes.ts'
import type { RouteScopeRule } from './apiKeyScopes.ts'
import { ERROR_CODES } from './errors.ts'
import type { ErrorBody } from './errors.ts'
import type {
  DescribedErrorStatus,
  NamedSchema,
  QueryParameterDescription,
  RequestBodyDescription,
  ResponseDescription,
  RouteDescription,
} from './routeDescriptions.ts'

/**
 * Builds the OpenAPI 3.1 document for `/v1` from route descriptions.
 *
 * A pure function: no database, no request, no clock. The same descriptions
 * give the same document, which is what lets `docs/openapi.json` be checked
 * against the code.
 *
 * Every schema is converted with `io: 'input'`. A wire schema parses
 * `snake_case` JSON and then transforms it, so its input is what is on the
 * wire and its output is not. On a request body, `input` also says that a
 * field with a default is optional.
 */

/** Part of a JSON document. */
export type JsonValue = string | number | boolean | null | readonly JsonValue[] | JsonObject
export interface JsonObject {
  readonly [key: string]: JsonValue
}

/** The fields of the document this service sets. */
export interface OpenApiDocument {
  readonly openapi: '3.1.0'
  readonly info: JsonObject
  readonly servers: readonly JsonObject[]
  readonly security: readonly JsonObject[]
  readonly tags: readonly JsonObject[]
  readonly paths: Readonly<Record<string, Readonly<Record<string, JsonObject>>>>
  readonly components: {
    readonly securitySchemes: JsonObject
    readonly responses: JsonObject
    readonly headers: JsonObject
    readonly parameters: JsonObject
    readonly schemas: Readonly<Record<string, JsonObject>>
  }
}

export interface OpenApiOptions {
  readonly routes: readonly RouteDescription[]
  /** The scopes modules declared for their own routes. Core's rules are always read. */
  readonly scopeRules?: readonly RouteScopeRule[]
  /** The name of the cookie a browser session travels in. */
  readonly sessionCookie: string
}

/** Thrown when the descriptions cannot make a correct document. */
export class OpenApiDescriptionError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'OpenApiDescriptionError'
  }
}

/** The version of the API, which is the `1` in `/v1`. Not the package version, which moves on every release. */
const API_VERSION = '1'

const API_PREFIX = '/v1'

const errorBodySchema: z.ZodType<ErrorBody> = z.object({
  error: z.object({
    code: z.enum(ERROR_CODES),
    message: z.string(),
    details: z.array(z.object({ field: z.string(), message: z.string() })).exactOptional(),
  }),
})

/** Error statuses and when each is sent. */
const ERROR_DESCRIPTIONS: Readonly<Record<DescribedErrorStatus, string>> = {
  400: 'The body is not readable in the content type this route takes.',
  401: 'The credentials are missing or not valid.',
  403: 'The credentials do not allow this: a missing scope, a role that is too low, or a feature that is off.',
  404: 'The record, or one that the request names, does not exist in this workspace.',
  409: 'The request conflicts with the current state, or with another use of the same `Idempotency-Key`.',
  413: 'The body is too large.',
  415: 'The body has a content type this route does not take.',
  422: 'The request is well formed and a value in it is not valid. `details` names each field.',
  429: 'Too many requests. Wait for the number of seconds in `Retry-After`.',
}

/**
 * Converts one Zod schema to the JSON Schema dialect OpenAPI 3.1 uses.
 *
 * In a response, an object is left open even where the Zod schema is strict.
 * `/v1` may add a field at any time, and a client must not fail when it does.
 */
function toJsonSchema(schema: z.ZodType, use: 'request' | 'response'): JsonObject {
  const converted = z.toJSONSchema(schema, {
    io: 'input',
    override: ({ jsonSchema }) => {
      if (use === 'response' && jsonSchema.additionalProperties === false) {
        delete jsonSchema.additionalProperties
      }

      // `format` says the same thing. The pattern is 300 characters, and it
      // would repeat on every timestamp in the document.
      if (jsonSchema.format === 'date-time' || jsonSchema.format === 'date') {
        delete jsonSchema.pattern
      }
    },
  })

  // OpenAPI 3.1 fixes the dialect for the whole document.
  delete converted.$schema

  // A conversion result holds JSON and nothing else. Zod types it with its own
  // JSON Schema interface, so it is read back through JSON to drop that type.
  const json = jsonObjectSchema.parse(JSON.parse(JSON.stringify(converted)))

  if ('$defs' in json) {
    throw new OpenApiDescriptionError(
      'A schema converts to one with "$defs", whose references would not resolve inside the document',
    )
  }

  return json
}

const jsonObjectSchema: z.ZodType<JsonObject> = z.record(z.string(), z.json())

/** Collects `components.schemas` as operations name them. */
class SchemaComponents {
  private readonly sources = new Map<string, { readonly schema: z.ZodType; readonly use: string }>()
  private readonly converted = new Map<string, JsonObject>()

  /**
   * @returns A reference to the named component.
   * @throws OpenApiDescriptionError when two different schemas share a name.
   */
  reference(named: NamedSchema, use: 'request' | 'response'): JsonObject {
    const existing = this.sources.get(named.name)

    if (existing === undefined) {
      this.sources.set(named.name, { schema: named.schema, use })
      this.converted.set(named.name, toJsonSchema(named.schema, use))
    } else if (existing.schema !== named.schema || existing.use !== use) {
      throw new OpenApiDescriptionError(`Two different schemas are named "${named.name}"`)
    }

    return { $ref: `#/components/schemas/${named.name}` }
  }

  all(): Readonly<Record<string, JsonObject>> {
    return Object.fromEntries([...this.converted].sort(([left], [right]) => compareText(left, right)))
  }
}

/** Code unit order, so the document does not depend on the machine's locale. */
function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

const PATH_PARAMETER = /:([A-Za-z0-9_]+)/gu

function pathParameterNames(path: string): readonly string[] {
  return [...path.matchAll(PATH_PARAMETER)].map((match) => match[1] ?? '')
}

function queryParameter(parameter: QueryParameterDescription): JsonObject {
  const value = toJsonSchema(parameter.schema, 'request')

  return {
    name: parameter.name,
    in: 'query',
    description: parameter.description,
    required: parameter.required ?? false,
    schema: parameter.repeatable === true ? { type: 'array', items: value } : value,
    ...(parameter.repeatable === true ? { style: 'form', explode: true } : {}),
  }
}

function takesIdempotencyKey(route: RouteDescription): boolean {
  return route.method === 'POST' && route.access !== 'anyone' && route.idempotencyKey !== false
}

function parametersOf(route: RouteDescription): readonly JsonObject[] {
  return [
    ...pathParameterNames(route.path).map((name) => ({
      name,
      in: 'path',
      required: true,
      schema: { type: 'string' },
    })),
    ...(route.query ?? []).map(queryParameter),
    ...(takesIdempotencyKey(route) ? [{ $ref: '#/components/parameters/IdempotencyKey' }] : []),
  ]
}

function requestBody(body: RequestBodyDescription, components: SchemaComponents): JsonObject {
  return {
    required: body.optional !== true,
    content: {
      [body.contentType ?? 'application/json']: { schema: components.reference(body, 'request') },
    },
  }
}

/** The shared `{ data, next_cursor }` envelope around one record type. */
function pageSchema(item: NamedSchema, components: SchemaComponents): JsonObject {
  return {
    type: 'object',
    properties: {
      data: { type: 'array', items: components.reference(item, 'response') },
      next_cursor: {
        type: ['string', 'null'],
        description: 'Pass it as `cursor` to read the next page. Null on the last page.',
      },
    },
    required: ['data', 'next_cursor'],
  }
}

function successResponse(response: ResponseDescription, components: SchemaComponents): JsonObject {
  const { description, json, anyOf, page, contentType } = response

  if (anyOf !== undefined) {
    const schema = { anyOf: anyOf.map((named) => components.reference(named, 'response')) }

    return { description, content: { 'application/json': { schema } } }
  }

  if (json !== undefined) {
    return { description, content: { 'application/json': { schema: components.reference(json, 'response') } } }
  }

  if (page !== undefined) {
    return { description, content: { 'application/json': { schema: pageSchema(page, components) } } }
  }

  return contentType === undefined
    ? { description }
    : { description, content: { [contentType]: { schema: { type: 'string' } } } }
}

/** The error statuses this route can answer with: what the route takes implies most, and it names the rest. */
function errorStatusesOf(route: RouteDescription): readonly DescribedErrorStatus[] {
  const credentialled = route.access !== 'anyone'
  const named = pathParameterNames(route.path).length > 0
  const hasBody = route.body !== undefined
  const writes = route.method !== 'GET'

  const statuses: readonly DescribedErrorStatus[] = [
    ...(hasBody ? ([400] as const) : []),
    ...(credentialled ? ([401] as const) : []),
    ...(credentialled || writes ? ([403] as const) : []),
    ...(named ? ([404] as const) : []),
    ...(writes ? ([409] as const) : []),
    ...(hasBody ? ([413, 415] as const) : []),
    ...(hasBody || (route.query ?? []).length > 0 ? ([422] as const) : []),
    429,
    ...(route.errors ?? []),
  ]

  return [...new Set(statuses)].sort((left, right) => left - right)
}

function responsesOf(route: RouteDescription, components: SchemaComponents): JsonObject {
  return {
    ...Object.fromEntries(
      route.responses.map((response) => [String(response.status), successResponse(response, components)]),
    ),
    ...Object.fromEntries(
      errorStatusesOf(route).map((status) => [
        String(status),
        { $ref: `#/components/responses/Error${String(status)}` },
      ]),
    ),
    default: { $ref: '#/components/responses/Error' },
  }
}

/** What a caller needs, and the sentence that says so. */
function accessOf(
  route: RouteDescription,
  scopeRules: readonly RouteScopeRule[],
): { readonly security: readonly JsonObject[]; readonly note: string } {
  if (route.access === 'anyone') {
    return { security: [], note: 'Takes no credentials.' }
  }

  if (route.access === 'session') {
    return { security: [{ session: [] }], note: 'Needs a browser session. An API key is refused.' }
  }

  const concrete = `${API_PREFIX}${route.path.replaceAll(PATH_PARAMETER, 'x')}`
  const scope = resolveRestScope(route.method, concrete, scopeRules)

  return scope === null
    ? {
        security: [{ apiKey: [] }, { session: [] }],
        note: 'No scope covers this route, so a key needs full access.',
      }
    : { security: [{ apiKey: [scope] }, { session: [] }], note: `Scope: \`${scope}\`.` }
}

function operation(
  route: RouteDescription,
  scopeRules: readonly RouteScopeRule[],
  components: SchemaComponents,
): JsonObject {
  const access = accessOf(route, scopeRules)
  const parameters = parametersOf(route)

  return {
    operationId: route.operationId,
    tags: [route.tag],
    summary: route.summary,
    description: route.description === undefined ? access.note : `${route.description}\n\n${access.note}`,
    security: access.security,
    ...(parameters.length === 0 ? {} : { parameters }),
    ...(route.body === undefined ? {} : { requestBody: requestBody(route.body, components) }),
    responses: responsesOf(route, components),
  }
}

/** The route's path as OpenAPI writes it: `/v1/companies/{id}`. */
export function openApiPath(path: string): string {
  return `${API_PREFIX}${path.replaceAll(PATH_PARAMETER, '{$1}')}`
}

function errorResponse(description: string, headers?: JsonObject): JsonObject {
  return {
    description,
    ...(headers === undefined ? {} : { headers }),
    content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
  }
}

function errorResponses(): JsonObject {
  return {
    Error: errorResponse('Any other failure. Every error has this body.'),
    ...Object.fromEntries(
      Object.entries(ERROR_DESCRIPTIONS).map(([status, description]) => [
        `Error${status}`,
        errorResponse(
          description,
          status === '429' ? { 'Retry-After': { $ref: '#/components/headers/RetryAfter' } } : undefined,
        ),
      ]),
    ),
  }
}

function securitySchemes(sessionCookie: string): JsonObject {
  return {
    apiKey: {
      type: 'http',
      scheme: 'bearer',
      description:
        'A workspace or personal API key. A key is bound to one workspace. Where an operation lists a scope, a key that is limited to scopes needs that one or a broader one that covers it.',
    },
    session: {
      type: 'apiKey',
      in: 'cookie',
      name: sessionCookie,
      description: 'The cookie a browser gets when a person signs in. Integrations use an API key.',
    },
  }
}

const IDEMPOTENCY_KEY_PARAMETER: JsonObject = {
  name: 'Idempotency-Key',
  in: 'header',
  required: false,
  description:
    'Makes a retry safe. The same key with the same request, within 24 hours, returns the first response and does nothing again. The same key with a different request is a `409`. So is a replay of a response that held a secret.',
  schema: { type: 'string' },
}

/** Adds one operation to `paths`, refusing a duplicate. */
function buildPaths(
  routes: readonly RouteDescription[],
  scopeRules: readonly RouteScopeRule[],
  components: SchemaComponents,
): OpenApiDocument['paths'] {
  const paths: Record<string, Record<string, JsonObject>> = {}
  const operationIds = new Set<string>()

  for (const route of routes) {
    const path = openApiPath(route.path)
    const method = route.method.toLowerCase()
    const item = (paths[path] ??= {})

    if (item[method] !== undefined) {
      throw new OpenApiDescriptionError(`${route.method} ${route.path} is described twice`)
    }

    if (operationIds.has(route.operationId)) {
      throw new OpenApiDescriptionError(`Two routes have the operation id "${route.operationId}"`)
    }

    operationIds.add(route.operationId)
    item[method] = operation(route, scopeRules, components)
  }

  return paths
}

/**
 * @returns The document. Its routes are in the order they were described.
 * @throws OpenApiDescriptionError when a route or an operation id is described
 *   twice, or one component name is given to two schemas.
 * @throws When a schema has no JSON Schema form.
 */
export function buildOpenApiDocument(options: OpenApiOptions): OpenApiDocument {
  const components = new SchemaComponents()

  components.reference({ name: 'Error', schema: errorBodySchema }, 'response')

  const paths = buildPaths(options.routes, options.scopeRules ?? [], components)
  const tags = [...new Set(options.routes.map((route) => route.tag))]

  return {
    openapi: '3.1.0',
    info: {
      title: 'Kelpie API',
      version: API_VERSION,
      description:
        'The Kelpie REST API. Bodies are `snake_case` JSON, timestamps are ISO 8601 in UTC, and money is integer cents with a currency code. Changes within `/v1` only add, so ignore a field you do not know.',
      license: { name: 'AGPL-3.0-only', identifier: 'AGPL-3.0-only' },
    },
    servers: [{ url: '/', description: 'The deployment that serves this document.' }],
    security: [{ apiKey: [] }, { session: [] }],
    tags: tags.map((name) => ({ name })),
    paths,
    components: {
      securitySchemes: securitySchemes(options.sessionCookie),
      responses: errorResponses(),
      headers: {
        RetryAfter: { description: 'How many seconds to wait.', schema: { type: 'integer' } },
      },
      parameters: { IdempotencyKey: IDEMPOTENCY_KEY_PARAMETER },
      schemas: components.all(),
    },
  }
}
