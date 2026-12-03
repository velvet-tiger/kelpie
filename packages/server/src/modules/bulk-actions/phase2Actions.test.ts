import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { createTestApp } from '../../testing/app.ts'
import type { TestApp } from '../../testing/app.ts'
import { createTestClient, readList, readRecord, readString } from '../../testing/client.ts'
import type { TestClient, TestOwner } from '../../testing/client.ts'
import { connectTestDatabase, testDatabaseUrl } from '../../testing/database.ts'
import type { TestDatabase } from '../../testing/database.ts'
import { TEST_ENVIRONMENT } from '../../testing/environment.ts'
import { createTestServices } from '../../testing/services.ts'
import { coreModules } from '../core.ts'

/**
 * The phase 2 actions, run as jobs against real Postgres: set a custom
 * field, export a selection, invite to an event, add as a candidate, add to
 * a company, add a plan item, and convert an enquiry. Each runs once on a
 * record it changes and once on a record already in that state, which the
 * job counts as skipped, and each refuses a bad param at create.
 */

const connectionString = testDatabaseUrl(process.env)

type Auth = { readonly cookie?: string; readonly bearer?: string }

describe.skipIf(connectionString === undefined)('phase 2 bulk actions', () => {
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

  beforeEach(async () => {
    await database.truncateAll()
    harness = await createTestApp({
      modules: coreModules,
      environment: TEST_ENVIRONMENT,
      services: createTestServices({ db: database.db }),
    })
    client = createTestClient(harness.app, harness.services.db)
    acme = await client.owner()
  })

  async function create(path: string, body: Record<string, unknown>): Promise<string> {
    const response = await client.send('POST', path, { body, cookie: acme.cookie })
    const payload: unknown = await response.json()
    expect(response.status, JSON.stringify(payload)).toBe(201)

    return readString(payload, 'id')
  }

  async function read(path: string, auth: Auth = { cookie: acme.cookie }): Promise<Record<string, unknown>> {
    const response = await client.send('GET', path, auth)
    expect(response.status).toBe(200)

    return readRecord(await response.json())
  }

  async function readAll(path: string): Promise<Record<string, unknown>[]> {
    const response = await client.send('GET', path, { cookie: acme.cookie })
    expect(response.status).toBe(200)

    return readList(await response.json())
  }

  function request(
    targetType: string,
    action: string,
    params: Record<string, unknown>,
    ids: readonly string[],
    auth: Auth = { cookie: acme.cookie },
  ): Promise<Response> {
    return client.send('POST', '/v1/bulk-actions', {
      body: { target_type: targetType, action, params, selection: { ids } },
      ...auth,
    })
  }

  async function start(
    targetType: string,
    action: string,
    params: Record<string, unknown>,
    ids: readonly string[],
    auth: Auth = { cookie: acme.cookie },
  ): Promise<string> {
    const response = await request(targetType, action, params, ids, auth)
    const payload: unknown = await response.json()
    expect(response.status, JSON.stringify(payload)).toBe(202)

    return readString(payload, 'id')
  }

  /** Runs one action over `ids` as a job and answers the job when it has ended. */
  async function run(
    targetType: string,
    action: string,
    params: Record<string, unknown>,
    ids: readonly string[],
    auth: Auth = { cookie: acme.cookie },
  ): Promise<Record<string, unknown>> {
    const id = await start(targetType, action, params, ids, auth)

    await harness.runQueuedJobs()

    return read(`/v1/bulk-actions/${id}`, auth)
  }

  function expectCounts(job: Record<string, unknown>, succeeded: number, skipped: number, failed = 0): void {
    expect(
      { status: job.status, succeeded: job.succeeded_count, skipped: job.skipped_count, failed: job.failed_count },
      JSON.stringify(job.failures),
    ).toEqual({
      status: failed > 0 ? 'completed_with_errors' : 'completed',
      succeeded,
      skipped,
      failed,
    })
  }

  async function catalogKeys(targetType: string, auth: Auth): Promise<unknown[]> {
    const response = await client.send('GET', `/v1/bulk-actions/catalog?target_type=${targetType}`, auth)
    expect(response.status).toBe(200)

    return readList(await response.json()).map((entry) => entry.key)
  }

  async function workspaceKey(scopes: readonly string[]): Promise<string> {
    const response = await client.send('POST', '/v1/api-keys', {
      cookie: acme.cookie,
      body: { name: 'k', kind: 'workspace', scopes },
    })
    expect(response.status).toBe(201)

    return readString(await response.json(), 'secret')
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

    if (token === undefined) throw new Error(`No invite token in the sent email: ${body}`)

    const cookie = await client.signUp(email)
    const accepted = await client.send('POST', '/v1/invites/accept', { body: { token }, cookie })
    expect(accepted.status).toBe(200)

    return cookie
  }

  async function ownerMemberId(): Promise<string> {
    const [owner] = await readAll(`/v1/workspaces/${acme.workspaceId}/members`)

    if (owner === undefined) throw new Error('the workspace has no members')

    return readString(owner, 'id')
  }

  async function company(name = 'Acme'): Promise<string> {
    return create('/v1/companies', { name })
  }

  async function person(name: string, body: Record<string, unknown> = {}): Promise<string> {
    return create('/v1/people', { name, ...body })
  }

  async function csv(path: string, auth: Auth = { cookie: acme.cookie }): Promise<string> {
    const response = await client.send('GET', path, auth)
    expect(response.status).toBe(200)

    return response.text()
  }

  describe('core.set_custom_field', () => {
    it('sets a field, skips a record that holds the value, and clears with null', async () => {
      const field = await create('/v1/custom_fields', {
        object_type: 'person',
        key: 'tier',
        label: 'Tier',
        type: 'select',
        options: ['gold', 'silver'],
      })
      const ada = await person('Ada')
      const grace = await person('Grace', { custom_fields: { tier: 'gold' } })

      expectCounts(await run('person', 'core.set_custom_field', { field_id: field, value: 'gold' }, [ada, grace]), 1, 1)
      expect((await read(`/v1/people/${ada}`)).custom_fields).toEqual({ tier: 'gold' })

      expectCounts(await run('person', 'core.set_custom_field', { field_id: field, value: null }, [ada]), 1, 0)
      expect((await read(`/v1/people/${ada}`)).custom_fields).toEqual({})
    })

    it('refuses an unknown field, another type\'s field, and a value the field does not take', async () => {
      const field = await create('/v1/custom_fields', {
        object_type: 'person',
        key: 'tier',
        label: 'Tier',
        type: 'select',
        options: ['gold'],
      })
      const ada = await person('Ada')
      const acmeId = await company()

      expect((await request('person', 'core.set_custom_field', { field_id: 'cfd_missing', value: 'x' }, [ada])).status).toBe(404)
      expect((await request('company', 'core.set_custom_field', { field_id: field, value: 'gold' }, [acmeId])).status).toBe(422)
      expect((await request('person', 'core.set_custom_field', { field_id: field, value: 'bronze' }, [ada])).status).toBe(422)
    })

    it('is offered for every type with custom fields, and not for one without', async () => {
      expect(await catalogKeys('person', { cookie: acme.cookie })).toContain('core.set_custom_field')
      expect(await catalogKeys('event', { cookie: acme.cookie })).toContain('core.set_custom_field')
      expect(await catalogKeys('candidate', { cookie: acme.cookie })).not.toContain('core.set_custom_field')
    })
  })

  describe('core.export', () => {
    it('downloads the whole export\'s rows for the selected records only', async () => {
      const ada = await person('Ada', { email: 'ada@example.com' })
      await person('Grace', { email: 'grace@example.com' })
      const linus = await person('Linus', { email: 'linus@example.com' })

      const job = await run('person', 'core.export', {}, [ada, linus])
      expectCounts(job, 2, 0)
      expect(job.download_url).toBe(`/v1/bulk-actions/${String(job.id)}/download`)

      const whole = (await csv('/v1/export/people.csv')).split('\n').filter((line) => line.length > 0)
      const selection = (await csv(String(job.download_url))).split('\n').filter((line) => line.length > 0)
      const [header, ...rows] = whole

      expect(selection).toEqual([header, ...rows.filter((line) => !line.includes('grace@example.com'))])
      expect(selection).toHaveLength(3)
    })

    it('gives the same bytes as the whole export when every record is selected', async () => {
      const ids = [await person('Ada'), await person('Grace', { custom_fields: {} })]
      const job = await run('person', 'core.export', {}, ids)

      expect(await csv(String(job.download_url))).toBe(await csv('/v1/export/people.csv'))
    })

    it('skips a record deleted before the job ran', async () => {
      const ada = await person('Ada')
      const gone = await person('Gone')
      const id = await start('person', 'core.export', {}, [ada, gone])
      expect((await client.send('DELETE', `/v1/people/${gone}`, { cookie: acme.cookie })).status).toBe(204)

      await harness.runQueuedJobs()

      expectCounts(await read(`/v1/bulk-actions/${id}`), 1, 1)
    })

    it('has no file until the job finishes, and none for another action', async () => {
      const ada = await person('Ada')
      const id = await start('person', 'core.export', {}, [ada])

      expect((await read(`/v1/bulk-actions/${id}`)).download_url).toBeNull()
      expect((await client.send('GET', `/v1/bulk-actions/${id}/download`, { cookie: acme.cookie })).status).toBe(409)

      const tagged = await run('person', 'core.add_tags', { tags: ['vip'] }, [ada])
      expect(tagged.download_url).toBeNull()
      expect((await client.send('GET', `/v1/bulk-actions/${String(tagged.id)}/download`, { cookie: acme.cookie })).status).toBe(404)
    })

    it('is admin only, and the file goes to the requester alone', async () => {
      const ada = await person('Ada')
      const member = await addMember('member@example.com')

      expect(await catalogKeys('person', { cookie: member })).not.toContain('core.export')
      expect((await request('person', 'core.export', {}, [ada], { cookie: member })).status).toBe(403)

      const job = await run('person', 'core.export', {}, [ada])
      const download = `/v1/bulk-actions/${String(job.id)}/download`

      expect((await client.send('GET', download, { cookie: member })).status).toBe(404)
      expect((await client.send('GET', `/v1/bulk-actions/bjob_missing/download`, { cookie: acme.cookie })).status).toBe(404)
    })

    it('shows no file to a requester who is no longer an admin', async () => {
      const ada = await person('Ada')
      const cookie = await addMember('admin@example.com')
      const members = await readAll(`/v1/workspaces/${acme.workspaceId}/members`)
      const memberId = readString(members.find((member) => member.email === 'admin@example.com') ?? {}, 'id')
      const setRole = async (role: string): Promise<void> => {
        const response = await client.send('PATCH', `/v1/workspaces/${acme.workspaceId}/members/${memberId}`, {
          cookie: acme.cookie,
          body: { role },
        })
        expect(response.status).toBe(200)
      }

      await setRole('admin')

      const job = await run('person', 'core.export', {}, [ada], { cookie })
      expect(job.download_url).not.toBeNull()

      await setRole('member')

      const after = await read(`/v1/bulk-actions/${String(job.id)}`, { cookie })
      expect(after.download_url).toBeNull()
      expect((await client.send('GET', `/v1/bulk-actions/${String(job.id)}/download`, { cookie })).status).toBe(404)
    })

    it('needs import_export:read and the type\'s read scope, but no write scope', async () => {
      const ada = await person('Ada')
      const reader = await workspaceKey(['bulk_actions:read', 'people:read', 'import_export:read'])
      const noExport = await workspaceKey(['bulk_actions:read', 'people:read'])

      expect(await catalogKeys('person', { bearer: noExport })).not.toContain('core.export')
      expect((await request('person', 'core.export', {}, [ada], { bearer: noExport })).status).toBe(403)

      const job = await run('person', 'core.export', {}, [ada], { bearer: reader })
      expectCounts(job, 1, 0)
      expect(job.download_url).not.toBeNull()

      // Another credential, even a full-access session, is not the requester.
      expect((await client.send('GET', String(job.download_url), { cookie: acme.cookie })).status).toBe(404)
      expect((await client.send('GET', String(job.download_url), { bearer: reader })).status).toBe(200)
    })
  })

  describe('events.invite', () => {
    it('registers each person, skips one already registered, and refuses an unknown event', async () => {
      const times = { starts_at: '2027-02-01T10:00:00.000Z', ends_at: '2027-02-01T11:00:00.000Z', format: 'virtual' }
      const event = await create('/v1/events', { name: 'Meetup', ...times })
      const ada = await person('Ada')
      const grace = await person('Grace')
      await create('/v1/attendances', { event_id: event, person_id: grace })

      expectCounts(await run('person', 'events.invite', { event_id: event }, [ada, grace]), 1, 1)
      expect((await readAll(`/v1/events/${event}/attendances`)).map((row) => row.person_id).sort()).toEqual(
        [ada, grace].sort(),
      )

      expect((await request('person', 'events.invite', { event_id: 'evt_missing' }, [ada])).status).toBe(404)
    })

    it('needs the attendance write scope as well as the person\'s', async () => {
      const ada = await person('Ada')
      const people = await workspaceKey(['bulk_actions:read', 'people:write', 'events:read'])

      expect(await catalogKeys('person', { bearer: people })).not.toContain('events.invite')
      expect((await request('person', 'events.invite', { event_id: 'evt_x' }, [ada], { bearer: people })).status).toBe(403)
    })
  })

  describe('hiring.add_candidate', () => {
    it('adds each person in process, skips a candidate already there, and refuses an unknown role', async () => {
      const role = await create('/v1/roles', { title: 'Engineer' })
      const ada = await person('Ada')
      const grace = await person('Grace')
      await create('/v1/candidates', { role_id: role, person_id: grace, status: 'nurture' })

      expectCounts(await run('person', 'hiring.add_candidate', { role_id: role }, [ada, grace]), 1, 1)

      const candidates = await readAll(`/v1/candidates?role_id=${role}`)
      expect(candidates.find((row) => row.person_id === ada)?.status).toBe('in_process')

      expect((await request('person', 'hiring.add_candidate', { role_id: 'role_missing' }, [ada])).status).toBe(404)

      const people = await workspaceKey(['bulk_actions:read', 'people:write'])
      expect((await request('person', 'hiring.add_candidate', { role_id: role }, [ada], { bearer: people })).status).toBe(403)
    })
  })

  describe('positions.add_to_company', () => {
    it('creates a Position with the title, and skips a person already at the company', async () => {
      const acmeId = await company()
      const ada = await person('Ada')
      const grace = await person('Grace')
      await create('/v1/positions', { person_id: grace, company_id: acmeId, title: 'CEO' })

      expectCounts(await run('person', 'positions.add_to_company', { company_id: acmeId, title: 'Advisor' }, [ada, grace]), 1, 1)

      const positions = await readAll(`/v1/positions?company_id=${acmeId}`)
      expect(positions.map((row) => [row.person_id, row.title]).sort()).toEqual(
        [[ada, 'Advisor'], [grace, 'CEO']].sort(),
      )
      expect(Object.keys(await read(`/v1/people/${ada}`))).not.toContain('title')
    })

    it('refuses an unknown company, a missing title, and a key without positions:write', async () => {
      const acmeId = await company()
      const ada = await person('Ada')

      expect((await request('person', 'positions.add_to_company', { company_id: 'cmp_missing', title: 'CTO' }, [ada])).status).toBe(404)
      expect((await request('person', 'positions.add_to_company', { company_id: acmeId, title: ' ' }, [ada])).status).toBe(422)
      expect((await request('person', 'positions.add_to_company', { company_id: acmeId }, [ada])).status).toBe(422)

      const people = await workspaceKey(['bulk_actions:read', 'people:write'])
      expect((await request('person', 'positions.add_to_company', { company_id: acmeId, title: 'CTO' }, [ada], { bearer: people })).status).toBe(403)
    })
  })

  describe('plans.add_item', () => {
    it('adds an item to each record and skips one with the same open item', async () => {
      const acmeId = await company()
      const owner = await ownerMemberId()
      const open = await create('/v1/deals', { name: 'Open', company_id: acmeId })
      const planned = await create('/v1/deals', { name: 'Planned', company_id: acmeId })
      const params = { title: 'Call', date: '2027-01-10', owner_id: owner }
      await create('/v1/plan_items', { target_type: 'deal', target_id: planned, ...params })

      expectCounts(await run('deal', 'plans.add_item', params, [open, planned]), 1, 1)

      const items = await readAll(`/v1/plan_items?target_id=${open}`)
      expect(items.map((item) => [item.title, item.date, item.owner_id, item.status])).toEqual([
        ['Call', '2027-01-10', owner, 'todo'],
      ])

      // Another owner, or none, is another next step.
      expectCounts(await run('deal', 'plans.add_item', { title: 'Call', date: '2027-01-10' }, [open]), 1, 0)
    })

    it('adds again once the matching item is done', async () => {
      const deal = await create('/v1/deals', { name: 'Open', company_id: await company() })
      await create('/v1/plan_items', { target_type: 'deal', target_id: deal, title: 'Call', date: '2027-01-10', status: 'done' })

      expectCounts(await run('deal', 'plans.add_item', { title: 'Call', date: '2027-01-10' }, [deal]), 1, 0)
    })

    it('refuses an unknown owner, a missing title, and a key without plan_items:write', async () => {
      const deal = await create('/v1/deals', { name: 'Open', company_id: await company() })

      expect((await request('deal', 'plans.add_item', { title: 'Call', date: '2027-01-10', owner_id: 'mem_missing' }, [deal])).status).toBe(404)
      expect((await request('deal', 'plans.add_item', { date: '2027-01-10' }, [deal])).status).toBe(422)

      const deals = await workspaceKey(['bulk_actions:read', 'deals:write'])
      expect((await request('deal', 'plans.add_item', { title: 'Call', date: '2027-01-10' }, [deal], { bearer: deals })).status).toBe(403)
      expect(await catalogKeys('opportunity', { cookie: acme.cookie })).toContain('plans.add_item')
      expect(await catalogKeys('person', { cookie: acme.cookie })).not.toContain('plans.add_item')
      // Enquiries and events take plan items one at a time, not through this action.
      expect(await catalogKeys('enquiry', { cookie: acme.cookie })).not.toContain('plans.add_item')
      expect(await catalogKeys('event', { cookie: acme.cookie })).not.toContain('plans.add_item')
      for (const type of ['deal', 'opportunity', 'partnership', 'raise']) {
        expect(await catalogKeys(type, { cookie: acme.cookie })).toContain('plans.add_item')
      }
    })
  })

  describe('enquiries.convert_to_deal', () => {
    it('converts each enquiry to a deal and skips one already converted', async () => {
      const acmeId = await company()
      const fresh = await create('/v1/enquiries', { name: 'Pricing', company_id: acmeId })
      const done = await create('/v1/enquiries', { name: 'Old', company_id: acmeId })
      const converted = await client.send('POST', `/v1/enquiries/${done}/convert`, { cookie: acme.cookie, body: {} })
      expect(converted.status).toBe(201)

      expectCounts(await run('enquiry', 'enquiries.convert_to_deal', {}, [fresh, done]), 1, 1)

      const enquiry = await read(`/v1/enquiries/${fresh}`)
      expect(enquiry.converted_deal_id).toEqual(expect.any(String))
      expect((await read(`/v1/deals/${String(enquiry.converted_deal_id)}`)).name).toBe('Pricing')
    })

    it('needs deals:write as well as the enquiry\'s write scope', async () => {
      const enquiry = await create('/v1/enquiries', { name: 'Pricing', company_id: await company() })
      const enquiries = await workspaceKey(['bulk_actions:read', 'enquiries:write'])

      expect(await catalogKeys('enquiry', { bearer: enquiries })).not.toContain('enquiries.convert_to_deal')
      expect((await request('enquiry', 'enquiries.convert_to_deal', {}, [enquiry], { bearer: enquiries })).status).toBe(403)
    })
  })
})
