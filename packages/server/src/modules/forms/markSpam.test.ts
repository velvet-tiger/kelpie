import { formBlockedSenderSchema, formSubmissionMarkedSpamSchema } from '@kelpie/schemas'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { createEntitlementRegistry } from '../../runtime/entitlements.ts'
import type { TransactionScope } from '../../runtime/transaction.ts'
import { createTestApp } from '../../testing/app.ts'
import type { TestApp } from '../../testing/app.ts'
import { createTestClient, readList, readRecord, readString } from '../../testing/client.ts'
import type { TestClient, TestOwner } from '../../testing/client.ts'
import { connectTestDatabase, testDatabaseUrl } from '../../testing/database.ts'
import type { TestDatabase } from '../../testing/database.ts'
import { TEST_ENVIRONMENT } from '../../testing/environment.ts'
import { workspaceKeyActor } from '../../testing/fixtures.ts'
import { createTestServices } from '../../testing/services.ts'
import { createActivityRecorder } from '../activities/index.ts'
import { companies } from '../companies/schema.ts'
import { coreModules } from '../core.ts'
import { deals } from '../deals/schema.ts'
import { people } from '../people/schema.ts'
import { positions } from '../positions/schema.ts'
import { MARK_SPAM_CONTENDED_MESSAGE, MARK_SPAM_RETRIES, createFormSpamMarker } from './markSpam.ts'
import { formBlockedSenders, formSubmissions } from './schema.ts'

/**
 * Marking an accepted submission as spam, the block list, and what a blocked
 * sender's next submit does.
 *
 * The clock is the test's own, so a form that requires the spam check can be
 * given a token a person-sized time before its submit.
 */

const connectionString = testDatabaseUrl(process.env)

const FIELDS = [
  { label: 'Name', type: 'text', map_to: 'person.name', required: true },
  { label: 'Email', type: 'email', map_to: 'person.email', required: true },
  { label: 'Company', type: 'text', map_to: 'company.name' },
  { label: 'Job title', type: 'text', map_to: 'position.title' },
]

const START = new Date('2026-12-01T09:00:00.000Z')

