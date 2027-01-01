import { HonoRequest } from 'hono/request'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import { rateLimitConfigFrom, rateLimitConfigSchema } from '../../lib/rateLimit.ts'
import { describeApi } from '../../openapiRouter.ts'
import { createTestApp } from '../../testing/app.ts'
import type { TestApp } from '../../testing/app.ts'
import { createTestClient, readList, readRecord, readString } from '../../testing/client.ts'
import type { TestClient, TestOwner } from '../../testing/client.ts'
import { connectTestDatabase, testDatabaseUrl } from '../../testing/database.ts'
import type { TestDatabase } from '../../testing/database.ts'
import { createTestServices } from '../../testing/services.ts'
import { coreModules } from '../core.ts'

/**
 * The OpenAPI document against what the service does, over real Postgres.
 *
 * Companies are checked in full: what each route accepts, and the exact fields
 * it answers. Every other list and read that needs no required query is checked
 * for a response that matches its schema with no field left out of it, and for
 * each `sort` it documents. Every list's query parameters are compared with the
 * ones its handler reads.
 *
 * Not covered: the `ai` module, whose tables this database does not have, the
 * public form routes, and the lists named in `EMPTY_LISTS`.
 */

const connectionString = testDatabaseUrl(process.env)

const parameterSchema = z.object({
  name: z.string().optional(),
  in: z.string().optional(),
  required: z.boolean().optional(),
  schema: z.object({ enum: z.array(z.string()).optional() }).optional(),
})

const operationSchema = z.object({
  parameters: z.array(parameterSchema).default([]),
  responses: z.record(
    z.string(),
    z.object({ content: z.record(z.string(), z.object({ schema: z.json() })).optional() }),
  ),
})

const documentSchema = z.object({
  paths: z.record(z.string(), z.record(z.string(), operationSchema)),
  components: z.object({
    schemas: z.record(z.string(), z.object({ properties: z.record(z.string(), z.json()).optional() })),
  }),
})

/** A `JSON.parse` reviver that refuses unlisted fields on each object schema that lists some. */
function closeObjects(_key: string, value: unknown): unknown {
  const lists = openObjectSchema.safeParse(value)

  return lists.success ? { ...lists.data, additionalProperties: false } : value
}

const openObjectSchema = z.looseObject({
  type: z.literal('object'),
  properties: z.record(z.string(), z.unknown()),
  additionalProperties: z.undefined().optional(),
})

/** Lists with no record here, so only their envelope is checked. A record needs a job, an agent run or a consent. */
const EMPTY_LISTS = ['/v1/agent-runs', '/v1/bulk-actions', '/v1/oauth/grants']

/** Records the sample data has none of. */
const EXTRA_RECORDS: readonly (readonly [string, Readonly<Record<string, unknown>>])[] = [
  ['/v1/agents', { name: 'Agent', endpoint: 'https://agent.example.com/run' }],
  ['/v1/api-keys', { name: 'agent', kind: 'workspace' }],
  ['/v1/custom_fields', { object_type: 'company', key: 'region', label: 'Region', type: 'text' }],
  ['/v1/consent_purposes', { slug: 'news', label: 'News' }],
  ['/v1/form-blocked-senders', { email: 'spam@example.com' }],
  ['/v1/forms', { name: 'Contact', fields: [{ label: 'Email', type: 'email', map_to: 'person.email' }] }],
  ['/v1/lists', { name: 'Targets', target_type: 'company' }],
  ['/v1/webhooks', { url: 'https://hooks.example.com/kelpie', events: ['record.created'] }],
]

type Operation = z.infer<typeof operationSchema>

