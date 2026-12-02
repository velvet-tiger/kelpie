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
 * The actions each record module registers, run as jobs against real
 * Postgres. Each runs once on a record it changes and once on a record that
 * already holds the value, which the job counts as skipped.
 */

const connectionString = testDatabaseUrl(process.env)

describe.skipIf(connectionString === undefined)('record bulk actions', () => {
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

  async function create(path: string, body: Record<string, unknown>, auth: { cookie?: string; bearer?: string } = {}): Promise<string> {
    const response = await client.send('POST', path, { body, ...(auth.bearer === undefined ? { cookie: auth.cookie ?? acme.cookie } : auth) })
    const payload: unknown = await response.json()
    expect(response.status, JSON.stringify(payload)).toBe(201)

    return readString(payload, 'id')
  }

  async function read(path: string): Promise<Record<string, unknown>> {
    const response = await client.send('GET', path, { cookie: acme.cookie })
    expect(response.status).toBe(200)

    return readRecord(await response.json())
  }

  async function stageId(kind: string, slug: string): Promise<string> {
    const response = await client.send('GET', `/v1/pipeline_stages?kind=${kind}&limit=100`, { cookie: acme.cookie })
    const stage = readList(await response.json()).find((row) => row.slug === slug)

    if (stage === undefined) throw new Error(`no ${kind} stage "${slug}"`)

    return readString(stage, 'id')
  }

  function request(
    targetType: string,
    action: string,
    params: Record<string, unknown>,
    ids: readonly string[],
    auth: { cookie?: string; bearer?: string } = { cookie: acme.cookie },
  ): Promise<Response> {
    return client.send('POST', '/v1/bulk-actions', {
      body: { target_type: targetType, action, params, selection: { ids } },
      ...auth,
    })
  }

  /** Runs one action over `ids` as a job and answers the job when it has ended. */
  async function run(
    targetType: string,
    action: string,
    params: Record<string, unknown>,
    ids: readonly string[],
  ): Promise<Record<string, unknown>> {
    const response = await request(targetType, action, params, ids)
    const payload: unknown = await response.json()
    expect(response.status, JSON.stringify(payload)).toBe(202)

    await harness.runQueuedJobs()

    return read(`/v1/bulk-actions/${readString(payload, 'id')}`)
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

  async function catalogKeys(targetType: string, auth: { cookie?: string; bearer?: string }): Promise<unknown[]> {
    const response = await client.send('GET', `/v1/bulk-actions/catalog?target_type=${targetType}`, auth)

    return readList(await response.json()).map((entry) => entry.key)
  }

  async function workspaceKey(scopes: readonly string[]): Promise<string> {
    return readString(
      await (await client.send('POST', '/v1/api-keys', { cookie: acme.cookie, body: { name: 'k', kind: 'workspace', scopes } })).json(),
      'secret',
    )
  }

  async function company(name = 'Acme'): Promise<string> {
    return create('/v1/companies', { name })
  }

  async function person(name: string, body: Record<string, unknown> = {}): Promise<string> {
    return create('/v1/people', { name, ...body })
  }

  it('people: sets relationship warmth', async () => {
    const cold = await person('Ada')
    const warm = await person('Grace', { relationship: 'warm' })

    expectCounts(await run('person', 'people.set_relationship', { relationship: 'warm' }, [cold, warm]), 1, 1)
    expect((await read(`/v1/people/${cold}`)).relationship).toBe('warm')
  })

  it('people: sets do not contact, and refuses a value outside the wire enum', async () => {
    const ada = await person('Ada')
    const grace = await person('Grace', { do_not_contact: true })

    expectCounts(await run('person', 'people.set_do_not_contact', { do_not_contact: true }, [ada, grace]), 1, 1)
    expect((await request('person', 'people.set_influence', { influence: 'king' }, [ada])).status).toBe(422)
  })

  it('companies: sets ICP fit and industry', async () => {
    const low = await company('Low')
    const high = await create('/v1/companies', { name: 'High', icp_fit: 'high' })

    expectCounts(await run('company', 'companies.set_icp_fit', { icp_fit: 'high' }, [low, high]), 1, 1)
    expectCounts(await run('company', 'companies.set_industry', { industry: 'Fintech' }, [low]), 1, 0)
    expect((await read(`/v1/companies/${low}`)).industry).toBe('Fintech')
  })

  it('deals: moves to a closed stage, and refuses another pipeline\'s stage at create', async () => {
    const companyId = await company()
    const won = await stageId('deal', 'won')
    const open = await create('/v1/deals', { name: 'Open', company_id: companyId })
    const done = await create('/v1/deals', { name: 'Done', company_id: companyId, stage_id: won })

    expectCounts(await run('deal', 'deals.move_stage', { stage_id: won }, [open, done]), 1, 1)
    expect((await read(`/v1/deals/${open}`)).stage_id).toBe(won)

    const wrong = await request('deal', 'deals.move_stage', { stage_id: await stageId('raise', 'passed') }, [open])
    expect(wrong.status).toBe(422)
    expect((await request('deal', 'deals.move_stage', { stage_id: 'stg_missing' }, [open])).status).toBe(404)
  })

  it('deals: sets expected close, and clears it with null', async () => {
    const deal = await create('/v1/deals', { name: 'Open', company_id: await company() })

    expectCounts(await run('deal', 'deals.set_expected_close', { expected_close: '2027-03-31' }, [deal]), 1, 0)
    expect((await read(`/v1/deals/${deal}`)).expected_close).toBe('2027-03-31')
    expectCounts(await run('deal', 'deals.set_expected_close', { expected_close: null }, [deal]), 1, 0)
    expect((await read(`/v1/deals/${deal}`)).expected_close).toBeNull()
  })

  it('opportunities: sets the kind, and moves stage within its own pipeline', async () => {
    const grant = await create('/v1/opportunities', { name: 'Grant', kind: 'grant' })
    const press = await create('/v1/opportunities', { name: 'Press' })

    expectCounts(await run('opportunity', 'opportunities.set_kind', { kind: 'grant' }, [grant, press]), 1, 1)
    expect((await request('opportunity', 'opportunities.move_stage', { stage_id: await stageId('deal', 'won') }, [grant])).status).toBe(422)
    expectCounts(await run('opportunity', 'opportunities.move_stage', { stage_id: await stageId('opportunity', 'won') }, [grant]), 1, 0)
  })

  it('partnerships: sets the next touchpoint', async () => {
    const companyId = await company()
    const set = await create('/v1/partnerships', { name: 'Set', company_id: companyId, next_touchpoint: '2027-01-15' })
    const unset = await create('/v1/partnerships', { name: 'Unset', company_id: companyId })

    expectCounts(await run('partnership', 'partnerships.set_next_touchpoint', { next_touchpoint: '2027-01-15' }, [set, unset]), 1, 1)
    expect((await read(`/v1/partnerships/${unset}`)).next_touchpoint).toBe('2027-01-15')
  })

  it('raises: marks as passed with a reason, which is required', async () => {
    const firm = await company('Fund')
    const raise = await create('/v1/raises', { name: 'Seed', company_id: firm })
    const passed = await stageId('raise', 'passed')

    expect((await request('raise', 'raises.mark_passed', {}, [raise])).status).toBe(422)
    expectCounts(await run('raise', 'raises.mark_passed', { pass_reason: 'Too early' }, [raise]), 1, 0)

    const after = await read(`/v1/raises/${raise}`)
    expect(after.stage_id).toBe(passed)
    expect(after.pass_reason).toBe('Too early')
    expectCounts(await run('raise', 'raises.mark_passed', { pass_reason: 'Too early' }, [raise]), 0, 1)
  })

  it('enquiries: closes into the first closed stage', async () => {
    const open = await create('/v1/enquiries', { name: 'Pricing question' })
    const closed = await stageId('enquiry', 'closed')
    const already = await create('/v1/enquiries', { name: 'Old', stage_id: closed })

    expectCounts(await run('enquiry', 'enquiries.close', {}, [open, already]), 1, 1)
    expect((await read(`/v1/enquiries/${open}`)).stage_id).toBe(closed)
  })

  it('events: sets the status, and an attendance\'s RSVP', async () => {
    const times = { starts_at: '2027-02-01T10:00:00.000Z', ends_at: '2027-02-01T11:00:00.000Z', format: 'virtual' }
    const draft = await create('/v1/events', { name: 'Draft', status: 'draft', ...times })
    const cancelled = await create('/v1/events', { name: 'Gone', status: 'cancelled', ...times })

    expectCounts(await run('event', 'events.set_status', { status: 'cancelled' }, [draft, cancelled]), 1, 1)

    const attendance = await create('/v1/attendances', { event_id: draft, person_id: await person('Ada') })
    const attended = await create('/v1/attendances', { event_id: draft, person_id: await person('Grace'), status: 'attended' })

    expectCounts(await run('attendance', 'events.set_rsvp', { status: 'attended' }, [attendance, attended]), 1, 1)
    expect((await read(`/v1/attendances/${attendance}`)).status).toBe('attended')
  })

  it('hiring: sets the status, and an interview stage only on a candidate in process', async () => {
    const role = await create('/v1/roles', { title: 'Engineer' })
    const inProcess = await create('/v1/candidates', { role_id: role, person_id: await person('Ada') })
    const nurture = await create('/v1/candidates', { role_id: role, person_id: await person('Grace'), status: 'nurture' })

    const staged = await run('candidate', 'hiring.set_interview_stage', { interview_stage: 'offer' }, [inProcess, nurture])
    expectCounts(staged, 1, 0, 1)
    expect(staged.failures).toEqual([
      expect.objectContaining({ record_id: nurture, code: 'validation_failed' }) as unknown,
    ])
    expect((await read(`/v1/candidates/${inProcess}`)).interview_stage).toBe('offer')

    expectCounts(await run('candidate', 'hiring.set_status', { status: 'nurture' }, [inProcess, nurture]), 1, 1)
    // Leaving the process clears the stage, as a single edit does.
    expect((await read(`/v1/candidates/${inProcess}`)).interview_stage).toBeNull()
  })

  it('decisions: a member confirms proposals and skips commitments; no key may confirm', async () => {
    const target = await person('Ada')
    const proposer = await workspaceKey(['decisions:write'])
    const proposal = await create('/v1/decisions', { target_type: 'person', target_id: target, body: 'A proposal.' }, { bearer: proposer })
    const commitment = await create('/v1/decisions', { target_type: 'person', target_id: target, body: 'Decided.' })

    expect((await read(`/v1/decisions/${proposal}`)).confirmed_at).toBeNull()
    expectCounts(await run('decision', 'decisions.confirm', {}, [proposal, commitment]), 1, 1)
    expect((await read(`/v1/decisions/${proposal}`)).confirmed_at).not.toBeNull()

    // Even with decisions:commit, a key is not a signed-in member.
    const committer = await workspaceKey(['bulk_actions:read', 'decisions:write', 'decisions:commit'])
    expect(await catalogKeys('decision', { bearer: committer })).not.toContain('decisions.confirm')
    expect(await catalogKeys('decision', { cookie: acme.cookie })).toContain('decisions.confirm')
    expect((await request('decision', 'decisions.confirm', {}, [proposal], { bearer: committer })).status).toBe(403)
  })

  it('decisions: does not confirm a decision edited after the job was created', async () => {
    const target = await person('Ada')
    const proposer = await workspaceKey(['decisions:write'])
    const edited = await create('/v1/decisions', { target_type: 'person', target_id: target, body: 'Seen text.' }, { bearer: proposer })
    const unedited = await create('/v1/decisions', { target_type: 'person', target_id: target, body: 'Also seen.' }, { bearer: proposer })

    const started = await request('decision', 'decisions.confirm', {}, [edited, unedited])
    expect(started.status).toBe(202)
    const jobId = readString(await started.json(), 'id')

    // A later millisecond than the job's creation, so the edit is after it.
    await new Promise((resolve) => setTimeout(resolve, 5))
    const patched = await client.send('PATCH', `/v1/decisions/${edited}`, { body: { body: 'Text the member never saw.' }, bearer: proposer })
    expect(patched.status).toBe(200)

    await harness.runQueuedJobs()
    const job = await read(`/v1/bulk-actions/${jobId}`)

    expectCounts(job, 1, 0, 1)
    expect(job.failures).toEqual([
      expect.objectContaining({ record_id: edited, code: 'conflict', message: expect.stringMatching(/confirm it on its own/u) as unknown }) as unknown,
    ])
    expect((await read(`/v1/decisions/${edited}`)).confirmed_at).toBeNull()
    expect((await read(`/v1/decisions/${unedited}`)).confirmed_at).not.toBeNull()
  })

  it('plans: marks done, reassigns and reschedules', async () => {
    const deal = await create('/v1/deals', { name: 'Open', company_id: await company() })
    const todo = await create('/v1/plan_items', { target_type: 'deal', target_id: deal, date: '2027-01-10', title: 'Call' })
    const done = await create('/v1/plan_items', { target_type: 'deal', target_id: deal, date: '2027-01-10', title: 'Sent', status: 'done' })

    expectCounts(await run('plan_item', 'plans.mark_done', {}, [todo, done]), 1, 1)
    expectCounts(await run('plan_item', 'plans.reschedule', { date: '2027-02-01' }, [todo]), 1, 0)
    expect((await read(`/v1/plan_items/${todo}`)).date).toBe('2027-02-01')

    expect((await request('plan_item', 'plans.reassign', { owner_id: 'mem_missing' }, [todo])).status).toBe(404)
    expectCounts(await run('plan_item', 'plans.reassign', { owner_id: null }, [todo]), 0, 1)
  })
})
