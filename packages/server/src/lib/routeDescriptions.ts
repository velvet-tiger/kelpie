import { z } from 'zod'

import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from './pagination.ts'

/**
 * How a module describes its `/v1` routes for the OpenAPI document.
 *
 * A description sits beside the routes it is about and points at the Zod
 * schemas they already use, so no shape is written twice. It changes nothing
 * about how a route behaves. The scope is not part of a description: the
 * generator reads it from the rules that enforce it (`lib/apiKeyScopes.ts`).
 */

/** The error statuses the document has a description for. */
export type DescribedErrorStatus = 400 | 401 | 403 | 404 | 409 | 413 | 415 | 422 | 429

export type DescribedMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

/** A schema and the name it takes under `components.schemas`, which is a type name in a generated client. */
export interface NamedSchema {
  readonly name: string
  readonly schema: z.ZodType
}

export interface QueryParameterDescription {
  readonly name: string
  readonly description: string
  readonly schema: z.ZodType
  readonly required?: boolean
  /** The parameter may be given more than once: `?person_id=a&person_id=b`. `schema` is one value. */
  readonly repeatable?: boolean
}

export interface RequestBodyDescription extends NamedSchema {
  /** Defaults to `application/json`. */
  readonly contentType?: string
  /** True when the route accepts a request with no body at all. */
  readonly optional?: boolean
}

/** A success response. With no body, the fields after `description` are all absent. */
export interface ResponseDescription {
  readonly status: number
  readonly description: string
  /** A JSON body. */
  readonly json?: NamedSchema
  /** A JSON body in any one of these shapes. */
  readonly anyOf?: readonly NamedSchema[]
  /** One item of a `{ data, next_cursor }` envelope. */
  readonly page?: NamedSchema
  /** A body that is not JSON, such as `text/csv`. */
  readonly contentType?: string
}

export interface RouteDescription {
  readonly method: DescribedMethod
  /**
   * The path under `/v1`, in the router's own form: `/companies/:id`. A route
   * from `publicRoutes` starts with `/public`.
   */
  readonly path: string
  /** Unique across the assembly. A generated client names its method after it: `companies_list`. */
  readonly operationId: string
  /** The group the operation is listed under. */
  readonly tag: string
  readonly summary: string
  /** Rules a caller must know that the schemas cannot express. */
  readonly description?: string
  /**
   * Who may call it. `key` is an API key or a session, and is the default.
   * `session` refuses every key. `anyone` takes no credentials.
   */
  readonly access?: 'key' | 'session' | 'anyone'
  readonly query?: readonly QueryParameterDescription[]
  readonly body?: RequestBodyDescription
  /** False for a `POST` that ignores `Idempotency-Key`. Every other `POST` with credentials honours it. */
  readonly idempotencyKey?: false
  readonly responses: readonly ResponseDescription[]
  /**
   * Error statuses beyond the ones the generator works out from the method,
   * the path, the body and the access. A `404` for a record the body names is
   * the usual one.
   */
  readonly errors?: readonly DescribedErrorStatus[]
}

/** The query parameters every cursor-paged list takes. `sorts` is the resource's own sort table. */
export function pageQuery(
  sorts: Readonly<Record<string, unknown>>,
  defaultSort: string,
): readonly QueryParameterDescription[] {
  const values = Object.keys(sorts).flatMap((name) => [name, `-${name}`])

  return [
    {
      name: 'limit',
      description: 'How many records a page holds.',
      schema: z.int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
    },
    {
      name: 'sort',
      description: 'The sort field. A leading `-` sorts descending.',
      schema: z.enum(values).default(defaultSort),
    },
    {
      name: 'cursor',
      description: 'The `next_cursor` of the previous page. It is valid only with the `sort` that issued it.',
      schema: z.string(),
    },
  ]
}

/** `?limit=` on a summary that is capped and not paged. */
export function capQuery(description: string, defaultLimit: number): QueryParameterDescription {
  return { name: 'limit', description, schema: z.int().min(1).max(MAX_PAGE_SIZE).default(defaultLimit) }
}

/** `?q=`, a free-text filter. */
export function termQuery(description = 'Keeps the records that match this text.'): QueryParameterDescription {
  return { name: 'q', description, schema: z.string() }
}

