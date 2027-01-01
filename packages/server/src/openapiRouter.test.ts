import { readFileSync } from 'node:fs'

import { Validator } from '@seriousme/openapi-schema-validator'
import { beforeAll, describe, expect, it } from 'vitest'

import { openApiPath } from './lib/openapi.ts'
import { createAiModule } from './modules/ai/index.ts'
import { coreModules } from './modules/core.ts'
import { describeApi } from './openapiRouter.ts'
import { createTestApp } from './testing/app.ts'
import type { TestApp } from './testing/app.ts'

/**
 * The OpenAPI document against the routes the service registers. Nothing here
 * needs Postgres: no request reaches a database.
 *
 * `modules/companies/openapi.test.ts` checks the document against what the
 * routes accept and answer.
 */

const committedFile = new URL('../../../docs/openapi.json', import.meta.url)

/** `GET /v1/companies/{id}` for every `/v1` route the app answers. */
function registeredOperations(harness: TestApp): readonly string[] {
  const operations = harness.app.routes
    // `ALL` is middleware, which answers nothing on its own.
    .filter((route) => route.path.startsWith('/v1/') && route.method !== 'ALL')
    .map((route) => `${route.method} ${openApiPath(route.path.slice('/v1'.length))}`)

  return [...new Set(operations)].sort()
}

describe('the OpenAPI document', () => {
  let harness: TestApp

  beforeAll(async () => {
    harness = await createTestApp({
      modules: [...coreModules, createAiModule({ keyMode: 'workspace', providers: {} })],
    })
  })

  it('describes every /v1 route, and no route that does not exist', () => {
    const described = Object.entries(describeApi(harness.contributions).paths)
      .flatMap(([path, item]) => Object.keys(item).map((method) => `${method.toUpperCase()} ${path}`))
      .sort()

    // A route listed here as missing needs an entry in its module's `openapi.ts`.
    expect(described).toEqual(registeredOperations(harness))
    expect(described.length).toBeGreaterThan(200)
  })

  it('is valid OpenAPI 3.1', async () => {
    // The validator resolves references in place, so it gets a copy.
    const document = structuredClone(describeApi(harness.contributions))

    expect(await new Validator().validate({ ...document })).toEqual({ valid: true })
  })

  it('matches docs/openapi.json', () => {
    const committed: unknown = JSON.parse(readFileSync(committedFile, 'utf8'))

    expect(committed, 'Run `npm run openapi:generate` and commit docs/openapi.json').toEqual(
      describeApi(harness.contributions),
    )
  })

  it('is served to a caller with no credentials', async () => {
    const response = await harness.app.request('/v1/openapi.json')

    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toContain('application/json')
    expect(await response.json()).toEqual(describeApi(harness.contributions))
  })

  it('answers 304 to a caller that already has it', async () => {
    const first = await harness.app.request('/v1/openapi.json')
    const etag = first.headers.get('ETag') ?? ''
    const second = await harness.app.request('/v1/openapi.json', { headers: { 'If-None-Match': etag } })

    expect(etag).not.toBe('')
    expect(second.status).toBe(304)
    expect(await second.text()).toBe('')

    // A proxy that compresses the body may mark the tag weak.
    const weak = await harness.app.request('/v1/openapi.json', { headers: { 'If-None-Match': `"other", W/${etag}` } })

    expect(weak.status).toBe(304)
  })

  it('answers 500, every time, when two descriptions clash', async () => {
    const description = {
      method: 'GET',
      path: '/widgets',
      operationId: 'widgets_list',
      tag: 'Widgets',
      summary: 'List widgets',
      responses: [{ status: 200, description: 'The widgets.' }],
    } as const
    const { app } = await createTestApp({
      modules: [
        {
          id: 'widgets',
          structural: true,
          register(context) {
            context.describeRoutes([description, description])

            return Promise.resolve()
          },
        },
      ],
    })

    expect((await app.request('/v1/openapi.json')).status).toBe(500)
    expect((await app.request('/v1/openapi.json')).status).toBe(500)
  })

  it('describes the routes of a module outside core with the scopes it declared', async () => {
    const { contributions } = await createTestApp({
      modules: [
        {
          id: 'widgets',
          structural: true,
          register(context) {
            context.routes((router) => {
              router.get('/widgets', (requestContext) => requestContext.json({}))
            })
            context.routeScopes([{ methods: ['GET'], path: '/widgets', scope: 'companies:read' }])
            context.describeRoutes([
              {
                method: 'GET',
                path: '/widgets',
                operationId: 'widgets_list',
                tag: 'Widgets',
                summary: 'List widgets',
                responses: [{ status: 200, description: 'The widgets.' }],
              },
            ])

            return Promise.resolve()
          },
        },
      ],
    })

    expect(describeApi(contributions).paths['/v1/widgets']?.get?.security).toEqual([
      { apiKey: ['companies:read'] },
      { session: [] },
    ])
  })
})
