import { createHash } from 'node:crypto'

import { BULK_ACTION_MAX_RECORDS } from '@kelpie/schemas'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'

import { AppError } from '../../lib/errors.ts'
import { createCaptureTransport, createLogger } from '../../lib/logger.ts'
import type { ListQueryParameters, Page } from '../../lib/pagination.ts'
import { createEntitlementRegistry } from '../../runtime/entitlements.ts'
import type { EntitlementRegistry } from '../../runtime/entitlements.ts'
import type { KelpieModule } from '../../runtime/module.ts'
import { createTestApp } from '../../testing/app.ts'
import type { TestApp } from '../../testing/app.ts'
import { createTestClient, readList, readRecord, readString } from '../../testing/client.ts'
import type { TestClient, TestOwner } from '../../testing/client.ts'
import { connectTestDatabase, testDatabaseUrl } from '../../testing/database.ts'
import type { TestDatabase } from '../../testing/database.ts'
import { TEST_APP_BASE_URL, TEST_ENVIRONMENT } from '../../testing/environment.ts'
import { createTestServices } from '../../testing/services.ts'
import { collectListIds } from '../bulkActionTargets.ts'
import { coreModules } from '../core.ts'
import * as repository from './repository.ts'
import { BATCH_SIZE, RUN_BULK_JOB, runBulkJobDataSchema } from './runner.ts'
import { BULK_ACTIVE_JOBS_PER_REQUESTER } from './service.ts'

/** `/v1/bulk-actions` and the `bulk_actions_*` tools against real Postgres. */

const connectionString = testDatabaseUrl(process.env)

/**
 * What the test action does on each call. Set by a test before it runs a job;
 * the module reads it at call time.
 */
interface TouchHooks {
  calls: Map<string, number>
  onCall: (count: number) => Promise<void>
}

const touchHooks: TouchHooks = { calls: new Map(), onCall: () => Promise.resolve() }

/** Registers `test.touch`, which counts its calls per record and changes nothing. */
const touchModule: KelpieModule = {
  id: 'bulk-test',
  requires: ['people'],
  register(context) {
    context.bulkActions.action({
      key: 'test.touch',
      label: 'Touch',
      targetTypes: ['person'],
      params: z.strictObject({}),
      scope: 'write',
      destructive: false,
      run: async (_actor, _targetType, recordId) => {
        touchHooks.calls.set(recordId, (touchHooks.calls.get(recordId) ?? 0) + 1)
        await touchHooks.onCall([...touchHooks.calls.values()].reduce((sum, count) => sum + count, 0))

        return { result: 'succeeded' }
      },
    })

    return Promise.resolve()
  },
}

/** What the probe actions do. Set by a test before it runs a job. */
interface ProbeHooks {
  calls: number
  /** The call that throws a plain `Error` once, as a fault in the job would. */
  throwAt: number | null
  /** Records for which `test.not_found` refuses, as a gone stage or owner would. */
  refuse: Set<string>
}

const probeHooks: ProbeHooks = { calls: 0, throwAt: null, refuse: new Set() }

/**
 * Registers `test.flaky_tags`, which adds the tag `flaky` through
 * `core.add_tags` and can fail once with a plain error, and `test.not_found`,
 * which answers `not_found` for the records a test names.
 */
const probeModule: KelpieModule = {
  id: 'bulk-probe',
  requires: ['people'],
  register(context) {
    const registry = context.bulkActions

    context.bulkActions.action({
      key: 'test.flaky_tags',
      label: 'Flaky tags',
      targetTypes: ['person'],
      params: z.strictObject({}),
      scope: 'write',
      destructive: false,
      run: async (actor, targetType, recordId, _params, runContext) => {
        probeHooks.calls += 1

        if (probeHooks.calls === probeHooks.throwAt) {
          probeHooks.throwAt = null
          throw new Error('the database went away')
        }

        const addTags = registry.findAction('core.add_tags')
        if (addTags === undefined) throw new Error('core.add_tags is not registered')

        return addTags.run(actor, targetType, recordId, { tags: ['flaky'] }, runContext)
      },
    })

    context.bulkActions.action({
      key: 'test.not_found',
      label: 'Not found',
      targetTypes: ['person'],
      params: z.strictObject({}),
      scope: 'write',
      destructive: false,
      run: (_actor, _targetType, recordId) =>
        probeHooks.refuse.has(recordId)
          ? Promise.reject(AppError.notFound('Pipeline stage not found'))
          : Promise.resolve({ result: 'succeeded' }),
    })

    return Promise.resolve()
  },
}

/** Runs before each entitlement check, so a test can act between a job's first read and its start. */
const entitlementHooks: { onCheck: (name: string) => Promise<void> } = { onCheck: () => Promise.resolve() }

/** The default registry, with `entitlementHooks.onCheck` called before each check. */
function hookedEntitlements(): EntitlementRegistry {
  const inner = createEntitlementRegistry()

  return {
    declare: (capability) => {
      inner.declare(capability)
    },
    provide: (provider) => {
      inner.provide(provider)
    },
    capabilities: () => inner.capabilities(),
    check: async (workspaceId, name) => {
      await entitlementHooks.onCheck(name)

      return inner.check(workspaceId, name)
    },
  }
}

/**
 * Stands in for the events module, under its id so the modules that require
 * it still boot, and registers the `event` target with a filter that matches
 * more records than a job may hold, without making them.
 */
const oversizedEventsModule: KelpieModule = {
  id: 'events',
  register(context) {
    context.bulkActions.target({
      targetType: 'event',
      resource: 'events',
      filter: z.strictObject({}),
      listIds: (_actor, _filter, limit) =>
        Promise.resolve(Array.from({ length: limit }, (_value, index) => `evt_fake${String(index)}`)),
      existingIds: () => Promise.resolve(new Set<string>()),
      capabilities: { remove: () => Promise.reject(AppError.notFound('Event not found')) },
    })

    return Promise.resolve()
  },
}

interface McpCall {
  readonly status: number
  readonly isError: boolean
  readonly payload: Record<string, unknown>
}

