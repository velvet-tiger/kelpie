import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { API_KEY_OBJECT_DATA_RESOURCES } from '@kelpie/schemas'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { resolveRestScope } from '../../lib/apiKeyScopes.ts'
import { createTestApp } from '../../testing/app.ts'
import type { TestApp } from '../../testing/app.ts'
import { createTestClient, readList, readRecord, readString } from '../../testing/client.ts'
import type { TestClient, TestOwner } from '../../testing/client.ts'
import { connectTestDatabase, testDatabaseUrl } from '../../testing/database.ts'
import type { TestDatabase } from '../../testing/database.ts'
import { TEST_ENVIRONMENT } from '../../testing/environment.ts'
import { createTestServices } from '../../testing/services.ts'
import { createAiModule } from '../ai/index.ts'
import { coreMigrationsDirectory, coreModules } from '../core.ts'
import { apiKeys } from './schema.ts'

/**
 * What a key can do with write and without delete, and with `write:objects`
 * and without `handbook:write`, on REST and on MCP, against real Postgres.
 *
 * Two tables below name the scope of every route and every tool that removes
 * something. A new one fails here until somebody decides which scope it needs.
 *
 * What the tables can see: a route with the method `DELETE`, a route whose
 * path ends in `/delete`, the routes in `OTHER_REMOVING_ROUTES`, and a tool
 * whose name ends in `_delete`, `_remove` or `_revoke` or whose scope is a
 * delete scope. What they cannot see: a route or a tool that removes records
 * under another name, such as a bulk delete on a `POST` path that does not
 * end in `/delete`, or a `PATCH` that drops rows. Add such a route to
 * `OTHER_REMOVING_ROUTES` when you write it. The app under test is the core
 * modules and the `ai` module; a module outside this repository is not here.
 */

const connectionString = testDatabaseUrl(process.env)

/** Routes that remove records with no `DELETE` method and no `/delete` in the path. */
const OTHER_REMOVING_ROUTES: readonly string[] = [
  'POST /v1/workspaces/:id/handbook/seed',
  'POST /v1/forms/:id/submissions/:submissionId/mark-spam',
]

/** Every `DELETE` route under `/v1`, the bulk delete that is a `POST`, and `OTHER_REMOVING_ROUTES`. */
const DELETE_ROUTE_SCOPES: Readonly<Record<string, string | null>> = {
  // Object data: the delete scope of the resource.
  'DELETE /v1/people/:id': 'people:delete',
  'DELETE /v1/companies/:id': 'companies:delete',
  'DELETE /v1/positions/:id': 'positions:delete',
  'DELETE /v1/deals/:id': 'deals:delete',
  'DELETE /v1/enquiries/:id': 'enquiries:delete',
  'DELETE /v1/opportunities/:id': 'opportunities:delete',
  'DELETE /v1/partnerships/:id': 'partnerships:delete',
  'DELETE /v1/raises/:id': 'raises:delete',
  'DELETE /v1/roles/:id': 'roles:delete',
  'DELETE /v1/candidates/:id': 'candidates:delete',
  'DELETE /v1/events/:id': 'events:delete',
  'DELETE /v1/attendances/:id': 'attendances:delete',
  'DELETE /v1/decisions/:id': 'decisions:delete',
  'DELETE /v1/plan_items/:id': 'plan_items:delete',
  'DELETE /v1/notes/:id': 'notes:delete',
  'DELETE /v1/lists/:id': 'lists:delete',
  'DELETE /v1/handbook_pages/:id': 'handbook:delete',
  'DELETE /v1/forms/:id': 'forms:delete',
  'DELETE /v1/forms/:id/submissions/:submissionId': 'forms:delete',
  'POST /v1/forms/:id/submissions/delete': 'forms:delete',
  // Ends a membership. The record and the list both stay.
  'DELETE /v1/lists/:id/members/:memberId': 'lists:write',
  // Object config and workspace admin: no delete scope, so the write scope.
  'DELETE /v1/form-blocked-senders/:id': 'forms:write',
  'DELETE /v1/custom_fields/:id': 'custom_fields:write',
  'DELETE /v1/pipeline_stages/:id': 'pipeline_stages:write',
  'DELETE /v1/consent_purposes/:id': 'consent_purposes:write',
  'DELETE /v1/webhooks/:id': 'webhooks:write',
  'DELETE /v1/api-keys/:id': 'api_keys:write',
  'DELETE /v1/agents/:id': 'agents:write',
  'DELETE /v1/import/jobs/:id': 'import_export:write',
  'DELETE /v1/workspaces/:id': 'workspace:write',
  'DELETE /v1/workspaces/:id/members/:memberId': 'members:write',
  'DELETE /v1/workspaces/:id/invites/:inviteId': 'invitations:write',
  'DELETE /v1/ai/settings': 'ai:write',
  // The route rule. With `replace: true` it deletes every page first, and the
  // service then asks for `handbook:delete` as well; a test below covers that.
  'POST /v1/workspaces/:id/handbook/seed': 'handbook:write',
  // The route rule. The service then asks for the delete scope of each record
  // the body names; a forms test covers that.
  'POST /v1/forms/:id/submissions/:submissionId/mark-spam': 'forms:write',
  // Session only: the service refuses every bearer credential.
  'POST /v1/account/delete': null,
  'DELETE /v1/auth/sessions/:id': null,
  'DELETE /v1/oauth/grants/:id': null,
  'DELETE /v1/oauth/connections/:id': null,
}