describe.skipIf(connectionString === undefined)('marking a form submission as spam', () => {
  let database: TestDatabase
  let harness: TestApp
  let client: TestClient
  let acme: TestOwner
  let current: number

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
    current = START.getTime()
    harness = await createTestApp({
      modules: coreModules,
      environment: TEST_ENVIRONMENT,
      services: createTestServices({ db: database.db, now: () => new Date(current) }),
    })
    client = createTestClient(harness.app, harness.services.db)
    acme = await client.owner()
  })

  async function createForm(body: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const response = await client.send('POST', '/v1/forms', {
      body: { name: 'Website contact', fields: FIELDS, create_deal: true, ...body },
      cookie: acme.cookie,
    })

    expect(response.status).toBe(201)

    return readRecord(await response.json())
  }

  function answersFor(
    form: Record<string, unknown>,
    email = 'alex@example.com',
    company = 'Analytical Engines',
  ): Record<string, string> {
    const fields = (Array.isArray(form.fields) ? form.fields : []).map((field) => readRecord(field))
    const id = (label: string): string =>
      readString(fields.find((field) => field.label === label), 'id')

    return {
      [id('Name')]: 'Alex Rivera',
      [id('Email')]: email,
      [id('Company')]: company,
      [id('Job title')]: 'Founder',
    }
  }

  function submit(form: Record<string, unknown>, body: Record<string, unknown>): Promise<Response> {
    return client.send(
      'POST',
      `/v1/public/workspaces/${acme.workspaceId}/forms/${readString(form, 'slug')}/submit`,
      { body },
    )
  }

  /** Submits and reads back the stored submission, as a member sees it. */
  async function submitted(
    form: Record<string, unknown>,
    answers: Record<string, string>,
  ): Promise<Record<string, unknown>> {
    const response = await submit(form, { answers })

    expect(response.status).toBe(201)

    return read(form, readString(await response.json(), 'id'))
  }

  async function read(
    form: Record<string, unknown>,
    submissionId: string,
  ): Promise<Record<string, unknown>> {
    const response = await client.send(
      'GET',
      `/v1/forms/${readString(form, 'id')}/submissions/${submissionId}`,
      { cookie: acme.cookie },
    )

    expect(response.status).toBe(200)

    return readRecord(await response.json())
  }

  function markSpamPath(form: Record<string, unknown>, submission: Record<string, unknown>): string {
    return `/v1/forms/${readString(form, 'id')}/submissions/${readString(submission, 'id')}/mark-spam`
  }

  function markSpam(
    form: Record<string, unknown>,
    submission: Record<string, unknown>,
    body: Record<string, unknown> = {},
    credentials: { readonly cookie?: string; readonly bearer?: string } = { cookie: acme.cookie },
  ): Promise<Response> {
    return client.send('POST', markSpamPath(form, submission), { body, ...credentials })
  }

  async function key(scopes: readonly string[]): Promise<string> {
    const response = await client.send('POST', '/v1/api-keys', {
      body: { name: 'agent', kind: 'workspace', scopes },
      cookie: acme.cookie,
    })

    expect(response.status).toBe(201)

    return readString(await response.json(), 'secret')
  }

  function count(table: typeof people | typeof companies | typeof positions | typeof deals): Promise<number> {
    return harness.services.db.$count(table)
  }

  it('records which linked records a submit created, and which it matched', async () => {
    const form = await createForm()
    const first = await submitted(form, answersFor(form))

    expect(first.created_record_ids).toEqual(
      expect.arrayContaining([first.person_id, first.company_id, first.position_id, first.deal_id]),
    )
    expect(first.created_record_ids).toHaveLength(4)

    // The same person and company again: only the new deal is this submit's.
    const second = await submitted(form, answersFor(form))

    expect(second.person_id).toBe(first.person_id)
    expect(second.created_record_ids).toEqual([second.deal_id])
  })

  it('marks an accepted submission as spam, clears its links, and keeps the records', async () => {
    const form = await createForm()
    const submission = await submitted(form, answersFor(form))
    const response = await markSpam(form, submission)
    const body = readRecord(await response.json())

    expect(response.status).toBe(200)

    const parsed = formSubmissionMarkedSpamSchema.parse(body)

    expect(parsed.deletedRecordIds).toEqual([])
    expect(parsed.blockedSender).toBeNull()
    expect(parsed.submission).toMatchObject({
      id: submission.id,
      status: 'spam',
      spamReason: 'marked_by_member',
      personId: null,
      companyId: null,
      positionId: null,
      dealId: null,
      createdRecordIds: [],
    })
    // Kept as the evidence of what ran, until a release replaces it.
    expect(parsed.submission.actionLog).toEqual([
      expect.objectContaining({ action: 'create_deal', status: 'ok' }),
    ])

    expect(await count(people)).toBe(1)
    expect(await count(companies)).toBe(1)
    expect(await count(deals)).toBe(1)

    const held = await client.send('GET', `/v1/forms/${readString(form, 'id')}/submissions?status=spam`, {
      cookie: acme.cookie,
    })

    expect(readList(await held.json()).map((row) => row.id)).toEqual([submission.id])
  })

  it('deletes only the records the request names, through each record\'s own delete', async () => {
    const form = await createForm()
    const matched = await client.send('POST', '/v1/companies', {
      body: { name: 'Analytical Engines' },
      cookie: acme.cookie,
    })
    const companyId = readString(await matched.json(), 'id')
    const submission = await submitted(form, answersFor(form))

    // The company was in the CRM first, so the submit matched it.
    expect(submission.company_id).toBe(companyId)
    expect(submission.created_record_ids).not.toContain(companyId)

    const created = (submission.created_record_ids as string[]).filter((id) => id !== companyId)
    const response = await markSpam(form, submission, { delete_record_ids: created })
    const body = formSubmissionMarkedSpamSchema.parse(await response.json())

    expect(response.status).toBe(200)
    // In the order they went: the position and the deal before the person.
    expect(body.deletedRecordIds).toEqual([
      submission.position_id,
      submission.deal_id,
      submission.person_id,
    ])

    expect(await count(people)).toBe(0)
    expect(await count(positions)).toBe(0)
    expect(await count(deals)).toBe(0)
    expect(await count(companies)).toBe(1)

    await harness.services.events.drain()
  })

  it('refuses ids the submission does not link, and writes nothing', async () => {
    const form = await createForm()
    const submission = await submitted(form, answersFor(form))
    const other = await client.send('POST', '/v1/people', {
      body: { name: 'Somebody else' },
      cookie: acme.cookie,
    })
    const otherId = readString(await other.json(), 'id')
    const response = await markSpam(form, submission, {
      delete_record_ids: [submission.person_id, otherId],
    })
    const error = readRecord(readRecord(await response.json()).error)

    expect(response.status).toBe(422)
    expect(error.details).toEqual([
      { field: 'delete_record_ids.1', message: 'This record is not linked to the submission' },
    ])
    expect(await count(people)).toBe(2)
    expect(await read(form, readString(submission, 'id'))).toMatchObject({ status: 'accepted' })
  })

  it('refuses a key without the delete scope of a named record, and writes nothing', async () => {
    const form = await createForm()
    const submission = await submitted(form, answersFor(form))
    const bearer = await key(['forms:write', 'deals:delete'])
    const response = await markSpam(
      form,
      submission,
      { delete_record_ids: [submission.deal_id, submission.person_id], block_sender: true },
      { bearer },
    )

    expect(response.status).toBe(403)
    expect(readString(readRecord(await response.json()).error, 'message')).toContain('people:delete')
    expect(await count(people)).toBe(1)
    expect(await count(deals)).toBe(1)
    expect(await harness.services.db.select().from(formBlockedSenders)).toHaveLength(0)
    expect(await read(form, readString(submission, 'id'))).toMatchObject({
      status: 'accepted',
      person_id: submission.person_id,
    })

    // With the scope, the same key goes through.
    const allowed = await markSpam(
      form,
      submission,
      { delete_record_ids: [submission.deal_id] },
      { bearer },
    )

    expect(allowed.status).toBe(200)
    expect(await count(deals)).toBe(0)
  })

  it('refuses a key with neither forms write nor a session', async () => {
    const form = await createForm()
    const submission = await submitted(form, answersFor(form))
    const response = await markSpam(form, submission, {}, { bearer: await key(['forms:read']) })

    expect(response.status).toBe(403)
    expect((await markSpam(form, submission, {}, {})).status).toBe(401)
  })

  it('answers 409 for a submission already held, and lets one of two racing marks win', async () => {
    const form = await createForm()
    const submission = await submitted(form, answersFor(form))
    const [first, second] = await Promise.all([
      markSpam(form, submission, { delete_record_ids: [submission.deal_id] }),
      markSpam(form, submission, { delete_record_ids: [submission.deal_id] }),
    ])

    expect([first?.status, second?.status].sort()).toEqual([200, 409])

    const again = await markSpam(form, submission)
    const error = readRecord(readRecord(await again.json()).error)

    expect(again.status).toBe(409)
    expect(error.message).toBe('This submission is already held as spam')
    expect(await count(deals)).toBe(0)
  })

  it('answers 404 for a submission or a form in another workspace', async () => {
    const form = await createForm()
    const submission = await submitted(form, answersFor(form))
    const other = await client.owner('other@example.com')

    expect((await markSpam(form, submission, {}, { cookie: other.cookie })).status).toBe(404)
    expect(
      (
        await client.send(
          'POST',
          `/v1/forms/${readString(form, 'id')}/submissions/sub_missing/mark-spam`,
          { body: {}, cookie: acme.cookie },
        )
      ).status,
    ).toBe(404)
  })

  it('marks a submission stored before created ids were recorded, and deletes what it names', async () => {
    const form = await createForm()
    const submission = await submitted(form, answersFor(form))

    await harness.services.db
      .update(formSubmissions)
      .set({ createdRecordIds: null })
      .where(eq(formSubmissions.id, readString(submission, 'id')))

    expect((await read(form, readString(submission, 'id'))).created_record_ids).toBeNull()

    const response = await markSpam(form, submission, { delete_record_ids: [submission.deal_id] })

    expect(response.status).toBe(200)
    expect(formSubmissionMarkedSpamSchema.parse(await response.json()).submission.createdRecordIds).toEqual([])
    expect(await count(deals)).toBe(0)
    expect(await count(people)).toBe(1)
  })

  it('refuses to delete a person a pipeline record the request keeps still links', async () => {
    const form = await createForm()
    const submission = await submitted(form, answersFor(form))
    const response = await markSpam(form, submission, { delete_record_ids: [submission.person_id] })

    expect(response.status).toBe(409)
    expect(await count(people)).toBe(1)
    expect(await read(form, readString(submission, 'id'))).toMatchObject({ status: 'accepted' })
  })

  it('releases a submission a member marked: the submit rules run again on a clean row', async () => {
    const form = await createForm()
    const submission = await submitted(form, answersFor(form))

    await markSpam(form, submission, {
      delete_record_ids: submission.created_record_ids as string[],
    })

    const response = await client.send('POST', `${markSpamPath(form, submission).replace(/mark-spam$/u, 'release')}`, {
      cookie: acme.cookie,
    })
    const released = readRecord(await response.json())

    expect(response.status).toBe(200)
    expect(released).toMatchObject({ status: 'accepted', spam_reason: 'marked_by_member' })
    expect(released.created_record_ids).toHaveLength(4)
    expect(released.action_log).toEqual([expect.objectContaining({ action: 'create_deal', status: 'ok' })])
  })

  it('records when and by whom it was marked, and a release clears when', async () => {
    const form = await createForm()
    const submission = await submitted(form, answersFor(form))
    const marked = formSubmissionMarkedSpamSchema.parse(await (await markSpam(form, submission)).json())

    expect(marked.submission.heldAt).toEqual(new Date(current))
    expect(marked.submission.markedBy).toEqual(expect.any(String))

    const release = await client.send('POST', markSpamPath(form, submission).replace(/mark-spam$/u, 'release'), {
      cookie: acme.cookie,
    })

    expect(readRecord(await release.json())).toMatchObject({
      held_at: null,
      marked_by: marked.submission.markedBy,
    })
  })

  it('keeps a marked submission for the full retention from when it was marked', async () => {
    const day = 24 * 60 * 60 * 1000
    const form = await createForm()
    const old = await submitted(form, answersFor(form))

    await client.send('POST', '/v1/form-blocked-senders', {
      body: { email: 'bot@example.com' },
      cookie: acme.cookie,
    })

    // Arrived 45 days ago. Moving the row back rather than the clock forward
    // keeps the owner's session alive for the mark.
    await harness.services.db
      .update(formSubmissions)
      .set({ submittedAt: new Date(current - 45 * day) })
      .where(eq(formSubmissions.id, readString(old, 'id')))

    expect((await markSpam(form, old)).status).toBe(200)

    // A held submit runs the retention sweep. The marked row arrived 46 days
    // ago but was held one day ago, so it stays.
    current += day
    await submit(form, { answers: answersFor(form, 'bot@example.com') })

    const kept = await harness.services.db
      .select()
      .from(formSubmissions)
      .where(eq(formSubmissions.id, readString(old, 'id')))

    expect(kept).toHaveLength(1)

    // Held 32 days ago now: the next sweep takes it.
    current += 31 * day
    await submit(form, { answers: answersFor(form, 'bot@example.com') })

    const gone = await harness.services.db
      .select()
      .from(formSubmissions)
      .where(eq(formSubmissions.id, readString(old, 'id')))

    expect(gone).toHaveLength(0)
  })

  /** A form that attaches its submitter to an opportunity the workspace keeps. */
  async function attachingForm(): Promise<{
    readonly form: Record<string, unknown>
    readonly opportunityId: string
  }> {
    const stages = await client.send('GET', '/v1/pipeline_stages?kind=opportunity', { cookie: acme.cookie })
    const stageId = readString(readList(await stages.json())[0], 'id')
    const opportunity = await client.send('POST', '/v1/opportunities', {
      body: { name: 'Q4 accelerator', kind: 'Accelerator', stage_id: stageId },
      cookie: acme.cookie,
    })
    const opportunityId = readString(await opportunity.json(), 'id')
    const form = await createForm({
      create_deal: false,
      attach_targets: [{ target_type: 'opportunity', target_id: opportunityId }],
    })

    return { form, opportunityId }
  }

  it('removes the attach links the submission made, recorded as an unlink, so the person can go', async () => {
    const { form, opportunityId } = await attachingForm()
    const submission = await submitted(form, answersFor(form))

    expect(submission.action_log).toEqual([
      { action: `attach:opportunity:${opportunityId}`, status: 'ok', detail: 'linked' },
    ])

    current += 60_000

    const updated: string[] = []

    harness.services.events.subscribe('opportunities.opportunity.updated', (event) => {
      updated.push(`${event.target.id}:${event.data.changed.join(',')}`)
    })

    const response = await markSpam(form, submission, { delete_record_ids: [submission.person_id] })

    expect(response.status).toBe(200)
    expect(await count(people)).toBe(0)

    const after = await client.send('GET', `/v1/opportunities/${opportunityId}`, { cookie: acme.cookie })
    const kept = readRecord(await after.json())

    expect(after.status).toBe(200)
    expect(kept.person_ids).toEqual([])
    // As a PATCH of person_ids would stamp it.
    expect(kept.updated_at).toBe(new Date(current).toISOString())

    await harness.services.events.drain()

    expect(updated).toEqual([`${opportunityId}:personIds`])

    const activities = await client.send(
      'GET',
      `/v1/activities?target_type=opportunity&target_id=${opportunityId}`,
      { cookie: acme.cookie },
    )

    expect(readList(await activities.json())).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'unlinked', action: 'unlinked from person', detail: 'Alex Rivera' }),
      ]),
    )
  })

  it('refuses to remove the person from a kept record without its write scope, and writes nothing', async () => {
    const { form, opportunityId } = await attachingForm()
    const submission = await submitted(form, answersFor(form))
    const response = await markSpam(
      form,
      submission,
      { delete_record_ids: [submission.person_id] },
      { bearer: await key(['forms:write', 'people:delete']) },
    )

    expect(response.status).toBe(403)
    expect(readString(readRecord(await response.json()).error, 'message')).toContain('opportunities:write')
    expect(await count(people)).toBe(1)

    const after = await client.send('GET', `/v1/opportunities/${opportunityId}`, { cookie: acme.cookie })

    expect(readRecord(await after.json()).person_ids).toEqual([submission.person_id])
    expect(await read(form, readString(submission, 'id'))).toMatchObject({ status: 'accepted' })

    const allowed = await markSpam(
      form,
      submission,
      { delete_record_ids: [submission.person_id] },
      { bearer: await key(['forms:write', 'people:delete', 'opportunities:write']) },
    )

    expect(allowed.status).toBe(200)
  })

  it('refuses to take the person off a kept record whose module is switched off', async () => {
    const { form, opportunityId } = await attachingForm()
    const submission = await submitted(form, answersFor(form))
    const off = await client.send('PATCH', `/v1/workspaces/${acme.workspaceId}/modules/opportunities`, {
      body: { enabled: false },
      cookie: acme.cookie,
    })

    expect(off.status).toBe(200)

    const response = await markSpam(form, submission, { delete_record_ids: [submission.person_id] })

    expect(response.status).toBe(403)
    expect(readRecord(readRecord(await response.json()).error).code).toBe('entitlement_required')
    expect(await count(people)).toBe(1)
    expect(await read(form, readString(submission, 'id'))).toMatchObject({ status: 'accepted' })
    expect(opportunityId).toEqual(expect.any(String))
  })

  describe('when Postgres aborts the transaction', () => {
    /** A transaction scope that fails the first `failures` runs as a deadlock would. */
    function flakyTransaction(failures: number): { scope: TransactionScope; runs: () => number } {
      let runs = 0

      const scope: TransactionScope = (work, options) => {
        runs += 1

        if (runs <= failures) {
          return Promise.reject(Object.assign(new Error('deadlock detected'), { code: '40P01' }))
        }

        return harness.services.transaction(work, options)
      }

      return { scope, runs: () => runs }
    }

    function marker(transaction: TransactionScope): ReturnType<typeof createFormSpamMarker> {
      return createFormSpamMarker({
        transaction,
        createId: harness.services.createId,
        now: () => new Date(current),
        recordActivity: createActivityRecorder({ createId: harness.services.createId, now: () => new Date(current) }),
        entitlements: createEntitlementRegistry(),
      })
    }

    it('runs again after one deadlock and succeeds', async () => {
      const form = await createForm()
      const submission = await submitted(form, answersFor(form))
      const flaky = flakyTransaction(1)
      const outcome = await marker(flaky.scope).markSpam(
        workspaceKeyActor(acme.workspaceId),
        readString(form, 'id'),
        readString(submission, 'id'),
        { deleteRecordIds: [readString(submission, 'deal_id')], blockSender: false },
      )

      expect(flaky.runs()).toBe(2)
      expect(outcome.submission.status).toBe('spam')
      expect(await count(deals)).toBe(0)
    })

    it('answers 409 when every run deadlocks, and writes nothing', async () => {
      const form = await createForm()
      const submission = await submitted(form, answersFor(form))
      const flaky = flakyTransaction(Number.POSITIVE_INFINITY)

      await expect(
        marker(flaky.scope).markSpam(
          workspaceKeyActor(acme.workspaceId),
          readString(form, 'id'),
          readString(submission, 'id'),
          { deleteRecordIds: [], blockSender: false },
        ),
      ).rejects.toMatchObject({ code: 'conflict', message: MARK_SPAM_CONTENDED_MESSAGE })
      expect(flaky.runs()).toBe(MARK_SPAM_RETRIES + 1)
      expect(await read(form, readString(submission, 'id'))).toMatchObject({ status: 'accepted' })
    })
  })

  it('refuses to delete a created company while its deal is kept, and writes nothing', async () => {
    const form = await createForm()
    const submission = await submitted(form, answersFor(form))

    expect(submission.created_record_ids).toContain(submission.company_id)

    const response = await markSpam(form, submission, {
      delete_record_ids: [submission.company_id],
      block_sender: true,
    })

    expect(response.status).toBe(409)
    expect(await count(companies)).toBe(1)
    expect(await count(positions)).toBe(1)
    expect(await harness.services.db.select().from(formBlockedSenders)).toHaveLength(0)
    expect(await read(form, readString(submission, 'id'))).toMatchObject({
      status: 'accepted',
      company_id: submission.company_id,
    })
  })

  it('refuses a record whose module the workspace switched off, and writes nothing', async () => {
    const form = await createForm()
    const submission = await submitted(form, answersFor(form))
    const off = await client.send('PATCH', `/v1/workspaces/${acme.workspaceId}/modules/deals`, {
      body: { enabled: false },
      cookie: acme.cookie,
    })

    expect(off.status).toBe(200)

    const response = await markSpam(form, submission, { delete_record_ids: [submission.deal_id] })
    const error = readRecord(readRecord(await response.json()).error)

    expect(response.status).toBe(403)
    expect(error.code).toBe('entitlement_required')
    expect(await count(deals)).toBe(1)
    expect(await read(form, readString(submission, 'id'))).toMatchObject({ status: 'accepted' })

    // The records of modules that are on can still go.
    expect((await markSpam(form, submission, { delete_record_ids: [submission.position_id] })).status).toBe(200)
  })

  it('releases a marked submission whose records were kept: they stay unlinked and new ones are made', async () => {
    const form = await createForm()
    const submission = await submitted(form, answersFor(form))

    await markSpam(form, submission)

    const response = await client.send('POST', markSpamPath(form, submission).replace(/mark-spam$/u, 'release'), {
      cookie: acme.cookie,
    })
    const released = readRecord(await response.json())

    expect(response.status).toBe(200)
    // The kept person, company and position are matched again; the deal is new.
    expect(released).toMatchObject({
      status: 'accepted',
      person_id: submission.person_id,
      company_id: submission.company_id,
      position_id: submission.position_id,
    })
    expect(released.deal_id).not.toBe(submission.deal_id)
    expect(released.created_record_ids).toEqual([released.deal_id])
    expect(await count(deals)).toBe(2)
  })

  it('skips a queued email when the submission is marked as spam before it runs', async () => {
    const form = await createForm({
      notify_email: true,
      notify_recipients: [{ kind: 'address', address: 'sales@example.com' }],
    })
    const submission = await submitted(form, answersFor(form))

    await markSpam(form, submission)
    await harness.runQueuedJobs()

    expect(harness.services.sentEmails.filter((message) => message.to === 'sales@example.com')).toEqual([])
    expect((await read(form, readString(submission, 'id'))).action_log).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ status: 'skipped', detail: 'Marked as spam before the email was sent' }),
      ]),
    )
  })

  describe('over MCP', () => {
    async function callTool(
      bearer: string,
      name: string,
      args: Record<string, unknown>,
    ): Promise<{ readonly isError: boolean; readonly payload: Record<string, unknown> }> {
      const response = await harness.app.request('/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Authorization: `Bearer ${bearer}`,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      })
      const result = readRecord(readRecord(await response.json()).result)
      const [content] = Array.isArray(result.content) ? result.content : []
      const text = readString(content, 'text')

      return { isError: result.isError === true, payload: readRecord(JSON.parse(text)) }
    }

    it('marks a submission as spam with the same answer as REST', async () => {
      const form = await createForm()
      const submission = await submitted(form, answersFor(form))
      const bearer = await key(['forms:write', 'deals:delete'])
      const result = await callTool(bearer, 'form_submissions_mark_spam', {
        form_id: form.id,
        submission_id: submission.id,
        delete_record_ids: [submission.deal_id],
        block_sender: true,
      })

      expect(result.isError).toBe(false)

      const parsed = formSubmissionMarkedSpamSchema.parse(result.payload)

      expect(parsed.submission.status).toBe('spam')
      expect(parsed.deletedRecordIds).toEqual([submission.deal_id])
      expect(parsed.blockedSender?.email).toBe('alex@example.com')

      // The delete scope is still checked for a record type the key lacks.
      const second = await submitted(form, answersFor(form, 'sam@example.com'))
      const refused = await callTool(bearer, 'form_submissions_mark_spam', {
        form_id: form.id,
        submission_id: second.id,
        delete_record_ids: [second.person_id],
      })

      expect(refused.isError).toBe(true)
      expect(await read(form, readString(second, 'id'))).toMatchObject({ status: 'accepted' })
    })

    it('lists, adds and removes blocked senders, saying whether an add was new', async () => {
      const bearer = await key(['forms:write'])
      const first = await callTool(bearer, 'form_blocked_senders_create', { email: 'Spam@Example.com' })
      const again = await callTool(bearer, 'form_blocked_senders_create', { email: 'spam@example.com' })

      expect(first.payload).toMatchObject({ email: 'spam@example.com', created: true })
      expect(again.payload).toMatchObject({ id: first.payload.id, created: false })

      const listed = await callTool(bearer, 'form_blocked_senders_list', {})

      expect(readList(listed.payload).map((row) => row.email)).toEqual(['spam@example.com'])

      const removed = await callTool(bearer, 'form_blocked_senders_delete', { id: first.payload.id })

      expect(removed.payload).toEqual({ id: first.payload.id, deleted: true })
      expect(await harness.services.db.select().from(formBlockedSenders)).toHaveLength(0)
    })
  })

  describe('blocking the sender', () => {
    it('adds the normalised email answer to the block list', async () => {
      const form = await createForm()
      const submission = await submitted(form, answersFor(form, '  Alex@Example.COM '))
      const response = await markSpam(form, submission, { block_sender: true })
      const body = formSubmissionMarkedSpamSchema.parse(await response.json())

      expect(response.status).toBe(200)
      expect(body.blockedSender).toMatchObject({
        email: 'alex@example.com',
        sourceSubmissionId: submission.id,
      })
      expect(body.blockedSender?.createdBy).not.toBeNull()
    })

    it('refuses block_sender when the submission has no email answer for the current fields', async () => {
      const form = await createForm()
      const submission = await submitted(form, answersFor(form))
      // A new email field: the stored answer is for the field that went.
      const changed = await client.send('PATCH', `/v1/forms/${readString(form, 'id')}`, {
        body: {
          fields: [
            { label: 'Name', type: 'text', map_to: 'person.name', required: true },
            { label: 'Work email', type: 'email', map_to: 'person.email', required: true },
          ],
          create_deal: false,
        },
        cookie: acme.cookie,
      })

      expect(changed.status).toBe(200)

      const response = await markSpam(form, submission, { block_sender: true })
      const error = readRecord(readRecord(await response.json()).error)

      expect(response.status).toBe(422)
      expect(error.details).toEqual([
        { field: 'block_sender', message: 'The submission has no email answer' },
      ])
      expect(await read(form, readString(submission, 'id'))).toMatchObject({ status: 'accepted' })
    })

    it('holds a later submit from that address as blocked_sender with the usual 201, spam check off', async () => {
      const form = await createForm()
      const submission = await submitted(form, answersFor(form))

      await markSpam(form, submission, {
        delete_record_ids: submission.created_record_ids as string[],
        block_sender: true,
      })

      expect(await count(people)).toBe(0)

      const response = await submit(form, { answers: answersFor(form, 'ALEX@example.com') })
      const body = readRecord(await response.json())

      expect(response.status).toBe(201)
      expect(Object.keys(body).sort()).toEqual(['form_id', 'id', 'submitted_at', 'thank_you_message'])
      expect(await read(form, readString(body, 'id'))).toMatchObject({
        status: 'spam',
        spam_reason: 'blocked_sender',
        person_id: null,
        created_record_ids: [],
        action_log: [],
      })
      expect(await count(people)).toBe(0)

      // Another address still goes through.
      expect((await submitted(form, answersFor(form, 'sam@example.com'))).status).toBe('accepted')
    })

    it('holds a blocked address even when it passes the spam check', async () => {
      const form = await createForm({ require_spam_check: true })
      const added = await client.send('POST', '/v1/form-blocked-senders', {
        body: { email: 'alex@example.com' },
        cookie: acme.cookie,
      })

      expect(added.status).toBe(201)

      const tokenResponse = await client.send(
        'GET',
        `/v1/public/workspaces/${acme.workspaceId}/forms/${readString(form, 'id')}/token`,
      )
      const token = readString(await tokenResponse.json(), 'token')

      current += 5000

      const response = await submit(form, { answers: answersFor(form), token })

      expect(response.status).toBe(201)
      expect(await read(form, readString(await response.json(), 'id'))).toMatchObject({
        status: 'spam',
        spam_reason: 'blocked_sender',
      })
    })

    it('releases a blocked sender\'s submission as normal', async () => {
      const form = await createForm()

      await client.send('POST', '/v1/form-blocked-senders', {
        body: { email: 'alex@example.com' },
        cookie: acme.cookie,
      })

      const response = await submit(form, { answers: answersFor(form) })
      const id = readString(await response.json(), 'id')
      const released = await client.send(
        'POST',
        `/v1/forms/${readString(form, 'id')}/submissions/${id}/release`,
        { cookie: acme.cookie },
      )

      expect(released.status).toBe(200)
      expect(readRecord(await released.json())).toMatchObject({
        status: 'accepted',
        spam_reason: 'blocked_sender',
      })
      expect(await count(people)).toBe(1)
    })
  })

  describe('the block list', () => {
    it('adds, lists and removes addresses, and an address added twice is one row', async () => {
      const first = await client.send('POST', '/v1/form-blocked-senders', {
        body: { email: ' Spam@Example.com' },
        cookie: acme.cookie,
      })
      const created = formBlockedSenderSchema.parse(await first.json())

      expect(first.status).toBe(201)
      expect(created).toMatchObject({ email: 'spam@example.com', sourceSubmissionId: null })

      const again = await client.send('POST', '/v1/form-blocked-senders', {
        body: { email: 'spam@example.com' },
        cookie: acme.cookie,
      })

      expect(again.status).toBe(200)
      expect(formBlockedSenderSchema.parse(await again.json()).id).toBe(created.id)

      current += 1000
      await client.send('POST', '/v1/form-blocked-senders', {
        body: { email: 'bot@example.com' },
        cookie: acme.cookie,
      })

      const listed = await client.send('GET', '/v1/form-blocked-senders', { cookie: acme.cookie })
      const rows = readList(await listed.json())

      expect(listed.status).toBe(200)
      expect(rows.map((row) => row.email)).toEqual(['bot@example.com', 'spam@example.com'])

      const page = await client.send('GET', '/v1/form-blocked-senders?limit=1', { cookie: acme.cookie })
      const pageBody = readRecord(await page.json())

      expect(readList(pageBody)).toHaveLength(1)
      expect(pageBody.next_cursor).toEqual(expect.any(String))

      const removed = await client.send('DELETE', `/v1/form-blocked-senders/${created.id}`, {
        cookie: acme.cookie,
      })

      expect(removed.status).toBe(204)
      expect(
        (await client.send('DELETE', `/v1/form-blocked-senders/${created.id}`, { cookie: acme.cookie }))
          .status,
      ).toBe(404)
    })

    it('refuses something that is not one email address', async () => {
      for (const email of ['not an address', 'a@example.com, b@example.com', '   ']) {
        const response = await client.send('POST', '/v1/form-blocked-senders', {
          body: { email },
          cookie: acme.cookie,
        })

        expect(response.status, email).toBe(422)
      }
    })

    it('keeps one workspace\'s list from another', async () => {
      const added = await client.send('POST', '/v1/form-blocked-senders', {
        body: { email: 'spam@example.com' },
        cookie: acme.cookie,
      })
      const id = readString(await added.json(), 'id')
      const other = await client.owner('other@example.com')
      const listed = await client.send('GET', '/v1/form-blocked-senders', { cookie: other.cookie })

      expect(readList(await listed.json())).toEqual([])
      expect(
        (await client.send('DELETE', `/v1/form-blocked-senders/${id}`, { cookie: other.cookie })).status,
      ).toBe(404)
      expect(await harness.services.db.select().from(formBlockedSenders)).toHaveLength(1)

      // The other workspace's forms still take that address.
      const response = await client.send('POST', '/v1/forms', {
        body: { name: 'Other contact', fields: FIELDS },
        cookie: other.cookie,
      })
      const otherForm = readRecord(await response.json())
      const fields = (otherForm.fields as Record<string, unknown>[]).map((field) => readString(field, 'id'))
      const submittedOther = await client.send(
        'POST',
        `/v1/public/workspaces/${other.workspaceId}/forms/${readString(otherForm, 'slug')}/submit`,
        { body: { answers: { [fields[0] ?? '']: 'Spam', [fields[1] ?? '']: 'spam@example.com' } } },
      )
      const submissionId = readString(await submittedOther.json(), 'id')
      const stored = await client.send(
        'GET',
        `/v1/forms/${readString(otherForm, 'id')}/submissions/${submissionId}`,
        { cookie: other.cookie },
      )

      expect(readRecord(await stored.json())).toMatchObject({ status: 'accepted', spam_reason: null })
    })

    it('needs forms read to list and forms write to change the list', async () => {
      const reader = await key(['forms:read'])

      expect((await client.send('GET', '/v1/form-blocked-senders', { bearer: reader })).status).toBe(200)
      expect(
        (
          await client.send('POST', '/v1/form-blocked-senders', {
            body: { email: 'spam@example.com' },
            bearer: reader,
          })
        ).status,
      ).toBe(403)
      expect(
        (
          await client.send('POST', '/v1/form-blocked-senders', {
            body: { email: 'spam@example.com' },
            bearer: await key(['forms:write']),
          })
        ).status,
      ).toBe(201)
    })
  })
})