describe.skipIf(connectionString === undefined)('the OpenAPI document describes what the service does', () => {
  let database: TestDatabase
  let harness: TestApp
  let client: TestClient
  let acme: TestOwner
  let document: z.infer<typeof documentSchema>
  let definitions: string

  beforeAll(async () => {
    if (connectionString === undefined) {
      throw new Error('unreachable: the suite is skipped without a connection string')
    }

    database = await connectTestDatabase(connectionString)
    await database.truncateAll()

    harness = await createTestApp({
      modules: coreModules,
      services: createTestServices({ db: database.db }),
      // One request for each sort of each list is more than a minute's allowance.
      rateLimit: rateLimitConfigFrom(rateLimitConfigSchema.parse({ RATE_LIMIT_API_LIMIT: '100000' })),
    })
    client = createTestClient(harness.app, harness.services.db)
    acme = await client.owner()

    const installed = await client.send('POST', `/v1/workspaces/${acme.workspaceId}/sample-data`, {
      cookie: acme.cookie,
    })

    expect(installed.status).toBe(201)

    for (const [path, body] of EXTRA_RECORDS) {
      const created = await client.send('POST', path, { body, cookie: acme.cookie })

      expect(created.status, `${path}: ${await created.clone().text()}`).toBe(201)
    }

    const companyId = await firstId('/v1/companies')

    for (const [path, body] of [
      ['/v1/decisions', { target_type: 'company', target_id: companyId, body: 'We renew in March' }],
      [`/v1/lists/${await firstId('/v1/lists')}/members`, { target_type: 'company', target_id: companyId }],
    ] as const) {
      const created = await client.send('POST', path, { body, cookie: acme.cookie })

      expect(created.status, `${path}: ${await created.clone().text()}`).toBe(201)
    }

    const served = describeApi(harness.contributions)

    document = documentSchema.parse(served)
    definitions = JSON.stringify(served.components.schemas)
  })

  afterAll(async () => {
    await database.close()
  })

  /**
   * Turns a schema from the document into one that can check a value.
   *
   * The document leaves response objects open, so that a client accepts a field
   * added later. Here each is closed, so that a field the document does not have
   * fails. A request schema is closed already.
   */
  function validatorFor(schema: z.infer<ReturnType<typeof z.json>>): z.ZodType {
    const local = `{"allOf":[${JSON.stringify(schema)}],"$defs":${definitions}}`

    return z.fromJSONSchema(JSON.parse(local.replaceAll('#/components/schemas/', '#/$defs/'), closeObjects))
  }

  function component(name: string): z.ZodType {
    return validatorFor({ $ref: `#/components/schemas/${name}` })
  }

  function fieldsOf(name: string): readonly string[] {
    return Object.keys(document.components.schemas[name]?.properties ?? {}).sort()
  }

  async function get(path: string): Promise<Response> {
    return client.send('GET', path, { cookie: acme.cookie })
  }

  async function firstId(path: string): Promise<string> {
    return readString(readList(await (await get(path)).json())[0], 'id')
  }

  /** Every `GET` under one record of a list that has one: `/v1/lists/l1/members`. */
  async function nestedReads(): Promise<readonly (readonly [string, Operation])[]> {
    const reads: (readonly [string, Operation])[] = []

    for (const [path, item] of Object.entries(document.paths)) {
      const parent = /^(.+)\/\{id\}\/[^{]+$/u.exec(path)?.[1]

      if (
        item.get !== undefined &&
        parent !== undefined &&
        document.paths[parent]?.get !== undefined &&
        !EMPTY_LISTS.includes(parent)
      ) {
        reads.push([path.replace('{id}', await firstId(parent)), item.get])
      }
    }

    return reads
  }

  /** @returns What is wrong with the response to one documented `GET`, or undefined. */
  async function mismatch(path: string, operation: Operation): Promise<string | undefined> {
    const response = await get(path)
    const schema = operation.responses['200']?.content?.['application/json']?.schema

    if (response.status !== 200 || schema === undefined) {
      return `${path} answered ${String(response.status)}: ${await response.text()}`
    }

    const result = validatorFor(schema).safeParse(await response.json())

    return result.success ? undefined : `${path}: ${z.prettifyError(result.error)}`
  }

  /** Every JSON `GET` that a request can be made for without choosing a value. */
  function plainReads(): readonly (readonly [string, Operation])[] {
    return Object.entries(document.paths).flatMap(([path, item]) => {
      const operation = item.get

      return operation === undefined ||
        path.includes('{') ||
        operation.parameters.some((parameter) => parameter.required === true)
        ? []
        : [[path, operation] as const]
    })
  }

  it('has a record in every list but the named ones', async () => {
    const empty: string[] = []

    for (const [path] of plainReads()) {
      const body = readRecord(await (await get(path)).json())

      if (Array.isArray(body.data) && body.data.length === 0) {
        empty.push(path)
      }
    }

    expect(empty.sort()).toEqual(EMPTY_LISTS)
  })

  it('answers every plain and nested read with the documented shape', async () => {
    const problems: string[] = []
    const nested = await nestedReads()

    expect(nested.length).toBeGreaterThan(4)

    for (const [path, operation] of [...plainReads(), ...nested]) {
      problems.push(...[await mismatch(path, operation)].filter((problem) => problem !== undefined))
    }

    expect(problems).toEqual([])
    expect(plainReads().length).toBeGreaterThan(30)
  })

  it('answers a read of one record with the documented shape', async () => {
    const problems: string[] = []
    let checked = 0

    for (const [path] of plainReads()) {
      const one = document.paths[`${path}/{id}`]?.get
      const first = one === undefined ? undefined : readList(await (await get(path)).json())[0]

      if (one !== undefined && first !== undefined) {
        checked += 1
        problems.push(
          ...[await mismatch(`${path}/${readString(first, 'id')}`, one)].filter((problem) => problem !== undefined),
        )
      }
    }

    expect(problems).toEqual([])
    expect(checked).toBeGreaterThan(10)
  })

  it('documents exactly the query parameters each list reads', async () => {
    const problems: string[] = []
    const query = vi.spyOn(HonoRequest.prototype, 'query')
    const queries = vi.spyOn(HonoRequest.prototype, 'queries')

    try {
      const reads = Object.entries(document.paths).flatMap(([path, item]) =>
        item.get === undefined || path.includes('{') ? [] : [[path, item.get] as const],
      )

      for (const [path, operation] of [...reads, ...(await nestedReads())]) {
        const parameters = operation.parameters.filter((parameter) => parameter.in === 'query')

        // A handler stops at a required parameter that is missing, so each gets a value.
        const required = parameters.filter((parameter) => parameter.required === true)
        const search = new URLSearchParams(
          required.map((parameter) => [parameter.name ?? '', parameter.schema?.enum?.[0] ?? 'x']),
        )

        query.mockClear()
        queries.mockClear()
        await get(`${path}?${search.toString()}`)

        const read = new Set([...query.mock.calls, ...queries.mock.calls].flat().map(String))
        const documented = parameters.map((parameter) => parameter.name ?? '')

        if ([...read].sort().join() !== documented.sort().join()) {
          problems.push(`${path} reads ${[...read].sort().join()} and documents ${documented.join()}`)
        }
      }
    } finally {
      vi.restoreAllMocks()
    }

    expect(problems).toEqual([])
  })

  it('accepts every documented sort', async () => {
    const refused: string[] = []

    for (const [path, operation] of plainReads()) {
      const sorts = operation.parameters.find((parameter) => parameter.name === 'sort')?.schema?.enum ?? []

      for (const sort of sorts) {
        const response = await get(`${path}?sort=${sort}`)

        if (response.status !== 200) {
          refused.push(`${path}?sort=${sort}`)
        }
      }
    }

    expect(refused).toEqual([])
  })

  describe('companies', () => {
    it.each([
      ['the smallest body', { name: 'Acme' }],
      ['no name', {}],
      ['an empty name', { name: '' }],
      ['a name over the maximum', { name: 'x'.repeat(501) }],
      ['a name that is not text', { name: 5 }],
      ['a field that does not exist', { name: 'Acme', nickname: 'A' }],
      ['a camelCase field', { name: 'Acme', accountType: 'customer' }],
      ['a null size band', { name: 'Acme', size_band: null }],
      ['a size band that does not exist', { name: 'Acme', size_band: 'huge' }],
      ['a null stage', { name: 'Acme', stage: null }],
      ['tags', { name: 'Acme', tags: ['one', 'two'] }],
      ['an empty tag', { name: 'Acme', tags: [''] }],
      ['too many tags', { name: 'Acme', tags: Array.from({ length: 101 }, (_, index) => `t${String(index)}`) }],
      [
        'an address',
        {
          name: 'Acme',
          addresses: [
            {
              kind: 'hq',
              line1: '1 Main St',
              line2: null,
              city: 'Melbourne',
              region: 'VIC',
              postal_code: '3000',
              country: 'AU',
              primary: true,
            },
          ],
        },
      ],
      ['an address with fields missing', { name: 'Acme', addresses: [{ kind: 'hq' }] }],
    ])('accepts or refuses a create as documented: %s', async (_case, body) => {
      const response = await client.send('POST', '/v1/companies', { body, cookie: acme.cookie })

      expect(response.status).toBe(component('CompanyCreate').safeParse(body).success ? 201 : 422)
    })

    it.each([
      ['an empty body', {}],
      ['one field', { summary: 'New' }],
      ['a null name', { name: null }],
      ['a field that does not exist', { nickname: 'A' }],
    ])('accepts or refuses an update as documented: %s', async (_case, body) => {
      const created = await client.send('POST', '/v1/companies', { body: { name: 'Acme' }, cookie: acme.cookie })
      const id = readString(await created.json(), 'id')
      const response = await client.send('PATCH', `/v1/companies/${id}`, { body, cookie: acme.cookie })

      expect(response.status).toBe(component('CompanyUpdate').safeParse(body).success ? 200 : 422)
    })

    it('answers exactly the documented fields from create, read, update and list', async () => {
      const created = await client.send('POST', '/v1/companies', {
        body: { name: 'Exact', domain: 'exact.example' },
        cookie: acme.cookie,
      })
      const record = readRecord(await created.json())
      const path = `/v1/companies/${readString(record, 'id')}`
      const updated = await client.send('PATCH', path, { body: { summary: 'New' }, cookie: acme.cookie })
      const answers = [
        record,
        readRecord(await (await get(path)).json()),
        readRecord(await updated.json()),
        readList(await (await get('/v1/companies?q=Exact')).json())[0],
      ]

      for (const answer of answers) {
        expect(Object.keys(answer ?? {}).sort()).toEqual(fieldsOf('Company'))
        expect(component('Company').safeParse(answer).error).toBeUndefined()
      }
    })

    it('answers a delete with the documented status', async () => {
      const created = await client.send('POST', '/v1/companies', { body: { name: 'Gone' }, cookie: acme.cookie })
      const path = `/v1/companies/${readString(await created.json(), 'id')}`
      const removed = await client.send('DELETE', path, { cookie: acme.cookie })
      const documented = Object.keys(document.paths['/v1/companies/{id}']?.delete?.responses ?? {})

      expect(documented).toContain(String(removed.status))
      expect(removed.ok).toBe(true)
    })

    it('answers an error with the documented body', async () => {
      const refused = await client.send('POST', '/v1/companies', { body: {}, cookie: acme.cookie })
      const missing = await get('/v1/companies/nope')

      expect(component('Error').safeParse(await refused.json()).error).toBeUndefined()
      expect(missing.status).toBe(404)
      expect(component('Error').safeParse(await missing.json()).error).toBeUndefined()
    })
  })
})