describe.skipIf(connectionString === undefined)('bulk actions', () => {
  let database: TestDatabase
  let harness: TestApp
  let client: TestClient
  let acme: TestOwner

  beforeAll(async () => {
    if (connectionString === undefined) {
      throw new Error('unreachable: the suite is skipped without a connection string')
    }

    database = await connectTestDatabase(connectionString)
  })

  afterAll(async () => {
    await database.close()
  })

  async function boot(modules: readonly KelpieModule[] = [...coreModules, touchModule, probeModule]): Promise<void> {
    harness = await createTestApp({
      modules,
      environment: TEST_ENVIRONMENT,
      services: createTestServices({ db: database.db }),
      entitlements: hookedEntitlements(),
    })
    client = createTestClient(harness.app, harness.services.db)
    acme = await client.owner()
  }

  beforeEach(async () => {
    await database.truncateAll()
    touchHooks.calls = new Map()
    touchHooks.onCall = () => Promise.resolve()
    probeHooks.calls = 0
    probeHooks.throwAt = null
    probeHooks.refuse = new Set()
    entitlementHooks.onCheck = () => Promise.resolve()
    await boot()
  })

  async function createPerson(name: string, extra: Record<string, unknown> = {}): Promise<string> {
    const response = await client.send('POST', '/v1/people', { body: { name, ...extra }, cookie: acme.cookie })
    expect(response.status).toBe(201)

    return readString(await response.json(), 'id')
  }

  async function createPeople(count: number): Promise<string[]> {
    const ids: string[] = []

    for (let start = 0; start < count; start += 20) {
      const names = Array.from({ length: Math.min(20, count - start) }, (_value, index) => `Person ${String(start + index)}`)
      ids.push(...(await Promise.all(names.map((name) => createPerson(name)))))
    }

    return ids
  }

  async function readTags(id: string): Promise<unknown> {
    const response = await client.send('GET', `/v1/people/${id}`, { cookie: acme.cookie })

    return readRecord(await response.json()).tags
  }

  function post(body: Record<string, unknown>, auth: { cookie?: string; bearer?: string } = { cookie: acme.cookie }): Promise<Response> {
    return client.send('POST', '/v1/bulk-actions', { body, ...auth })
  }

  async function start(body: Record<string, unknown>, cookie = acme.cookie): Promise<Record<string, unknown>> {
    const response = await post(body, { cookie })
    expect(response.status).toBe(202)

    return readRecord(await response.json())
  }

  async function readJob(id: string, cookie = acme.cookie): Promise<Record<string, unknown>> {
    const response = await client.send('GET', `/v1/bulk-actions/${id}`, { cookie })
    expect(response.status).toBe(200)

    return readRecord(await response.json())
  }

  async function mintKey(
    kind: 'workspace' | 'personal',
    scopes?: readonly string[],
  ): Promise<{ readonly id: string; readonly secret: string }> {
    const minted = await client.send('POST', '/v1/api-keys', {
      cookie: acme.cookie,
      body: { name: 'bulk', kind, ...(scopes === undefined ? {} : { scopes }) },
    })
    expect(minted.status).toBe(201)
    const body = await minted.json()

    return { id: readString(body, 'id'), secret: readString(body, 'secret') }
  }

  async function workspaceKey(scopes?: readonly string[]): Promise<string> {
    return (await mintKey('workspace', scopes)).secret
  }

  function sendWithKey(
    body: Record<string, unknown>,
    idempotencyKey: string,
    auth: { readonly cookie?: string; readonly bearer?: string },
  ): Promise<Response> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey }

    if (auth.cookie !== undefined) headers.Cookie = auth.cookie
    if (auth.bearer !== undefined) headers.Authorization = `Bearer ${auth.bearer}`

    return Promise.resolve(harness.app.request('/v1/bulk-actions', { method: 'POST', headers, body: JSON.stringify(body) }))
  }

  /** Invites a plain member, accepts as a fresh account, and answers the cookie. */
  async function addMember(email: string): Promise<string> {
    const invited = await client.send('POST', `/v1/workspaces/${acme.workspaceId}/invites`, {
      body: { email, role: 'member' },
      cookie: acme.cookie,
    })
    expect(invited.status).toBe(201)
    await harness.runQueuedJobs()

    const body = harness.services.sentEmails.at(-1)?.body ?? ''
    const token = /token=(?<token>[\w-]+)/u.exec(body)?.groups?.token

    if (token === undefined) {
      throw new Error(`No invite token in the sent email: ${body}`)
    }

    const cookie = await client.signUp(email)
    const accepted = await client.send('POST', '/v1/invites/accept', { body: { token }, cookie })
    expect(accepted.status).toBe(200)

    return cookie
  }

  /** Every queued bulk job's payload, taken off the queue. */
  function takeBulkJobs(): z.infer<typeof runBulkJobDataSchema>[] {
    const queue = harness.services.queuedJobs
    const taken = queue.filter((job) => job.name === RUN_BULK_JOB)
    const rest = queue.filter((job) => job.name !== RUN_BULK_JOB)
    queue.splice(0, queue.length, ...rest)

    return taken.map((job) => runBulkJobDataSchema.parse(job.data))
  }

  async function runHandler(
    data: z.infer<typeof runBulkJobDataSchema>,
    signal: AbortSignal,
    lastAttempt = false,
    shutdown?: AbortSignal,
  ): Promise<void> {
    const definition = harness.jobs?.definitions.get(RUN_BULK_JOB)

    if (definition === undefined) throw new Error('bulk-actions.run is not registered')

    await definition.handler({
      id: 'job_test',
      data,
      log: createLogger({ level: 'error', transports: [createCaptureTransport(() => undefined)] }),
      signal,
      ...(shutdown === undefined ? {} : { shutdown }),
      lastAttempt,
      attempt: lastAttempt ? 3 : 1,
    })
  }

  async function callTool(bearer: string, name: string, args: Record<string, unknown>): Promise<McpCall> {
    const response = await harness.app.request('/mcp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${bearer}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    })
    const answer = readRecord(await response.json())

    if (answer.result === undefined) {
      return { status: response.status, isError: true, payload: answer }
    }

    const result = readRecord(answer.result)
    const [content] = result.content as { text: string }[]

    return {
      status: response.status,
      isError: result.isError === true,
      payload: readRecord(JSON.parse(content?.text ?? 'null')),
    }
  }

  describe('catalog', () => {
    it('lists the actions a type offers, with a JSON Schema for the params', async () => {
      const response = await client.send('GET', '/v1/bulk-actions/catalog?target_type=person', { cookie: acme.cookie })
      expect(response.status).toBe(200)

      const entries = readList(await response.json())
      const keys = entries.map((entry) => entry.key)

      expect(keys).toEqual(
        expect.arrayContaining(['core.delete', 'core.add_to_list', 'core.remove_from_list', 'core.add_tags', 'core.remove_tags']),
      )
      // A person has no owner.
      expect(keys).not.toContain('core.set_owner')

      const addTags = entries.find((entry) => entry.key === 'core.add_tags')
      expect(addTags?.destructive).toBe(false)
      expect(readRecord(addTags?.params_schema).type).toBe('object')
      expect(entries.find((entry) => entry.key === 'core.delete')?.destructive).toBe(true)
    })

    it('offers set_owner on a type with an owner', async () => {
      const response = await client.send('GET', '/v1/bulk-actions/catalog?target_type=deal', { cookie: acme.cookie })

      expect(readList(await response.json()).map((entry) => entry.key)).toContain('core.set_owner')
    })

    it('answers 422 without a target type or with an unknown one', async () => {
      expect((await client.send('GET', '/v1/bulk-actions/catalog', { cookie: acme.cookie })).status).toBe(422)
      expect((await client.send('GET', '/v1/bulk-actions/catalog?target_type=nope', { cookie: acme.cookie })).status).toBe(422)
    })
  })

  describe('selection', () => {
    it('runs on explicit ids and counts an id that names no record as skipped', async () => {
      const ada = await createPerson('Ada')
      const grace = await createPerson('Grace')

      const job = await start({
        target_type: 'person',
        action: 'core.add_tags',
        params: { tags: ['vip'] },
        selection: { ids: [ada, grace, 'per_missing', ada] },
      })

      expect(job.id).toMatch(/^bjob_/u)
      expect(job.status).toBe('queued')
      expect(job.total_count).toBe(3)
      expect(job.skipped_count).toBe(1)
      expect(job).not.toHaveProperty('record_ids')

      await harness.runQueuedJobs()
      const done = await readJob(readString(job, 'id'))

      expect(done.status).toBe('completed')
      expect(done.processed_count).toBe(3)
      expect(done.succeeded_count).toBe(2)
      expect(done.skipped_count).toBe(1)
      expect(done.failed_count).toBe(0)
      expect(done.started_at).not.toBeNull()
      expect(done.finished_at).not.toBeNull()
      expect(await readTags(ada)).toEqual(['vip'])
      expect(await readTags(grace)).toEqual(['vip'])
    })

    it('runs on a filter, leaving out the except ids', async () => {
      const first = await createPerson('Alpha One')
      const second = await createPerson('Alpha Two')
      const third = await createPerson('Alpha Three')
      await createPerson('Beta')

      const body = {
        target_type: 'person',
        action: 'core.add_tags',
        params: { tags: ['alpha'] },
        selection: { filter: { q: 'Alpha' }, except_ids: [second] },
      }

      const preview = await client.send('POST', '/v1/bulk-actions/preview', { body, cookie: acme.cookie })
      expect(readRecord(await preview.json())).toEqual({ count: 2, over_limit: false })

      const job = await start(body)
      expect(job.total_count).toBe(2)

      await harness.runQueuedJobs()

      expect(await readTags(first)).toEqual(['alpha'])
      expect(await readTags(second)).toEqual([])
      expect(await readTags(third)).toEqual(['alpha'])
    })

    it('refuses page keys, unknown filter keys, and an empty selection with 422', async () => {
      await createPerson('Ada')
      const base = { target_type: 'person', action: 'core.add_tags', params: { tags: ['x'] } }

      expect((await post({ ...base, selection: { filter: { limit: 10 } } })).status).toBe(422)
      expect((await post({ ...base, selection: { filter: { colour: 'red' } } })).status).toBe(422)
      expect((await post({ ...base, selection: { filter: { q: 'Nobody' } } })).status).toBe(422)
      expect((await post({ ...base, selection: { ids: [] } })).status).toBe(422)
      expect((await post({ ...base, selection: { ids: ['per_1'], filter: {} } })).status).toBe(422)
    })

    it('refuses bad params, an unknown action, and an action the type does not offer', async () => {
      const ada = await createPerson('Ada')

      expect((await post({ target_type: 'person', action: 'core.add_tags', params: {}, selection: { ids: [ada] } })).status).toBe(422)
      expect((await post({ target_type: 'person', action: 'core.nope', selection: { ids: [ada] } })).status).toBe(404)
      expect(
        (await post({ target_type: 'person', action: 'core.set_owner', params: { owner_id: null }, selection: { ids: [ada] } })).status,
      ).toBe(404)
    })

    it('refuses more ids than a job may hold', async () => {
      const ids = Array.from({ length: BULK_ACTION_MAX_RECORDS + 1 }, (_value, index) => `per_${String(index)}`)

      expect((await post({ target_type: 'person', action: 'core.add_tags', params: { tags: ['x'] }, selection: { ids } })).status).toBe(422)
    })

    it('reports a filter over the cap in the preview and refuses to run it', async () => {
      await database.truncateAll()
      await boot([...coreModules.filter((module) => module.id !== 'events'), oversizedEventsModule])

      const body = { target_type: 'event', action: 'core.delete', selection: { filter: {} } }
      const preview = await client.send('POST', '/v1/bulk-actions/preview', { body, cookie: acme.cookie })

      expect(readRecord(await preview.json())).toEqual({ count: BULK_ACTION_MAX_RECORDS + 1, over_limit: true })
      expect((await post(body)).status).toBe(422)
    })
  })

  describe('scopes', () => {
    it('hides and refuses delete to a key with people:write but not people:delete', async () => {
      const ada = await createPerson('Ada')
      const key = await workspaceKey(['bulk_actions:read', 'people:write'])

      const catalog = await client.send('GET', '/v1/bulk-actions/catalog?target_type=person', { bearer: key })
      const keys = readList(await catalog.json()).map((entry) => entry.key)

      expect(keys).toContain('core.add_tags')
      expect(keys).not.toContain('core.delete')
      // The list actions need lists:write too.
      expect(keys).not.toContain('core.add_to_list')

      const refused = await post({ target_type: 'person', action: 'core.delete', selection: { ids: [ada] } }, { bearer: key })
      expect(refused.status).toBe(403)

      const allowed = await post(
        { target_type: 'person', action: 'core.add_tags', params: { tags: ['k'] }, selection: { ids: [ada] } },
        { bearer: key },
      )
      expect(allowed.status).toBe(202)
    })

    it('refuses every route to a key without bulk_actions:read', async () => {
      const key = await workspaceKey(['people:write', 'people:delete'])

      expect((await client.send('GET', '/v1/bulk-actions/catalog?target_type=person', { bearer: key })).status).toBe(403)
      expect((await client.send('GET', '/v1/bulk-actions', { bearer: key })).status).toBe(403)
    })

    it('shows a member only their own jobs, and an admin every job', async () => {
      const ada = await createPerson('Ada')
      const memberCookie = await addMember('member@example.com')

      const owners = await start({ target_type: 'person', action: 'core.add_tags', params: { tags: ['o'] }, selection: { ids: [ada] } })
      const members = await start(
        { target_type: 'person', action: 'core.add_tags', params: { tags: ['m'] }, selection: { ids: [ada] } },
        memberCookie,
      )

      expect((await client.send('GET', `/v1/bulk-actions/${readString(owners, 'id')}`, { cookie: memberCookie })).status).toBe(404)
      expect((await client.send('POST', `/v1/bulk-actions/${readString(owners, 'id')}/cancel`, { cookie: memberCookie })).status).toBe(404)

      const memberList = readList(await (await client.send('GET', '/v1/bulk-actions', { cookie: memberCookie })).json())
      expect(memberList.map((job) => job.id)).toEqual([members.id])

      const ownerList = readList(await (await client.send('GET', '/v1/bulk-actions', { cookie: acme.cookie })).json())
      expect(ownerList.map((job) => job.id).sort()).toEqual([owners.id, members.id].sort())
    })
  })

  describe('running', () => {
    it('ends completed_with_errors when some records fail, keeping each failure', async () => {
      const ada = await createPerson('Ada')
      const full = await createPerson('Full', { tags: Array.from({ length: 100 }, (_value, index) => `t${String(index)}`) })

      const job = await start({
        target_type: 'person',
        action: 'core.add_tags',
        params: { tags: ['new'] },
        selection: { ids: [ada, full] },
      })
      await harness.runQueuedJobs()
      const done = await readJob(readString(job, 'id'))

      expect(done.status).toBe('completed_with_errors')
      expect(done.succeeded_count).toBe(1)
      expect(done.failed_count).toBe(1)
      expect(done.failures).toEqual([
        { record_id: full, record_name: 'Full', code: 'validation_failed', message: expect.any(String) as string },
      ])
      expect(await readTags(ada)).toEqual(['new'])
    })

    it('answers skipped for a record it already changed', async () => {
      const ada = await createPerson('Ada', { tags: ['vip'] })

      const job = await start({ target_type: 'person', action: 'core.add_tags', params: { tags: ['vip'] }, selection: { ids: [ada] } })
      await harness.runQueuedJobs()
      const done = await readJob(readString(job, 'id'))

      expect(done.status).toBe('completed')
      expect(done.succeeded_count).toBe(0)
      expect(done.skipped_count).toBe(1)
    })

    it('deletes records, and skips one that is already gone', async () => {
      const ada = await createPerson('Ada')
      const grace = await createPerson('Grace')

      const job = await start({ target_type: 'person', action: 'core.delete', selection: { ids: [ada, grace] } })
      expect((await client.send('DELETE', `/v1/people/${grace}`, { cookie: acme.cookie })).status).toBe(204)

      await harness.runQueuedJobs()
      const done = await readJob(readString(job, 'id'))

      expect(done.status).toBe('completed')
      expect(done.succeeded_count).toBe(1)
      expect(done.skipped_count).toBe(1)
      expect((await client.send('GET', `/v1/people/${ada}`, { cookie: acme.cookie })).status).toBe(404)
    })

    it('adds records to a list, and refuses a list of another type', async () => {
      const ada = await createPerson('Ada')
      const list = await client.send('POST', '/v1/lists', { body: { name: 'VIPs', target_type: 'person' }, cookie: acme.cookie })
      const listId = readString(await list.json(), 'id')
      const companies = await client.send('POST', '/v1/lists', { body: { name: 'Firms', target_type: 'company' }, cookie: acme.cookie })
      const companyListId = readString(await companies.json(), 'id')

      expect(
        (await post({ target_type: 'person', action: 'core.add_to_list', params: { list_id: companyListId }, selection: { ids: [ada] } }))
          .status,
      ).toBe(422)

      await start({ target_type: 'person', action: 'core.add_to_list', params: { list_id: listId }, selection: { ids: [ada] } })
      await harness.runQueuedJobs()

      const members = await client.send('GET', `/v1/lists/${listId}/members`, { cookie: acme.cookie })
      expect(readList(await members.json()).map((member) => member.target_id)).toEqual([ada])
    })

    it('fails the job when the person who started it has left the workspace', async () => {
      const ada = await createPerson('Ada')
      const memberCookie = await addMember('leaver@example.com')
      const job = await start(
        { target_type: 'person', action: 'core.add_tags', params: { tags: ['x'] }, selection: { ids: [ada] } },
        memberCookie,
      )

      const members = readList(
        await (await client.send('GET', `/v1/workspaces/${acme.workspaceId}/members`, { cookie: acme.cookie })).json(),
      )
      const leaver = members.find((member) => member.email === 'leaver@example.com')
      const removed = await client.send('DELETE', `/v1/workspaces/${acme.workspaceId}/members/${String(leaver?.id)}`, {
        cookie: acme.cookie,
      })
      expect(removed.status).toBe(204)

      await harness.runQueuedJobs()
      const done = await readJob(readString(job, 'id'))

      expect(done.status).toBe('failed')
      expect(done.failure_reason).toBe('The person who started this job is no longer a member of the workspace')
      expect(done.processed_count).toBe(0)
      expect(await readTags(ada)).toEqual([])
    })
  })

  describe('the caller, checked each batch', () => {
    it('fails the job at the next batch once its API key is deleted', async () => {
      const ids = await createPeople(BATCH_SIZE + 20)
      const key = await mintKey('workspace', ['bulk_actions:read', 'people:write'])
      const started = await post({ target_type: 'person', action: 'test.touch', selection: { ids } }, { bearer: key.secret })
      expect(started.status).toBe(202)
      const id = readString(await started.json(), 'id')

      touchHooks.onCall = async (count) => {
        if (count !== 1) return

        const deleted = await client.send('DELETE', `/v1/api-keys/${key.id}`, { cookie: acme.cookie })
        expect(deleted.status).toBe(204)
      }

      await harness.runQueuedJobs()
      const done = await readJob(id)

      expect(done.status).toBe('failed')
      expect(done.failure_reason).toBe('The API key that started this job was deleted')
      expect(done.processed_count).toBe(BATCH_SIZE)
      expect(done.succeeded_count).toBe(BATCH_SIZE)
      expect(touchHooks.calls.size).toBe(BATCH_SIZE)
    })
  })

  describe('cancelling', () => {
    it('ends a queued job at once, so the worker runs nothing', async () => {
      const ada = await createPerson('Ada')
      const job = await start({ target_type: 'person', action: 'core.add_tags', params: { tags: ['x'] }, selection: { ids: [ada] } })
      const id = readString(job, 'id')

      const cancelled = await client.send('POST', `/v1/bulk-actions/${id}/cancel`, { cookie: acme.cookie })
      expect(cancelled.status).toBe(200)
      expect(readRecord(await cancelled.json()).status).toBe('cancelled')

      await harness.runQueuedJobs()
      const done = await readJob(id)

      expect(done.status).toBe('cancelled')
      expect(done.processed_count).toBe(0)
      expect(await readTags(ada)).toEqual([])
      expect((await client.send('POST', `/v1/bulk-actions/${id}/cancel`, { cookie: acme.cookie })).status).toBe(409)
    })

    it('stops a running job before its next batch', async () => {
      const ids = await createPeople(BATCH_SIZE + 20)
      const job = await start({ target_type: 'person', action: 'test.touch', selection: { ids } })
      const id = readString(job, 'id')

      touchHooks.onCall = async (count) => {
        if (count !== 1) return

        const cancelled = await client.send('POST', `/v1/bulk-actions/${id}/cancel`, { cookie: acme.cookie })
        expect(readRecord(await cancelled.json()).status).toBe('running')
      }

      await harness.runQueuedJobs()
      const done = await readJob(id)

      expect(done.status).toBe('cancelled')
      expect(done.processed_count).toBe(BATCH_SIZE)
      expect(touchHooks.calls.size).toBe(BATCH_SIZE)
    })
  })

  describe('resuming', () => {
    it('picks up at the saved progress and runs no record twice', async () => {
      const ids = await createPeople(BATCH_SIZE + 20)
      const job = await start({ target_type: 'person', action: 'test.touch', selection: { ids } })
      const [data] = takeBulkJobs()

      if (data === undefined) throw new Error('no bulk job was queued')

      // The queue ends the first run during the first batch.
      const firstRun = new AbortController()
      touchHooks.onCall = (count) => {
        if (count === 50) firstRun.abort()
        return Promise.resolve()
      }

      await expect(runHandler(data, firstRun.signal)).rejects.toThrow(/stopped at 100/u)

      const stopped = await readJob(readString(job, 'id'))
      expect(stopped.status).toBe('running')
      expect(stopped.processed_count).toBe(BATCH_SIZE)

      touchHooks.onCall = () => Promise.resolve()
      await runHandler(data, new AbortController().signal)

      const done = await readJob(readString(job, 'id'))
      expect(done.status).toBe('completed')
      expect(done.processed_count).toBe(BATCH_SIZE + 20)
      expect(done.succeeded_count).toBe(BATCH_SIZE + 20)
      expect(touchHooks.calls.size).toBe(BATCH_SIZE + 20)
      expect([...touchHooks.calls.values()].every((count) => count === 1)).toBe(true)
    })
  })

  describe('idempotency', () => {
    it('answers a repeated Idempotency-Key with the first job and queues one run', async () => {
      const ada = await createPerson('Ada')
      const body = { target_type: 'person', action: 'core.add_tags', params: { tags: ['x'] }, selection: { ids: [ada] } }
      const send = async (): Promise<Response> =>
        harness.app.request('/v1/bulk-actions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: acme.cookie, 'Idempotency-Key': 'tag-ada-once' },
          body: JSON.stringify(body),
        })

      const first = readRecord(await (await send()).json())
      const second = readRecord(await (await send()).json())

      expect(second.id).toBe(first.id)
      expect(takeBulkJobs()).toHaveLength(1)
    })

    it('does not answer a replay from a narrower key of the same person with a job it may not read', async () => {
      const ada = await createPerson('Ada')
      const company = await client.send('POST', '/v1/companies', { body: { name: 'Acme' }, cookie: acme.cookie })
      const companyId = readString(await company.json(), 'id')
      const personBody = { target_type: 'person', action: 'core.add_tags', params: { tags: ['x'] }, selection: { ids: [ada] } }
      const companyBody = { target_type: 'company', action: 'core.add_tags', params: { tags: ['x'] }, selection: { ids: [companyId] } }

      const first = await sendWithKey(personBody, 'shared-key', { cookie: acme.cookie })
      expect(first.status).toBe(202)
      const firstId = readString(await first.json(), 'id')

      const narrow = (await mintKey('personal', ['bulk_actions:read', 'companies:write'])).secret

      // The same request: a fresh create is refused, so the replay is too.
      const same = await sendWithKey(personBody, 'shared-key', { bearer: narrow })
      expect(same.status).toBe(403)

      // A request this key may run, on a key that names a job it may not read.
      const other = await sendWithKey(companyBody, 'shared-key', { bearer: narrow })
      expect(other.status).toBe(409)
      expect(JSON.stringify(await other.json())).not.toContain(firstId)
      expect(takeBulkJobs()).toHaveLength(1)
    })

    it('answers a repeated idempotency_key over MCP with the first job', async () => {
      const ada = await createPerson('Ada')
      const key = await workspaceKey(['bulk_actions:read', 'people:write'])
      const args = {
        target_type: 'person',
        action: 'core.add_tags',
        params: { tags: ['x'] },
        selection: { ids: [ada] },
        idempotency_key: 'mcp-once',
      }

      const first = await callTool(key, 'bulk_actions_run', args)
      const second = await callTool(key, 'bulk_actions_run', args)

      expect(first.isError).toBe(false)
      expect(second.payload.id).toBe(first.payload.id)
      expect(takeBulkJobs()).toHaveLength(1)
    })
  })

  describe('over MCP', () => {
    it('registers seven tools, each needing bulk_actions:read', () => {
      const tools = harness.contributions.mcpTools.filter((tool) => tool.name.startsWith('bulk_actions_'))

      expect(tools.map((tool) => tool.name).sort()).toEqual([
        'bulk_actions_cancel',
        'bulk_actions_catalog',
        'bulk_actions_download',
        'bulk_actions_get',
        'bulk_actions_list',
        'bulk_actions_preview',
        'bulk_actions_run',
      ])
      expect(tools.every((tool) => tool.scope === 'bulk_actions:read')).toBe(true)
      expect(tools.find((tool) => tool.name === 'bulk_actions_run')?.description).toMatch(/record content/u)
    })

    it('refuses a key without bulk_actions:read, and a delete without people:delete', async () => {
      const ada = await createPerson('Ada')
      const noBulk = await workspaceKey(['people:write'])
      const writer = await workspaceKey(['bulk_actions:read', 'people:write'])

      expect((await callTool(noBulk, 'bulk_actions_catalog', { target_type: 'person' })).isError).toBe(true)

      const refused = await callTool(writer, 'bulk_actions_run', {
        target_type: 'person',
        action: 'core.delete',
        selection: { ids: [ada] },
      })
      expect(refused.isError).toBe(true)

      const catalog = await callTool(writer, 'bulk_actions_catalog', { target_type: 'person' })
      expect(catalog.isError).toBe(false)
      expect(readList(catalog.payload).map((entry) => entry.key)).not.toContain('core.delete')

      const started = await callTool(writer, 'bulk_actions_run', {
        target_type: 'person',
        action: 'core.add_tags',
        params: { tags: ['x'] },
        selection: { ids: [ada] },
      })
      expect(started.isError).toBe(false)

      await harness.runQueuedJobs()
      const read = await callTool(writer, 'bulk_actions_get', { id: started.payload.id })
      expect(read.payload.status).toBe('completed')
    })

    it('reads an export\'s file with bulk_actions_download, for the requester alone', async () => {
      const ada = await createPerson('Ada')
      const exporter = await workspaceKey(['bulk_actions:read', 'people:read', 'import_export:read'])
      const other = await workspaceKey(['bulk_actions:read', 'people:read', 'import_export:read'])

      const started = await callTool(exporter, 'bulk_actions_run', {
        target_type: 'person',
        action: 'core.export',
        params: {},
        selection: { ids: [ada] },
      })
      expect(started.isError).toBe(false)

      await harness.runQueuedJobs()

      const file = await callTool(exporter, 'bulk_actions_download', { id: started.payload.id })
      expect(file.isError).toBe(false)
      expect(file.payload.file_name).toBe('kelpie-people-selection.csv')
      expect(String(file.payload.content)).toContain('Ada')

      expect((await callTool(other, 'bulk_actions_download', { id: started.payload.id })).isError).toBe(true)
    })
  })

  describe('preview without an action', () => {
    it('counts the selection, and refuses params without an action', async () => {
      await createPerson('Alpha One')
      await createPerson('Alpha Two')

      const counted = await client.send('POST', '/v1/bulk-actions/preview', {
        body: { target_type: 'person', selection: { filter: { q: 'Alpha' } } },
        cookie: acme.cookie,
      })
      expect(counted.status).toBe(200)
      expect(readRecord(await counted.json())).toEqual({ count: 2, over_limit: false })

      const withParams = await client.send('POST', '/v1/bulk-actions/preview', {
        body: { target_type: 'person', params: { tags: ['x'] }, selection: { filter: {} } },
        cookie: acme.cookie,
      })
      expect(withParams.status).toBe(422)
    })

    it('needs only the read scope of the type, over REST and MCP', async () => {
      const ada = await createPerson('Ada')
      const reader = await workspaceKey(['bulk_actions:read', 'people:read'])
      const otherType = await workspaceKey(['bulk_actions:read', 'companies:read'])
      const body = { target_type: 'person', selection: { ids: [ada] } }

      const allowed = await client.send('POST', '/v1/bulk-actions/preview', { body, bearer: reader })
      expect(allowed.status).toBe(200)
      expect(readRecord(await allowed.json())).toEqual({ count: 1, over_limit: false })

      const refused = await client.send('POST', '/v1/bulk-actions/preview', { body, bearer: otherType })
      expect(refused.status).toBe(403)
      expect(JSON.stringify(await refused.json())).toContain('people:read')

      const overMcp = await callTool(reader, 'bulk_actions_preview', body)
      expect(overMcp.isError).toBe(false)
      expect(overMcp.payload).toEqual({ count: 1, over_limit: false })

      // With an action, the preview checks the action as a create would.
      const withAction = await client.send('POST', '/v1/bulk-actions/preview', {
        body: { ...body, action: 'core.add_tags', params: { tags: ['x'] } },
        bearer: reader,
      })
      expect(withAction.status).toBe(403)
    })
  })

  describe('read scope of the target', () => {
    it('refuses a delete to a key with people:delete but not people:read', async () => {
      const ada = await createPerson('Ada')
      const key = await workspaceKey(['bulk_actions:read', 'people:delete'])
      const body = { target_type: 'person', action: 'core.delete', selection: { filter: {} } }

      const refused = await post(body, { bearer: key })
      expect(refused.status).toBe(403)
      expect(JSON.stringify(await refused.json())).toContain('people:read')

      const preview = await client.send('POST', '/v1/bulk-actions/preview', { body, bearer: key })
      expect(preview.status).toBe(403)
      expect((await client.send('GET', `/v1/people/${ada}`, { cookie: acme.cookie })).status).toBe(200)
    })
  })

  describe('cancel rights', () => {
    it('refuses a cancel from a key that can read the job but not start it', async () => {
      const ada = await createPerson('Ada')
      const job = await start({ target_type: 'person', action: 'core.add_tags', params: { tags: ['x'] }, selection: { ids: [ada] } })
      const id = readString(job, 'id')
      const reader = (await mintKey('personal', ['bulk_actions:read', 'people:read'])).secret

      expect((await client.send('GET', `/v1/bulk-actions/${id}`, { bearer: reader })).status).toBe(200)

      const refused = await client.send('POST', `/v1/bulk-actions/${id}/cancel`, { bearer: reader })
      expect(refused.status).toBe(403)
      expect((await readJob(id)).status).toBe('queued')
    })
  })

  describe('active job cap', () => {
    it('refuses another job past the cap with 409, until one ends', async () => {
      const ada = await createPerson('Ada')
      // Before the jobs: an invite runs the queued jobs.
      const memberCookie = await addMember('roomy@example.com')
      const body = { target_type: 'person', action: 'core.add_tags', params: { tags: ['x'] }, selection: { ids: [ada] } }
      const started: string[] = []

      for (let count = 0; count < BULK_ACTIVE_JOBS_PER_REQUESTER; count += 1) {
        started.push(readString(await start(body), 'id'))
      }

      const refused = await post(body)
      expect(refused.status).toBe(409)

      // Another member has room of their own.
      expect((await post(body, { cookie: memberCookie })).status).toBe(202)

      const cancelled = await client.send('POST', `/v1/bulk-actions/${String(started[0])}/cancel`, { cookie: acme.cookie })
      expect(cancelled.status).toBe(200)
      expect((await post(body)).status).toBe(202)
    })
  })

  describe('active job cap under concurrent creates', () => {
    it('lets exactly the cap through when one requester creates at once', async () => {
      const ada = await createPerson('Ada')
      const body = { target_type: 'person', action: 'core.add_tags', params: { tags: ['x'] }, selection: { ids: [ada] } }

      const responses = await Promise.all(
        Array.from({ length: BULK_ACTIVE_JOBS_PER_REQUESTER + 2 }, async () => post(body)),
      )
      const statuses = responses.map((response) => response.status).sort()

      expect(statuses.filter((status) => status === 202)).toHaveLength(BULK_ACTIVE_JOBS_PER_REQUESTER)
      expect(statuses.filter((status) => status === 409)).toHaveLength(2)
      expect(takeBulkJobs()).toHaveLength(BULK_ACTIVE_JOBS_PER_REQUESTER)
    })
  })

  describe('worker shutdown', () => {
    it('stops between batches and queues a continuation, even on the last attempt', async () => {
      const ids = await createPeople(BATCH_SIZE + 20)
      const job = await start({ target_type: 'person', action: 'test.touch', selection: { ids } })
      const id = readString(job, 'id')
      const [data] = takeBulkJobs()
      if (data === undefined) throw new Error('no bulk job was queued')

      // The worker starts to shut down during the first batch.
      const shutdown = new AbortController()
      touchHooks.onCall = (count) => {
        if (count === 1) shutdown.abort()
        return Promise.resolve()
      }

      await runHandler(data, new AbortController().signal, true, shutdown.signal)

      const paused = await readJob(id)
      expect(paused.status).toBe('running')
      expect(paused.processed_count).toBe(BATCH_SIZE)
      expect(paused.failure_reason).toBeNull()
      expect(touchHooks.calls.size).toBe(BATCH_SIZE)

      const continuation = takeBulkJobs()
      expect(continuation).toEqual([data])

      touchHooks.onCall = () => Promise.resolve()
      await runHandler(data, new AbortController().signal)

      const done = await readJob(id)
      expect(done.status).toBe('completed')
      expect(done.succeeded_count).toBe(BATCH_SIZE + 20)
      expect([...touchHooks.calls.values()].every((count) => count === 1)).toBe(true)
    })
  })

  describe('a run fetched during shutdown', () => {
    it('queues a continuation without marking the job running', async () => {
      const ada = await createPerson('Ada')
      const job = await start({ target_type: 'person', action: 'test.touch', selection: { ids: [ada] } })
      const id = readString(job, 'id')
      const [data] = takeBulkJobs()
      if (data === undefined) throw new Error('no bulk job was queued')

      const shutdown = new AbortController()
      shutdown.abort()
      await runHandler(data, new AbortController().signal, false, shutdown.signal)

      const untouched = await readJob(id)
      expect(untouched.status).toBe('queued')
      expect(untouched.started_at).toBeNull()
      expect(touchHooks.calls.size).toBe(0)
      expect(takeBulkJobs()).toEqual([data])
    })
  })

  describe('idempotency at the cap', () => {
    // Over REST the Idempotency-Key middleware answers a concurrent repeat
    // itself, so the race reaches the service through the MCP tool.
    it('replays the job for a same-key run that waited on the lock', async () => {
      const ada = await createPerson('Ada')
      const key = await workspaceKey(['bulk_actions:read', 'people:write'])
      const body = { target_type: 'person', action: 'core.add_tags', params: { tags: ['x'] }, selection: { ids: [ada] } }

      for (let count = 0; count < BULK_ACTIVE_JOBS_PER_REQUESTER - 1; count += 1) {
        expect((await callTool(key, 'bulk_actions_run', body)).isError).toBe(false)
      }

      const args = { ...body, idempotency_key: 'last-place' }
      const [first, second] = await Promise.all([
        callTool(key, 'bulk_actions_run', args),
        callTool(key, 'bulk_actions_run', args),
      ])

      expect(first.isError).toBe(false)
      expect(second.isError).toBe(false)
      expect(second.payload.id).toBe(first.payload.id)
      expect(takeBulkJobs()).toHaveLength(BULK_ACTIVE_JOBS_PER_REQUESTER)
    })
  })

  describe('a job that ends while the worker reads it', () => {
    it('runs nothing when a queued job is cancelled between the first read and the start', async () => {
      await createPerson('Ada')
      const job = await start({ target_type: 'person', action: 'test.touch', selection: { filter: {} } })
      const id = readString(job, 'id')

      // The worker checks the module before it marks the job running.
      entitlementHooks.onCheck = async () => {
        entitlementHooks.onCheck = () => Promise.resolve()
        const cancelled = await client.send('POST', `/v1/bulk-actions/${id}/cancel`, { cookie: acme.cookie })
        expect(readRecord(await cancelled.json()).status).toBe('cancelled')
      }

      await harness.runQueuedJobs()
      const done = await readJob(id)

      expect(done.status).toBe('cancelled')
      expect(done.started_at).toBeNull()
      expect(done.processed_count).toBe(0)
      expect(touchHooks.calls.size).toBe(0)
    })

    it('stops, keeping the ended counts, when the job ends during a batch', async () => {
      const ids = await createPeople(BATCH_SIZE + 20)
      const job = await start({ target_type: 'person', action: 'test.touch', selection: { ids } })
      const id = readString(job, 'id')

      touchHooks.onCall = async (count) => {
        if (count !== 1) return

        await repository.finishJob(harness.services.db, acme.workspaceId, id, {
          status: 'cancelled',
          failureReason: null,
          finishedAt: new Date(),
        })
      }

      await harness.runQueuedJobs()
      const done = await readJob(id)

      expect(done.status).toBe('cancelled')
      expect(done.processed_count).toBe(0)
      expect(touchHooks.calls.size).toBe(BATCH_SIZE)
    })
  })

  describe('not_found from a record', () => {
    it('skips a record that is gone, and fails one that exists', async () => {
      const ada = await createPerson('Ada')
      const grace = await createPerson('Grace')
      const linus = await createPerson('Linus')
      probeHooks.refuse = new Set([ada, grace])

      const job = await start({ target_type: 'person', action: 'test.not_found', selection: { ids: [ada, grace, linus] } })
      expect((await client.send('DELETE', `/v1/people/${grace}`, { cookie: acme.cookie })).status).toBe(204)

      await harness.runQueuedJobs()
      const done = await readJob(readString(job, 'id'))

      expect(done.status).toBe('completed_with_errors')
      expect(done.succeeded_count).toBe(1)
      expect(done.skipped_count).toBe(1)
      expect(done.failed_count).toBe(1)
      expect(done.failures).toEqual([
        { record_id: ada, record_name: 'Ada', code: 'not_found', message: 'Pipeline stage not found' },
      ])
    })
  })

  describe('a delete the service refuses', () => {
    it('fails a company a deal refers to, and deletes the other', async () => {
      const referenced = await client.send('POST', '/v1/companies', { body: { name: 'Held' }, cookie: acme.cookie })
      const heldId = readString(await referenced.json(), 'id')
      const free = await client.send('POST', '/v1/companies', { body: { name: 'Free' }, cookie: acme.cookie })
      const freeId = readString(await free.json(), 'id')
      const deal = await client.send('POST', '/v1/deals', { body: { name: 'Big deal', company_id: heldId }, cookie: acme.cookie })
      expect(deal.status).toBe(201)

      const job = await start({ target_type: 'company', action: 'core.delete', selection: { ids: [heldId, freeId] } })
      await harness.runQueuedJobs()
      const done = await readJob(readString(job, 'id'))

      expect(done.status).toBe('completed_with_errors')
      expect(done.succeeded_count).toBe(1)
      expect(done.failed_count).toBe(1)
      expect(done.failures).toEqual([
        { record_id: heldId, record_name: 'Held', code: 'conflict', message: expect.any(String) as string },
      ])
      expect((await client.send('GET', `/v1/companies/${freeId}`, { cookie: acme.cookie })).status).toBe(404)
      expect((await client.send('GET', `/v1/companies/${heldId}`, { cookie: acme.cookie })).status).toBe(200)
    })
  })

  describe('a fault that is not a record failure', () => {
    it('reruns the unsaved batch on retry, changing each record once', async () => {
      const ids = await createPeople(BATCH_SIZE + 20)
      const job = await start({ target_type: 'person', action: 'test.flaky_tags', selection: { ids } })
      const [data] = takeBulkJobs()
      if (data === undefined) throw new Error('no bulk job was queued')

      probeHooks.throwAt = 50
      await expect(runHandler(data, new AbortController().signal)).rejects.toThrow(/database went away/u)

      const stopped = await readJob(readString(job, 'id'))
      expect(stopped.status).toBe('running')
      expect(stopped.processed_count).toBe(0)

      await runHandler(data, new AbortController().signal)
      const done = await readJob(readString(job, 'id'))

      // Records 1 to 49 changed on the first run and are skipped on the second.
      expect(done.status).toBe('completed')
      expect(done.processed_count).toBe(BATCH_SIZE + 20)
      expect(done.succeeded_count).toBe(BATCH_SIZE + 20 - 49)
      expect(done.skipped_count).toBe(49)
      expect(done.failed_count).toBe(0)

      for (const id of ids) {
        expect(await readTags(id)).toEqual(['flaky'])
      }
    })

    it('ends the job failed on the last attempt, keeping its counts', async () => {
      const ids = await createPeople(BATCH_SIZE + 20)
      const job = await start({ target_type: 'person', action: 'test.flaky_tags', selection: { ids } })
      const [data] = takeBulkJobs()
      if (data === undefined) throw new Error('no bulk job was queued')

      probeHooks.throwAt = BATCH_SIZE + 1
      await expect(runHandler(data, new AbortController().signal, true)).rejects.toThrow(/database went away/u)

      const done = await readJob(readString(job, 'id'))
      expect(done.status).toBe('failed')
      expect(done.failure_reason).toBe('The job stopped and its retries ran out')
      expect(done.processed_count).toBe(BATCH_SIZE)
      expect(done.succeeded_count).toBe(BATCH_SIZE)
    })
  })

  describe('an OAuth caller', () => {
    const redirect = 'http://127.0.0.1:33418/callback'
    const verifier = 'a-verifier-that-is-long-enough-to-satisfy-rfc-7636-rules'
    const challenge = createHash('sha256').update(verifier, 'ascii').digest('base64url')
    const resource = `${TEST_APP_BASE_URL}/mcp`

    async function approve(clientId: string, scopes: readonly string[]): Promise<string> {
      const params = new URLSearchParams({
        response_type: 'code',
        client_id: clientId,
        redirect_uri: redirect,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state: 'xyz',
        resource,
        scope: scopes.join(' '),
      })
      const authorize = await harness.app.request(`/oauth/authorize?${params.toString()}`)
      expect(authorize.status).toBe(302)
      const requestId = /^\/consent\/(?<id>[^/?]+)$/u.exec(authorize.headers.get('Location') ?? '')?.groups?.id
      if (requestId === undefined) throw new Error('Expected a consent redirect')

      const approved = await client.send('POST', `/v1/oauth/requests/${requestId}/approve`, {
        cookie: acme.cookie,
        body: { workspace_ids: [acme.workspaceId], scopes },
      })
      expect(approved.status).toBe(200)

      return new URL(readString(await approved.json(), 'redirect_url')).searchParams.get('code') ?? ''
    }

    async function exchange(clientId: string, code: string): Promise<string> {
      const exchanged = await harness.app.request('/oauth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirect,
          client_id: clientId,
          code_verifier: verifier,
          resource,
        }).toString(),
      })
      expect(exchanged.status).toBe(200)

      return readString(await exchanged.json(), 'access_token')
    }

    it('fails the job once the same client is approved again', async () => {
      const ada = await createPerson('Ada')
      const registered = await client.send('POST', '/oauth/register', {
        body: { client_name: 'Bulk agent', redirect_uris: [redirect], token_endpoint_auth_method: 'none' },
      })
      expect(registered.status).toBe(201)
      const clientId = readString(await registered.json(), 'client_id')
      const scopes = ['bulk_actions:read', 'people:write']
      const token = await exchange(clientId, await approve(clientId, scopes))

      const started = await callTool(token, 'bulk_actions_run', {
        target_type: 'person',
        action: 'core.add_tags',
        params: { tags: ['x'] },
        selection: { ids: [ada] },
      })
      expect(started.isError).toBe(false)
      const id = readString(started.payload, 'id')

      // The same client, approved again with fewer scopes: a new connection.
      await approve(clientId, ['bulk_actions:read', 'people:read'])

      await harness.runQueuedJobs()
      const done = await readJob(id)

      expect(done.status).toBe('failed')
      expect(done.failure_reason).toBe('The OAuth access that started this job was revoked')
      expect(await readTags(ada)).toEqual([])
    })
  })
})