/** A filter on one or more ids, as `readIdFilter` reads it. */
export function idQuery(name: string, description: string): QueryParameterDescription {
  return { name, description, schema: z.string().min(1), repeatable: true }
}

/** A filter on a fixed list of values. */
export function enumQuery(
  name: string,
  description: string,
  values: readonly string[],
  options: { readonly required?: boolean; readonly repeatable?: boolean } = {},
): QueryParameterDescription {
  return { name, description, schema: z.enum(values), ...options }
}

/** A filter that takes `true` or `false`. */
export function booleanQuery(name: string, description: string): QueryParameterDescription {
  return { name, description, schema: z.boolean() }
}

/** The `204` of a delete or another action with nothing to say. */
export const NO_CONTENT: ResponseDescription = { status: 204, description: 'Done. No body.' }

/** What `crudRoutes` needs to describe one resource. */
export interface CrudResource {
  /** The path under `/v1`: `/companies`. */
  readonly path: string
  /** The start of each operation id: `companies`. The MCP tools use the same names. */
  readonly operations: string
  readonly tag: string
  /** With its article, as a sentence has it: `a company`. */
  readonly one: string
  readonly many: string
  readonly record: NamedSchema
  readonly create: z.ZodType
  readonly update: z.ZodType
  readonly sorts: Readonly<Record<string, unknown>>
  readonly defaultSort: string
  readonly filters?: readonly QueryParameterDescription[]
  readonly removeQuery?: readonly QueryParameterDescription[]
  /** Error statuses the generator does not work out. */
  readonly listErrors?: readonly DescribedErrorStatus[]
  readonly createErrors?: readonly DescribedErrorStatus[]
  /** Extra rules, by operation. */
  readonly notes?: Partial<Record<'list' | 'create' | 'get' | 'update' | 'remove', string>>
}

function noted(note: string | undefined): { readonly description?: string } {
  return note === undefined ? {} : { description: note }
}

/** The five routes of an ordinary resource: list, create, get, update, delete. */
export function crudRoutes(resource: CrudResource): readonly RouteDescription[] {
  const { path, operations, tag, one, many, record, notes = {} } = resource
  const item = `${path}/:id`

  return [
    {
      method: 'GET',
      path,
      operationId: `${operations}_list`,
      tag,
      summary: `List ${many}`,
      ...noted(notes.list),
      query: [...(resource.filters ?? []), ...pageQuery(resource.sorts, resource.defaultSort)],
      responses: [{ status: 200, description: `A page of ${many}.`, page: record }],
      ...(resource.listErrors === undefined ? {} : { errors: resource.listErrors }),
    },
    {
      method: 'POST',
      path,
      operationId: `${operations}_create`,
      tag,
      summary: `Create ${one}`,
      ...noted(notes.create),
      body: { name: `${record.name}Create`, schema: resource.create },
      responses: [{ status: 201, description: 'Created.', json: record }],
      ...(resource.createErrors === undefined ? {} : { errors: resource.createErrors }),
    },
    {
      method: 'GET',
      path: item,
      operationId: `${operations}_get`,
      tag,
      summary: `Get ${one}`,
      ...noted(notes.get),
      responses: [{ status: 200, description: 'The record.', json: record }],
    },
    {
      method: 'PATCH',
      path: item,
      operationId: `${operations}_update`,
      tag,
      summary: `Update ${one}`,
      description: ['A field that is absent is left as it is.', notes.update].filter(Boolean).join(' '),
      body: { name: `${record.name}Update`, schema: resource.update },
      responses: [{ status: 200, description: 'The record after the change.', json: record }],
    },
    {
      method: 'DELETE',
      path: item,
      operationId: `${operations}_delete`,
      tag,
      summary: `Delete ${one}`,
      ...noted(notes.remove),
      ...(resource.removeQuery === undefined ? {} : { query: resource.removeQuery }),
      responses: [NO_CONTENT],
    },
  ]
}

/** What the `addresses` of a person or a company must meet, which a schema cannot say. */
export const ADDRESS_RULES =
  '`addresses` holds at most one of each `kind`. When it is not empty, exactly one is `primary`. Each needs at least one location field, and `country` is an ISO 3166-1 alpha-2 code.'
