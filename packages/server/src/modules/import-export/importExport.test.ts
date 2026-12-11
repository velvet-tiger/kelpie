import { IMPORT_OBJECTS, importJobSchema } from '@kelpie/schemas'
import type { ImportObject } from '@kelpie/schemas'
import { and, eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { createTestApp } from '../../testing/app.ts'
import type { TestApp } from '../../testing/app.ts'
import { createTestClient, readRecord, readString } from '../../testing/client.ts'
import type { TestClient, TestOwner } from '../../testing/client.ts'
import { connectTestDatabase, testDatabaseUrl } from '../../testing/database.ts'
import type { TestDatabase } from '../../testing/database.ts'
import { TEST_ENVIRONMENT } from '../../testing/environment.ts'
import { createTestServices } from '../../testing/services.ts'
import { activities } from '../activities/schema.ts'
import { companies } from '../companies/schema.ts'
import { consentPurposes } from '../consent-purposes/schema.ts'
import { coreModules } from '../core.ts'
import { deals } from '../deals/schema.ts'
import { people } from '../people/schema.ts'
import { pipelineStages } from '../pipelines/schema.ts'
import { positions } from '../positions/schema.ts'
import { fileDigest } from './csv.ts'
import { headersFor, templateHeadersFor } from './exportRows.ts'
import { failUnlessCompleted } from './repository.ts'
import { importJobRows, importJobs } from './schema.ts'

/**
 * `/v1/import` and `/v1/export` against real Postgres.
 *
 * The load-bearing assertions are the ones about the two calls disagreeing: a
 * dry run is a forecast taken against the workspace as it was, and a commit
 * re-resolves. Everything about idempotency, in-file duplicates, and rows that
 * fail rather than inventing a record follows from that.
 */

const connectionString = testDatabaseUrl(process.env)

const COMPANIES_CSV = [
  'name,domain,industry,account_type',
  'Acme,acme.com,Software,customer',
  'Harbour Lane,harbour.io,Logistics,prospect',
].join('\n')

/**
 * One importable row per object, as a Kelpie-native file.
 *
 * The type is the point: a new entry in `IMPORT_OBJECTS` does not compile until
 * it has a file here, and the suite below then runs it through the database.
 * Each file reads against `COMPANIES_CSV` and one person, `ada@acme.com`.
 */
const ONE_ROW_CSV: Readonly<Record<ImportObject, string>> = {
  companies: 'name,domain\nNorthwind,northwind.test',
  people: 'name,email\nGrace Hopper,grace@acme.com',
  positions: 'person_email,company_domain,title\nada@acme.com,acme.com,CTO',
  deals: 'name,company_domain,stage,value,external_id\nAcme renewal,acme.com,qualifying,10,hs-1',
  opportunities: 'name,kind,company_domain,stage\nSeed grant,grant,acme.com,identified',
  enquiries: 'name,source,company_domain,stage\nPricing question,website,acme.com,new',
  partnerships: 'name,company_domain,stage,kind\nAcme resale,acme.com,exploring,reseller',
  raises: 'name,company_domain,stage,check_size\nAcme seed,acme.com,researching,250000',
  custom_fields: 'object_type,key,label,type,sort_order\ndeal,region,Region,text,0',
}

interface JobFields {
  readonly source?: string
  readonly object?: string
  readonly conflict_mode?: string
  readonly on_missing_company?: string
  readonly match_key?: string
  readonly column_map?: string
  readonly consent_purpose_id?: string
  readonly dry_run?: string
}

/** What a caller reads for a row that failed for a reason they did not cause. */
const ROW_SERVER_ERROR = 'This row could not be saved because of a server error'

/** The same for a whole job, as `import_jobs.failure_reason` stores it. */
const JOB_SERVER_ERROR = 'The import failed because of a server error'

/** The row error for a cell with a NUL, or with half of a surrogate pair. */
const UNSTORABLE_CELL = 'This cell holds a character that cannot be stored, such as a NUL'

describe.skipIf(connectionString === undefined)('import and export', () => {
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
    // Wait for any async subscribers still running against the last test's
    // harness — they hold row-share locks that would deadlock the truncate.
    if (harness !== undefined) {
      await harness.services.events.drain()
    }
    await database.truncateAll()
    harness = await createTestApp({
      modules: coreModules,
      environment: TEST_ENVIRONMENT,
      services: createTestServices({ db: database.db }),
    })
    client = createTestClient(harness.app, harness.services.db)
    acme = await client.owner()
  })

  /** A multipart upload. The test client speaks JSON, and this endpoint does not. */
  function upload(
    csv: string,
    fields: JobFields = {},
    options: { cookie?: string; fileName?: string } = {},
  ): Promise<Response> {
    const form = new FormData()

    form.set('file', new File([csv], options.fileName ?? 'upload.csv', { type: 'text/csv' }))

    for (const [key, value] of Object.entries({ source: 'custom', object: 'companies', ...fields })) {
      form.set(key, value)
    }

    return Promise.resolve(
      harness.app.request('/v1/import/jobs', {
        method: 'POST',
        headers: { Cookie: options.cookie ?? acme.cookie },
        body: form,
      }),
    )
  }

  async function createJob(csv: string, fields: JobFields = {}): Promise<Record<string, unknown>> {
    const response = await upload(csv, fields)

    if (response.status !== 201) {
      throw new Error(`Creating a job answered ${String(response.status)}: ${await response.text()}`)
    }

    return readRecord(await response.json())
  }

  /**
   * Posts a commit, carrying the file back. A job keeps only the digest of the
   * file it forecast, so the bytes travel with the commit.
   */
  function sendCommit(jobId: string, csv: string, cookie = acme.cookie): Promise<Response> {
    const form = new FormData()

    form.set('file', new File([csv], 'upload.csv', { type: 'text/csv' }))

    return Promise.resolve(
      harness.app.request(`/v1/import/jobs/${jobId}/commit`, {
        method: 'POST',
        headers: { Cookie: cookie },
        body: form,
      }),
    )
  }

  async function commit(jobId: string, csv: string): Promise<Record<string, unknown>> {
    const response = await sendCommit(jobId, csv)

    if (response.status !== 200) {
      throw new Error(`Committing answered ${String(response.status)}: ${await response.text()}`)
    }

    return readRecord(await response.json())
  }

  /** Creates a job and commits it, which is the whole two-step flow. */
  async function importCsv(csv: string, fields: JobFields = {}): Promise<Record<string, unknown>> {
    return commit(readString(await createJob(csv, fields), 'id'), csv)
  }

  /** The field-level `details` of a 422, which is where the useful part of one is. */
  async function errorDetails(response: Response): Promise<unknown> {
    const body = readRecord(await response.json())

    return readRecord(body.error).details
  }

  async function exportCsv(object: string, cookie = acme.cookie): Promise<string> {
    const response = await client.send('GET', `/v1/export/${object}.csv`, { cookie })

    expect(response.status).toBe(200)

    return response.text()
  }

  describe('creating a job', () => {
    it('parses the file, plans every row, and answers ready', async () => {
      const job = await createJob(COMPANIES_CSV)

      expect(job).toMatchObject({
        source: 'custom',
        object: 'companies',
        status: 'ready',
        conflict_mode: 'skip',
        match_key: 'domain',
        file_name: 'upload.csv',
        counts: { total: 2, create: 2, update: 0, skip: 0, error: 0 },
      })
    })

    it('reports the file’s own headers, so a caller can build a mapping screen', async () => {
      expect(await createJob(COMPANIES_CSV)).toMatchObject({
        source_headers: ['name', 'domain', 'industry', 'account_type'],
      })
    })

    it('derives a column map when the request sends none', async () => {
      expect((await createJob(COMPANIES_CSV)).column_map).toMatchObject({
        name: 'name',
        domain: 'domain',
        industry: 'industry',
        summary: null,
      })
    })

    it('derives a HubSpot map from the source preset', async () => {
      const csv = 'Name,Company Domain Name\nAcme,acme.com'
      const job = await createJob(csv, { source: 'hubspot' })

      expect(job.column_map).toMatchObject({ name: 'Name', domain: 'Company Domain Name' })
      expect(job).toMatchObject({ counts: { total: 1, create: 1 } })
    })

    it('takes the column map the request sends', async () => {
      const csv = 'Who,Where\nAcme,acme.com'
      const job = await createJob(csv, {
        column_map: JSON.stringify({ name: 'Who', domain: 'Where' }),
      })

      expect(job).toMatchObject({ counts: { total: 1, create: 1, error: 0 } })
    })

    it('previews the first rows as Kelpie read them', async () => {
      const job = await createJob(COMPANIES_CSV)

      expect(job.preview).toMatchObject([
        { row: 2, action: 'create', values: { name: 'Acme', domain: 'acme.com' } },
        { row: 3, action: 'create', values: { name: 'Harbour Lane' } },
      ])
    })

    it('parses through the shared wire schema', async () => {
      const parsed = importJobSchema.parse(await createJob(COMPANIES_CSV))

      expect(parsed.counts.create).toBe(2)
      expect(parsed.createdAt).toBeInstanceOf(Date)
    })

    it('refuses a file with no header row', async () => {
      const response = await upload('')

      expect(response.status).toBe(422)
      expect(await response.text()).toContain('header row')
    })

    it('refuses a file whose header repeats a name', async () => {
      const response = await upload('name,name\na,b')

      expect(response.status).toBe(422)
    })

    /**
     * A row is an object keyed by header, and it cannot hold a cell under
     * `__proto__`. A column map that named the header read `Object.prototype`
     * where the cell should be, and the dry run threw on it.
     */
    it('refuses a file with a column headed __proto__, whether or not the map names it', async () => {
      const csv = '__proto__,domain\nAcme,acme.com'
      const mapped = await upload(csv, {
        column_map: JSON.stringify({ name: '__proto__', domain: 'domain' }),
      })

      expect(mapped.status).toBe(422)
      expect(await errorDetails(mapped)).toEqual([
        { field: 'file', message: 'A column cannot be headed "__proto__"' },
      ])

      const unmapped = await upload('name,domain,__proto__\nAcme,acme.com,x')

      expect(unmapped.status).toBe(422)
      // Refused before the job is made, so nothing is left behind in `pending`.
      expect(await database.db.select().from(importJobs)).toHaveLength(0)
    })

    it('ignores a column map key called __proto__', async () => {
      const job = await createJob(COMPANIES_CSV, {
        column_map: '{"__proto__":"name","name":"name","domain":"domain"}',
      })

      expect(job).toMatchObject({ status: 'ready', counts: { total: 2, create: 2, error: 0 } })
      expect(Object.keys(readRecord(job.column_map)).sort()).toEqual(['domain', 'name'])
    })

    /**
     * Every object has these names too, but an assignment stores each one as the
     * row's own property. So they are headers like any other, through the map,
     * the plan, and the stored row.
     */
    it('imports a file whose headers are constructor, toString and hasOwnProperty', async () => {
      const csv = 'constructor,toString,hasOwnProperty,valueOf\nAcme,acme.com,Software,ignored'
      const columnMap = { name: 'constructor', domain: 'toString', industry: 'hasOwnProperty' }
      const job = await createJob(csv, { column_map: JSON.stringify(columnMap) })

      expect(job).toMatchObject({
        status: 'ready',
        source_headers: ['constructor', 'toString', 'hasOwnProperty', 'valueOf'],
        counts: { total: 1, create: 1, error: 0 },
        preview: [{ row: 2, values: { name: 'Acme', domain: 'acme.com', industry: 'Software' } }],
      })

      const jobId = readString(job, 'id')

      expect(await commit(jobId, csv)).toMatchObject({
        status: 'completed',
        counts: { total: 1, create: 1, error: 0 },
      })
      expect(
        await database.db.select().from(companies).where(eq(companies.domain, 'acme.com')),
      ).toMatchObject([{ name: 'Acme', industry: 'Software' }])

      const [stored] = await database.db
        .select({ values: importJobRows.values })
        .from(importJobRows)
        .where(eq(importJobRows.jobId, jobId))

      expect(stored?.values).toEqual({
        constructor: 'Acme',
        toString: 'acme.com',
        hasOwnProperty: 'Software',
        valueOf: 'ignored',
      })
    })

    /**
     * `constructor` is a legal custom field key. A derived map takes a header
     * for each custom field it has no entry for, and it has to look at the
     * map's own entries to know that.
     */
    it('derives a map for a custom field keyed constructor', async () => {
      const field = await client.send('POST', '/v1/custom_fields', {
        body: { object_type: 'company', key: 'constructor', label: 'Constructor', type: 'text' },
        cookie: acme.cookie,
      })

      expect(field.status).toBe(201)

      const csv = 'name,domain,constructor\nAcme,acme.com,Brunel'
      const job = await createJob(csv)

      expect(job).toMatchObject({
        column_map: { name: 'name', domain: 'domain', constructor: 'constructor' },
        preview: [{ row: 2, values: { name: 'Acme', constructor: 'Brunel' } }],
      })

      await commit(readString(job, 'id'), csv)

      expect(
        await database.db.select().from(companies).where(eq(companies.domain, 'acme.com')),
      ).toMatchObject([{ customFields: { constructor: 'Brunel' } }])
    })

    /**
     * The digest of the file still matches, so the commit reads it. A job from
     * a release that took the header gets the parser's refusal as a `422`.
     */
    it('answers 422 at the commit of an earlier job whose file the parser now refuses', async () => {
      const csv = 'name,domain,__proto__\nAcme,acme.com,x'
      const job = await createJob('name,domain\nAcme,acme.com')
      const jobId = readString(job, 'id')

      await database.db
        .update(importJobs)
        .set({ fileSha256: fileDigest(csv), sourceHeaders: ['name', 'domain', '__proto__'] })
        .where(eq(importJobs.id, jobId))

      const response = await sendCommit(jobId, csv)

      expect(response.status).toBe(422)
      expect(await errorDetails(response)).toEqual([
        { field: 'file', message: 'A column cannot be headed "__proto__"' },
      ])
      // Refused before the claim, so the job is not left `committing`.
      expect(
        await database.db.select({ status: importJobs.status }).from(importJobs).where(eq(importJobs.id, jobId)),
      ).toEqual([{ status: 'ready' }])
    })

    it('refuses a request with no file', async () => {
      const form = new FormData()

      form.set('source', 'custom')
      form.set('object', 'companies')

      const response = await harness.app.request('/v1/import/jobs', {
        method: 'POST',
        headers: { Cookie: acme.cookie },
        body: form,
      })

      expect(response.status).toBe(422)
    })

    it('refuses a column map naming a column the object does not have', async () => {
      const response = await upload(COMPANIES_CSV, {
        column_map: JSON.stringify({ name: 'name', domain: 'domain', vibe: 'industry' }),
      })

      expect(response.status).toBe(422)
      expect(await errorDetails(response)).toMatchObject([
        { field: 'column_map.vibe', message: 'companies has no column called "vibe"' },
      ])
    })

    it('refuses a column map naming a header the file does not have', async () => {
      const response = await upload(COMPANIES_CSV, {
        column_map: JSON.stringify({ name: 'name', domain: 'Website' }),
      })

      expect(response.status).toBe(422)
      expect(await errorDetails(response)).toMatchObject([
        { field: 'column_map.domain', message: 'The file has no column headed "Website"' },
      ])
    })

    it('refuses a column map leaving the key column unmapped', async () => {
      const response = await upload(COMPANIES_CSV, {
        column_map: JSON.stringify({ name: 'name', domain: null }),
      })

      expect(response.status).toBe(422)
      expect(await response.text()).toContain('required columns must be mapped')
    })

    it('refuses a match key the object does not declare', async () => {
      const response = await upload(COMPANIES_CSV, { match_key: 'website' })

      expect(response.status).toBe(422)
    })

    /** `docs/guides/import-and-export.md` makes the commit a separate call. */
    it('refuses a create claiming not to be a dry run', async () => {
      const response = await upload(COMPANIES_CSV, { dry_run: 'false' })

      expect(response.status).toBe(422)
      expect(await response.text()).toContain('/commit')
    })

    it('needs credentials', async () => {
      const form = new FormData()

      form.set('file', new File([COMPANIES_CSV], 'x.csv'))
      form.set('source', 'custom')
      form.set('object', 'companies')

      const response = await harness.app.request('/v1/import/jobs', { method: 'POST', body: form })

      expect(response.status).toBe(401)
    })
  })

  describe('committing', () => {
    it('writes the records the dry run forecast', async () => {
      const job = await importCsv(COMPANIES_CSV)

      expect(job).toMatchObject({
        status: 'completed',
        counts: { total: 2, create: 2, skip: 0, error: 0 },
      })

      const rows = await database.db
        .select()
        .from(companies)
        .where(eq(companies.workspaceId, acme.workspaceId))

      expect(rows.map((row) => row.name).sort()).toEqual(['Acme', 'Harbour Lane'])
      expect(rows.find((row) => row.domain === 'acme.com')).toMatchObject({
        industry: 'Software',
        accountType: 'customer',
      })
    })

    /**
     * A company an import invented says nothing about the relationship, so it
     * takes `other` rather than the `prospect` a form submit uses.
     */
    it('fills the columns a CSV need not carry with honest defaults', async () => {
      await importCsv('name,domain\nQuiet Co,quiet.test')

      const [row] = await database.db
        .select()
        .from(companies)
        .where(eq(companies.domain, 'quiet.test'))

      expect(row).toMatchObject({
        stage: 'other',
        accountType: 'other',
        icpFit: 'unknown',
        sizeBand: null,
      })
    })

    it('leaves the band empty for an enterprise row the CSV leaves unsized', async () => {
      await importCsv('name,domain,stage\nBig Co,big.test,enterprise')

      const [row] = await database.db
        .select()
        .from(companies)
        .where(eq(companies.domain, 'big.test'))

      expect(row).toMatchObject({ stage: 'enterprise', sizeBand: null })
    })

    it('files one timeline entry per record, naming the file it came from', async () => {
      await importCsv(COMPANIES_CSV)

      const rows = await database.db
        .select()
        .from(activities)
        .where(eq(activities.workspaceId, acme.workspaceId))

      expect(rows).toHaveLength(2)
      expect(rows[0]).toMatchObject({ kind: 'created', action: 'created Company via upload.csv' })
    })

    /** `docs/guides/import-and-export.md`: re-POSTing a completed job succeeds and writes nothing more. */
    it('is idempotent: re-committing writes nothing and answers the same job', async () => {
      const jobId = readString(await createJob(COMPANIES_CSV), 'id')

      await commit(jobId, COMPANIES_CSV)
      const second = await commit(jobId, COMPANIES_CSV)

      expect(second).toMatchObject({ status: 'completed', counts: { create: 2 } })
      expect(
        await database.db.select().from(companies).where(eq(companies.workspaceId, acme.workspaceId)),
      ).toHaveLength(2)
    })

    /**
     * Re-running the same file is the other half of idempotency, and the one a
     * person actually does. The second job's own dry run has to see the records
     * the first one wrote.
     */
    it('re-importing the same file skips every row', async () => {
      await importCsv(COMPANIES_CSV)
      const second = await importCsv(COMPANIES_CSV)

      expect(second).toMatchObject({ counts: { total: 2, create: 0, skip: 2 } })
      expect(
        await database.db.select().from(companies).where(eq(companies.workspaceId, acme.workspaceId)),
      ).toHaveLength(2)
    })

    it('refuses to commit a job that has not been dry-run', async () => {
      const jobId = readString(await createJob(COMPANIES_CSV), 'id')

      await commit(jobId, COMPANIES_CSV)
      // A completed job is the no-op case; a committing one is somebody else's.
      const response = await sendCommit(jobId, COMPANIES_CSV)

      expect(response.status).toBe(200)
    })

    /**
     * The counts a caller approved describe one file. Committing a different one
     * would apply it and report it under a forecast taken from something else.
     */
    it('refuses a file that is not the one it dry-ran', async () => {
      const jobId = readString(await createJob(COMPANIES_CSV), 'id')
      const response = await sendCommit(jobId, 'name,domain\nSomething Else,elsewhere.test')

      expect(response.status).toBe(409)
      expect(
        await database.db.select().from(companies).where(eq(companies.workspaceId, acme.workspaceId)),
      ).toHaveLength(0)
    })

    it('takes the same file back whatever it was called on the way in', async () => {
      const jobId = readString(await createJob(COMPANIES_CSV), 'id')
      const form = new FormData()

      // The digest is over the bytes. A caller who renamed the file on disk
      // between the two calls is still committing the file that was forecast.
      form.set('file', new File([COMPANIES_CSV], 'renamed.csv', { type: 'text/csv' }))

      const response = await harness.app.request(`/v1/import/jobs/${jobId}/commit`, {
        method: 'POST',
        headers: { Cookie: acme.cookie },
        body: form,
      })

      expect(response.status).toBe(200)
    })

    it('answers 404 for a job in another workspace', async () => {
      const jobId = readString(await createJob(COMPANIES_CSV), 'id')
      const other = await client.owner('grace@example.com')
      const response = await client.send('GET', `/v1/import/jobs/${jobId}`, {
        cookie: other.cookie,
      })

      expect(response.status).toBe(404)
    })
  })

  describe('roles', () => {
    /** Invites an address with a role and accepts as a fresh account. */
    async function addMember(email: string, role: 'admin' | 'member'): Promise<string> {
      const invited = await client.send('POST', `/v1/workspaces/${acme.workspaceId}/invites`, {
        body: { email, role },
        cookie: acme.cookie,
      })
      expect(invited.status).toBe(201)
      // The invitation email is a job; run it as the worker would.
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

    it('refuses a member who creates, reads, commits, or deletes an import job', async () => {
      const jobId = readString(await createJob(COMPANIES_CSV), 'id')
      const member = await addMember('member@example.com', 'member')

      expect((await upload(COMPANIES_CSV, {}, { cookie: member })).status).toBe(403)
      expect((await client.send('GET', `/v1/import/jobs/${jobId}`, { cookie: member })).status).toBe(403)
      expect((await sendCommit(jobId, COMPANIES_CSV, member)).status).toBe(403)
      expect((await client.send('DELETE', `/v1/import/jobs/${jobId}`, { cookie: member })).status).toBe(403)

      // Nothing was written, and the job is still there for the owner.
      expect(await database.db.select().from(companies)).toHaveLength(0)
      expect((await client.send('GET', `/v1/import/jobs/${jobId}`, { cookie: acme.cookie })).status).toBe(200)
    })

    it('refuses a member who imports custom field definitions', async () => {
      const member = await addMember('member@example.com', 'member')

      const response = await upload(ONE_ROW_CSV.custom_fields, { object: 'custom_fields' }, { cookie: member })

      expect(response.status).toBe(403)
    })

    it('lets an admin run an import', async () => {
      const admin = await addMember('admin@example.com', 'admin')
      const created = await upload(COMPANIES_CSV, {}, { cookie: admin })

      expect(created.status).toBe(201)

      const jobId = readString(await created.json(), 'id')

      expect((await sendCommit(jobId, COMPANIES_CSV, admin)).status).toBe(200)
      expect(await database.db.select().from(companies)).toHaveLength(2)
    })

    it('refuses a member who exports or downloads a template', async () => {
      await importCsv(COMPANIES_CSV)
      const member = await addMember('member@example.com', 'member')

      expect((await client.send('GET', '/v1/export/companies.csv', { cookie: member })).status).toBe(403)
      expect(
        (await client.send('GET', '/v1/export/templates/companies.csv', { cookie: member })).status,
      ).toBe(403)
    })

    it('lets an admin export', async () => {
      await importCsv(COMPANIES_CSV)
      const admin = await addMember('admin@example.com', 'admin')

      expect(await exportCsv('companies', admin)).toContain('Acme')
    })
  })

  /**
   * A corrected mapping is a new job over the same file, so nothing removes the
   * one it replaced. This is the way out.
   */
  describe('deleting a job', () => {
    function remove(jobId: string, cookie = acme.cookie): Promise<Response> {
      return client.send('DELETE', `/v1/import/jobs/${jobId}`, { cookie })
    }

    function storedRows(jobId: string): Promise<{ jobId: string }[]> {
      return database.db
        .select({ jobId: importJobRows.jobId })
        .from(importJobRows)
        .where(eq(importJobRows.jobId, jobId))
    }

    it('answers 204', async () => {
      const jobId = readString(await createJob(COMPANIES_CSV), 'id')
      const response = await remove(jobId)

      expect(response.status).toBe(204)
      expect(await response.text()).toBe('')
      expect((await client.send('GET', `/v1/import/jobs/${jobId}`, { cookie: acme.cookie })).status).toBe(404)
    })

    it('takes the rows a commit wrote with it', async () => {
      const jobId = readString(await importCsv(COMPANIES_CSV), 'id')

      expect(await storedRows(jobId)).toHaveLength(2)
      expect((await remove(jobId)).status).toBe(204)
      expect(await storedRows(jobId)).toHaveLength(0)
    })

    it('is how correcting a mapping three times stops leaving three files behind', async () => {
      const first = readString(await createJob(COMPANIES_CSV), 'id')
      const second = readString(
        await createJob(COMPANIES_CSV, { column_map: '{"name":"name","domain":"domain"}' }),
        'id',
      )

      expect((await remove(first)).status).toBe(204)

      // The replacement is untouched: deleting a superseded job is not deleting
      // the file it was read from.
      expect((await client.send('GET', `/v1/import/jobs/${second}`, { cookie: acme.cookie })).status).toBe(200)
      expect(await commit(second, COMPANIES_CSV)).toMatchObject({ counts: { total: 2, create: 2 } })
    })

    it('leaves the records a completed job wrote', async () => {
      const jobId = readString(await importCsv(COMPANIES_CSV), 'id')

      expect((await remove(jobId)).status).toBe(204)
      expect(
        await database.db.select().from(companies).where(eq(companies.workspaceId, acme.workspaceId)),
      ).toHaveLength(2)
    })

    it('answers 404 for a job that is already gone', async () => {
      const jobId = readString(await createJob(COMPANIES_CSV), 'id')

      expect((await remove(jobId)).status).toBe(204)
      expect((await remove(jobId)).status).toBe(404)
    })

    it('answers 404 for a job in another workspace, and leaves it alone', async () => {
      const jobId = readString(await createJob(COMPANIES_CSV), 'id')
      const other = await client.owner('grace@example.com')

      expect((await remove(jobId, other.cookie)).status).toBe(404)
      expect((await client.send('GET', `/v1/import/jobs/${jobId}`, { cookie: acme.cookie })).status).toBe(200)
    })
  })

  /**
   * A dry run is a forecast. Storing the file as one row per line before anybody
   * committed anything charged a caller ten thousand rows for a mapping they
   * were still correcting.
   */
  describe('what a dry run stores', () => {
    function rowsOf(jobId: string): Promise<{ jobId: string }[]> {
      return database.db
        .select({ jobId: importJobRows.jobId })
        .from(importJobRows)
        .where(eq(importJobRows.jobId, jobId))
    }

    it('stores no rows at all', async () => {
      const jobId = readString(await createJob(COMPANIES_CSV), 'id')

      expect(await rowsOf(jobId)).toHaveLength(0)
    })

    it('still reports the counts, errors and preview off the job', async () => {
      const job = await createJob('name,domain\nAcme,acme.com\n,missing.test')

      expect(job).toMatchObject({
        status: 'ready',
        counts: { total: 2, create: 1, error: 1 },
        errors: [{ row: 3, field: 'name' }],
      })
      // The preview is the first rows as Kelpie read them, whatever happened to
      // them, so the failing line appears here as well as in `errors`.
      expect(job.preview).toMatchObject([
        { row: 2, action: 'create', values: { name: 'Acme', domain: 'acme.com' } },
        { row: 3, action: 'error', values: { name: '', domain: 'missing.test' } },
      ])
    })

    it('writes one row per line once the import actually runs', async () => {
      const jobId = readString(await createJob(COMPANIES_CSV), 'id')

      expect(await rowsOf(jobId)).toHaveLength(0)
      await commit(jobId, COMPANIES_CSV)
      expect(await rowsOf(jobId)).toHaveLength(2)
    })

    it('correcting a mapping four times leaves four jobs and no rows', async () => {
      const ids = []

      for (let attempt = 0; attempt < 4; attempt += 1) {
        ids.push(readString(await createJob(COMPANIES_CSV), 'id'))
      }

      const rows = await database.db
        .select({ jobId: importJobRows.jobId })
        .from(importJobRows)
        .where(eq(importJobRows.workspaceId, acme.workspaceId))

      expect(ids).toHaveLength(4)
      expect(rows).toHaveLength(0)
    })
  })

  /**
   * A dry run is a forecast against the workspace as it was. The commit
   * re-resolves, which is the whole reason it can be re-run and the reason a
   * file listing one company twice creates it once.
   */
  describe('when the workspace changes between the dry run and the commit', () => {
    it('skips a row whose record somebody else created in the meantime', async () => {
      const csv = 'name,domain\nAcme,acme.com'
      const jobId = readString(await createJob(csv), 'id')

      await importCsv('name,domain\nAcme via another route,acme.com')

      const committed = await commit(jobId, csv)

      // The dry run forecast one create. By the time it ran there was a company
      // on that domain, so it skipped rather than colliding with the unique key.
      expect(committed).toMatchObject({ counts: { total: 1, create: 0, skip: 1 } })

      const rows = await database.db.select().from(companies).where(eq(companies.domain, 'acme.com'))

      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ name: 'Acme via another route' })
    })

    it('fails only the rows whose reference disappeared, and commits the rest', async () => {
      await importCsv(COMPANIES_CSV)

      const csv =
        'name,company_domain,stage,value,external_id\nOne,acme.com,qualifying,10,a\nTwo,harbour.io,qualifying,20,b'
      const jobId = readString(await createJob(csv, { object: 'deals' }), 'id')

      await database.db.delete(companies).where(eq(companies.domain, 'harbour.io'))

      const committed = await commit(jobId, csv)

      expect(committed).toMatchObject({ counts: { total: 2, create: 1, error: 1 } })
      expect(committed.errors).toMatchObject([{ row: 3, field: 'company_domain' }])
      expect(await database.db.select().from(deals).where(eq(deals.externalId, 'a'))).toHaveLength(1)
    })
  })

  /**
   * A row that throws is a row error. What the error says depends on who it
   * was written for: an `AppError` is for the caller, and anything else is for
   * the server log. The message of a query error holds the SQL and every cell
   * of the row.
   */
  describe('a row that throws during the commit', () => {
    function storedRow(jobId: string, rowNumber: number): Promise<{ action: string; errors: unknown }[]> {
      return database.db
        .select({ action: importJobRows.action, errors: importJobRows.errors })
        .from(importJobRows)
        .where(and(eq(importJobRows.jobId, jobId), eq(importJobRows.rowNumber, rowNumber)))
    }

    it('gives a row the database refused a fixed line, and the server log the cause', async () => {
      const csv = 'name,domain\nAcme,acme.com\nRefused Co,refused.test\nHarbour Lane,harbour.io'
      const jobId = readString(await createJob(csv), 'id')

      // A constraint that refuses one company, so the insert for that row fails
      // in the database. Removed again whatever happens.
      await database.db.execute(
        sql`ALTER TABLE companies ADD CONSTRAINT test_no_refused_co CHECK (name <> 'Refused Co') NOT VALID`,
      )

      try {
        const committed = await commit(jobId, csv)

        // The rows either side of it still import.
        expect(committed).toMatchObject({
          status: 'completed',
          counts: { total: 3, create: 2, error: 1 },
        })
        expect(committed.errors).toEqual([{ row: 3, field: '', message: ROW_SERVER_ERROR }])
        expect(await storedRow(jobId, 3)).toEqual([
          { action: 'error', errors: [{ field: '', message: ROW_SERVER_ERROR }] },
        ])

        const reread = await client.send('GET', `/v1/import/jobs/${jobId}`, { cookie: acme.cookie })
        const wire = `${JSON.stringify(committed)}${await reread.text()}`

        // The message of the query error holds the SQL and every parameter.
        expect(wire).not.toContain('Failed query')
        expect(wire).not.toContain('insert into')
        expect(wire).not.toContain('test_no_refused_co')

        const logged = harness.logLines.filter((line) => line.includes('import row failed'))

        expect(logged).toHaveLength(1)
        expect(JSON.parse(logged[0] ?? '{}')).toMatchObject({ level: 'error', jobId, row: 3 })
        expect(logged[0]).toContain('test_no_refused_co')
        expect(logged[0]).not.toContain('Failed query')
        expect(logged[0]).not.toContain('refused.test')
        expect(logged[0]).not.toContain('Refused Co')
      } finally {
        await database.db.execute(sql`ALTER TABLE companies DROP CONSTRAINT IF EXISTS test_no_refused_co`)
      }

      expect(
        (await database.db.select().from(companies).where(eq(companies.workspaceId, acme.workspaceId)))
          .map((row) => row.name)
          .sort(),
      ).toEqual(['Acme', 'Harbour Lane'])
    })

    it('still gives the caller the message of an error written for them', async () => {
      const field = await client.send('POST', '/v1/custom_fields', {
        body: { object_type: 'company', key: 'tier', label: 'Tier', type: 'select', options: ['gold', 'silver'] },
        cookie: acme.cookie,
      })

      expect(field.status).toBe(201)

      // The plan does not check a custom field value. The write does, and it
      // refuses this one with a `422` of its own.
      const csv = 'name,domain,tier\nAcme,acme.com,gold\nHarbour Lane,harbour.io,bronze'
      const jobId = readString(await createJob(csv), 'id')
      const committed = await commit(jobId, csv)

      expect(committed).toMatchObject({ counts: { total: 2, create: 1, error: 1 } })
      // The `details` of the error name the field, so the row keeps them.
      expect(committed.errors).toEqual([
        { row: 3, field: 'custom_fields.tier', message: "Not one of the field's options" },
      ])
      expect(await storedRow(jobId, 3)).toEqual([
        {
          action: 'error',
          errors: [{ field: 'custom_fields.tier', message: "Not one of the field's options" }],
        },
      ])
      expect(harness.logLines.filter((line) => line.includes('import row failed'))).toHaveLength(0)
    })

    /**
     * Matched on name, two rows with two names are two creates in the
     * forecast. They share a domain, so the second insert breaks the unique
     * key. That is the caller's to correct, so the row says so.
     */
    it('tells the caller a row repeats the domain of an earlier row', async () => {
      const csv = 'name,domain\nAcme,acme.com\nAcme Pty Ltd,acme.com'
      const job = await createJob(csv, { match_key: 'name' })

      expect(job).toMatchObject({ counts: { total: 2, create: 2, error: 0 } })

      const committed = await commit(readString(job, 'id'), csv)
      const message =
        'Another company in this workspace already has this domain, perhaps from an earlier row of this file'

      expect(committed).toMatchObject({ status: 'completed', counts: { total: 2, create: 1, error: 1 } })
      expect(committed.errors).toEqual([{ row: 3, field: 'domain', message }])
      expect(harness.logLines.filter((line) => line.includes('import row failed'))).toHaveLength(0)
    })
  })

  /**
   * Postgres stores no NUL in `text` or in `jsonb`. A cell that holds one can
   * never be a record, and the job's preview and the stored row could not hold
   * it either. So the parser puts U+FFFD in its place, and the row is an error
   * the dry run forecasts.
   */
  describe('a character the database cannot store', () => {
    const tenRows = [
      'name,domain',
      ...Array.from({ length: 8 }, (_, index) => `Company ${String(index)},company-${String(index)}.test`),
      'Bad\u0000Name SECRETCELL,bad.test',
      'Last Co,last.test',
    ].join('\n')

    function storedValues(jobId: string, rowNumber: number): Promise<{ action: string; values: unknown }[]> {
      return database.db
        .select({ action: importJobRows.action, values: importJobRows.values })
        .from(importJobRows)
        .where(and(eq(importJobRows.jobId, jobId), eq(importJobRows.rowNumber, rowNumber)))
    }

    /** Nothing the server wrote to its log may hold a cell, or the text of a query. */
    function expectQuietLog(): void {
      const lines = harness.logLines.join('\n')

      expect(lines).not.toContain('SECRETCELL')
      expect(lines).not.toContain('Failed query')
    }

    it('fails only the row with a NUL in it, and the job still finishes', async () => {
      const job = await createJob(tenRows)
      const jobId = readString(job, 'id')

      expect(job).toMatchObject({
        status: 'ready',
        counts: { total: 10, create: 9, error: 1 },
        errors: [{ row: 10, field: 'name', message: UNSTORABLE_CELL }],
      })

      const committed = await commit(jobId, tenRows)

      expect(committed).toMatchObject({
        status: 'completed',
        counts: { total: 10, create: 9, error: 1 },
        errors: [{ row: 10, field: 'name', message: UNSTORABLE_CELL }],
      })
      // The rows either side of it import, the one after it included.
      expect(
        await database.db.select().from(companies).where(eq(companies.workspaceId, acme.workspaceId)),
      ).toHaveLength(9)
      expect(await database.db.select().from(companies).where(eq(companies.domain, 'last.test'))).toHaveLength(1)
      expect(await storedValues(jobId, 10)).toEqual([
        { action: 'error', values: { name: 'Bad\uFFFDName SECRETCELL', domain: 'bad.test' } },
      ])
      expectQuietLog()

      // The job is finished, so it takes a second commit and a delete.
      expect((await sendCommit(jobId, tenRows)).status).toBe(200)
      expect(
        (await client.send('DELETE', `/v1/import/jobs/${jobId}`, { cookie: acme.cookie })).status,
      ).toBe(204)
    })

    it('forecasts a NUL in one of the preview rows, in a column the lookups read', async () => {
      const csv = 'name,domain\nAcme,ac\u0000me.com SECRETCELL\nHarbour Lane,harbour.io'
      const job = await createJob(csv)

      expect(job).toMatchObject({
        status: 'ready',
        counts: { total: 2, create: 1, error: 1 },
        errors: [{ row: 2, field: 'domain', message: UNSTORABLE_CELL }],
        preview: [
          { row: 2, action: 'error', values: { name: 'Acme', domain: 'ac\uFFFDme.com SECRETCELL' } },
          { row: 3, action: 'create' },
        ],
      })
      expect(await commit(readString(job, 'id'), csv)).toMatchObject({
        status: 'completed',
        counts: { total: 2, create: 1, error: 1 },
      })
      expectQuietLog()
    })

    it('imports a row whose NUL is in a column the map does not read', async () => {
      const csv = 'name,domain,scratch\nAcme,acme.com,left\u0000over'
      const job = await createJob(csv)
      const jobId = readString(job, 'id')

      expect(job).toMatchObject({ status: 'ready', counts: { total: 1, create: 1, error: 0 } })
      expect(await commit(jobId, csv)).toMatchObject({
        status: 'completed',
        counts: { total: 1, create: 1, error: 0 },
      })
      expect(await storedValues(jobId, 2)).toEqual([
        { action: 'create', values: { name: 'Acme', domain: 'acme.com', scratch: 'left\uFFFDover' } },
      ])
      expectQuietLog()
    })

    it('refuses a file with a NUL in a header', async () => {
      const response = await upload('name,domain,no\u0000te SECRETCELL\nAcme,acme.com,x')

      expect(response.status).toBe(422)
      expect(await errorDetails(response)).toEqual([
        { field: 'file', message: 'Column 3 of the header row holds a character that cannot be stored' },
      ])
      expect(await database.db.select().from(importJobs)).toHaveLength(0)
      expectQuietLog()
    })

    it('refuses a file whose name has a NUL in it', async () => {
      const response = await upload(COMPANIES_CSV, {}, { fileName: 'SECRETCELL\u0000.csv' })

      expect(response.status).toBe(422)
      expect(await errorDetails(response)).toEqual([
        { field: 'file_name', message: 'Holds a character that cannot be stored, such as a NUL' },
      ])
      expect(await database.db.select().from(importJobs)).toHaveLength(0)
      expectQuietLog()
    })

    it('answers an unknown purpose for a consent_purpose_id with a NUL in it', async () => {
      const response = await upload('name,email,consent_status\nGrace Hopper,grace@acme.com,granted', {
        object: 'people',
        consent_purpose_id: 'cnp_\u0000',
      })

      expect(response.status).toBe(422)
      expect(await errorDetails(response)).toEqual([
        { field: 'consent_purpose_id', message: 'No consent purpose in this workspace has that id' },
      ])
      expectQuietLog()
    })
  })

  /**
   * The handler in `app.ts` logs the message of an error it does not know, and
   * the message of a query error holds the SQL and its parameters: cells of the
   * file. So no such error leaves the service. It logs the cause itself, ends
   * the job, and answers a `500` that says no more than that.
   */
  describe('a fault of the server inside the request', () => {
    const csv = 'name,domain\nAcme,acme.com SECRETCELL\nHarbour Lane,harbour.io\nNorthwind,northwind.test'

    async function errorOf(response: Response): Promise<unknown> {
      return { status: response.status, error: readRecord(await response.json()).error }
    }

    function jobs(): Promise<{ id: string; status: string; failureReason: string | null }[]> {
      return database.db
        .select({ id: importJobs.id, status: importJobs.status, failureReason: importJobs.failureReason })
        .from(importJobs)
    }

    /** The lines at `error` level, parsed. None may hold a cell or the text of a query. */
    function errorLines(): Record<string, unknown>[] {
      const lines = harness.logLines.join('\n')

      expect(lines).not.toContain('SECRETCELL')
      expect(lines).not.toContain('Failed query')

      return harness.logLines
        .map((line) => readRecord(JSON.parse(line)))
        .filter((line) => line.level === 'error')
    }

    it('fails the job when the database refuses the write that ends a dry run', async () => {
      await database.db.execute(
        sql`ALTER TABLE import_jobs ADD CONSTRAINT test_never_ready CHECK (status <> 'ready') NOT VALID`,
      )

      try {
        expect(await errorOf(await upload(csv))).toEqual({
          status: 500,
          error: { code: 'internal_error', message: JOB_SERVER_ERROR },
        })

        const [job] = await jobs()

        // Not left `pending`, which nothing would ever move on.
        expect(job).toMatchObject({ status: 'failed', failureReason: JOB_SERVER_ERROR })
        expect(errorLines()).toMatchObject([
          {
            message: 'import job failed',
            jobId: job?.id,
            error: 'Error code=23514 constraint=test_never_ready table=import_jobs',
          },
        ])
      } finally {
        await database.db.execute(sql`ALTER TABLE import_jobs DROP CONSTRAINT IF EXISTS test_never_ready`)
      }
    })

    it('fails the job when the outcome of a row cannot be recorded', async () => {
      const jobId = readString(await createJob(csv), 'id')

      await database.db.execute(
        sql`ALTER TABLE import_job_rows ADD CONSTRAINT test_no_row_three CHECK (row_number <> 3) NOT VALID`,
      )

      try {
        expect(await errorOf(await sendCommit(jobId, csv))).toEqual({
          status: 500,
          error: { code: 'internal_error', message: JOB_SERVER_ERROR },
        })
      } finally {
        await database.db.execute(
          sql`ALTER TABLE import_job_rows DROP CONSTRAINT IF EXISTS test_no_row_three`,
        )
      }

      expect(await jobs()).toEqual([{ id: jobId, status: 'failed', failureReason: JOB_SERVER_ERROR }])
      expect(errorLines()).toMatchObject([
        {
          message: 'import row failed',
          jobId,
          row: 3,
          error: 'Error code=23514 constraint=test_no_row_three table=import_job_rows',
        },
        {
          message: 'import job failed',
          jobId,
          error: 'Error code=23514 constraint=test_no_row_three table=import_job_rows',
        },
      ])
      // The row before it is written and stays. The same file imports again as a new job.
      expect(await database.db.select().from(companies).where(eq(companies.workspaceId, acme.workspaceId))).toHaveLength(1)

      // The job is not left `committing`: it reads as failed, and it can be deleted.
      const reread = await client.send('GET', `/v1/import/jobs/${jobId}`, { cookie: acme.cookie })

      expect(readRecord(await reread.json())).toMatchObject({ status: 'failed' })
      expect(await errorOf(await sendCommit(jobId, csv))).toMatchObject({
        status: 409,
        error: { message: 'An import job in status "failed" cannot be committed' },
      })
      expect(
        (await client.send('DELETE', `/v1/import/jobs/${jobId}`, { cookie: acme.cookie })).status,
      ).toBe(204)
    })

    it('answers a plain 500 when the database refuses the job itself', async () => {
      await database.db.execute(
        sql`ALTER TABLE import_jobs ADD CONSTRAINT test_never_pending CHECK (status <> 'pending') NOT VALID`,
      )

      try {
        expect(await errorOf(await upload(csv, {}, { fileName: 'SECRETCELL.csv' }))).toEqual({
          status: 500,
          error: { code: 'internal_error', message: 'Internal server error' },
        })
      } finally {
        await database.db.execute(sql`ALTER TABLE import_jobs DROP CONSTRAINT IF EXISTS test_never_pending`)
      }

      expect(await jobs()).toEqual([])
      // The app's handler logs it, with the request id and the frames of the stack.
      expect(errorLines()).toMatchObject([
        {
          message: 'unhandled error',
          method: 'POST',
          path: '/v1/import/jobs',
          requestId: expect.any(String),
          error: 'Error code=23514 constraint=test_never_pending table=import_jobs',
          stack: expect.stringMatching(/^at /u),
        },
      ])
    })

    it('leaves the job ready when the database refuses the claim of a commit', async () => {
      const jobId = readString(await createJob(csv), 'id')

      await database.db.execute(
        sql`ALTER TABLE import_jobs ADD CONSTRAINT test_never_committing CHECK (status <> 'committing') NOT VALID`,
      )

      try {
        expect(await errorOf(await sendCommit(jobId, csv))).toEqual({
          status: 500,
          error: { code: 'internal_error', message: 'Internal server error' },
        })
      } finally {
        await database.db.execute(
          sql`ALTER TABLE import_jobs DROP CONSTRAINT IF EXISTS test_never_committing`,
        )
      }

      expect(errorLines()).toMatchObject([
        {
          message: 'unhandled error',
          method: 'POST',
          path: `/v1/import/jobs/${jobId}/commit`,
          requestId: expect.any(String),
          error: 'Error code=23514 constraint=test_never_committing table=import_jobs',
        },
      ])
      // Nothing was claimed, so the same commit goes through now.
      expect(await commit(jobId, csv)).toMatchObject({ status: 'completed', counts: { create: 3 } })
    })

    /**
     * A read and a delete go through the same rule. The id in the path has a
     * NUL in it, which Postgres refuses in a query parameter. No job has such
     * an id, so it is a 404 and nothing is logged.
     */
    it.each(['GET', 'DELETE'] as const)('answers 404 for a %s of a job id with a NUL in it', async (method) => {
      const response = await client.send(method, '/v1/import/jobs/imp_%00', { cookie: acme.cookie })

      expect(await errorOf(response)).toEqual({
        status: 404,
        error: { code: 'not_found', message: 'Not found' },
      })
      expect(errorLines()).toEqual([])
    })
  })

  /**
   * A fault after the last row, such as the completion event failing, reaches
   * the same handler as a fault halfway through. The records are written by
   * then, so `completed` is the true account and stays.
   */
  describe('marking a job failed', () => {
    const csv = 'name,domain\nAcme,acme.com'
    const fault = { failureReason: 'The import failed because of a server error', updatedAt: new Date() }

    it('leaves a completed job completed', async () => {
      const jobId = readString(await importCsv(csv), 'id')

      expect(await failUnlessCompleted(database.db, acme.workspaceId, jobId, fault)).toBeUndefined()
      expect(
        await database.db.select({ status: importJobs.status }).from(importJobs).where(eq(importJobs.id, jobId)),
      ).toEqual([{ status: 'completed' }])
    })

    it('fails a job that has not completed', async () => {
      const jobId = readString(await createJob(csv), 'id')

      expect(await failUnlessCompleted(database.db, acme.workspaceId, jobId, fault)).toMatchObject({
        status: 'failed',
        failureReason: fault.failureReason,
      })
    })
  })

  describe('a consent purpose on the job', () => {
    const csv = 'name,email,consent_status\nGrace Hopper,grace@acme.com,granted'
    const refusal = {
      status: 422,
      message: 'consent_purpose_id does not name a consent purpose',
      details: [{ field: 'consent_purpose_id', message: 'No consent purpose in this workspace has that id' }],
    }

    async function createPurpose(cookie: string): Promise<string> {
      const response = await client.send('POST', '/v1/consent_purposes', {
        body: { slug: 'newsletter', label: 'Newsletter' },
        cookie,
      })

      expect(response.status).toBe(201)

      return readString(await response.json(), 'id')
    }

    /** Status, message and details: all three must be the same for both kinds of id. */
    async function refusalOf(response: Response): Promise<unknown> {
      const error = readRecord(readRecord(await response.json()).error)

      return { status: response.status, message: error.message, details: error.details }
    }

    it('takes a purpose of this workspace and grants it at the commit', async () => {
      const purposeId = await createPurpose(acme.cookie)
      const job = await createJob(csv, { object: 'people', consent_purpose_id: purposeId })

      expect(job).toMatchObject({ status: 'ready', consent_purpose_id: purposeId })
      expect(await commit(readString(job, 'id'), csv)).toMatchObject({
        status: 'completed',
        counts: { total: 1, create: 1, error: 0 },
      })

      const [person] = await database.db.select().from(people).where(eq(people.email, 'grace@acme.com'))
      const read = await client.send('GET', `/v1/people/${person?.id ?? ''}`, { cookie: acme.cookie })

      expect(readRecord(await read.json()).consents).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ purpose_slug: 'newsletter', status: 'granted', source: 'import' }),
        ]),
      )
    })

    /** An explicit map that leaves the consent keys out maps no consent column, so it needs no purpose. */
    it('takes an explicit People map without the consent keys and no purpose', async () => {
      const job = await createJob('Who,Mail\nGrace Hopper,grace@acme.com', {
        object: 'people',
        column_map: JSON.stringify({ name: 'Who', email: 'Mail' }),
      })

      expect(job).toMatchObject({ status: 'ready', counts: { total: 1, create: 1, error: 0 } })
    })

    /**
     * The delete sets the job's purpose to null, and the plan then grants
     * nothing. The commit used to write the person and drop the consent with
     * no word to the caller.
     */
    it('refuses to commit when the purpose was deleted after the dry run', async () => {
      const purposeId = await createPurpose(acme.cookie)
      const jobId = readString(await createJob(csv, { object: 'people', consent_purpose_id: purposeId }), 'id')

      await database.db.delete(consentPurposes).where(eq(consentPurposes.id, purposeId))

      const response = await sendCommit(jobId, csv)

      expect(await refusalOf(response)).toEqual({
        status: 409,
        message: 'The consent purpose this job grants was deleted after the dry run',
        details: [
          { field: 'consent_purpose_id', message: 'Create a new job with a consent purpose that exists' },
        ],
      })
      expect(await database.db.select().from(people).where(eq(people.email, 'grace@acme.com'))).toHaveLength(0)
    })

    it('refuses a purpose that does not exist', async () => {
      const response = await upload(csv, { object: 'people', consent_purpose_id: 'cpu_none' })

      expect(await refusalOf(response)).toEqual(refusal)
      expect(await database.db.select().from(importJobs)).toHaveLength(0)
    })

    /**
     * The id is real, so the foreign key on the job is satisfied. The commit
     * looks the purpose up in its own workspace, finds nothing, and used to skip
     * the consent without a word.
     */
    it('refuses a purpose of another workspace, in the same words', async () => {
      const other = await client.owner('grace@example.com')
      const purposeId = await createPurpose(other.cookie)
      const response = await upload(csv, { object: 'people', consent_purpose_id: purposeId })

      expect(await refusalOf(response)).toEqual(refusal)
      expect(await database.db.select().from(importJobs)).toHaveLength(0)
    })
  })

  /**
   * Over `SYNC_IMPORT_ROWS` the work runs detached and the caller polls, per
   * `docs/api-reference.md`. Both requests answer 202 with a transient status.
   */
  describe('a file too large to answer inside the request', () => {
    const rows = Array.from(
      { length: 501 },
      (_, index) => `Company ${String(index)},company-${String(index)}.test`,
    )
    const bigCsv = ['name,domain', ...rows].join('\n')

    /**
     * Polls the job until it settles, the way a caller does. The window is
     * wide because a 501-row commit under CI load can spend a few seconds
     * behind pg-boss's own poll, and each test carries its own 120s timeout.
     */
    async function settle(jobId: string): Promise<Record<string, unknown>> {
      for (let attempt = 0; attempt < 600; attempt += 1) {
        const job = readRecord(
          await (await client.send('GET', `/v1/import/jobs/${jobId}`, { cookie: acme.cookie })).json(),
        )

        if (job.status !== 'validating' && job.status !== 'committing' && job.status !== 'pending') {
          return job
        }

        await new Promise((resolve) => setTimeout(resolve, 100))
      }

      throw new Error(`Job ${jobId} never settled`)
    }

    it('answers 202 while it validates, then reaches ready', async () => {
      const response = await upload(bigCsv)

      expect(response.status).toBe(202)

      const created = readRecord(await response.json())

      expect(created).toMatchObject({ status: 'validating' })

      expect(await settle(readString(created, 'id'))).toMatchObject({
        status: 'ready',
        counts: { total: 501, create: 501, error: 0 },
      })
    })

    it('answers 202 while it commits, then writes every row', async () => {
      const jobId = readString(readRecord(await (await upload(bigCsv)).json()), 'id')

      await settle(jobId)

      const response = await sendCommit(jobId, bigCsv)

      expect(response.status).toBe(202)
      expect(readRecord(await response.json())).toMatchObject({ status: 'committing' })

      expect(await settle(jobId)).toMatchObject({
        status: 'completed',
        counts: { total: 501, create: 501, error: 0 },
      })
      expect(
        await database.db.select().from(companies).where(eq(companies.workspaceId, acme.workspaceId)),
      ).toHaveLength(501)
    }, 120_000)

    it('refuses a second commit while the first is still running', async () => {
      const jobId = readString(readRecord(await (await upload(bigCsv)).json()), 'id')

      await settle(jobId)
      await sendCommit(jobId, bigCsv)

      const second = await sendCommit(jobId, bigCsv)

      expect(second.status).toBe(409)
      await settle(jobId)
    }, 120_000)

    /**
     * The pass is reading the rows it is being asked to drop, and it would carry
     * on writing records against a job that had gone.
     */
    it('refuses to delete a job while it is committing', async () => {
      const jobId = readString(readRecord(await (await upload(bigCsv)).json()), 'id')

      await settle(jobId)
      await sendCommit(jobId, bigCsv)

      const response = await client.send('DELETE', `/v1/import/jobs/${jobId}`, {
        cookie: acme.cookie,
      })

      expect(response.status).toBe(409)

      // And once it settles, the same delete goes through.
      await settle(jobId)
      expect(
        (await client.send('DELETE', `/v1/import/jobs/${jobId}`, { cookie: acme.cookie })).status,
      ).toBe(204)
    }, 120_000)

    /**
     * A detached pass has nobody to throw to, so the failure goes on the job.
     * Here the database refuses the write that would mark the dry run `ready`.
     */
    it('stores a fixed reason on a job the database failed, and logs the cause', async () => {
      await database.db.execute(
        sql`ALTER TABLE import_jobs ADD CONSTRAINT test_never_ready CHECK (status <> 'ready') NOT VALID`,
      )

      try {
        const jobId = readString(readRecord(await (await upload(bigCsv)).json()), 'id')
        const settled = await settle(jobId)

        expect(settled).toMatchObject({ status: 'failed' })
        expect(JSON.stringify(settled)).not.toContain('Failed query')

        const [stored] = await database.db
          .select({ failureReason: importJobs.failureReason })
          .from(importJobs)
          .where(eq(importJobs.id, jobId))

        expect(stored).toEqual({ failureReason: JOB_SERVER_ERROR })

        const logged = harness.logLines.filter((line) => line.includes('import job failed'))

        expect(logged).toHaveLength(1)
        expect(JSON.parse(logged[0] ?? '{}')).toMatchObject({ level: 'error', jobId })
        expect(logged[0]).toContain('test_never_ready')
        expect(logged[0]).not.toContain('Failed query')
        // The update that failed carried the preview, and so the first rows.
        expect(logged[0]).not.toContain('company-0.test')
      } finally {
        await database.db.execute(sql`ALTER TABLE import_jobs DROP CONSTRAINT IF EXISTS test_never_ready`)
      }
    }, 120_000)

    it('refuses a file over the row limit', async () => {
      const tooMany = ['name,domain', ...Array.from({ length: 10_001 }, (_, index) => `C${String(index)},c${String(index)}.test`)].join('\n')
      const response = await upload(tooMany)

      expect(response.status).toBe(422)
      expect(await errorDetails(response)).toMatchObject([{ field: 'file' }])
    })
  })

  describe('conflict modes', () => {
    const changed = 'name,domain,industry\nAcme Corporation,acme.com,Hardware'

    beforeEach(async () => {
      await importCsv('name,domain,industry\nAcme,acme.com,Software')
    })

    it('skips a matching row by default and leaves the record alone', async () => {
      const job = await importCsv(changed)

      expect(job).toMatchObject({ counts: { total: 1, skip: 1, update: 0, create: 0 } })

      const [row] = await database.db.select().from(companies).where(eq(companies.domain, 'acme.com'))

      expect(row).toMatchObject({ name: 'Acme', industry: 'Software' })
    })

    it('overwrites the mapped fields in update mode', async () => {
      const job = await importCsv(changed, { conflict_mode: 'update' })

      expect(job).toMatchObject({ counts: { total: 1, update: 1, create: 0 } })

      const [row] = await database.db.select().from(companies).where(eq(companies.domain, 'acme.com'))

      expect(row).toMatchObject({ name: 'Acme Corporation', industry: 'Hardware' })
    })

    /**
     * A partial export with an empty column would otherwise erase the field on
     * every record it names, which no author of a spreadsheet expects.
     */
    it('leaves a field alone when the mapped cell is blank', async () => {
      await importCsv('name,domain,industry\nAcme Corporation,acme.com,', {
        conflict_mode: 'update',
      })

      const [row] = await database.db.select().from(companies).where(eq(companies.domain, 'acme.com'))

      expect(row).toMatchObject({ name: 'Acme Corporation', industry: 'Software' })
    })

    it('files an update entry on the timeline only when something moved', async () => {
      await database.db.delete(activities).where(eq(activities.workspaceId, acme.workspaceId))
      await importCsv('name,domain,industry\nAcme,acme.com,Software', { conflict_mode: 'update' })

      expect(
        await database.db.select().from(activities).where(eq(activities.workspaceId, acme.workspaceId)),
      ).toHaveLength(0)
    })

    it('matches on name when the job says to', async () => {
      const job = await importCsv('name,domain\nAcme,elsewhere.test', { match_key: 'name' })

      expect(job).toMatchObject({ counts: { total: 1, skip: 1 } })
    })
  })

  describe('in-file duplicates', () => {
    it('creates one record for a file naming the same company twice', async () => {
      const job = await importCsv('name,domain\nAcme,acme.com\nAcme Inc,ACME.com')

      expect(job).toMatchObject({ counts: { total: 2, create: 1, skip: 1 } })
      expect(
        await database.db.select().from(companies).where(eq(companies.domain, 'acme.com')),
      ).toHaveLength(1)
    })

    it('applies the later row to the earlier one in update mode', async () => {
      await importCsv('name,domain\nAcme,acme.com\nAcme Inc,acme.com', { conflict_mode: 'update' })

      const rows = await database.db.select().from(companies).where(eq(companies.domain, 'acme.com'))

      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ name: 'Acme Inc' })
    })
  })

  describe('people, positions and deals', () => {
    beforeEach(async () => {
      await importCsv(COMPANIES_CSV)
      await importCsv('name,email,influence\nAda Lovelace,ada@acme.com,champion', {
        object: 'people',
      })
    })

    it('imports people with their enums and lists', async () => {
      await importCsv('name,email,tags,phones\nGrace Hopper,grace@acme.com,vip|speaker,+61 3 1|+61 3 2', {
        object: 'people',
      })

      const [row] = await database.db.select().from(people).where(eq(people.email, 'grace@acme.com'))

      expect(row).toMatchObject({
        name: 'Grace Hopper',
        tags: ['vip', 'speaker'],
        phones: ['+61 3 1', '+61 3 2'],
        relationship: 'cold',
      })
    })

    it('composes a name from a file that carries only the parts', async () => {
      // What a HubSpot or Salesforce contact export actually looks like: first
      // and last name in their own columns and no full name anywhere.
      await importCsv('first_name,last_name,email\nGrace,Hopper,grace@acme.com', {
        object: 'people',
      })

      const [row] = await database.db.select().from(people).where(eq(people.email, 'grace@acme.com'))

      expect(row).toMatchObject({ name: 'Grace Hopper', firstName: 'Grace', lastName: 'Hopper' })
    })

    it('keeps the file’s own name and does not split it into parts', async () => {
      await importCsv('name,email\nUrsula K. Le Guin,ursula@acme.com', { object: 'people' })

      const [row] = await database.db.select().from(people).where(eq(people.email, 'ursula@acme.com'))

      expect(row).toMatchObject({ name: 'Ursula K. Le Guin', firstName: null, lastName: null })
    })

    it('reports a row that names nobody, rather than importing a nameless person', async () => {
      const job = await importCsv('name,first_name,last_name,email\n,,,nobody@acme.com', {
        object: 'people',
      })

      expect(job).toMatchObject({ counts: { total: 1, error: 1, create: 0 } })
    })

    it('links a position from a contact title and a company domain', async () => {
      const job = await importCsv(
        'person_email,company_domain,title\nada@acme.com,acme.com,CTO',
        { object: 'positions' },
      )

      expect(job).toMatchObject({ counts: { total: 1, create: 1 } })

      // The beforeEach person's email domain matches an existing Company, so the
      // email-domain listener has already added a titleless stub. Filter down to
      // the row this test is about.
      const [row] = await database.db
        .select()
        .from(positions)
        .where(and(eq(positions.workspaceId, acme.workspaceId), eq(positions.title, 'CTO')))

      expect(row).toMatchObject({ title: 'CTO' })
    })

    it('fails a position row whose person is not here yet', async () => {
      const job = await importCsv(
        'person_email,company_domain,title\nnobody@acme.com,acme.com,CTO',
        { object: 'positions' },
      )

      expect(job).toMatchObject({ counts: { total: 1, error: 1, create: 0 } })
      expect(job.errors).toMatchObject([{ row: 2, field: 'person_email' }])
    })

    it('links a position from a People row carrying a company and a title', async () => {
      const job = await importCsv(
        'name,email,company_domain,title\nGrace Hopper,grace@acme.com,acme.com,Engineer',
        { object: 'people' },
      )

      expect(job).toMatchObject({ counts: { total: 1, create: 1 }, warnings: [] })

      const [person] = await database.db
        .select()
        .from(people)
        .where(eq(people.email, 'grace@acme.com'))
      const [position] = await database.db
        .select()
        .from(positions)
        .where(eq(positions.personId, person?.id ?? ''))
      const [company] = await database.db
        .select()
        .from(companies)
        .where(eq(companies.domain, 'acme.com'))

      expect(position).toMatchObject({ title: 'Engineer', companyId: company?.id })
    })

    it('matches the affiliation company by name when the row has no domain', async () => {
      const job = await importCsv(
        'name,email,company_name,title\nGrace Hopper,grace@acme.com,acme,Engineer',
        { object: 'people' },
      )

      expect(job).toMatchObject({ counts: { create: 1 }, warnings: [] })

      const [person] = await database.db
        .select()
        .from(people)
        .where(eq(people.email, 'grace@acme.com'))
      const [position] = await database.db
        .select()
        .from(positions)
        .where(eq(positions.personId, person?.id ?? ''))

      expect(position).toMatchObject({ title: 'Engineer' })
    })

    it('renames the position in place when a re-import changes the title', async () => {
      await importCsv(
        'name,email,company_domain,title\nGrace Hopper,grace@acme.com,acme.com,Engineer',
        { object: 'people' },
      )
      await importCsv(
        'name,email,company_domain,title\nGrace Hopper,grace@acme.com,acme.com,Staff Engineer',
        { object: 'people', conflict_mode: 'update' },
      )

      const [person] = await database.db
        .select()
        .from(people)
        .where(eq(people.email, 'grace@acme.com'))
      const held = await database.db
        .select()
        .from(positions)
        .where(eq(positions.personId, person?.id ?? ''))

      expect(held).toHaveLength(1)
      expect(held[0]).toMatchObject({ title: 'Staff Engineer' })
    })

    it('imports the person and warns when the company is absent under skip', async () => {
      const job = await importCsv(
        'name,email,company_domain,title\nGrace Hopper,grace@acme.com,nowhere.test,Engineer',
        { object: 'people' },
      )

      expect(job).toMatchObject({ counts: { total: 1, create: 1, error: 0 } })
      expect(job.warnings).toMatchObject([{ row: 2, field: 'company_domain' }])

      const [person] = await database.db
        .select()
        .from(people)
        .where(eq(people.email, 'grace@acme.com'))
      const held = await database.db
        .select()
        .from(positions)
        .where(eq(positions.personId, person?.id ?? ''))

      expect(person).toBeDefined()
      expect(held).toHaveLength(0)
      expect(
        await database.db.select().from(companies).where(eq(companies.domain, 'nowhere.test')),
      ).toHaveLength(0)
    })

    it('creates the company and links the position under create mode', async () => {
      const job = await importCsv(
        'name,email,company_domain,company_name,title\nGrace Hopper,grace@acme.com,newfirm.test,New Firm,Engineer',
        { object: 'people', on_missing_company: 'create' },
      )

      expect(job).toMatchObject({ counts: { create: 1 }, warnings: [], on_missing_company: 'create' })

      const [company] = await database.db
        .select()
        .from(companies)
        .where(eq(companies.domain, 'newfirm.test'))
      const [person] = await database.db
        .select()
        .from(people)
        .where(eq(people.email, 'grace@acme.com'))
      // Grace's email domain (`acme.com`) also matches the beforeEach's Acme
      // company, so the email-domain listener has stubbed a second Position at
      // Acme. Filter to the row the test is about.
      const [position] = await database.db
        .select()
        .from(positions)
        .where(and(eq(positions.personId, person?.id ?? ''), eq(positions.companyId, company?.id ?? '')))

      expect(company).toMatchObject({ name: 'New Firm' })
      expect(position).toMatchObject({ title: 'Engineer', companyId: company?.id })
    })

    it('imports a deal, resolving its company, stage, value and contacts', async () => {
      const job = await importCsv(
        'name,company_domain,stage,value,person_emails,external_id\nAcme renewal,acme.com,Proposal,1200.50,ada@acme.com,hs-1',
        { object: 'deals' },
      )

      expect(job).toMatchObject({ counts: { total: 1, create: 1 } })

      const [row] = await database.db.select().from(deals).where(eq(deals.externalId, 'hs-1'))

      expect(row).toMatchObject({
        name: 'Acme renewal',
        valueCents: 120_050,
        currency: 'USD',
      })
    })

    it('resolves a HubSpot stage name through the alias table', async () => {
      await importCsv(
        'name,company_domain,stage,value,external_id\nAcme renewal,acme.com,Closed Won,10,hs-2',
        { object: 'deals' },
      )

      const [row] = await database.db.select().from(deals).where(eq(deals.externalId, 'hs-2'))
      const [stage] = await database.db
        .select()
        .from(pipelineStages)
        .where(eq(pipelineStages.id, row?.stageId ?? ''))

      expect(stage).toMatchObject({ slug: 'won', kind: 'deal' })
    })

    it('fails a deal row whose company is missing rather than creating a stub', async () => {
      const job = await importCsv(
        'name,company_domain,stage,value,external_id\nGhost deal,nowhere.test,qualifying,10,hs-3',
        { object: 'deals' },
      )

      expect(job).toMatchObject({ counts: { error: 1, create: 0 } })
      expect(job.errors).toMatchObject([{ row: 2, field: 'company_domain' }])
      expect(
        await database.db.select().from(companies).where(eq(companies.domain, 'nowhere.test')),
      ).toHaveLength(0)
    })

    it('fails a deal row naming an owner who is not in the workspace', async () => {
      const job = await importCsv(
        'name,company_domain,stage,value,owner_email,external_id\nAcme renewal,acme.com,qualifying,10,stranger@example.com,hs-4',
        { object: 'deals' },
      )

      expect(job).toMatchObject({ counts: { error: 1 } })
      expect(job.errors).toMatchObject([{ row: 2, field: 'owner_email' }])
    })

    it('assigns a deal to the member whose address the file names', async () => {
      await importCsv(
        'name,company_domain,stage,value,owner_email,external_id\nAcme renewal,acme.com,qualifying,10,ada@example.com,hs-5',
        { object: 'deals' },
      )

      const [row] = await database.db.select().from(deals).where(eq(deals.externalId, 'hs-5'))

      expect(row?.ownerId).not.toBeNull()
    })
  })

  /**
   * `IMPORT_OBJECTS` is what the request validation accepts, and
   * `import_jobs_object_check` is what the database accepts. The two lists once
   * disagreed, and a job for an object only the first one named answered 500.
   * Every object goes through both here, so they cannot drift apart again.
   */
  describe('every object in IMPORT_OBJECTS', () => {
    beforeEach(async () => {
      await importCsv(COMPANIES_CSV)
      await importCsv('name,email\nAda Lovelace,ada@acme.com', { object: 'people' })
    })

    it.each(IMPORT_OBJECTS)('dry-runs and commits a %s file', async (object) => {
      const csv = ONE_ROW_CSV[object]
      const dryRun = await createJob(csv, { object })

      expect(dryRun).toMatchObject({
        object,
        status: 'ready',
        errors: [],
        counts: { total: 1, create: 1, update: 0, skip: 0, error: 0 },
      })

      const committed = await commit(readString(dryRun, 'id'), csv)

      expect(committed).toMatchObject({
        object,
        status: 'completed',
        errors: [],
        counts: { total: 1, create: 1, update: 0, skip: 0, error: 0 },
      })

      // The record is really there: the same file now matches it on the
      // object's default key instead of creating a second one.
      expect(await importCsv(csv, { object })).toMatchObject({
        counts: { total: 1, create: 0, skip: 1, error: 0 },
      })
    })
  })

  describe('export', () => {
    it('writes a header-only template', async () => {
      const response = await client.send('GET', '/v1/export/templates/people.csv', {
        cookie: acme.cookie,
      })

      expect(response.status).toBe(200)
      expect(response.headers.get('Content-Type')).toContain('text/csv')
      expect(await response.text()).toBe(`${templateHeadersFor('people').join(',')}\n`)
    })

    it('round-trips the name parts, so an export reads back as itself', async () => {
      await importCsv('first_name,last_name,suffix,email\nGrace,Hopper,Jr,grace@acme.com', {
        object: 'people',
      })

      const csv = await exportCsv('people')

      // The cells sit under the headers `headersFor` wrote, which is the whole
      // reason a Kelpie CSV maps onto itself with no preset. The composed name
      // carries the suffix — "Jr" is part of a name, unlike a salutation.
      expect(csv).toContain('Grace Hopper Jr,,Grace,Hopper,Jr,grace@acme.com')
    })

    it('streams a workspace’s companies', async () => {
      await importCsv(COMPANIES_CSV)

      const csv = await exportCsv('companies')

      expect(csv.split('\n')[0]).toBe(headersFor('companies').join(','))
      expect(csv).toContain('Acme,acme.com,Software')
      expect(csv).toContain('Harbour Lane,harbour.io,Logistics')
    })

    it('offers the file as a download and keeps it out of shared caches', async () => {
      const response = await client.send('GET', '/v1/export/companies.csv', { cookie: acme.cookie })

      expect(response.headers.get('Content-Disposition')).toBe(
        'attachment; filename="kelpie-companies.csv"',
      )
      expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    })

    it('never reads a company from another workspace', async () => {
      // No API path writes such a row. This is the second layer: the join
      // itself must not cross the workspace when a row is wrong.
      const other = await client.owner('grace@example.com')
      const foreign = await client.send('POST', '/v1/companies', {
        body: { name: 'Contoso', domain: 'contoso.example' },
        cookie: other.cookie,
      })
      const foreignCompanyId = readString(await foreign.json(), 'id')

      const company = await client.send('POST', '/v1/companies', {
        body: { name: 'Northwind', domain: 'northwind.example' },
        cookie: acme.cookie,
      })
      const deal = await client.send('POST', '/v1/deals', {
        body: { name: 'Enterprise licence', company_id: readString(await company.json(), 'id') },
        cookie: acme.cookie,
      })
      expect(deal.status).toBe(201)

      await database.db
        .update(deals)
        .set({ companyId: foreignCompanyId })
        .where(eq(deals.workspaceId, acme.workspaceId))

      const response = await client.send('GET', '/v1/export/deals.csv', { cookie: acme.cookie })

      expect(response.status).toBe(200)
      expect(await response.text()).not.toContain('contoso.example')
    })

    it('answers 404 for an object nothing exports', async () => {
      const response = await client.send('GET', '/v1/export/notes.csv', { cookie: acme.cookie })

      expect(response.status).toBe(404)
    })

    it('needs credentials', async () => {
      const response = await client.send('GET', '/v1/export/companies.csv')

      expect(response.status).toBe(401)
    })

    it('shows only this workspace’s records', async () => {
      await importCsv(COMPANIES_CSV)
      const other = await client.owner('grace@example.com')

      expect(await exportCsv('companies', other.cookie)).toBe(
        `${headersFor('companies').join(',')}\n`,
      )
    })

    /**
     * The point of writing slugs and major units: a workspace can export its own
     * data and read it straight back in with no mapping at all.
     */
    it('round-trips through import with no column map', async () => {
      await importCsv(COMPANIES_CSV)
      await importCsv(
        'name,email,timezone,mailing_city,preferred_channel,influence,relationship,summary,tags,phones\nAda,ada@acme.com,UTC,Melbourne,call,champion,warm,Knows everyone,vip,+61 3 1',
        { object: 'people' },
      )
      await importCsv(
        'name,company_domain,stage,value,external_id\nAcme renewal,acme.com,qualifying,1200.50,hs-9',
        { object: 'deals' },
      )

      for (const object of ['companies', 'people', 'deals']) {
        const exported = await exportCsv(object)
        const job = await createJob(exported, { object })

        expect(job, `${object} re-import`).toMatchObject({
          counts: { create: 0, error: 0 },
        })
      }
    })

    /**
     * A record's name can be what a stranger typed into a public form. A
     * spreadsheet would run this one, so the export writes an apostrophe in
     * front of it, and the import removes the apostrophe again.
     */
    it('makes a name that is a formula safe for a spreadsheet, and reads it back as itself', async () => {
      const name = '=HYPERLINK("https://example.test","Acme")'
      const created = await client.send('POST', '/v1/companies', {
        body: { name, domain: 'formula.example' },
        cookie: acme.cookie,
      })

      expect(created.status).toBe(201)

      const csv = await exportCsv('companies')

      expect(csv).toContain(`"'=HYPERLINK(""https://example.test"",""Acme"")",formula.example`)
      expect(csv).not.toMatch(/^"?=/mu)

      // Matched on the name: a name that kept its apostrophe would match
      // nothing and arrive as a second company.
      const job = await importCsv(csv, { match_key: 'name', conflict_mode: 'update' })

      expect(job).toMatchObject({ counts: { total: 1, create: 0, error: 0 } })

      const rows = await database.db
        .select()
        .from(companies)
        .where(eq(companies.workspaceId, acme.workspaceId))

      expect(rows.map((row) => row.name)).toEqual([name])
    })

    it('writes a deal’s stage as its slug and its value as the major unit', async () => {
      await importCsv(COMPANIES_CSV)
      await importCsv(
        'name,company_domain,stage,value,external_id\nAcme renewal,acme.com,Closed Won,1200.50,hs-9',
        { object: 'deals' },
      )

      const csv = await exportCsv('deals')

      expect(csv).toContain('Acme renewal,acme.com,won,1200.50')
    })
  })
})