describe('collectListIds', () => {
  /** A list of `total` ids in pages, counting the pages read. */
  function pagedList(total: number): {
    readonly listPage: (query: ListQueryParameters) => Promise<Page<{ readonly id: string }>>
    readonly pages: () => number
  } {
    let pages = 0

    return {
      pages: () => pages,
      listPage: (query) => {
        pages += 1
        const offset = query.cursor === undefined ? 0 : Number(query.cursor)
        const size = Number(query.limit)
        const items = Array.from({ length: Math.min(size, total - offset) }, (_value, index) => ({ id: `id${String(offset + index)}` }))
        const next = offset + items.length

        return Promise.resolve({ items, nextCursor: next < total ? String(next) : null })
      },
    }
  }

  it('leaves out the exceptions while paging, so they take no room under the limit', async () => {
    const list = pagedList(10)
    const ids = await collectListIds(list.listPage, 5, new Set(['id0', 'id2', 'id4']))

    expect(ids).toEqual(['id1', 'id3', 'id5', 'id6', 'id7'])
  })

  it('stops paging once the limit is reached, however many exceptions there are', async () => {
    const list = pagedList(100_000)
    const except = new Set(Array.from({ length: 50_000 }, (_value, index) => `x${String(index)}`))
    const ids = await collectListIds(list.listPage, 3, except)

    expect(ids).toEqual(['id0', 'id1', 'id2'])
    expect(list.pages()).toBe(1)
  })
})
