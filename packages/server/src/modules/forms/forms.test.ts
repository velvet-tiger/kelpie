import { formSchema, formSubmissionSchema, formSubmitResultSchema } from '@kelpie/schemas'
import { asc, eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { createTestApp } from '../../testing/app.ts'
import type { TestApp } from '../../testing/app.ts'
import { createTestClient, readList, readRecord, readString } from '../../testing/client.ts'
import type { TestClient, TestOwner } from '../../testing/client.ts'
import { connectTestDatabase, testDatabaseUrl } from '../../testing/database.ts'
import type { TestDatabase } from '../../testing/database.ts'
import { TEST_ENVIRONMENT } from '../../testing/environment.ts'
import { createTestServices } from '../../testing/services.ts'
import { activities } from '../activities/schema.ts'
import { companies } from '../companies/schema.ts'
import { coreModules } from '../core.ts'
import { deals } from '../deals/schema.ts'
import { people } from '../people/schema.ts'
import { positions } from '../positions/schema.ts'
import { formSubmissions } from './schema.ts'

/**
 * `/v1/forms` and `/v1/public/workspaces/…/forms/…` against real Postgres.
 *
 * Two surfaces on one module: managing a form needs credentials, submitting one
 * needs nothing but the workspace id and the form's `slug`. The auth boundary between them is asserted
 * here rather than assumed, because it is the only place in core where an
 * unauthenticated request reaches a workspace-scoped write.
 */

const connectionString = testDatabaseUrl(process.env)

/** The mockup's contact template, which is what a new form starts as. */
const CONTACT_FIELDS = [
  { label: 'Name', type: 'text', map_to: 'person.name', required: true },
  { label: 'Email', type: 'email', map_to: 'person.email', required: true },
  { label: 'Company', type: 'text', map_to: 'company.name' },
  { label: 'Job title', type: 'text', map_to: 'position.title' },
  { label: 'Message', type: 'textarea', map_to: 'submission' },
]

describe.skipIf(connectionString === undefined)('forms', () => {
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

  async function createForm(
    body: Record<string, unknown> = {},
    cookie = acme.cookie,
  ): Promise<Record<string, unknown>> {
    const response = await client.send('POST', '/v1/forms', {
      body: { name: 'Website contact', fields: CONTACT_FIELDS, ...body },
      cookie,
    })

    expect(response.status).toBe(201)

    return readRecord(await response.json())
  }

  /** A form's fields, keyed by the label they were created with. */
  function fieldIds(form: Record<string, unknown>): Record<string, string> {
    const fields = Array.isArray(form.fields) ? form.fields : []

    return Object.fromEntries(
      fields.filter(isRecord).map((field) => [String(field.label), String(field.id)]),
    )
  }

  function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null
  }

  /** `:workspace_id/forms/:slug`, the part of a public URL that names an acme form. */
  function formPath(form: Record<string, unknown>): string {
    return `${acme.workspaceId}/forms/${readString(form, 'slug')}`
  }

  /** `:workspace_id/forms/:form_id`, the stable part of an acme form's embed URL. */
  function embedPath(form: Record<string, unknown>): string {
    return `${acme.workspaceId}/forms/${readString(form, 'id')}`
  }

  /** The embed page for a form, as a site that framed it would load it. */
  async function loadEmbed(form: Record<string, unknown>): Promise<string> {
    const response = await client.send('GET', `/v1/public/workspaces/${embedPath(form)}/embed`)

    expect(response.status).toBe(200)

    return response.text()
  }

  /** A public submit: no cookie, no bearer, nothing but the workspace and slug in the path. */
  function submit(path: string, answers: Record<string, string>): Promise<Response> {
    return client.send('POST', `/v1/public/workspaces/${path}/submit`, { body: { answers } })
  }

  /**
   * The answers a submit always carries.
   *
   * Name and Email are both `required` on the contact template, so a case about
   * anything else still has to fill them in, exactly as a visitor would.
   */
  function filledIn(
    ids: Record<string, string>,
    extra: Record<string, string> = {},
  ): Record<string, string> {
    return {
      [ids.Name ?? '']: 'Alex Rivera',
      [ids.Email ?? '']: 'alex@example.com',
      ...extra,
    }
  }

  /** Creates a form, then submits it, and hands back the parsed submit response. */
  async function submitContact(
    answers: (ids: Record<string, string>) => Record<string, string>,
    formBody: Record<string, unknown> = {},
  ): Promise<Record<string, unknown>> {
    const form = await createForm(formBody)
    const response = await submit(formPath(form), answers(fieldIds(form)))

    expect(response.status).toBe(201)

    return readRecord(await response.json())
  }

  describe('creating a form', () => {
    it('answers with the form, its fields in order, and a random slug', async () => {
      const form = await createForm()
      const parsed = formSchema.parse(form)

      expect(parsed.name).toBe('Website contact')
      expect(parsed.title).toBe('Website contact')
      expect(parsed.status).toBe('active')
      expect(parsed.slug).toMatch(/^[a-z2-9]{12}$/)
      expect(parsed.fields.map((field) => field.label)).toEqual([
        'Name',
        'Email',
        'Company',
        'Job title',
        'Message',
      ])
      expect(parsed.fields.map((field) => field.sortOrder)).toEqual([0, 1, 2, 3, 4])
    })

    it('gives every form its own slug', async () => {
      const first = await createForm()
      const second = await createForm({ name: 'Newsletter' })

      expect(readString(first, 'slug')).not.toBe(readString(second, 'slug'))
    })

    it('takes a slug the caller chose', async () => {
      const form = await createForm({ slug: 'website-contact' })

      expect(readString(form, 'slug')).toBe('website-contact')
      expect((await submit(formPath(form), filledIn(fieldIds(form)))).status).toBe(201)
    })

    it('refuses a slug with characters a URL would need to escape', async () => {
      for (const slug of ['has space', 'a/b', 'ab', 'x'.repeat(65), 'café']) {
        const response = await client.send('POST', '/v1/forms', {
          body: { name: 'Bad slug', fields: CONTACT_FIELDS, slug },
          cookie: acme.cookie,
        })

        expect(response.status, slug).toBe(422)
      }
    })

    it('refuses a slug another form in the workspace uses, with a 409 on the field', async () => {
      await createForm({ slug: 'contact-us' })
      const response = await client.send('POST', '/v1/forms', {
        body: { name: 'Second', fields: CONTACT_FIELDS, slug: 'contact-us' },
        cookie: acme.cookie,
      })

      expect(response.status).toBe(409)
      expect(JSON.stringify(await response.json())).toContain('"field":"slug"')
    })

    it('lets two workspaces use the same slug, each for its own form', async () => {
      const mine = await createForm({ slug: 'contact-us' })
      const other = await client.owner('beth@example.com')
      const theirs = await createForm({ slug: 'contact-us', name: 'Theirs' }, other.cookie)

      expect(readString(theirs, 'slug')).toBe('contact-us')

      const response = await submit(
        `${other.workspaceId}/forms/contact-us`,
        filledIn(fieldIds(theirs)),
      )

      expect(response.status).toBe(201)
      expect(readString(readRecord(await response.json()), 'form_id')).toBe(
        readString(theirs, 'id'),
      )
      expect((await submit(formPath(mine), filledIn(fieldIds(mine)))).status).toBe(201)
    })

    it('refuses a field list with no person.email mapping', async () => {
      const response = await client.send('POST', '/v1/forms', {
        body: { name: 'Broken', fields: [{ label: 'Name', type: 'text', map_to: 'person.name' }] },
        cookie: acme.cookie,
      })

      expect(response.status).toBe(422)
      expect(JSON.stringify(await response.json())).toContain('person.email')
    })

    it('refuses a select with no options', async () => {
      const response = await client.send('POST', '/v1/forms', {
        body: {
          name: 'Broken',
          fields: [
            { label: 'Email', type: 'email', map_to: 'person.email' },
            { label: 'Size', type: 'select', map_to: 'submission' },
          ],
        },
        cookie: acme.cookie,
      })

      expect(response.status).toBe(422)
    })

    it('refuses an unknown field on the body', async () => {
      const response = await client.send('POST', '/v1/forms', {
        body: { name: 'Broken', fields: CONTACT_FIELDS, colour: 'blue' },
        cookie: acme.cookie,
      })

      expect(response.status).toBe(422)
    })

    it('refuses a deal stage from another pipeline', async () => {
      const stages = await client.send('GET', '/v1/pipeline_stages?kind=opportunity', {
        cookie: acme.cookie,
      })
      const opportunityStage = readString(readList(await stages.json())[0] ?? {}, 'id')
      const response = await client.send('POST', '/v1/forms', {
        body: {
          name: 'Broken',
          fields: CONTACT_FIELDS,
          create_deal: true,
          deal_stage_id: opportunityStage,
        },
        cookie: acme.cookie,
      })

      expect(response.status).toBe(422)
    })
  })

  describe('reading forms', () => {
    it('lists them newest first, each with its fields', async () => {
      await createForm({ name: 'Older' })
      await createForm({ name: 'Newer' })

      const response = await client.send('GET', '/v1/forms', { cookie: acme.cookie })
      const rows = readList(await response.json()).map((row) => formSchema.parse(row))
      const custom = rows.filter((row) => row.name === 'Newer' || row.name === 'Older')

      expect(custom.map((row) => row.name)).toEqual(['Newer', 'Older'])
      expect(custom[0]?.fields).toHaveLength(5)
    })

    it('filters by status', async () => {
      await createForm({ name: 'Live' })
      await createForm({ name: 'Paused', status: 'paused' })

      const response = await client.send('GET', '/v1/forms?status=paused', { cookie: acme.cookie })

      expect(readList(await response.json()).map((row) => row.name)).toEqual(['Paused'])
    })

    it('refuses a status that does not exist rather than answering with nothing', async () => {
      const response = await client.send('GET', '/v1/forms?status=archived', { cookie: acme.cookie })

      expect(response.status).toBe(422)
    })

    it('hides a form from another workspace behind a 404', async () => {
      const form = await createForm()
      const other = await client.owner('beth@example.com')
      const response = await client.send('GET', `/v1/forms/${readString(form, 'id')}`, {
        cookie: other.cookie,
      })

      expect(response.status).toBe(404)
    })
  })

  describe('updating a form', () => {
    it('replaces the whole field list and renumbers it', async () => {
      const form = await createForm()
      const response = await client.send('PATCH', `/v1/forms/${readString(form, 'id')}`, {
        body: {
          fields: [
            { label: 'Work email', type: 'email', map_to: 'person.email', required: true },
            { label: 'Message', type: 'textarea', map_to: 'submission' },
          ],
        },
        cookie: acme.cookie,
      })

      expect(response.status).toBe(200)

      const parsed = formSchema.parse(readRecord(await response.json()))

      expect(parsed.fields.map((field) => field.label)).toEqual(['Work email', 'Message'])
      expect(parsed.fields.map((field) => field.sortOrder)).toEqual([0, 1])
    })

    it('leaves the field list alone when the request does not carry one', async () => {
      const form = await createForm()
      const response = await client.send('PATCH', `/v1/forms/${readString(form, 'id')}`, {
        body: { status: 'paused' },
        cookie: acme.cookie,
      })
      const parsed = formSchema.parse(readRecord(await response.json()))

      expect(parsed.status).toBe('paused')
      expect(parsed.fields).toHaveLength(5)
    })

    it('refuses a replacement list that cannot process a submission', async () => {
      const form = await createForm()
      const response = await client.send('PATCH', `/v1/forms/${readString(form, 'id')}`, {
        body: { fields: [{ label: 'Name', type: 'text', map_to: 'person.name' }] },
        cookie: acme.cookie,
      })

      expect(response.status).toBe(422)
    })

    /**
     * A field builder sends the whole list on every save. Rewriting an unchanged
     * one would move every field id, and a stored answer is keyed by field id.
     */
    it('leaves the field ids alone when the list came back unchanged', async () => {
      const form = await createForm()
      const before = fieldIds(form)
      const response = await client.send('PATCH', `/v1/forms/${readString(form, 'id')}`, {
        body: { fields: CONTACT_FIELDS },
        cookie: acme.cookie,
      })

      expect(response.status).toBe(200)
      expect(fieldIds(readRecord(await response.json()))).toEqual(before)
    })

    /**
     * A field id is the key of a stored answer and the input name on a page
     * somebody built by hand. A field that is still on the form keeps its id
     * through every edit; only a removed field loses one.
     */
    describe('field ids', () => {
      /** The stored fields as a builder sends them back: each one with its id. */
      function storedFields(form: Record<string, unknown>): Record<string, unknown>[] {
        const fields = Array.isArray(form.fields) ? form.fields : []

        return fields.filter(isRecord).map((field) => ({
          id: field.id,
          label: field.label,
          type: field.type,
          required: field.required,
          map_to: field.map_to,
        }))
      }

      async function saveFields(
        form: Record<string, unknown>,
        fields: readonly Record<string, unknown>[],
      ): Promise<Response> {
        return client.send('PATCH', `/v1/forms/${readString(form, 'id')}`, {
          body: { fields },
          cookie: acme.cookie,
        })
      }

      it('keeps every id through a label edit, so a page loaded before it still submits', async () => {
        const form = await createForm()
        const before = fieldIds(form)
        const response = await saveFields(
          form,
          storedFields(form).map((field) =>
            field.label === 'Name' ? { ...field, label: 'Full name' } : field,
          ),
        )

        expect(response.status).toBe(200)

        const after = fieldIds(readRecord(await response.json()))

        expect(after['Full name']).toBe(before.Name)
        expect(after.Email).toBe(before.Email)
        expect(Object.values(after).toSorted()).toEqual(Object.values(before).toSorted())
        expect((await submit(formPath(form), filledIn(before))).status).toBe(201)
      })

      it('keeps the old ids when a field is added, and gives only the new field a new one', async () => {
        const form = await createForm()
        const before = fieldIds(form)
        const response = await saveFields(form, [
          ...storedFields(form),
          { label: 'Phone', type: 'text', map_to: 'submission' },
        ])

        expect(response.status).toBe(200)

        const { Phone: phone, ...rest } = fieldIds(readRecord(await response.json()))

        expect(rest).toEqual(before)
        expect(Object.values(before)).not.toContain(phone)
      })

      it('keeps the other ids when a field is deleted', async () => {
        const form = await createForm()
        const { Message: _message, ...kept } = fieldIds(form)
        const response = await saveFields(
          form,
          storedFields(form).filter((field) => field.label !== 'Message'),
        )

        expect(response.status).toBe(200)
        expect(fieldIds(readRecord(await response.json()))).toEqual(kept)
      })

      it('keeps every id through a reorder, and stores the new order', async () => {
        const form = await createForm()
        const response = await saveFields(form, storedFields(form).toReversed())

        expect(response.status).toBe(200)

        const saved = readRecord(await response.json())

        expect(fieldIds(saved)).toEqual(fieldIds(form))
        expect(formSchema.parse(saved).fields.map((field) => field.label)).toEqual([
          'Message',
          'Job title',
          'Company',
          'Email',
          'Name',
        ])
      })

      /** A client that never read the ids still keeps those of the fields it did not edit. */
      it('keeps the id of an unchanged field that was sent without one', async () => {
        const form = await createForm()
        const { Name: _name, ...kept } = fieldIds(form)
        const response = await saveFields(
          form,
          CONTACT_FIELDS.map((field) =>
            field.label === 'Name' ? { ...field, label: 'Full name' } : field,
          ),
        )

        expect(response.status).toBe(200)

        const { 'Full name': renamed, ...rest } = fieldIds(readRecord(await response.json()))

        expect(rest).toEqual(kept)
        expect(Object.values(fieldIds(form))).not.toContain(renamed)
      })

      it('refuses the id of a field on another form, and leaves the form as it was', async () => {
        const form = await createForm()
        const other = await createForm({ name: 'Newsletter' })
        const response = await saveFields(
          form,
          storedFields(form).map((field) =>
            field.label === 'Message' ? { ...field, id: fieldIds(other).Message } : field,
          ),
        )

        expect(response.status).toBe(422)
        expect(readRecord(readRecord(await response.json()).error).details).toEqual([
          { field: 'fields.4.id', message: `This form has no field ${fieldIds(other).Message ?? ''}` },
        ])

        const read = await client.send('GET', `/v1/forms/${readString(form, 'id')}`, {
          cookie: acme.cookie,
        })

        expect(fieldIds(readRecord(await read.json()))).toEqual(fieldIds(form))
      })

      it('refuses an id that two fields name', async () => {
        const form = await createForm()
        const name = fieldIds(form).Name
        const response = await saveFields(
          form,
          storedFields(form).map((field) => ({ ...field, id: name })),
        )

        expect(response.status).toBe(422)
      })

      it('refuses a field id on a create', async () => {
        const response = await client.send('POST', '/v1/forms', {
          body: {
            name: 'Website contact',
            fields: CONTACT_FIELDS.map((field) => ({ ...field, id: 'ff_made_up' })),
          },
          cookie: acme.cookie,
        })

        expect(response.status).toBe(422)
      })
    })

    it('keeps the slug through other edits, so an embedded form keeps working', async () => {
      const form = await createForm()
      const response = await client.send('PATCH', `/v1/forms/${readString(form, 'id')}`, {
        body: { name: 'Renamed' },
        cookie: acme.cookie,
      })
      const parsed = formSchema.parse(readRecord(await response.json()))

      expect(parsed.slug).toBe(readString(form, 'slug'))
    })

    it('moves the submit URL when the slug changes, and the embed follows it', async () => {
      const form = await createForm()
      const oldPath = formPath(form)
      const response = await client.send('PATCH', `/v1/forms/${readString(form, 'id')}`, {
        body: { slug: 'renamed' },
        cookie: acme.cookie,
      })

      expect(response.status).toBe(200)
      expect(readString(readRecord(await response.json()), 'slug')).toBe('renamed')
      expect((await submit(oldPath, filledIn(fieldIds(form)))).status).toBe(404)
      expect(
        (await submit(`${acme.workspaceId}/forms/renamed`, filledIn(fieldIds(form)))).status,
      ).toBe(201)

      // The pasted embed URL did not move, and the page it serves posts to the new slug.
      const page = await loadEmbed(form)

      expect(page).toContain(`/v1/public/workspaces/${acme.workspaceId}/forms/renamed/submit`)
      expect(page).not.toContain(`/v1/public/workspaces/${oldPath}/submit`)
    })

    it('refuses a PATCH to a slug another form uses', async () => {
      await createForm({ slug: 'taken' })
      const form = await createForm({ name: 'Second' })
      const response = await client.send('PATCH', `/v1/forms/${readString(form, 'id')}`, {
        body: { slug: 'taken' },
        cookie: acme.cookie,
      })

      expect(response.status).toBe(409)
    })

    it('regenerates the slug on request, and the old URL stops answering', async () => {
      const form = await createForm({ slug: 'before' })
      const response = await client.send(
        'POST',
        `/v1/forms/${readString(form, 'id')}/regenerate-slug`,
        { cookie: acme.cookie },
      )

      expect(response.status).toBe(200)

      const regenerated = readRecord(await response.json())

      expect(readString(regenerated, 'slug')).toMatch(/^[a-z2-9]{12}$/)
      expect((await submit(formPath(form), filledIn(fieldIds(form)))).status).toBe(404)
      expect((await submit(formPath(regenerated), filledIn(fieldIds(form)))).status).toBe(201)
      expect(await loadEmbed(form)).toContain(
        `/v1/public/workspaces/${formPath(regenerated)}/submit`,
      )
    })

    it('keeps the embed snippets the same through a slug change', async () => {
      const form = await createForm()
      const id = readString(form, 'id')
      const snippets = async (): Promise<Record<string, unknown>> =>
        readRecord(await (await client.send('GET', `/v1/forms/${id}/embed`, { cookie: acme.cookie })).json())
      const { submit_url: submitBefore, ...before } = await snippets()

      const regenerated = readRecord(
        await (await client.send('POST', `/v1/forms/${id}/regenerate-slug`, { cookie: acme.cookie })).json(),
      )
      const { submit_url: submitAfter, ...after } = await snippets()

      expect(after).toEqual(before)
      // The submit URL is the one built from the slug, so it alone moves.
      expect(submitAfter).not.toEqual(submitBefore)
      expect(submitAfter).toMatch(new RegExp(`/v1/public/workspaces/${formPath(regenerated)}/submit$`))
    })

    it('does not regenerate a slug without credentials', async () => {
      const form = await createForm()
      const response = await client.send(
        'POST',
        `/v1/forms/${readString(form, 'id')}/regenerate-slug`,
      )

      expect(response.status).toBe(401)
    })
  })

  describe('duplicating a form', () => {
    /** The ids of the forms a caller lists, so a test can show a write did not happen. */
    async function idsIn(cookie: string): Promise<string[]> {
      const response = await client.send('GET', '/v1/forms', { cookie })

      return readList(await response.json()).map((row) => String(row.id))
    }

    /** Copies a form as the owner, or with a bearer key when one is given. */
    function duplicate(
      form: Record<string, unknown>,
      options: { readonly body?: Record<string, unknown>; readonly bearer?: string } = {},
    ): Promise<Response> {
      return client.send('POST', `/v1/forms/${readString(form, 'id')}/duplicate`, {
        body: options.body,
        cookie: options.bearer === undefined ? acme.cookie : undefined,
        bearer: options.bearer,
      })
    }

    async function copyOf(
      form: Record<string, unknown>,
      options: { readonly body?: Record<string, unknown> } = {},
    ): Promise<Record<string, unknown>> {
      const response = await duplicate(form, options)

      expect(response.status).toBe(201)

      return readRecord(await response.json())
    }

    async function formNow(form: Record<string, unknown>): Promise<Record<string, unknown>> {
      const response = await client.send('GET', `/v1/forms/${readString(form, 'id')}`, {
        cookie: acme.cookie,
      })

      return readRecord(await response.json())
    }

    /** The stage of a kind at a position in the pipeline's order. */
    async function stageAt(kind: string, position: number): Promise<string> {
      const response = await client.send('GET', `/v1/pipeline_stages?kind=${kind}`, {
        cookie: acme.cookie,
      })

      return readString(readList(await response.json())[position] ?? {}, 'id')
    }

    /** The workspace's owner, the one member a new workspace has. */
    async function ownerMemberId(): Promise<string> {
      const response = await client.send('GET', `/v1/workspaces/${acme.workspaceId}/members`, {
        cookie: acme.cookie,
      })

      return readString(readList(await response.json())[0] ?? {}, 'id')
    }

    async function firstStage(kind: string): Promise<string> {
      const response = await client.send('GET', `/v1/pipeline_stages?kind=${kind}`, {
        cookie: acme.cookie,
      })

      return readString(readList(await response.json())[0] ?? {}, 'id')
    }

    async function keyWith(scopes: readonly string[]): Promise<string> {
      const response = await client.send('POST', '/v1/api-keys', {
        body: { name: 'agent', kind: 'workspace', scopes },
        cookie: acme.cookie,
      })

      expect(response.status).toBe(201)

      return readString(await response.json(), 'secret')
    }

    function fieldIdsOf(form: Record<string, unknown>): string[] {
      const fields = Array.isArray(form.fields) ? form.fields.filter(isRecord) : []

      return fields.map((field) => String(field.id))
    }

    /** A form's fields with their ids taken out, so two forms compare on content alone. */
    function fieldContentOf(form: Record<string, unknown>): Record<string, unknown>[] {
      const fields = Array.isArray(form.fields) ? form.fields.filter(isRecord) : []

      return fields.map(({ id: _id, ...field }) => field)
    }

    /** What a copy keeps: every key of the form response but its identity, fields and clock. */
    function settingsOf(form: Record<string, unknown>): Record<string, unknown> {
      const {
        id: _id,
        name: _name,
        slug: _slug,
        status: _status,
        fields: _fields,
        created_at: _createdAt,
        updated_at: _updatedAt,
        ...settings
      } = form

      return settings
    }

    /** A form that uses every setting a copy has to carry. */
    async function richForm(): Promise<Record<string, unknown>> {
      const purpose = await client.send('POST', '/v1/consent_purposes', {
        cookie: acme.cookie,
        body: { slug: 'newsletter', label: 'Newsletter' },
      })
      const purposeId = readString(await purpose.json(), 'id')
      const list = await client.send('POST', '/v1/lists', {
        cookie: acme.cookie,
        body: { name: 'Inbound leads', target_type: 'person' },
      })
      const listId = readString(await list.json(), 'id')
      const opportunity = await client.send('POST', '/v1/opportunities', {
        cookie: acme.cookie,
        body: {
          name: 'Q4 accelerator',
          kind: 'Accelerator',
          stage_id: await firstStage('opportunity'),
        },
      })
      const opportunityId = readString(await opportunity.json(), 'id')
      const owner = await ownerMemberId()

      return createForm({
        description: 'Leads from the website',
        thank_you_message: 'Thanks, we will reply soon.',
        fields: [
          ...CONTACT_FIELDS,
          {
            label: 'Plan',
            type: 'select',
            map_to: 'submission',
            placeholder: 'Choose one',
            options: [
              { key: 'pro', value: 'Pro' },
              { key: 'team', value: 'Team' },
              { key: '10', value: '10', value_type: 'number' },
            ],
          },
          {
            label: 'Keep in touch',
            type: 'consent',
            map_to: 'person.consent',
            statement: 'I agree to receive:',
            consent_purpose_ids: [purposeId],
            consent_purpose_labels: { [purposeId]: 'Monthly news' },
          },
          {
            label: 'Groups',
            type: 'list',
            map_to: 'lists',
            statement: 'Add me to:',
            list_ids: [listId],
            list_labels: { [listId]: 'Leads list' },
          },
        ],
        create_deal: true,
        deal_stage_id: await firstStage('deal'),
        deal_name_template: 'Inquiry from {{company.name}}',
        create_opportunity: true,
        opportunity_kind: 'Accelerator',
        opportunity_stage_id: await firstStage('opportunity'),
        opportunity_owner_id: owner,
        opportunity_name_template: '{{person.name}} via website',
        create_partnership: true,
        partnership_kind: 'Reseller',
        partnership_stage_id: await firstStage('partnership'),
        partnership_name_template: 'Partner with {{company.name}}',
        partnership_owner_id: owner,
        create_enquiry: true,
        enquiry_source: 'Website',
        enquiry_stage_id: await stageAt('enquiry', 1),
        enquiry_name_template: 'Enquiry from {{person.name}}',
        enquiry_owner_id: owner,
        person_tags: ['website'],
        company_tags: ['inbound'],
        list_ids: [listId],
        attach_targets: [{ target_type: 'opportunity', target_id: opportunityId }],
        notify_email: true,
        notify_recipients: [
          { kind: 'address', address: 'team@example.com' },
          { kind: 'member', member_id: owner },
        ],
        notify_subject: 'New enquiry',
        notify_body: 'A new enquiry arrived.',
        auto_reply: true,
        auto_reply_subject: 'Thanks',
        auto_reply_body: 'We have your message.',
        auto_reply_reply_to: { kind: 'member', member_id: owner },
        require_spam_check: true,
      })
    }

    it('copies the fields and every setting, and gives the fields new ids', async () => {
      const source = await richForm()
      const copy = await copyOf(source)

      expect(settingsOf(copy)).toEqual(settingsOf(source))
      expect(fieldContentOf(copy)).toEqual(fieldContentOf(source))
      expect(fieldIdsOf(source)).toHaveLength(CONTACT_FIELDS.length + 3)
      expect(fieldIdsOf(copy).filter((id) => fieldIdsOf(source).includes(id))).toEqual([])
    })

    it('starts the copy paused with a new slug, whatever state the source is in', async () => {
      const source = await createForm()

      expect(source.status).toBe('active')

      const copy = await copyOf(source)

      expect(copy.status).toBe('paused')
      expect(copy.slug).toMatch(/^[a-z2-9]{12}$/)
      expect(copy.slug).not.toBe(source.slug)
    })

    it('names the copy "<name> (copy)" unless the request names it', async () => {
      const source = await createForm({ name: 'Website contact' })

      expect((await copyOf(source)).name).toBe('Website contact (copy)')
      expect((await copyOf(source, { body: {} })).name).toBe('Website contact (copy)')
      expect((await copyOf(source, { body: { name: 'Spring contact' } })).name).toBe(
        'Spring contact',
      )
    })

    it('keeps the default name within the limit by shortening the source name', async () => {
      const source = await createForm({ name: 'a'.repeat(500) })

      expect((await copyOf(source)).name).toBe(`${'a'.repeat(493)} (copy)`)
    })

    it('does not split a character when it shortens a long name', async () => {
      // The emoji is two UTF-16 units, so a cut at the limit lands between its halves.
      const source = await createForm({ name: `${'a'.repeat(492)}😀` })

      expect((await copyOf(source)).name).toBe(`${'a'.repeat(492)} (copy)`)
    })

    it('leaves the source form as it was', async () => {
      const source = await richForm()
      const before = await formNow(source)

      await copyOf(source)

      expect(await formNow(source)).toEqual(before)
    })

    it('copies no submissions, though the source has some', async () => {
      const source = await createForm()

      expect((await submit(formPath(source), filledIn(fieldIds(source)))).status).toBe(201)

      const copy = await copyOf(source)
      const copied = await client.send('GET', `/v1/forms/${readString(copy, 'id')}/submissions`, {
        cookie: acme.cookie,
      })
      const kept = await client.send('GET', `/v1/forms/${readString(source, 'id')}/submissions`, {
        cookie: acme.cookie,
      })

      expect(readList(await copied.json())).toEqual([])
      expect(readList(await kept.json())).toHaveLength(1)
    })

    it("answers 404 for another workspace's form or a missing one, and copies nothing", async () => {
      const form = await createForm()
      const other = await client.owner('beth@example.com')
      // A new workspace starts with starter forms, so the test compares ids before and after.
      const acmeBefore = await idsIn(acme.cookie)
      const otherBefore = await idsIn(other.cookie)

      const elsewhere = await client.send('POST', `/v1/forms/${readString(form, 'id')}/duplicate`, {
        cookie: other.cookie,
      })
      const missing = await duplicate({ id: 'frm_missing' })

      expect(elsewhere.status).toBe(404)
      expect(missing.status).toBe(404)
      expect(await idsIn(acme.cookie)).toEqual(acmeBefore)
      expect(await idsIn(other.cookie)).toEqual(otherBefore)
    })

    it('refuses a copy whose field maps to a custom field deleted since, and copies nothing', async () => {
      const field = await client.send('POST', '/v1/custom_fields', {
        cookie: acme.cookie,
        body: { object_type: 'person', key: 'topic', label: 'Topic', type: 'text' },
      })

      expect(field.status).toBe(201)

      const source = await createForm({
        fields: [
          ...CONTACT_FIELDS,
          { label: 'Topic', type: 'text', map_to: 'person.custom_fields.topic' },
        ],
      })
      const before = await idsIn(acme.cookie)
      const removed = await client.send(
        'DELETE',
        `/v1/custom_fields/${readString(await field.json(), 'id')}`,
        { cookie: acme.cookie },
      )

      expect(removed.status).toBe(204)
      expect((await duplicate(source)).status).toBe(422)
      expect(await idsIn(acme.cookie)).toEqual(before)
    })

    it('refuses a key without forms write, and takes one with it', async () => {
      const form = await createForm()
      const reader = await duplicate(form, { bearer: await keyWith(['forms:read']) })
      const writer = await duplicate(form, { bearer: await keyWith(['forms:write']) })

      expect(reader.status).toBe(403)
      expect(writer.status).toBe(201)
    })

    it('refuses a body with an unknown key, or a name over the limit', async () => {
      const form = await createForm()

      expect((await duplicate(form, { body: { slug: 'taken' } })).status).toBe(422)
      expect((await duplicate(form, { body: { name: 'a'.repeat(501) } })).status).toBe(422)
    })
  })

  describe('deleting a form', () => {
    it('takes its fields and submissions with it and leaves the CRM records', async () => {
      const form = await createForm()

      await submit(formPath(form), filledIn(fieldIds(form)))

      const response = await client.send('DELETE', `/v1/forms/${readString(form, 'id')}`, {
        cookie: acme.cookie,
      })

      expect(response.status).toBe(204)

      const survivors = await database.db
        .select()
        .from(people)
        .where(eq(people.workspaceId, acme.workspaceId))

      expect(survivors).toHaveLength(1)
    })
  })

  describe('deleting submissions', () => {
    /** Two accepted submissions on one form, from two different people. */
    async function twoSubmissions(): Promise<{
      readonly formId: string
      readonly submissionIds: readonly string[]
    }> {
      const form = await createForm()
      const ids = fieldIds(form)
      const first = await submit(formPath(form), filledIn(ids))
      const second = await submit(formPath(form), {
        [ids.Name ?? '']: 'Sam Lee',
        [ids.Email ?? '']: 'sam@example.com',
      })

      expect(first.status).toBe(201)
      expect(second.status).toBe(201)

      return {
        formId: readString(form, 'id'),
        submissionIds: [
          readString(readRecord(await first.json()), 'id'),
          readString(readRecord(await second.json()), 'id'),
        ],
      }
    }

    async function submissionCount(formId: string): Promise<number> {
      const response = await client.send('GET', `/v1/forms/${formId}/submissions`, {
        cookie: acme.cookie,
      })

      expect(response.status).toBe(200)

      return readList(await response.json()).length
    }

    it('deletes one submission and leaves the people it created', async () => {
      const { formId, submissionIds } = await twoSubmissions()
      const response = await client.send(
        'DELETE',
        `/v1/forms/${formId}/submissions/${submissionIds[0] ?? ''}`,
        { cookie: acme.cookie },
      )

      expect(response.status).toBe(204)
      expect(await submissionCount(formId)).toBe(1)

      const survivors = await database.db
        .select()
        .from(people)
        .where(eq(people.workspaceId, acme.workspaceId))

      expect(survivors).toHaveLength(2)
    })

    it('answers 404 for a submission that is not there', async () => {
      const { formId, submissionIds } = await twoSubmissions()
      const path = `/v1/forms/${formId}/submissions/${submissionIds[0] ?? ''}`

      expect((await client.send('DELETE', path, { cookie: acme.cookie })).status).toBe(204)
      expect((await client.send('DELETE', path, { cookie: acme.cookie })).status).toBe(404)
    })

    it('deletes several in one request and names the ids that went', async () => {
      const { formId, submissionIds } = await twoSubmissions()
      const response = await client.send('POST', `/v1/forms/${formId}/submissions/delete`, {
        body: { ids: [...submissionIds, 'sub_missing'] },
        cookie: acme.cookie,
      })

      expect(response.status).toBe(200)

      const body = readRecord(await response.json())

      expect(body.deleted_ids).toHaveLength(submissionIds.length)
      expect(body.deleted_ids).toEqual(expect.arrayContaining([...submissionIds]))
      expect(await submissionCount(formId)).toBe(0)
    })

    it('skips a submission of another form', async () => {
      const { submissionIds } = await twoSubmissions()
      const other = await createForm({ name: 'Other' })
      const response = await client.send(
        'POST',
        `/v1/forms/${readString(other, 'id')}/submissions/delete`,
        { body: { ids: submissionIds }, cookie: acme.cookie },
      )

      expect(response.status).toBe(200)
      expect(readRecord(await response.json()).deleted_ids).toEqual([])
    })

    it('refuses an empty id list', async () => {
      const { formId } = await twoSubmissions()
      const response = await client.send('POST', `/v1/forms/${formId}/submissions/delete`, {
        body: { ids: [] },
        cookie: acme.cookie,
      })

      expect(response.status).toBe(422)
    })

    it('refuses a delete from another workspace, and one with no credentials', async () => {
      const { formId, submissionIds } = await twoSubmissions()
      const other = await client.owner('other@example.com')
      const single = `/v1/forms/${formId}/submissions/${submissionIds[0] ?? ''}`
      const bulk = `/v1/forms/${formId}/submissions/delete`

      expect((await client.send('DELETE', single, { cookie: other.cookie })).status).toBe(404)
      expect(
        (await client.send('POST', bulk, { body: { ids: submissionIds }, cookie: other.cookie }))
          .status,
      ).toBe(404)
      expect((await client.send('DELETE', single)).status).toBe(401)
      expect(await submissionCount(formId)).toBe(2)
    })
  })

  describe('the embed endpoint', () => {
    it('hands back a hosted URL and iframe snippets pointed at the bare embed', async () => {
      const form = await createForm()
      const response = await client.send('GET', `/v1/forms/${readString(form, 'id')}/embed`, {
        cookie: acme.cookie,
      })

      expect(response.status).toBe(200)

      const body = readRecord(await response.json())
      const path = embedPath(form)

      expect(readString(body, 'url')).toContain(`/v1/public/workspaces/${path}/embed?view=page`)
      expect(readString(body, 'embed_url')).toMatch(new RegExp(`/v1/public/workspaces/${path}/embed$`))
      expect(readString(body, 'iframe_snippet')).toContain('<iframe')
      expect(readString(body, 'iframe_snippet')).toContain(readString(body, 'embed_url'))
      expect(readString(body, 'iframe_snippet')).not.toContain('view=page')
      expect(readString(body, 'script_snippet')).toContain('<script')
      expect(readString(body, 'submit_url')).toMatch(new RegExp(`/v1/public/workspaces/${formPath(form)}/submit$`))
    })
  })

  describe('the public submit', () => {
    it('needs no credentials at all', async () => {
      const result = await submitContact((ids) => filledIn(ids))

      // The submit answered a well-formed result, with no session or key sent.
      expect(formSubmitResultSchema.parse(result).id).not.toBe('')
    })

    it('refuses an answer that is far longer than a form asks for', async () => {
      const form = await createForm()
      const ids = fieldIds(form)
      const first = Object.values(ids)[0] ?? ''

      const response = await submit(formPath(form), {
        ...filledIn(ids),
        [first]: 'x'.repeat(20_001),
      })

      expect(response.status).toBe(422)
    })

    it('echoes the thank-you copy so an embed needs no second request', async () => {
      const result = await submitContact(
        (ids) => filledIn(ids),
        { thank_you_message: 'Got it. Speak soon.' },
      )

      expect(formSubmitResultSchema.parse(result).thankYouMessage).toBe('Got it. Speak soon.')
    })

    /**
     * The public routes are ungated by the runtime (it gates only credentialled
     * routes), so the module-off check lives in the handlers. A workspace that
     * turns forms off must stop accepting submissions and stop serving the embed,
     * not just hide the management screens.
     */
    it('refuses submit and embed when the workspace has the forms module off', async () => {
      const form = await createForm()
      const path = formPath(form)
      const ids = fieldIds(form)

      const off = await client.send('PATCH', `/v1/workspaces/${acme.workspaceId}/modules/forms`, {
        body: { enabled: false },
        cookie: acme.cookie,
      })
      expect(off.status).toBe(200)

      expect((await submit(path, filledIn(ids))).status).toBe(403)
      expect(
        (await client.send('GET', `/v1/public/workspaces/${embedPath(form)}/embed`)).status,
      ).toBe(403)
    })

    it('creates the Person with the defaults', async () => {
      await submitContact((ids) => ({
        [ids.Email ?? '']: 'Alex@Example.com',
        [ids.Name ?? '']: 'Alex Rivera',
      }))

      const [person] = await database.db
        .select()
        .from(people)
        .where(eq(people.workspaceId, acme.workspaceId))

      expect(person?.name).toBe('Alex Rivera')
      expect(person?.email).toBe('alex@example.com')
      expect(person?.relationship).toBe('cold')
      expect(person?.preferredChannel).toBe('email')
      expect(person?.influence).toBe('influencer')
      expect(person?.lastContactedAt).not.toBeNull()
    })

    /** The arrangement most sign-up forms use: two name boxes rather than one. */
    it('creates the Person from a first and last name pair, keeping both parts', async () => {
      const fields = [
        { label: 'First name', type: 'text', map_to: 'person.first_name', required: true },
        { label: 'Last name', type: 'text', map_to: 'person.last_name', required: true },
        { label: 'Email', type: 'email', map_to: 'person.email', required: true },
      ]
      const form = await createForm({ fields })
      const ids = fieldIds(form)
      const response = await submit(formPath(form), {
        [ids['First name'] ?? '']: 'Alex',
        [ids['Last name'] ?? '']: 'Rivera',
        [ids.Email ?? '']: 'alex@example.com',
      })

      expect(response.status).toBe(201)

      const [person] = await database.db
        .select()
        .from(people)
        .where(eq(people.workspaceId, acme.workspaceId))

      expect(person?.name).toBe('Alex Rivera')
      expect(person?.firstName).toBe('Alex')
      expect(person?.lastName).toBe('Rivera')
    })

    it('keeps the name parts of a person it matched, whatever the visitor types', async () => {
      const fields = [
        { label: 'First name', type: 'text', map_to: 'person.first_name' },
        { label: 'Last name', type: 'text', map_to: 'person.last_name' },
        { label: 'Email', type: 'email', map_to: 'person.email', required: true },
      ]
      const form = await createForm({ fields })
      const ids = fieldIds(form)
      const answers = (first: string, last: string): Record<string, string> => ({
        [ids['First name'] ?? '']: first,
        [ids['Last name'] ?? '']: last,
        [ids.Email ?? '']: 'alex@example.com',
      })

      expect((await submit(formPath(form), answers('Alex', 'Rivera'))).status).toBe(201)
      // The same address returns with a different surname. Nothing a visitor
      // types is written on a person who was already there.
      expect((await submit(formPath(form), answers('Alex', 'Nakamura'))).status).toBe(201)

      const [person] = await database.db
        .select()
        .from(people)
        .where(eq(people.workspaceId, acme.workspaceId))

      expect(person?.lastName).toBe('Rivera')
    })

    it('writes a phone onto the Person when the stored list is empty', async () => {
      const fields = [
        { label: 'Name', type: 'text', map_to: 'person.name', required: true },
        { label: 'Email', type: 'email', map_to: 'person.email', required: true },
        { label: 'Phone', type: 'text', map_to: 'person.phones' },
      ]
      const form = await createForm({ fields })
      const ids = fieldIds(form)

      await submit(formPath(form), {
        [ids.Name ?? '']: 'Alex Rivera',
        [ids.Email ?? '']: 'alex@example.com',
        [ids.Phone ?? '']: '+61 400 000 000',
      })

      const [person] = await database.db
        .select()
        .from(people)
        .where(eq(people.workspaceId, acme.workspaceId))

      expect(person?.phones).toEqual(['+61 400 000 000'])
    })

    it('composes a mailing address on a new person and writes none of it on return', async () => {
      const fields = [
        { label: 'Name', type: 'text', map_to: 'person.name', required: true },
        { label: 'Email', type: 'email', map_to: 'person.email', required: true },
        { label: 'City', type: 'text', map_to: 'person.address.city' },
        { label: 'Country', type: 'text', map_to: 'person.address.country' },
        { label: 'Street', type: 'text', map_to: 'person.address.line1' },
      ]
      const form = await createForm({ fields })
      const ids = fieldIds(form)
      const key = formPath(form)

      await submit(key, {
        [ids.Name ?? '']: 'Alex Rivera',
        [ids.Email ?? '']: 'alex@example.com',
        [ids.Street ?? '']: '1 Harbour',
        [ids.City ?? '']: 'Melbourne',
        [ids.Country ?? '']: 'Australia',
      })

      const [created] = await database.db
        .select()
        .from(people)
        .where(eq(people.workspaceId, acme.workspaceId))

      expect(created?.addresses).toEqual([
        {
          kind: 'mailing',
          line1: '1 Harbour',
          line2: null,
          city: 'Melbourne',
          region: null,
          postalCode: null,
          country: 'AU',
          primary: true,
        },
      ])

      await submit(key, {
        [ids.Name ?? '']: 'Alex Rivera',
        [ids.Email ?? '']: 'alex@example.com',
        [ids.Street ?? '']: '99 Overwrite',
        [ids.City ?? '']: 'Sydney',
      })

      const [updated] = await database.db
        .select()
        .from(people)
        .where(eq(people.workspaceId, acme.workspaceId))

      expect(updated?.addresses[0]?.line1).toBe('1 Harbour')
      expect(updated?.addresses[0]?.city).toBe('Melbourne')
    })

    it('creates the Company, and the Position that carries the title', async () => {
      const result = await submitContact((ids) =>
        filledIn(ids, { [ids.Company ?? '']: 'Example Co', [ids['Job title'] ?? '']: 'Head of Ops' }),
      )

      const [company] = await database.db
        .select()
        .from(companies)
        .where(eq(companies.workspaceId, acme.workspaceId))
      const [position] = await database.db
        .select()
        .from(positions)
        .where(eq(positions.workspaceId, acme.workspaceId))

      expect(company?.name).toBe('Example Co')
      expect(company?.accountType).toBe('prospect')
      expect(company?.icpFit).toBe('unknown')
      expect(position?.title).toBe('Head of Ops')
      // The response no longer echoes the record ids; the stored submission does,
      // and the dedicated submission test asserts that link.
      expect(formSubmitResultSchema.parse(result).id).not.toBe('')
    })

    it('fills the blank Position a domain match left, instead of dropping the title', async () => {
      const companyResponse = await client.send('POST', '/v1/companies', {
        body: { name: 'Example Co', domain: 'example.com' },
        cookie: acme.cookie,
      })
      const companyId = readString(await companyResponse.json(), 'id')
      const personResponse = await client.send('POST', '/v1/people', {
        body: { name: 'Alex Rivera', email: 'alex@example.com' },
        cookie: acme.cookie,
      })
      const personId = readString(await personResponse.json(), 'id')

      await submitContact((ids) =>
        filledIn(ids, { [ids.Company ?? '']: 'Example Co', [ids['Job title'] ?? '']: 'Head of Ops' }),
      )

      const rows = await database.db.select().from(positions).where(eq(positions.personId, personId))

      expect(rows.map((row) => ({ companyId: row.companyId, title: row.title }))).toEqual([
        { companyId, title: 'Head of Ops' },
      ])
    })

    /**
     * An email domain is not a company identifier. One company sends from
     * several, a consumer address belongs to none, and two people at unrelated
     * businesses can share one.
     */
    it('never takes the company domain from the address', async () => {
      await submitContact((ids) => filledIn(ids, { [ids.Company ?? '']: 'Example Co' }))

      const [company] = await database.db
        .select()
        .from(companies)
        .where(eq(companies.workspaceId, acme.workspaceId))

      expect(company?.name).toBe('Example Co')
      expect(company?.domain).toBeNull()
    })

    it('keeps two people on unrelated companies apart, whatever they send from', async () => {
      const form = await createForm()
      const ids = fieldIds(form)
      const key = formPath(form)

      await submit(key, {
        [ids.Name ?? '']: 'Alex Rivera',
        [ids.Email ?? '']: 'alex@gmail.com',
        [ids.Company ?? '']: 'Bracket Works',
      })
      await submit(key, {
        [ids.Name ?? '']: 'Sam Okafor',
        [ids.Email ?? '']: 'sam@gmail.com',
        [ids.Company ?? '']: 'Harbour Lane',
      })

      const rows = await database.db
        .select()
        .from(companies)
        .where(eq(companies.workspaceId, acme.workspaceId))

      expect(rows.map((row) => row.name).sort()).toEqual(['Bracket Works', 'Harbour Lane'])
    })

    it('uses a mapped company domain when the form asks for one', async () => {
      const form = await createForm({
        fields: [
          ...CONTACT_FIELDS,
          { label: 'Website', type: 'text', map_to: 'company.domain' },
        ],
      })
      const ids = fieldIds(form)

      await submit(formPath(form), {
        ...filledIn(ids),
        [ids.Company ?? '']: 'Example Co',
        [ids.Website ?? '']: 'https://www.example.com/pricing',
      })

      const [company] = await database.db
        .select()
        .from(companies)
        .where(eq(companies.workspaceId, acme.workspaceId))

      expect(company?.domain).toBe('www.example.com')
    })

    it('matches the same person again rather than creating a second one', async () => {
      const form = await createForm()
      const ids = fieldIds(form)
      const key = formPath(form)

      await submit(key, filledIn(ids))
      await submit(key, { [ids.Email ?? '']: 'ALEX@example.com', [ids.Name ?? '']: 'Alex' })

      const rows = await database.db
        .select()
        .from(people)
        .where(eq(people.workspaceId, acme.workspaceId))

      expect(rows).toHaveLength(1)
      // A matched person is never changed: the stored name is what the team has learned.
      expect(rows[0]?.name).toBe('Alex Rivera')
    })

    it('links to a company it matched by name and never gives it a domain', async () => {
      const created = await client.send('POST', '/v1/companies', {
        body: { name: 'Example Co' },
        cookie: acme.cookie,
      })

      expect(created.status).toBe(201)

      const form = await createForm({
        fields: [
          ...CONTACT_FIELDS,
          { label: 'Website', type: 'text', map_to: 'company.domain' },
        ],
      })
      const ids = fieldIds(form)

      await submit(formPath(form), {
        ...filledIn(ids),
        [ids.Company ?? '']: 'Example Co',
        [ids.Website ?? '']: 'example.com',
      })

      const rows = await database.db
        .select()
        .from(companies)
        .where(eq(companies.workspaceId, acme.workspaceId))

      // Matched by name. A name is a claim anybody can type, so the domain the
      // visitor gave goes nowhere: answers are written only on a company the submit creates.
      expect(rows).toHaveLength(1)
      expect(rows[0]?.domain).toBeNull()
    })

    it('reuses the position a person already holds at a company', async () => {
      const form = await createForm()
      const ids = fieldIds(form)
      const key = formPath(form)

      await submit(
        key,
        filledIn(ids, { [ids.Company ?? '']: 'Example Co', [ids['Job title'] ?? '']: 'Head of Ops' }),
      )
      await submit(
        key,
        filledIn(ids, { [ids.Company ?? '']: 'Example Co', [ids['Job title'] ?? '']: 'VP Operations' }),
      )

      const rows = await database.db
        .select()
        .from(positions)
        .where(eq(positions.workspaceId, acme.workspaceId))

      expect(rows).toHaveLength(1)
      expect(rows[0]?.title).toBe('Head of Ops')
    })

    it('records the submission with its answers and every id it produced', async () => {
      const form = await createForm()
      const ids = fieldIds(form)
      const response = await submit(
        formPath(form),
        filledIn(ids, { [ids.Message ?? '']: 'Interested in a demo' }),
      )
      const parsed = formSubmitResultSchema.parse(readRecord(await response.json()))

      expect(parsed.formId).toBe(readString(form, 'id'))

      const listed = await client.send(`GET`, `/v1/forms/${readString(form, 'id')}/submissions`, {
        cookie: acme.cookie,
      })
      const rows = readList(await listed.json()).map((row) => formSubmissionSchema.parse(row))

      expect(rows).toHaveLength(1)
      expect(rows[0]?.answers[ids.Message ?? '']).toBe('Interested in a demo')
      // The record ids live on the stored submission, read over the
      // authenticated API, not on the public submit response.
      expect(rows[0]?.dealId).toBeNull()

      const detail = await client.send(
        'GET',
        `/v1/forms/${readString(form, 'id')}/submissions/${rows[0]?.id ?? ''}`,
        { cookie: acme.cookie },
      )
      const one = formSubmissionSchema.parse(readRecord(await detail.json()))

      expect(detail.status).toBe(200)
      expect(one.id).toBe(rows[0]?.id)
      expect(one.answers[ids.Message ?? '']).toBe('Interested in a demo')
    })

    it('answers 404 for a submission that is not on the form', async () => {
      const form = await createForm()
      const response = await client.send(
        'GET',
        `/v1/forms/${readString(form, 'id')}/submissions/sub_missing`,
        { cookie: acme.cookie },
      )

      expect(response.status).toBe(404)
    })

    it('lists submissions filtered by the record they touched', async () => {
      // Two forms, one submit each — different people, so filtering by the
      // second person's id must return only the second form's submission.
      await submitContact((ids) => filledIn(ids))
      await submitContact((ids) =>
        filledIn(ids, { [ids.Name ?? '']: 'Blake Jones', [ids.Email ?? '']: 'blake@example.com' }),
      )

      const [firstPerson, secondPerson] = await database.db
        .select()
        .from(people)
        .where(eq(people.workspaceId, acme.workspaceId))
        .orderBy(asc(people.createdAt))

      const response = await client.send(
        'GET',
        `/v1/form-submissions?target_type=person&target_id=${secondPerson?.id ?? ''}`,
        { cookie: acme.cookie },
      )

      expect(response.status).toBe(200)

      const rows = readList(await response.json()).map((row) => formSubmissionSchema.parse(row))

      expect(rows).toHaveLength(1)
      expect(rows[0]?.personId).toBe(secondPerson?.id)
      expect(rows[0]?.personId).not.toBe(firstPerson?.id)
    })

    it('refuses a bad target_type with a 422', async () => {
      const response = await client.send(
        'GET',
        '/v1/form-submissions?target_type=raise&target_id=any',
        { cookie: acme.cookie },
      )

      expect(response.status).toBe(422)
    })

    it('refuses missing filters with a 422', async () => {
      const response = await client.send('GET', '/v1/form-submissions', { cookie: acme.cookie })

      expect(response.status).toBe(422)
    })

    it('files the submission on the person timeline, attributed to the form', async () => {
      await submitContact((ids) => filledIn(ids))

      const rows = await database.db
        .select()
        .from(activities)
        .where(eq(activities.workspaceId, acme.workspaceId))
      const submitted = rows.find((row) => row.action.startsWith('Submitted via'))

      expect(submitted?.action).toBe('Submitted via Website contact')
      expect(submitted?.actorLabel).toBe('Form')
      expect(submitted?.actorMemberId).toBeNull()
      expect(submitted?.targetType).toBe('person')
    })

    it('refuses a paused form with a 409', async () => {
      const form = await createForm({ status: 'paused' })
      const response = await submit(formPath(form), filledIn(fieldIds(form)))

      expect(response.status).toBe(409)
    })

    it('refuses a blank answer to a required field', async () => {
      const form = await createForm()
      const ids = fieldIds(form)
      const response = await submit(formPath(form), {
        [ids.Email ?? '']: 'alex@example.com',
      })

      expect(response.status).toBe(422)
      expect(JSON.stringify(await response.json())).toContain('Name is required')
    })

    it('refuses answers with no email with a 422', async () => {
      const form = await createForm()
      const ids = fieldIds(form)
      const response = await submit(formPath(form), {
        [ids.Name ?? '']: 'Alex Rivera',
        [ids.Email ?? '']: '  ',
      })

      expect(response.status).toBe(422)
    })

    it('refuses an answer for a field the form does not have with a 409', async () => {
      const form = await createForm()
      const ids = fieldIds(form)
      const response = await submit(
        formPath(form),
        filledIn(ids, { ff_ghost: 'x' }),
      )

      expect(response.status).toBe(409)
      expect(await response.json()).toEqual({
        error: {
          code: 'conflict',
          message: 'This form has changed. Reload the page and try again.',
          details: [{ field: 'answers.ff_ghost', message: 'This form no longer has this field' }],
        },
      })

      const rows = await database.db
        .select()
        .from(formSubmissions)
        .where(eq(formSubmissions.workspaceId, acme.workspaceId))

      expect(rows).toHaveLength(0)
    })

    /**
     * The defect this guards: a page loaded before fields were removed still
     * sends their ids. Checked as answers, that read as a 422 with an
     * "is required" error for every new field, which the page does not show.
     */
    it('refuses a page loaded before its fields were removed with a 409 and nothing else', async () => {
      const form = await createForm()
      const stale = fieldIds(form)
      const changed = await client.send('PATCH', `/v1/forms/${readString(form, 'id')}`, {
        body: {
          fields: [
            { label: 'Work email', type: 'email', map_to: 'person.email', required: true },
            { label: 'Message', type: 'textarea', map_to: 'submission' },
          ],
        },
        cookie: acme.cookie,
      })

      expect(changed.status).toBe(200)

      const response = await submit(formPath(form), {
        [stale.Name ?? '']: 'Alex Rivera',
        [stale.Email ?? '']: 'alex@example.com',
      })
      const body = readRecord(await response.json())
      const error = readRecord(body.error)

      expect(response.status).toBe(409)
      expect(error.code).toBe('conflict')
      expect(error.details).toEqual([
        { field: `answers.${stale.Name ?? ''}`, message: 'This form no longer has this field' },
        { field: `answers.${stale.Email ?? ''}`, message: 'This form no longer has this field' },
      ])
    })

    it('answers 404 for a key no form carries', async () => {
      const response = await submit('not-a-real-key', { anything: 'x' })

      expect(response.status).toBe(404)
    })

    it('writes nothing when the answers are refused', async () => {
      const form = await createForm()
      const ids = fieldIds(form)

      await submit(formPath(form), { [ids.Name ?? '']: 'Alex' })

      const rows = await database.db
        .select()
        .from(people)
        .where(eq(people.workspaceId, acme.workspaceId))

      expect(rows).toHaveLength(0)
    })
  })

  describe('a form that creates deals', () => {
    const dealForm = { create_deal: true, deal_name_template: '{{company.name}} — website' }

    it('creates the deal, names it from the template, and links the person', async () => {
      await submitContact((ids) => filledIn(ids, { [ids.Company ?? '']: 'Example Co' }), dealForm)

      const [deal] = await database.db
        .select()
        .from(deals)
        .where(eq(deals.workspaceId, acme.workspaceId))
      const [person] = await database.db
        .select()
        .from(people)
        .where(eq(people.workspaceId, acme.workspaceId))

      expect(deal?.name).toBe('Example Co — website')
      expect(deal?.valueCents).toBe(0)
      expect(deal?.ownerId).not.toBeNull()
      expect(deal?.expectedClose).not.toBeNull()

      const linked = await client.send(
        'GET',
        `/v1/deals/${deal?.id ?? ''}`,
        { cookie: acme.cookie },
      )
      const body = readRecord(await linked.json())

      expect(body.person_ids).toEqual([person?.id])
    })

    it('opens the deal in the first open stage when the form names none', async () => {
      await submitContact(
        (ids) => filledIn(ids, { [ids.Company ?? '']: 'Example Co' }),
        dealForm,
      )

      const stages = await client.send('GET', '/v1/pipeline_stages?kind=deal', { cookie: acme.cookie })
      const firstStage = readString(readList(await stages.json())[0] ?? {}, 'id')
      const [deal] = await database.db
        .select()
        .from(deals)
        .where(eq(deals.workspaceId, acme.workspaceId))

      expect(deal?.stageId).toBe(firstStage)
    })

    /**
     * The form has a company field, so a visitor who skips it resolves no
     * company. A deal belongs to a company, so there is no deal to create and
     * the submission says so rather than inventing one.
     */
    it('creates no deal when the visitor named no company', async () => {
      await submitContact((ids) => filledIn(ids), dealForm)

      const rows = await database.db
        .select()
        .from(deals)
        .where(eq(deals.workspaceId, acme.workspaceId))

      expect(rows).toHaveLength(0)
    })

    /**
     * The form author is told at configuration time, because the alternative is
     * a form that silently never creates the deals it promises.
     */
    it('refuses a deal-creating form with no company field at all', async () => {
      const response = await client.send('POST', '/v1/forms', {
        body: {
          name: 'Broken',
          create_deal: true,
          fields: [
            { label: 'Name', type: 'text', map_to: 'person.name' },
            { label: 'Email', type: 'email', map_to: 'person.email', required: true },
          ],
        },
        cookie: acme.cookie,
      })

      expect(response.status).toBe(422)
      expect(JSON.stringify(await response.json())).toContain('company.name or company.domain')
    })

    /** Turning the flag on is what breaks it, and that request names no fields. */
    it('refuses turning deal creation on when the stored fields cannot support it', async () => {
      const form = await createForm({
        fields: [
          { label: 'Name', type: 'text', map_to: 'person.name' },
          { label: 'Email', type: 'email', map_to: 'person.email', required: true },
        ],
      })
      const response = await client.send('PATCH', `/v1/forms/${readString(form, 'id')}`, {
        body: { create_deal: true },
        cookie: acme.cookie,
      })

      expect(response.status).toBe(422)
    })

    it('files the deal on its own timeline, attributed to the form', async () => {
      await submitContact(
        (ids) => filledIn(ids, { [ids.Company ?? '']: 'Example Co' }),
        dealForm,
      )

      const rows = await database.db
        .select()
        .from(activities)
        .where(eq(activities.workspaceId, acme.workspaceId))
      const created = rows.find((row) => row.targetType === 'deal')

      expect(created?.action).toBe('created Deal via Website contact')
      expect(created?.actorLabel).toBe('Form')
    })
  })

  describe('the auth boundary', () => {
    it('refuses the management list without credentials', async () => {
      const response = await client.send('GET', '/v1/forms')

      expect(response.status).toBe(401)
    })

    it('refuses the submissions list without credentials', async () => {
      const form = await createForm()
      const response = await client.send('GET', `/v1/forms/${readString(form, 'id')}/submissions`)

      expect(response.status).toBe(401)
    })

    /** The slug names a form; it grants nothing else. */
    it('does not let a slug reach the management surface', async () => {
      const form = await createForm()
      const response = await client.send('GET', '/v1/forms', {
        bearer: readString(form, 'slug'),
      })

      expect(response.status).toBe(401)
    })

    it('answers a CORS preflight on the submit endpoint', async () => {
      const form = await createForm()
      const response = await harness.app.request(
        `/v1/public/workspaces/${formPath(form)}/submit`,
        {
          method: 'OPTIONS',
          headers: {
            Origin: 'https://example.com',
            'Access-Control-Request-Method': 'POST',
            'Access-Control-Request-Headers': 'content-type',
          },
        },
      )

      expect(response.status).toBe(204)
      expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*')
    })

    /** No `Allow-Credentials`, so a browser never attaches a reader's session cookie. */
    it('answers a submit cross-origin without allowing credentials', async () => {
      const form = await createForm()
      const ids = fieldIds(form)
      const response = await harness.app.request(
        `/v1/public/workspaces/${formPath(form)}/submit`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'https://example.com' },
          body: JSON.stringify({ answers: filledIn(ids) }),
        },
      )

      expect(response.status).toBe(201)
      expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*')
      expect(response.headers.get('Access-Control-Allow-Credentials')).toBeNull()
    })

    it('leaves the authenticated surface without CORS headers', async () => {
      const response = await harness.app.request('/v1/forms', {
        headers: { Origin: 'https://example.com' },
      })

      expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull()
    })
  })

  describe('the hosted embed page', () => {
    it('serves the form as HTML, with no credentials', async () => {
      const form = await createForm({ title: 'Talk to Acme' })
      const response = await client.send(
        'GET',
        `/v1/public/workspaces/${embedPath(form)}/embed`,
      )

      expect(response.status).toBe(200)
      expect(response.headers.get('Content-Type')).toContain('text/html')

      const page = await response.text()

      expect(page).toContain('class="layout-embed"')
      expect(page).toContain('<label')
      expect(page).toContain('Job title')
      expect(page).not.toContain('class="eyebrow"')
      expect(page).not.toContain('<h1>Talk to Acme</h1>')
      expect(page).toContain(`/v1/public/workspaces/${formPath(form)}/submit`)
    })

    it('serves the hosted page layout with workspace chrome when view=page', async () => {
      const form = await createForm({ title: 'Talk to Acme' })
      const response = await client.send(
        'GET',
        `/v1/public/workspaces/${embedPath(form)}/embed?view=page`,
      )

      const page = await response.text()

      expect(page).toContain('class="layout-page"')
      expect(page).toContain('<div class="eyebrow">Acme</div>')
      expect(page).toContain('<h1>Talk to Acme</h1>')
    })

    it('defaults the public heading to the form name when title is omitted', async () => {
      const form = await createForm()
      const response = await client.send(
        'GET',
        `/v1/public/workspaces/${embedPath(form)}/embed?view=page`,
      )

      expect(await response.text()).toContain('<h1>Website contact</h1>')
    })

    it('sends a policy that allows framing and forbids outside sources', async () => {
      const form = await createForm()
      const response = await client.send(
        'GET',
        `/v1/public/workspaces/${embedPath(form)}/embed`,
      )
      const policy = response.headers.get('Content-Security-Policy') ?? ''

      expect(policy).toContain('frame-ancestors *')
      expect(policy).toContain("default-src 'none'")
      expect(response.headers.get('X-Frame-Options')).toBeNull()
    })

    /** The embed path for a form, asked with an `If-None-Match` the client chose. */
    function loadEmbed(form: Record<string, unknown>, ifNoneMatch?: string): Promise<Response> {
      return Promise.resolve(
        harness.app.request(`/v1/public/workspaces/${embedPath(form)}/embed`, {
          headers: ifNoneMatch === undefined ? {} : { 'If-None-Match': ifNoneMatch },
        }),
      )
    }

    /**
     * An edit gives every field a new id, and a page kept from before it gets a
     * 409 on submit. A reload must then fetch the new page, so every load asks.
     */
    it('makes the browser ask again on every load, with a validator', async () => {
      const response = await loadEmbed(await createForm())

      expect(response.status).toBe(200)
      expect(response.headers.get('Cache-Control')).toBe('no-cache')
      expect(response.headers.get('ETag')).toMatch(/^"[A-Za-z0-9_-]+"$/u)
    })

    it('answers 304 with no body when the page has not changed', async () => {
      const form = await createForm()
      const first = await loadEmbed(form)
      const etag = first.headers.get('ETag') ?? ''
      const response = await loadEmbed(form, etag)

      expect(response.status).toBe(304)
      expect(await response.text()).toBe('')
      expect(response.headers.get('ETag')).toBe(etag)
      expect(response.headers.get('Cache-Control')).toBe('no-cache')
      // The browser merges these into the stored page. Without the policy the
      // middleware would add X-Frame-Options: DENY and the iframe would stop.
      expect(response.headers.get('Content-Security-Policy')).toBe(
        first.headers.get('Content-Security-Policy'),
      )
      expect(response.headers.get('X-Frame-Options')).toBeNull()
    })

    it('matches a weak or listed tag as well as the bare one', async () => {
      const form = await createForm()
      const etag = (await loadEmbed(form)).headers.get('ETag') ?? ''

      expect((await loadEmbed(form, `W/${etag}`)).status).toBe(304)
      expect((await loadEmbed(form, `"other", ${etag}`)).status).toBe(304)
      expect((await loadEmbed(form, '"other"')).status).toBe(200)
    })

    it('sends the new page after the field list changes', async () => {
      const form = await createForm()
      const before = await loadEmbed(form)
      const etag = before.headers.get('ETag') ?? ''
      const oldIds = fieldIds(form)

      const edit = await client.send('PATCH', `/v1/forms/${readString(form, 'id')}`, {
        body: { fields: [{ label: 'Work email', type: 'email', map_to: 'person.email' }] },
        cookie: acme.cookie,
      })

      expect(before.status).toBe(200)
      expect(edit.status).toBe(200)

      const after = await loadEmbed(form, etag)
      const page = await after.text()

      expect(after.status).toBe(200)
      expect(after.headers.get('ETag')).not.toBe(etag)
      expect(page).toContain('Work email')
      for (const id of Object.values(oldIds)) {
        expect(page).not.toContain(id)
      }
    })

    /** The view is part of the page, so each layout has its own tag. */
    it('gives the hosted layout and the bare embed different tags', async () => {
      const form = await createForm()
      const embed = (await loadEmbed(form)).headers.get('ETag')
      const hosted = (
        await harness.app.request(`/v1/public/workspaces/${embedPath(form)}/embed?view=page`)
      ).headers.get('ETag')

      expect(hosted).not.toBe(embed)
    })

    it('renders a paused form as closed rather than as a dead form', async () => {
      const form = await createForm({ status: 'paused' })
      const response = await client.send(
        'GET',
        `/v1/public/workspaces/${embedPath(form)}/embed`,
      )

      expect(await response.text()).toContain('not accepting submissions')
    })

    it('answers 404 for a form id the workspace does not have', async () => {
      const response = await client.send(
        'GET',
        `/v1/public/workspaces/${acme.workspaceId}/forms/form_not_real/embed`,
      )

      expect(response.status).toBe(404)
    })

    /** The embed is addressed by id, so a slug in its place finds nothing. */
    it('answers 404 for an embed addressed by slug', async () => {
      const form = await createForm({ slug: 'by-slug' })

      expect(
        (await client.send('GET', `/v1/public/workspaces/${formPath(form)}/embed`)).status,
      ).toBe(404)
    })

    /** The workspace in the URL scopes the lookup: neither id nor slug leaks across tenants. */
    it('answers 404 for a real form under another workspace id', async () => {
      const form = await createForm({ slug: 'only-acme' })
      const other = await client.owner('beth@example.com')
      const embed = `${other.workspaceId}/forms/${readString(form, 'id')}`

      expect((await client.send('GET', `/v1/public/workspaces/${embed}/embed`)).status).toBe(404)
      expect(
        (await submit(`${other.workspaceId}/forms/only-acme`, filledIn(fieldIds(form)))).status,
      ).toBe(404)
    })

    it('no longer answers the old unscoped URL', async () => {
      const form = await createForm({ slug: 'old-style' })
      const response = await client.send('GET', `/v1/public/forms/${readString(form, 'slug')}/embed`)

      expect(response.status).toBe(404)
    })
  })

  describe('post-submit actions', () => {
    async function firstStageOfKind(kind: string): Promise<string> {
      const response = await client.send('GET', `/v1/pipeline_stages?kind=${kind}`, {
        cookie: acme.cookie,
      })
      const stage = readList(await response.json())[0]

      return readString(stage ?? {}, 'id')
    }

    async function submissionFor(formId: string): Promise<Record<string, unknown>> {
      const response = await client.send('GET', `/v1/forms/${formId}/submissions`, {
        cookie: acme.cookie,
      })
      const [row] = readList(await response.json())

      expect(row).toBeDefined()

      return row as Record<string, unknown>
    }

    it('creates a Deal through the runner and logs one create_deal:ok entry', async () => {
      const form = await createForm({ create_deal: true })
      const ids = fieldIds(form)
      const response = await submit(
        formPath(form),
        filledIn(ids, { [ids.Company ?? '']: 'Analytical Engines' }),
      )

      expect(response.status).toBe(201)

      const submission = await submissionFor(readString(form, 'id'))

      expect(submission.deal_id).toEqual(expect.stringMatching(/^deal_/u))
      expect(submission.action_log).toEqual([
        expect.objectContaining({ action: 'create_deal', status: 'ok' }),
      ])
    })

    it('creates an Opportunity without a company and stamps opportunity_id', async () => {
      const form = await createForm({
        create_opportunity: true,
        opportunity_kind: 'Grant',
      })
      const ids = fieldIds(form)
      const response = await submit(formPath(form), filledIn(ids))

      expect(response.status).toBe(201)

      const submission = await submissionFor(readString(form, 'id'))

      expect(submission.opportunity_id).toEqual(expect.stringMatching(/^opp_/u))
      expect(submission.action_log).toEqual([
        expect.objectContaining({ action: 'create_opportunity', status: 'ok' }),
      ])
    })

    it('skips create_partnership when no company was resolved', async () => {
      const form = await createForm({
        create_partnership: true,
        partnership_kind: 'Reseller',
      })
      const ids = fieldIds(form)
      const response = await submit(formPath(form), filledIn(ids))

      expect(response.status).toBe(201)

      const submission = await submissionFor(readString(form, 'id'))

      expect(submission.partnership_id).toBeNull()
      expect(submission.action_log).toEqual([
        expect.objectContaining({ action: 'create_partnership', status: 'skipped' }),
      ])
    })

    it('merges person_tags into the submitter without overwriting anything set by hand', async () => {
      const form = await createForm({ person_tags: ['inbound', 'website'] })
      const ids = fieldIds(form)

      await submit(formPath(form), filledIn(ids))

      const submission = await submissionFor(readString(form, 'id'))
      const personId = String(submission.person_id)
      const personResponse = await client.send('GET', `/v1/people/${personId}`, {
        cookie: acme.cookie,
      })
      const person = readRecord(await personResponse.json())

      expect(person.tags).toEqual(expect.arrayContaining(['inbound', 'website']))
      expect(submission.action_log).toEqual(
        expect.arrayContaining([expect.objectContaining({ action: 'tag_person', status: 'ok' })]),
      )
    })

    it('adds the submitter to a person list configured on the form', async () => {
      const listResponse = await client.send('POST', '/v1/lists', {
        body: { name: 'Inbound leads', target_type: 'person' },
        cookie: acme.cookie,
      })
      const listId = readString(await listResponse.json(), 'id')

      const form = await createForm({ list_ids: [listId] })
      const ids = fieldIds(form)

      await submit(formPath(form), filledIn(ids))

      const submission = await submissionFor(readString(form, 'id'))
      const membershipResponse = await client.send('GET', `/v1/lists/${listId}/members`, {
        cookie: acme.cookie,
      })
      const members = readList(await membershipResponse.json())

      expect(members.map((row) => row.target_id)).toContain(submission.person_id)
      expect(submission.action_log).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ action: `add_list:${listId}`, status: 'ok' }),
        ]),
      )
    })

    describe('an Add to list field', () => {
      async function createList(name: string, targetType = 'person'): Promise<string> {
        const response = await client.send('POST', '/v1/lists', {
          body: { name, target_type: targetType },
          cookie: acme.cookie,
        })

        expect(response.status).toBe(201)

        return readString(await response.json(), 'id')
      }

      function listField(listIds: readonly string[], extra: Record<string, unknown> = {}): Record<string, unknown> {
        return {
          label: 'Add me to the mailing list',
          type: 'list',
          map_to: 'lists',
          statement: 'One email a month.',
          list_ids: listIds,
          list_labels: { [listIds[0] ?? '']: 'Yes!' },
          ...extra,
        }
      }

      async function memberIds(listId: string): Promise<unknown[]> {
        const response = await client.send('GET', `/v1/lists/${listId}/members`, {
          cookie: acme.cookie,
        })

        return readList(await response.json()).map((row) => row.target_id)
      }

      it('stores the lists and labels, and adds the submitter only to the ticked lists', async () => {
        const news = await createList('Monthly digest')
        const events = await createList('Launch invites')
        const form = await createForm({ fields: [...CONTACT_FIELDS, listField([news, events])] })
        const field = (form.fields as Record<string, unknown>[]).find((row) => row.type === 'list')

        expect(field).toMatchObject({
          map_to: 'lists',
          statement: 'One email a month.',
          list_ids: [news, events],
          list_labels: { [news]: 'Yes!' },
        })

        const ids = fieldIds(form)
        const response = await submit(
          formPath(form),
          filledIn(ids, { [ids['Add me to the mailing list'] ?? '']: news }),
        )

        expect(response.status).toBe(201)

        const submission = await submissionFor(readString(form, 'id'))

        expect(await memberIds(news)).toEqual([submission.person_id])
        expect(await memberIds(events)).toEqual([])
        expect(submission.action_log).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ action: `add_list:${news}`, status: 'ok' }),
          ]),
        )
      })

      it('adds the resolved company to a ticked company list', async () => {
        const accounts = await createList('Accounts', 'company')
        const form = await createForm({ fields: [...CONTACT_FIELDS, listField([accounts])] })
        const ids = fieldIds(form)

        await submit(
          formPath(form),
          filledIn(ids, {
            [ids.Company ?? '']: 'Analytical Engines',
            [ids['Add me to the mailing list'] ?? '']: accounts,
          }),
        )

        const submission = await submissionFor(readString(form, 'id'))

        expect(await memberIds(accounts)).toEqual([submission.company_id])
      })

      it('adds nobody when no box is ticked, and refuses that when the field is required', async () => {
        const news = await createList('Monthly digest')
        const optional = await createForm({ fields: [...CONTACT_FIELDS, listField([news])] })

        expect((await submit(formPath(optional), filledIn(fieldIds(optional)))).status).toBe(201)
        expect(await memberIds(news)).toEqual([])

        const required = await createForm({
          slug: 'required-lists',
          fields: [...CONTACT_FIELDS, listField([news], { required: true })],
        })

        expect((await submit(formPath(required), filledIn(fieldIds(required)))).status).toBe(422)
      })

      it('refuses a list that does not exist or targets neither person nor company', async () => {
        const deals = await createList('Deals', 'deal')

        for (const listIds of [['list_missing'], [deals]]) {
          const response = await client.send('POST', '/v1/forms', {
            body: { name: 'Website contact', fields: [...CONTACT_FIELDS, listField(listIds)] },
            cookie: acme.cookie,
          })

          expect(response.status).toBe(422)
          expect(JSON.stringify(await response.json())).toContain('fields.5.list_ids')
        }
      })

      it('accepts a field with no label', async () => {
        const news = await createList('Monthly digest')
        const form = await createForm({ fields: [...CONTACT_FIELDS, listField([news], { label: '' })] })
        const field = (form.fields as Record<string, unknown>[]).find((row) => row.type === 'list')

        expect(field).toMatchObject({ label: '' })
      })

      it('renders the checkbox text on the embed', async () => {
        const news = await createList('Monthly digest')
        const events = await createList('Launch invites')
        const form = await createForm({ fields: [...CONTACT_FIELDS, listField([news, events])] })
        const html = await loadEmbed(form)

        expect(html).toContain('Add me to the mailing list')
        expect(html).toContain('>Yes!</label>')
        expect(html).toContain('>Launch invites</label>')
      })

      it('drops a deleted list from the field', async () => {
        const news = await createList('Monthly digest')
        const events = await createList('Launch invites')
        const form = await createForm({ fields: [...CONTACT_FIELDS, listField([news, events])] })
        const deleted = await client.send('DELETE', `/v1/lists/${news}`, { cookie: acme.cookie })

        expect(deleted.status).toBe(204)

        await harness.services.events.drain()

        const response = await client.send('GET', `/v1/forms/${readString(form, 'id')}`, {
          cookie: acme.cookie,
        })
        const reread = readRecord(await response.json())
        const field = (reread.fields as Record<string, unknown>[]).find((row) => row.type === 'list')

        expect(field).toMatchObject({ list_ids: [events], list_labels: {} })
        expect(await loadEmbed(reread)).not.toContain('Yes!')
      })
    })

    it('links the submitter to an attach_target through person_links', async () => {
      const stageId = await firstStageOfKind('opportunity')
      const oppResponse = await client.send('POST', '/v1/opportunities', {
        body: { name: 'Q4 accelerator', kind: 'Accelerator', stage_id: stageId },
        cookie: acme.cookie,
      })
      const opportunityId = readString(await oppResponse.json(), 'id')

      const form = await createForm({
        attach_targets: [{ target_type: 'opportunity', target_id: opportunityId }],
      })
      const ids = fieldIds(form)

      await submit(formPath(form), filledIn(ids))

      const submission = await submissionFor(readString(form, 'id'))
      const opportunityResponse = await client.send('GET', `/v1/opportunities/${opportunityId}`, {
        cookie: acme.cookie,
      })
      const opportunity = readRecord(await opportunityResponse.json())

      expect(opportunity.person_ids).toEqual([submission.person_id])
      expect(submission.action_log).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            action: `attach:opportunity:${opportunityId}`,
            status: 'ok',
          }),
        ]),
      )
    })

    it('drops the attach action for a target the API deleted, keeping later actions running', async () => {
      // The proof-of-savepoint mechanics live in `src/runtime/savepoint.test.ts`.
      // Here the assertion is the sibling behaviour: deleting a target through
      // the API cascades to `form_attach_targets` via `attachedRecords.ts`, so
      // the form no longer tries to attach and the submit runs the rest.
      const stageId = await firstStageOfKind('opportunity')
      const oppResponse = await client.send('POST', '/v1/opportunities', {
        body: { name: 'Q4 accelerator', kind: 'Accelerator', stage_id: stageId },
        cookie: acme.cookie,
      })
      const opportunityId = readString(await oppResponse.json(), 'id')
      const form = await createForm({
        attach_targets: [{ target_type: 'opportunity', target_id: opportunityId }],
        person_tags: ['inbound'],
      })

      await client.send('DELETE', `/v1/opportunities/${opportunityId}`, { cookie: acme.cookie })

      const ids = fieldIds(form)
      const response = await submit(formPath(form), filledIn(ids))

      expect(response.status).toBe(201)

      const submission = await submissionFor(readString(form, 'id'))
      const actions = Array.isArray(submission.action_log) ? submission.action_log : []
      const actionNames = actions.map((entry: unknown) =>
        String((entry as Record<string, unknown>).action ?? ''),
      )

      expect(actionNames).not.toContain(`attach:opportunity:${opportunityId}`)
      expect(submission.action_log).toEqual(
        expect.arrayContaining([expect.objectContaining({ action: 'tag_person', status: 'ok' })]),
      )
    })

    it('refuses create_partnership without a company mapping at form write', async () => {
      const response = await client.send('POST', '/v1/forms', {
        body: {
          name: 'Broken partnership form',
          fields: CONTACT_FIELDS.filter((field) => !field.map_to.startsWith('company.')),
          create_partnership: true,
          partnership_kind: 'Reseller',
        },
        cookie: acme.cookie,
      })

      expect(response.status).toBe(422)
      expect(JSON.stringify(await response.json())).toContain('creates partnerships needs')
    })

    it('accepts create_opportunity with no kind at form write', async () => {
      const response = await client.send('POST', '/v1/forms', {
        body: {
          name: 'Kindless opportunity',
          fields: CONTACT_FIELDS,
          create_opportunity: true,
        },
        cookie: acme.cookie,
      })

      expect(response.status).toBe(201)

      const stored = (await response.json()) as {
        readonly create_opportunity: boolean
        readonly opportunity_kind: string | null
      }

      expect(stored.create_opportunity).toBe(true)
      // Optional now — the trigger is on, but the kind was never set. The
      // opportunity created on submit will carry the shape's own default
      // (empty string on the record).
      expect(stored.opportunity_kind).toBeNull()
    })

    it('refuses a list_id targeting a type other than person or company', async () => {
      const stageId = await firstStageOfKind('deal')
      // A deal list is a valid list but not a valid form action target.
      const listResponse = await client.send('POST', '/v1/lists', {
        body: { name: 'All deals', target_type: 'deal' },
        cookie: acme.cookie,
      })
      const listId = readString(await listResponse.json(), 'id')

      const response = await client.send('POST', '/v1/forms', {
        body: {
          name: 'Bad list form',
          fields: CONTACT_FIELDS,
          list_ids: [listId],
        },
        cookie: acme.cookie,
      })

      expect(response.status).toBe(422)
      expect(JSON.stringify(await response.json())).toContain('must target person or company')
      // Silence the unused `stageId` — it exists so a future test in this
      // block can spell out the deal it wants a list of, but the failure
      // above already covers what this test is proving.
      void stageId
    })

    it('refuses an unknown attach_target with 404', async () => {
      const response = await client.send('POST', '/v1/forms', {
        body: {
          name: 'Bad attach form',
          fields: CONTACT_FIELDS,
          attach_targets: [{ target_type: 'opportunity', target_id: 'opp_missing' }],
        },
        cookie: acme.cookie,
      })

      expect(response.status).toBe(404)
    })

    it('does not double-tag or double-link on a resubmission from the same person', async () => {
      const form = await createForm({ person_tags: ['inbound'] })
      const ids = fieldIds(form)

      await submit(formPath(form), filledIn(ids))
      await submit(formPath(form), filledIn(ids))

      const submissions = readList(
        await (
          await client.send('GET', `/v1/forms/${readString(form, 'id')}/submissions`, {
            cookie: acme.cookie,
          })
        ).json(),
      )

      expect(submissions).toHaveLength(2)

      const [second, first] = submissions
      const personId = String(second?.person_id ?? '')

      // Second submit is idempotent: the tag merge logs ok and adds nothing.
      const personResponse = await client.send('GET', `/v1/people/${personId}`, {
        cookie: acme.cookie,
      })
      const person = readRecord(await personResponse.json())

      // Exactly one 'inbound' — the second submit must not append a duplicate.
      expect(person.tags).toEqual(['inbound'])
      expect(String(first?.person_id ?? '')).toBe(personId)
    })
  })

  describe('a consent field', () => {
    interface ConsentSetup {
      readonly form: Record<string, unknown>
      readonly answers: Record<string, string>
    }

    /** A purpose, and a form whose one checkbox grants it. */
    async function consentForm(): Promise<ConsentSetup> {
      const purpose = await client.send('POST', '/v1/consent_purposes', {
        cookie: acme.cookie,
        body: { slug: 'newsletter', label: 'Newsletter' },
      })

      expect(purpose.status).toBe(201)

      const purposeId = readString(await purpose.json(), 'id')
      const form = await createForm({
        fields: [
          ...CONTACT_FIELDS,
          {
            label: 'Keep in touch',
            type: 'consent',
            map_to: 'person.consent',
            statement: 'I agree to receive:',
            consent_purpose_ids: [purposeId],
          },
        ],
      })
      const ids = fieldIds(form)

      return { form, answers: filledIn(ids, { [ids['Keep in touch'] ?? '']: purposeId }) }
    }

    async function alex(): Promise<Record<string, unknown>> {
      const list = await client.send('GET', '/v1/people', { cookie: acme.cookie })
      const [person] = readList(await list.json())

      if (person === undefined) {
        throw new Error('Expected the submit to have made a person')
      }

      return person
    }

    function newsletterOf(person: Record<string, unknown>): Record<string, unknown> {
      const consents = Array.isArray(person.consents) ? person.consents.filter(isRecord) : []
      const entry = consents.find((consent) => consent.purpose_slug === 'newsletter')

      if (entry === undefined) {
        throw new Error(`Expected a newsletter consent on ${JSON.stringify(person.consents)}`)
      }

      return entry
    }

    async function activityActions(personId: string): Promise<string[]> {
      const response = await client.send(
        'GET',
        `/v1/activities?target_type=person&target_id=${personId}`,
        { cookie: acme.cookie },
      )

      return readList(await response.json()).map((activity) => String(activity.action))
    }

    it('grants the ticked purpose', async () => {
      const { form, answers } = await consentForm()

      expect((await submit(formPath(form), answers)).status).toBe(201)

      expect(newsletterOf(await alex())).toMatchObject({
        status: 'granted',
        source: `form:${readString(form, 'id')}`,
      })
    })

    it('does not set a withdrawn consent back to granted, and records the attempt', async () => {
      const { form, answers } = await consentForm()

      await submit(formPath(form), answers)

      const personId = readString(await alex(), 'id')
      const withdrawn = await client.send('PATCH', `/v1/people/${personId}`, {
        cookie: acme.cookie,
        body: { consents: [{ purpose_slug: 'newsletter', status: 'withdrawn' }] },
      })

      expect(withdrawn.status).toBe(200)

      // Anybody who knows the address can send this. It needs no credentials.
      expect((await submit(formPath(form), answers)).status).toBe(201)

      expect(newsletterOf(await alex())).toMatchObject({ status: 'withdrawn', source: 'manual' })
      expect(await activityActions(personId)).toContain(
        'kept Newsletter consent withdrawn after a submit of Website contact',
      )
    })

    it('does not change a consent a member already recorded as granted', async () => {
      const { form, answers } = await consentForm()

      await submit(formPath(form), answers)

      const personId = readString(await alex(), 'id')

      // Withdrawn and granted again by hand: the row is now the member's.
      for (const status of ['withdrawn', 'granted']) {
        await client.send('PATCH', `/v1/people/${personId}`, {
          cookie: acme.cookie,
          body: { consents: [{ purpose_slug: 'newsletter', status }] },
        })
      }

      const before = newsletterOf(await alex())

      expect((await submit(formPath(form), answers)).status).toBe(201)

      // Same status, same source, same date: the submit wrote nothing on it.
      expect(newsletterOf(await alex())).toEqual(before)
      expect(before).toMatchObject({ status: 'granted', source: 'manual' })
      expect(await activityActions(personId)).toContain(
        'kept Newsletter consent granted after a submit of Website contact',
      )
    })

    it('lets a person in the workspace grant it again by hand', async () => {
      const { form, answers } = await consentForm()

      await submit(formPath(form), answers)

      const personId = readString(await alex(), 'id')

      for (const status of ['withdrawn', 'granted']) {
        await client.send('PATCH', `/v1/people/${personId}`, {
          cookie: acme.cookie,
          body: { consents: [{ purpose_slug: 'newsletter', status }] },
        })
      }

      expect(newsletterOf(await alex())).toMatchObject({ status: 'granted', source: 'manual' })
    })
  })
})