/** Every MCP tool that deletes, removes or revokes, and the scope it declares. */
const REMOVING_TOOL_SCOPES: Readonly<Record<string, string>> = {
  people_delete: 'people:delete',
  companies_delete: 'companies:delete',
  positions_delete: 'positions:delete',
  deals_delete: 'deals:delete',
  enquiries_delete: 'enquiries:delete',
  opportunities_delete: 'opportunities:delete',
  partnerships_delete: 'partnerships:delete',
  raises_delete: 'raises:delete',
  roles_delete: 'roles:delete',
  candidates_delete: 'candidates:delete',
  events_delete: 'events:delete',
  attendances_delete: 'attendances:delete',
  decisions_delete: 'decisions:delete',
  plan_items_delete: 'plan_items:delete',
  notes_delete: 'notes:delete',
  lists_delete: 'lists:delete',
  handbook_pages_delete: 'handbook:delete',
  forms_delete: 'forms:delete',
  form_submissions_delete: 'forms:delete',
  form_blocked_senders_delete: 'forms:write',
  list_members_remove: 'lists:write',
  custom_fields_delete: 'custom_fields:write',
  pipeline_stages_delete: 'pipeline_stages:write',
  consent_purposes_delete: 'consent_purposes:write',
  webhooks_delete: 'webhooks:write',
  workspace_members_remove: 'members:write',
  workspace_invites_revoke: 'invitations:write',
}

