import { describe, expect, it } from 'vitest'
import { z } from 'zod'

import { OpenApiDescriptionError, buildOpenApiDocument } from './openapi.ts'
import type { OpenApiDocument } from './openapi.ts'
import type { RouteDescription } from './routeDescriptions.ts'

const widgetSchema = z
  .strictObject({ id: z.string(), made_at: z.iso.datetime() })
  .transform((wire) => ({ id: wire.id, madeAt: wire.made_at }))

const widgetBody = z.strictObject({ name: z.string(), colour: z.string().default('red') })

const list: RouteDescription = {
  method: 'GET',
  path: '/widgets',
  operationId: 'widgets_list',
  tag: 'Widgets',
  summary: 'List widgets',
  responses: [{ status: 200, description: 'A page.', page: { name: 'Widget', schema: widgetSchema } }],
}

const create: RouteDescription = {
  method: 'POST',
  path: '/widgets/:id/parts',
  operationId: 'widget_parts_create',
  tag: 'Widgets',
  summary: 'Create a part',
  body: { name: 'WidgetCreate', schema: widgetBody },
  responses: [{ status: 201, description: 'The part.', json: { name: 'Widget', schema: widgetSchema } }],
}

function build(...routes: readonly RouteDescription[]): OpenApiDocument {
  return buildOpenApiDocument({
    routes,
    scopeRules: [{ methods: ['GET'], pattern: /^\/v1\/widgets$/u, scope: 'companies:read' }],
    sessionCookie: 'kelpie_session',
  })
}

describe('buildOpenApiDocument', () => {
  it('describes what is on the wire, not what the schema parses it into', () => {
    expect(build(list).components.schemas.Widget).toEqual({
      type: 'object',
      properties: { id: { type: 'string' }, made_at: { type: 'string', format: 'date-time' } },
      required: ['id', 'made_at'],
    })
  })

  it('keeps a strict request body closed, and makes a field with a default optional', () => {
    expect(build(create).components.schemas.WidgetCreate).toEqual({
      type: 'object',
      properties: { name: { type: 'string' }, colour: { type: 'string', default: 'red' } },
      required: ['name'],
      additionalProperties: false,
    })
  })

  it('writes path parameters the OpenAPI way', () => {
    const operation = build(create).paths['/v1/widgets/{id}/parts']?.post

    expect(operation?.parameters).toContainEqual({
      name: 'id',
      in: 'path',
      required: true,
      schema: { type: 'string' },
    })
  })

  it('reads the scope from the rules, and says so when no rule covers the route', () => {
    const document = build(list, create)

    expect(document.paths['/v1/widgets']?.get?.security).toEqual([{ apiKey: ['companies:read'] }, { session: [] }])
    expect(document.paths['/v1/widgets/{id}/parts']?.post?.security).toEqual([{ apiKey: [] }, { session: [] }])
    expect(document.paths['/v1/widgets/{id}/parts']?.post?.description).toContain('full access')
  })

  it('offers no API key on a session route, and no credentials on a public one', () => {
    const document = build({ ...list, access: 'session' }, { ...create, access: 'anyone' })

    expect(document.paths['/v1/widgets']?.get?.security).toEqual([{ session: [] }])
    expect(document.paths['/v1/widgets/{id}/parts']?.post?.security).toEqual([])
  })

  it('puts Idempotency-Key on a POST that honours it, and on nothing else', () => {
    const header = { $ref: '#/components/parameters/IdempotencyKey' }
    const parameters = (route: RouteDescription): unknown =>
      Object.values(build(route).paths).flatMap((item) => Object.values(item))[0]?.parameters ?? []

    expect(parameters(create)).toContainEqual(header)
    expect(parameters({ ...create, idempotencyKey: false })).not.toContainEqual(header)
    expect(parameters({ ...create, access: 'anyone' })).not.toContainEqual(header)
    expect(parameters({ ...create, method: 'PATCH' })).not.toContainEqual(header)
    expect(parameters(list)).not.toContainEqual(header)
  })

  it('lists the error statuses a route can answer with, and the ones it adds', () => {
    const statuses = (route: RouteDescription): readonly string[] =>
      Object.values(build(route).paths)
        .flatMap((item) => Object.values(item))
        .flatMap((operation) => Object.keys(operation.responses ?? {}))

    expect(statuses(list)).toEqual(['200', '401', '403', '429', 'default'])
    expect(statuses({ ...list, errors: [404, 401] })).toEqual(['200', '401', '403', '404', '429', 'default'])
    expect(statuses(create)).toContain('409')
  })

  it('refers to the named schemas of a response that has several shapes', () => {
    const document = build(list, {
      ...create,
      responses: [
        {
          status: 201,
          description: 'One of two.',
          anyOf: [
            { name: 'Widget', schema: widgetSchema },
            { name: 'Gadget', schema: z.object({ size: z.int() }) },
          ],
        },
      ],
    })

    expect(document.paths['/v1/widgets/{id}/parts']?.post?.responses).toMatchObject({
      201: {
        content: {
          'application/json': {
            schema: {
              anyOf: [{ $ref: '#/components/schemas/Widget' }, { $ref: '#/components/schemas/Gadget' }],
            },
          },
        },
      },
    })
  })

  it('refuses a route described twice', () => {
    expect(() => build(list, { ...list, operationId: 'other' })).toThrow(OpenApiDescriptionError)
  })

  it('refuses an operation id used twice', () => {
    expect(() => build(list, { ...create, operationId: 'widgets_list' })).toThrow(/"widgets_list"/u)
  })

  it('refuses one component name for two schemas', () => {
    expect(() => build(list, { ...create, body: { name: 'Widget', schema: widgetBody } })).toThrow(/"Widget"/u)
  })
})