describe.skipIf(connectionString === undefined)('delete and handbook scopes', () => {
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

  async function mintKey(scopes: readonly string[], bearer?: string, kind = 'workspace'): Promise<Response> {
    return client.send('POST', '/v1/api-keys', {
      body: { name: 'agent', kind, scopes },
      ...(bearer === undefined ? { cookie: acme.cookie } : { bearer }),
    })
  }

  async function key(scopes: readonly string[], kind = 'workspace'): Promise<string> {
    const response = await mintKey(scopes, undefined, kind)

    expect(response.status).toBe(201)

    return readString(await response.json(), 'secret')
  }

  async function createPerson(name = 'Ada Lovelace'): Promise<string> {
    const response = await client.send('POST', '/v1/people', { body: { name }, cookie: acme.cookie })

    return readString(await response.json(), 'id')
  }

  /** One tool call over `/mcp`: whether the tool refused, and the JSON it answered. */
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
    const [content] = result.content as { text: string }[]

    return { isError: result.isError === true, payload: readRecord(JSON.parse(content?.text ?? 'null')) }
  }

  async function exists(path: string): Promise<boolean> {
    return (await client.send('GET', path, { cookie: acme.cookie })).status === 200
  }

  describe('which scope each removal needs', () => {
    /**
     * The core modules and the `ai` module, which is the one optional module
     * in this repository. Only its routes and tools are read, so its own
     * tables need not exist in this database.
     */
    async function withAiModule(): Promise<TestApp> {
      return createTestApp({
        modules: [...coreModules, createAiModule({ keyMode: 'workspace', providers: {} })],
        environment: TEST_ENVIRONMENT,
        services: createTestServices({ db: database.db }),
      })
    }

    it('names a scope for every DELETE route and the bulk delete, and no route is left out', async () => {
      const registered = new Set(
        (await withAiModule()).app.routes
          .filter((route) => route.path.startsWith('/v1/'))
          .map((route) => `${route.method} ${route.path}`)
          .filter((route) => /^DELETE |\/delete$/u.test(route) || OTHER_REMOVING_ROUTES.includes(route)),
      )

      expect([...registered].sort()).toEqual(Object.keys(DELETE_ROUTE_SCOPES).sort())

      for (const [route, scope] of Object.entries(DELETE_ROUTE_SCOPES)) {
        const [method = '', path = ''] = route.split(' ')

        expect(`${route} -> ${String(resolveRestScope(method, path.replaceAll(/:[A-Za-z]+/gu, 'x')))}`).toBe(
          `${route} -> ${String(scope)}`,
        )
      }
    })

    it('names a scope for every tool that deletes, removes or revokes, and no tool is left out', async () => {
      const removing = (await withAiModule()).contributions.mcpTools.filter(
        (tool) => /_(?:delete|remove|revoke)$/u.test(tool.name) || tool.scope.endsWith(':delete'),
      )

      expect(Object.fromEntries(removing.map((tool) => [tool.name, tool.scope]))).toEqual(REMOVING_TOOL_SCOPES)
    })

    it('gives each object-data resource a delete route or tool under its own delete scope', () => {
      const used = new Set([...Object.values(DELETE_ROUTE_SCOPES), ...Object.values(REMOVING_TOOL_SCOPES)])

      for (const resource of API_KEY_OBJECT_DATA_RESOURCES) {
        expect(used.has(`${resource}:delete`), resource).toBe(true)
      }
    })
  })

  describe('delete', () => {
    it('refuses a DELETE to a key with write and no delete, and leaves the record', async () => {
      const personId = await createPerson()

      for (const scopes of [['write:objects'], ['read:all', 'write:all'], ['people:write'], ['admin', 'write:all']]) {
        const response = await client.send('DELETE', `/v1/people/${personId}`, { bearer: await key(scopes) })

        expect(response.status).toBe(403)
        expect(readString(readRecord(await response.json()).error, 'message')).toContain('people:delete')
      }

      expect(await exists(`/v1/people/${personId}`)).toBe(true)
    })

    it('lets a key with the delete scope delete, by name or through delete:objects', async () => {
      for (const scopes of [['people:delete'], ['delete:objects'], ['write:objects', 'delete:objects']]) {
        const personId = await createPerson(`Person for ${scopes.join(' ')}`)
        const response = await client.send('DELETE', `/v1/people/${personId}`, { bearer: await key(scopes) })

        expect(response.status).toBe(204)
        expect(await exists(`/v1/people/${personId}`)).toBe(false)
      }
    })

    it('lets a full-access key delete, as it has every scope', async () => {
      const personId = await createPerson()
      const created = await client.send('POST', '/v1/api-keys', {
        body: { name: 'full', kind: 'workspace', full_access: true },
        cookie: acme.cookie,
      })
      const response = await client.send('DELETE', `/v1/people/${personId}`, {
        bearer: readString(await created.json(), 'secret'),
      })

      expect(response.status).toBe(204)
    })

    it('gives a delete scope neither read nor write', async () => {
      const personId = await createPerson()
      const deleter = await key(['delete:objects'])

      expect((await client.send('GET', `/v1/people/${personId}`, { bearer: deleter })).status).toBe(403)
      expect((await client.send('GET', '/v1/people', { bearer: deleter })).status).toBe(403)
      expect(
        (await client.send('PATCH', `/v1/people/${personId}`, { body: { name: 'Renamed' }, bearer: deleter })).status,
      ).toBe(403)
      expect((await client.send('POST', '/v1/people', { body: { name: 'New' }, bearer: deleter })).status).toBe(403)
    })

    it('does not let the delete scope of one resource delete another', async () => {
      const personId = await createPerson()

      expect(
        (await client.send('DELETE', `/v1/people/${personId}`, { bearer: await key(['companies:delete']) })).status,
      ).toBe(403)
    })

    it('refuses the delete tool over MCP to a key with write only, and allows it with delete', async () => {
      const personId = await createPerson()
      const refused = await callTool(await key(['read:objects', 'write:objects']), 'people_delete', { id: personId })

      expect(refused.isError).toBe(true)
      expect(readRecord(refused.payload.error)).toMatchObject({ code: 'forbidden' })
      expect(readString(readRecord(refused.payload.error), 'message')).toContain('people:delete')
      expect(await exists(`/v1/people/${personId}`)).toBe(true)

      const allowed = await callTool(await key(['people:delete']), 'people_delete', { id: personId })

      expect(allowed.isError).toBe(false)
      expect(allowed.payload).toEqual({ id: personId, deleted: true })
      expect(await exists(`/v1/people/${personId}`)).toBe(false)
    })

    it('keeps taking a record off a list under lists:write, and puts deleting the list under lists:delete', async () => {
      const personId = await createPerson()
      const list = readRecord(
        await (
          await client.send('POST', '/v1/lists', {
            body: { name: 'Prospects', target_type: 'person' },
            cookie: acme.cookie,
          })
        ).json(),
      )
      const listId = readString(list, 'id')
      const member = readRecord(
        await (
          await client.send('POST', `/v1/lists/${listId}/members`, {
            body: { target_type: 'person', target_id: personId },
            cookie: acme.cookie,
          })
        ).json(),
      )
      const writer = await key(['lists:write'])

      expect((await client.send('DELETE', `/v1/lists/${listId}`, { bearer: writer })).status).toBe(403)
      expect(
        (await client.send('DELETE', `/v1/lists/${listId}/members/${readString(member, 'id')}`, { bearer: writer }))
          .status,
      ).toBe(204)
      // The membership went. The person and the list did not.
      expect(await exists(`/v1/people/${personId}`)).toBe(true)
      expect(await exists(`/v1/lists/${listId}`)).toBe(true)
      expect((await client.send('DELETE', `/v1/lists/${listId}`, { bearer: await key(['lists:delete']) })).status).toBe(
        204,
      )
    })

    it('puts both ways of deleting form submissions under forms:delete, on REST and on MCP', async () => {
      const writer = await key(['forms:write'])
      const deleter = await key(['forms:delete'])

      // The scope is checked before the form is looked up, so the ids need not exist.
      for (const [method, path, body] of [
        ['DELETE', '/v1/forms/frm_none/submissions/fsub_none', undefined],
        ['POST', '/v1/forms/frm_none/submissions/delete', { ids: ['fsub_none'] }],
        ['DELETE', '/v1/forms/frm_none', undefined],
      ] as const) {
        expect((await client.send(method, path, { body, bearer: writer })).status, path).toBe(403)
        expect((await client.send(method, path, { body, bearer: deleter })).status, path).toBe(404)
      }

      const args = { form_id: 'frm_none', submission_ids: ['fsub_none'] }

      expect(readRecord((await callTool(writer, 'form_submissions_delete', args)).payload.error).code).toBe('forbidden')
      expect(readRecord((await callTool(deleter, 'form_submissions_delete', args)).payload.error).code).toBe('not_found')
    })

    it('keeps the deletes of admin and config resources under their write scope', async () => {
      const admin = await key(['admin'])

      // 404 and not 403: the scope allowed the call, and nothing has that id.
      expect((await client.send('DELETE', '/v1/webhooks/whk_none', { bearer: admin })).status).toBe(404)
      expect((await client.send('DELETE', '/v1/custom_fields/cf_none', { bearer: admin })).status).toBe(404)
      expect((await client.send('DELETE', '/v1/api-keys/apik_none', { bearer: admin })).status).toBe(404)
      expect((await client.send('DELETE', '/v1/webhooks/whk_none', { bearer: await key(['delete:objects']) })).status).toBe(
        403,
      )
    })
  })

  describe('the handbook', () => {
    const page = { title: 'Pricing', body: 'We charge by the seat.' }

    it('refuses a handbook write to write:objects, on REST and on MCP, and still lets it read', async () => {
      const writer = await key(['read:objects', 'write:objects'])
      const overRest = await client.send('POST', '/v1/handbook_pages', { body: page, bearer: writer })
      const overMcp = await callTool(writer, 'handbook_pages_create', page)

      expect(overRest.status).toBe(403)
      expect(readString(readRecord(await overRest.json()).error, 'message')).toContain('handbook:write')
      expect(overMcp.isError).toBe(true)
      expect(readString(readRecord(overMcp.payload.error), 'message')).toContain('handbook:write')
      expect((await client.send('GET', '/v1/handbook_pages', { bearer: writer })).status).toBe(200)
      // The rest of what write:objects gives is as it was.
      expect((await client.send('POST', '/v1/people', { body: { name: 'New' }, bearer: writer })).status).toBe(201)
    })

    it('refuses a change to an existing page, and the seed, to write:objects', async () => {
      const writer = await key(['write:objects'])
      const [existing] = readList(await (await client.send('GET', '/v1/handbook_pages', { cookie: acme.cookie })).json())
      const pageId = readString(existing, 'id')

      expect(
        (await client.send('PATCH', `/v1/handbook_pages/${pageId}`, { body: { body: 'Rewritten' }, bearer: writer }))
          .status,
      ).toBe(403)
      expect((await client.send('DELETE', `/v1/handbook_pages/${pageId}`, { bearer: writer })).status).toBe(403)
      expect(
        (
          await client.send('POST', `/v1/workspaces/${acme.workspaceId}/handbook/seed`, {
            body: { handbook_template: 'startup' },
            bearer: writer,
          })
        ).status,
      ).toBe(403)
    })

    it('needs handbook:delete as well to replace the starter pages, which deletes them first', async () => {
      const seed = (bearer: string, replace: boolean): Promise<Response> =>
        client.send('POST', `/v1/workspaces/${acme.workspaceId}/handbook/seed`, {
          body: { handbook_template: 'startup', replace },
          bearer,
        })
      const pagesBefore = readList(await (await client.send('GET', '/v1/handbook_pages', { cookie: acme.cookie })).json())
      // A personal key: the seed needs a member, and a workspace key has none.
      const writer = await key(['handbook:write'], 'personal')
      const refused = await seed(writer, true)

      expect(refused.status).toBe(403)
      expect(readString(readRecord(await refused.json()).error, 'message')).toContain('handbook:delete')
      // Without `replace` the scope allows the call, and the pages that exist stop it.
      expect((await seed(writer, false)).status).toBe(409)

      const pagesAfter = readList(await (await client.send('GET', '/v1/handbook_pages', { cookie: acme.cookie })).json())

      expect(pagesAfter.map((page) => page.id)).toEqual(pagesBefore.map((page) => page.id))
      expect((await seed(await key(['handbook:write', 'handbook:delete'], 'personal'), true)).status).toBe(201)
      // A signed-in admin is not scoped.
      expect(
        (
          await client.send('POST', `/v1/workspaces/${acme.workspaceId}/handbook/seed`, {
            body: { handbook_template: 'startup', replace: true },
            cookie: acme.cookie,
          })
        ).status,
      ).toBe(201)
    })

    it('lets handbook:write and write:all write a page, on REST and on MCP', async () => {
      for (const scopes of [['handbook:write'], ['write:all'], ['write:objects', 'handbook:write']]) {
        const writer = await key(scopes)
        const overRest = await client.send('POST', '/v1/handbook_pages', {
          body: { ...page, title: `REST ${scopes.join(' ')}` },
          bearer: writer,
        })
        const overMcp = await callTool(writer, 'handbook_pages_create', { ...page, title: `MCP ${scopes.join(' ')}` })

        expect(overRest.status).toBe(201)
        expect(overMcp.isError).toBe(false)
      }
    })

    it('does not let handbook:write delete a page; that needs handbook:delete', async () => {
      const created = await client.send('POST', '/v1/handbook_pages', { body: page, cookie: acme.cookie })
      const pageId = readString(await created.json(), 'id')

      expect(
        (await client.send('DELETE', `/v1/handbook_pages/${pageId}`, { bearer: await key(['handbook:write']) })).status,
      ).toBe(403)
      expect(
        (await client.send('DELETE', `/v1/handbook_pages/${pageId}`, { bearer: await key(['handbook:delete']) })).status,
      ).toBe(204)
    })
  })

  describe('creating a key from a key', () => {
    it('does not let a key give a delete scope, or handbook:write, that it does not hold', async () => {
      const minter = await key(['api_keys:write', 'write:objects'])

      for (const scopes of [['people:delete'], ['delete:objects'], ['handbook:write'], ['write:objects', 'handbook:delete']]) {
        expect((await mintKey(scopes, minter)).status, scopes.join(' ')).toBe(403)
      }

      expect((await mintKey(['write:objects'], minter)).status).toBe(201)
    })

    it('lets a key give the delete scopes it holds', async () => {
      const minter = await key(['api_keys:write', 'delete:objects', 'handbook:write'])

      expect((await mintKey(['people:delete', 'handbook:delete', 'handbook:write'], minter)).status).toBe(201)
      expect((await mintKey(['delete:objects'], minter)).status).toBe(201)
      // Delete implies neither write nor read, so it cannot give them.
      expect((await mintKey(['people:write'], minter)).status).toBe(403)
      expect((await mintKey(['people:read'], minter)).status).toBe(403)
    })
  })

  describe('a key from before the scopes changed', () => {
    /**
     * Gives the one key of the test the scopes it had under the old meaning,
     * then runs the migration as it is on disk. The migration changes rows
     * only, so it is safe to run on the migrated test database.
     */
    async function migrateStoredScopes(before: readonly string[]): Promise<void> {
      const migration = readFileSync(join(coreMigrationsDirectory, '0065_delete_and_handbook_scopes.sql'), 'utf8')

      await database.db.update(apiKeys).set({ scopes: [...before] })
      await database.db.execute(sql.raw(migration.replaceAll('--> statement-breakpoint', '')))
    }

    it('keeps deleting and writing the handbook with write:objects', async () => {
      const personId = await createPerson()
      const old = await key(['read:objects'])

      await migrateStoredScopes(['read:objects', 'write:objects'])

      expect((await client.send('DELETE', `/v1/people/${personId}`, { bearer: old })).status).toBe(204)
      expect(
        (await client.send('POST', '/v1/handbook_pages', { body: { title: 'Kept', body: 'Text' }, bearer: old })).status,
      ).toBe(201)
      expect((await callTool(old, 'handbook_pages_create', { title: 'Kept over MCP', body: 'Text' })).isError).toBe(false)
    })

    it('keeps deleting with a per-resource write scope, for that resource only', async () => {
      const personId = await createPerson()
      const old = await key(['read:objects'])

      await migrateStoredScopes(['people:write', 'companies:read'])

      expect((await client.send('DELETE', '/v1/companies/com_none', { bearer: old })).status).toBe(403)
      expect((await client.send('DELETE', `/v1/people/${personId}`, { bearer: old })).status).toBe(204)
      expect(
        (await client.send('POST', '/v1/handbook_pages', { body: { title: 'No', body: 'Text' }, bearer: old })).status,
      ).toBe(403)
    })
  })

  describe('members and invitations have their own scopes', () => {
    const base = (): string => `/v1/workspaces/${acme.workspaceId}`

    async function memberEmails(bearer: string): Promise<unknown[]> {
      const response = await client.send('GET', `${base()}/members`, { bearer })

      expect(response.status).toBe(200)

      return readList(await response.json()).map((member) => member.email)
    }

    it('reads the workspace record under workspace read, and nothing about its people', async () => {
      const bearer = await key(['workspace:read'])

      expect((await client.send('GET', base(), { bearer })).status).toBe(200)
      expect((await client.send('GET', `${base()}/members`, { bearer })).status).toBe(403)
      expect((await client.send('GET', `${base()}/invites`, { bearer })).status).toBe(403)
    })

    it('lists members without their emails under member names read, and nothing more', async () => {
      const bearer = await key(['member_names:read'])
      const response = await client.send('GET', `${base()}/members`, { bearer })
      const members = readList(await response.json())

      expect(response.status).toBe(200)
      expect(members.length).toBeGreaterThan(0)

      for (const member of members) {
        expect(member).toMatchObject({ id: expect.any(String), name: expect.any(String), role: expect.any(String) })
        expect(member.email).toBeNull()
      }

      expect((await client.send('GET', `${base()}/invites`, { bearer })).status).toBe(403)
      expect((await client.send('DELETE', `${base()}/members/mem_none`, { bearer })).status).toBe(403)
    })

    it('shows member emails to members read, members write, a full-access key and a session', async () => {
      for (const scopes of [['members:read'], ['members:write'], ['member_names:read', 'members:read']] as const) {
        expect(await memberEmails(await key([...scopes])), scopes.join(' ')).toContainEqual(expect.stringContaining('@'))
      }

      const minted = await client.send('POST', '/v1/api-keys', {
        body: { name: 'full', kind: 'workspace', full_access: true },
        cookie: acme.cookie,
      })

      expect(await memberEmails(readString(await minted.json(), 'secret')), 'full access').toContainEqual(
        expect.stringContaining('@'),
      )

      const session = await client.send('GET', `${base()}/members`, { cookie: acme.cookie })

      expect(readList(await session.json()).map((member) => member.email)).toContainEqual(expect.stringContaining('@'))
    })

    it('reads invitations only under invitations read', async () => {
      const invitations = await key(['invitations:read'])
      const members = await key(['members:write'])

      expect((await client.send('GET', `${base()}/invites`, { bearer: invitations })).status).toBe(200)
      expect((await client.send('GET', `${base()}/members`, { bearer: invitations })).status).toBe(403)
      expect((await client.send('GET', `${base()}/invites`, { bearer: members })).status).toBe(403)
    })

    it('needs members write to change a member, and invitations write to invite', async () => {
      const reader = await key(['members:read', 'invitations:read'])
      const members = await key(['members:write'])
      const invitations = await key(['invitations:write'])
      const invite = { email: 'grace@example.com', role: 'member' }

      expect((await client.send('PATCH', `${base()}/members/mem_none`, { body: { role: 'member' }, bearer: reader })).status).toBe(403)
      expect((await client.send('DELETE', `${base()}/members/mem_none`, { bearer: reader })).status).toBe(403)
      expect((await client.send('DELETE', `${base()}/members/mem_none`, { bearer: invitations })).status).toBe(403)
      expect((await client.send('DELETE', `${base()}/members/mem_none`, { bearer: members })).status).toBe(404)
      expect((await client.send('POST', `${base()}/invites`, { body: invite, bearer: reader })).status).toBe(403)
      expect((await client.send('POST', `${base()}/invites`, { body: invite, bearer: members })).status).toBe(403)
      expect((await client.send('POST', `${base()}/invites`, { body: invite, bearer: invitations })).status).toBe(201)
    })

    it('holds each member and invitation tool to the same scope as its route', async () => {
      const tools: readonly (readonly [string, Record<string, unknown>, string, string])[] = [
        ['workspace_members_list', {}, 'member_names:read', 'invitations:write'],
        ['workspace_members_set_role', { member_id: 'mem_none', role: 'member' }, 'members:write', 'members:read'],
        ['workspace_members_remove', { member_id: 'mem_none' }, 'members:write', 'invitations:write'],
        ['workspace_invites_list', {}, 'invitations:read', 'members:write'],
        ['workspace_invites_create', { email: 'grace@example.com', role: 'member' }, 'invitations:write', 'members:write'],
        ['workspace_invites_resend', { invite_id: 'inv_none' }, 'invitations:write', 'members:write'],
        ['workspace_invites_revoke', { invite_id: 'inv_none' }, 'invitations:write', 'members:write'],
      ]

      for (const [name, args, enough, notEnough] of tools) {
        const allowed = await callTool(await key([enough]), name, args)
        const refused = await callTool(await key([notEnough]), name, args)

        // An id that does not exist answers not_found, which is past the scope check.
        if (allowed.isError) {
          expect(readRecord(allowed.payload.error).code, `${name} with ${enough}`).toBe('not_found')
        }

        expect(refused.isError, `${name} with ${notEnough}`).toBe(true)
        expect(readRecord(refused.payload.error).code, `${name} with ${notEnough}`).toBe('forbidden')
      }
    })

    it('shows emails over MCP under members read, and not under member names read', async () => {
      const full = await callTool(await key(['members:read']), 'workspace_members_list', {})
      const names = await callTool(await key(['member_names:read']), 'workspace_members_list', {})

      expect(readList(full.payload).map((member) => member.email)).toContainEqual(expect.stringContaining('@'))
      expect(readList(names.payload).map((member) => member.email)).toEqual([null])
    })

    it('keeps member access for a key that holds write:all or write:admin', async () => {
      const all = await key(['write:all'])
      const admin = await key(['write:admin'])
      const base = `/v1/workspaces/${acme.workspaceId}`

      expect((await client.send('GET', `${base}/members`, { bearer: all })).status).toBe(200)
      expect((await client.send('GET', `${base}/invites`, { bearer: all })).status).toBe(200)
      expect((await client.send('GET', `${base}/members`, { bearer: admin })).status).toBe(200)
      expect((await client.send('GET', `${base}/invites`, { bearer: admin })).status).toBe(200)
    })
  })
})
