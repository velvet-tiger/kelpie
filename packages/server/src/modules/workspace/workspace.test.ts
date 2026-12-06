import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { connectTestDatabase, testDatabaseUrl } from '../../testing/database.ts'
import type { TestDatabase } from '../../testing/database.ts'
import { TEST_APP_BASE_URL, TEST_ENVIRONMENT } from '../../testing/environment.ts'
import { createTestApp } from '../../testing/app.ts'
import type { TestApp } from '../../testing/app.ts'
import type { QueuedJob } from '../../testing/jobs.ts'
import { createTestServices } from '../../testing/services.ts'
import { PermanentEmailError } from '../../lib/email.ts'
import type { EmailMessage, EmailSender } from '../../lib/email.ts'
import { UNIQUE_VIOLATION, postgresErrorCode } from '../../lib/database.ts'
import { createCaptureTransport, createLogger } from '../../lib/logger.ts'
import { hashToken } from '../../lib/tokens.ts'
import { createEntitlementRegistry } from '../../runtime/entitlements.ts'
import type { AnyEventEnvelope } from '../../runtime/events.ts'
import type { TransactionScope } from '../../runtime/transaction.ts'
import { resolveActorFrom } from '../auth/credentials.ts'
import { users } from '../auth/schema.ts'
import { coreModules } from '../core.ts'
import { handbookPages } from '../handbook/schema.ts'
import { notes } from '../notes/schema.ts'
import { pipelineStages } from '../pipelines/schema.ts'
import {
  DEAD_INVITE_EMAIL_FAILURE,
  SEND_INVITE_EMAIL_JOB,
  displayName,
  inviteEmailWording,
} from './inviteEmailJob.ts'
import { invites, workspaceMembers, workspaces } from './schema.ts'
import { STARTER_CONSENT_PURPOSES } from '../consent-purposes/starters.ts'
import { STARTER_FORMS } from '../forms/starters.ts'
import { STARTER_LISTS } from '../lists/starters.ts'
import {
  getHandbookPagesForTemplate,
  HANDBOOK_TEMPLATE_IDS,
} from './starters.ts'

/** Workspace creation, membership, and invites against real Postgres. */

const connectionString = testDatabaseUrl(process.env)

const WORKSPACE = { name: 'Acme', timezone: 'Australia/Melbourne' }

/** The subject of an invitation email, with or without the inviter's name. */
const INVITE_SUBJECT = /invited( you)? to .+ on Kelpie$/u

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function readString(payload: unknown, key: string): string {
  if (!isRecord(payload) || typeof payload[key] !== 'string') {
    throw new Error(`Expected "${key}" on ${JSON.stringify(payload)}`)
  }

  return payload[key]
}

function readList(payload: unknown): unknown[] {
  if (!isRecord(payload) || !Array.isArray(payload.data)) {
    throw new Error(`Expected a list envelope, got ${JSON.stringify(payload)}`)
  }

  return payload.data
}

function readListIds(form: unknown): string[] {
  if (!isRecord(form) || !Array.isArray(form.list_ids)) {
    throw new Error(`Expected list_ids on ${JSON.stringify(form)}`)
  }

  return form.list_ids.map((id) => {
    if (typeof id !== 'string') {
      throw new Error(`Expected list id string, got ${JSON.stringify(id)}`)
    }
    return id
  })
}

/** The `details` of an error body, as `docs/agents/api-and-webhooks.md` shapes them. */
function readErrorFields(payload: unknown): string[] {
  if (!isRecord(payload) || !isRecord(payload.error) || !Array.isArray(payload.error.details)) {
    throw new Error(`Expected error details, got ${JSON.stringify(payload)}`)
  }

  return payload.error.details.map((detail: unknown) => readString(detail, 'field'))
}

function readErrorCode(payload: unknown): string {
  if (!isRecord(payload) || !isRecord(payload.error)) {
    throw new Error(`Expected an error body, got ${JSON.stringify(payload)}`)
  }

  return readString(payload.error, 'code')
}

function findByModuleId(payload: unknown, moduleId: string): Record<string, unknown> {
  const setting = readList(payload).find((entry) => readString(entry, 'module_id') === moduleId)

  if (setting === undefined) {
    throw new Error(`No "${moduleId}" entry in ${JSON.stringify(payload)}`)
  }

  return setting as Record<string, unknown>
}

describe.skipIf(connectionString === undefined)('workspaces', () => {
  let database: TestDatabase
  let harness: TestApp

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
      resolveActor: (context) => resolveActorFrom({ db: database.db, now: () => new Date() }, context),
    })
  })

  /** Runs one time, immediately before the next transaction opens. Needs `useInterruptibleHarness`. */
  let beforeNextTransaction: (() => Promise<void>) | undefined

  /**
   * Replaces the harness with one whose transactions a test can get in front of.
   *
   * A service reads, decides, and then opens its transaction. A test sets
   * `beforeNextTransaction` to make a change at that point, as a second request
   * that arrives at that moment does. Two requests sent together do not meet
   * there reliably, and this does every time.
   */
  async function useInterruptibleHarness(): Promise<void> {
    beforeNextTransaction = undefined

    const services = createTestServices({ db: database.db })
    const transaction: TransactionScope = async (work, options) => {
      const interrupt = beforeNextTransaction
      beforeNextTransaction = undefined

      if (interrupt !== undefined) {
        await interrupt()
      }

      return services.transaction(work, options)
    }

    harness = await createTestApp({
      modules: coreModules,
      environment: TEST_ENVIRONMENT,
      services: { ...services, transaction },
      resolveActor: (context) => resolveActorFrom({ db: database.db, now: () => new Date() }, context),
    })
  }

  function send(method: string, path: string, body?: unknown, cookie?: string): Promise<Response> {
    return Promise.resolve(
      harness.app.request(path, {
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(cookie === undefined ? {} : { Cookie: cookie }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    )
  }

  interface SignedUp {
    readonly cookie: string
    readonly accountId: string
  }

  /** Signs up without verifying. Most tests want `signUp` below instead. */
  async function rawSignUp(email: string): Promise<SignedUp> {
    const response = await send('POST', '/v1/auth/signup', {
      email,
      name: 'Someone',
      password: 'correct horse battery staple',
    })
    const header = response.headers.get('Set-Cookie')

    if (header === null) {
      throw new Error('Expected a session cookie')
    }

    const payload: unknown = await response.json()

    if (!isRecord(payload) || !isRecord(payload.account) || typeof payload.account.id !== 'string') {
      throw new Error(`Expected a signed-up account, got ${JSON.stringify(payload)}`)
    }

    return { cookie: header.split(';')[0] ?? '', accountId: payload.account.id }
  }

  /**
   * Signs up and verifies directly against the database.
   *
   * This file is about workspaces, not verification, and creating one needs a
   * verified account. Verifying through the real emailed link would collide
   * with `lastInviteToken()`, which several invite tests below also rely on
   * reading the most recently sent email.
   */
  async function signUp(email: string): Promise<string> {
    const { cookie, accountId } = await rawSignUp(email)

    await database.db.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, accountId))

    return cookie
  }

  async function createWorkspace(
    cookie: string,
    overrides: Partial<typeof WORKSPACE> = {},
  ): Promise<string> {
    const response = await send('POST', '/v1/workspaces', { ...WORKSPACE, ...overrides }, cookie)
    expect(response.status).toBe(201)

    return readString(await response.json(), 'id')
  }

  async function seedHandbook(
    cookie: string,
    workspaceId: string,
    handbookTemplate: string,
    replace = false,
  ): Promise<void> {
    const response = await send(
      'POST',
      `/v1/workspaces/${workspaceId}/handbook/seed`,
      { handbook_template: handbookTemplate, replace },
      cookie,
    )
    expect(response.status).toBe(201)
  }

  /**
   * The token out of the most recent invitation email, after running the
   * email jobs the requests so far have queued, as the worker would.
   *
   * Filtered by subject rather than just the last message sent: `signUp` also
   * sends a verification email, and `addMember` signs the invitee up after
   * inviting them, so the last message overall is not always the invite.
   */
  async function lastInviteToken(): Promise<string> {
    await harness.runQueuedJobs()

    const body =
      harness.services.sentEmails
        .filter((message) => INVITE_SUBJECT.test(message.subject))
        .at(-1)?.body ?? ''
    const match = /token=([^\s]+)/u.exec(body)

    if (match?.[1] === undefined) {
      throw new Error(`No token in the invite email: ${body}`)
    }

    return match[1]
  }

  interface Joined {
    readonly cookie: string
    readonly memberId: string
  }

  /** Invites an address, accepts as a fresh account, and reports the membership. */
  async function addMember(
    ownerCookie: string,
    workspaceId: string,
    email: string,
    role: 'admin' | 'member',
  ): Promise<Joined> {
    const invited = await send(
      'POST',
      `/v1/workspaces/${workspaceId}/invites`,
      { email, role },
      ownerCookie,
    )
    expect(invited.status).toBe(201)

    const cookie = await signUp(email)
    const accepted = await send('POST', '/v1/invites/accept', { token: await lastInviteToken() }, cookie)
    expect(accepted.status).toBe(200)

    const members = readList(await (await send('GET', `/v1/workspaces/${workspaceId}/members`, undefined, cookie)).json())
    const member = members.find((entry) => readString(entry, 'email') === email.toLowerCase())

    if (member === undefined) {
      throw new Error(`${email} accepted an invite but is not in the member list`)
    }

    return { cookie, memberId: readString(member, 'id') }
  }

  async function ownerMemberId(cookie: string, workspaceId: string): Promise<string> {
    const members = readList(await (await send('GET', `/v1/workspaces/${workspaceId}/members`, undefined, cookie)).json())
    const owner = members.find((entry) => readString(entry, 'role') === 'owner')

    if (owner === undefined) {
      throw new Error('The workspace has no owner')
    }

    return readString(owner, 'id')
  }

  describe('creating a workspace', () => {
    it('makes the caller its owner', async () => {
      const cookie = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(cookie)

      const members = await database.db
        .select()
        .from(workspaceMembers)
        .where(eq(workspaceMembers.workspaceId, workspaceId))

      expect(members).toHaveLength(1)
      expect(members[0]?.role).toBe('owner')
    })

    it('moves the calling session into the new workspace', async () => {
      const cookie = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(cookie)

      const me = await (await send('GET', '/v1/auth/me', undefined, cookie)).json()

      expect(readString(me, 'workspace_id')).toBe(workspaceId)
      expect(readString(me, 'role')).toBe('owner')
    })

    it('does not seed handbook pages with the workspace', async () => {
      const cookie = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(cookie)

      const pages = await database.db
        .select()
        .from(handbookPages)
        .where(eq(handbookPages.workspaceId, workspaceId))

      expect(pages).toHaveLength(0)
    })

    it.each(HANDBOOK_TEMPLATE_IDS)('seeds handbook pages for the %s template', async (templateId) => {
      const cookie = await signUp(`${templateId}@example.com`)
      const workspaceId = await createWorkspace(cookie)
      await seedHandbook(cookie, workspaceId, templateId)
      const expected = getHandbookPagesForTemplate(templateId)

      const pages = await database.db
        .select()
        .from(handbookPages)
        .where(eq(handbookPages.workspaceId, workspaceId))
        .orderBy(handbookPages.sortOrder)

      expect(pages).toHaveLength(expected.length)
      expect(pages.map((page) => page.slug)).toEqual(expected.map((page) => page.slug))
      expect(pages.map((page) => page.title)).toEqual(expected.map((page) => page.title))
      expect(pages.some((page) => page.slug === 'agent-faq')).toBe(true)
    })

    it('seeds the nonprofit template without pricing or competitive landscape', async () => {
      const cookie = await signUp('nonprofit-skip@example.com')
      const workspaceId = await createWorkspace(cookie)
      await seedHandbook(cookie, workspaceId, 'nonprofit')

      const slugs = (
        await database.db
          .select({ slug: handbookPages.slug })
          .from(handbookPages)
          .where(eq(handbookPages.workspaceId, workspaceId))
      ).map((page) => page.slug)

      expect(slugs).toContain('grant-applications')
      expect(slugs).not.toContain('pricing')
      expect(slugs).not.toContain('competitive-landscape')
    })

    it('seeds the creator template without team and roles', async () => {
      const cookie = await signUp('creator-skip@example.com')
      const workspaceId = await createWorkspace(cookie)
      await seedHandbook(cookie, workspaceId, 'creator')

      const slugs = (
        await database.db
          .select({ slug: handbookPages.slug })
          .from(handbookPages)
          .where(eq(handbookPages.workspaceId, workspaceId))
      ).map((page) => page.slug)

      expect(slugs).toContain('brand-partnerships')
      expect(slugs).not.toContain('team-and-roles')
      expect(slugs).not.toContain('competitive-landscape')
    })

    it('replaces starter handbook pages when replace is true', async () => {
      const cookie = await signUp('replace@example.com')
      const workspaceId = await createWorkspace(cookie)
      await seedHandbook(cookie, workspaceId, 'startup')
      await seedHandbook(cookie, workspaceId, 'nonprofit', true)

      const slugs = (
        await database.db
          .select({ slug: handbookPages.slug })
          .from(handbookPages)
          .where(eq(handbookPages.workspaceId, workspaceId))
      ).map((page) => page.slug)

      expect(slugs).toContain('grant-applications')
      expect(slugs).not.toContain('pricing')
    })

    it('seeds stages for all five pipelines', async () => {
      const cookie = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(cookie)

      const stages = await database.db
        .select()
        .from(pipelineStages)
        .where(eq(pipelineStages.workspaceId, workspaceId))

      expect(new Set(stages.map((stage) => stage.kind))).toEqual(
        new Set(['enquiry', 'deal', 'opportunity', 'raise', 'partnership']),
      )
    })

    it('seeds the starter forms and newsletter list', async () => {
      const cookie = await signUp('ada@example.com')
      await createWorkspace(cookie)

      const formsResponse = await send('GET', '/v1/forms', undefined, cookie)
      const forms = readList(await formsResponse.json())

      expect(forms).toHaveLength(STARTER_FORMS.length)
      expect(forms.map((form) => readString(form, 'name')).sort()).toEqual(
        STARTER_FORMS.map((form) => form.name).sort(),
      )

      const contact = forms.find((form) => readString(form, 'name') === 'Contact')
      if (contact === undefined) {
        throw new Error('Expected the Contact starter form')
      }

      const contactFields = isRecord(contact) && Array.isArray(contact.fields) ? contact.fields : []
      expect(contactFields.map((field) => readString(field, 'map_to'))).toContain('person.phones')
      expect(contactFields.some((field) => readString(field, 'type') === 'consent')).toBe(true)

      const newsletter = forms.find((form) => readString(form, 'name') === 'Newsletter')
      if (newsletter === undefined) {
        throw new Error('Expected the Newsletter starter form')
      }

      expect(readListIds(newsletter)).toHaveLength(1)

      const listsResponse = await send('GET', '/v1/lists', undefined, cookie)
      const lists = readList(await listsResponse.json())

      expect(lists).toHaveLength(STARTER_LISTS.length)
      expect(lists.map((list) => readString(list, 'name'))).toEqual(
        STARTER_LISTS.map((list) => list.name),
      )
    })

    it('seeds the starter consent purposes with their consent statements', async () => {
      const cookie = await signUp('ada@example.com')
      await createWorkspace(cookie)

      const response = await send('GET', '/v1/consent_purposes', undefined, cookie)
      const purposes = readList(await response.json())

      expect(
        purposes.map((purpose) => [readString(purpose, 'slug'), readString(purpose, 'statement')]),
      ).toEqual(STARTER_CONSENT_PURPOSES.map((purpose) => [purpose.slug, purpose.statement]))
      expect(STARTER_CONSENT_PURPOSES.every((purpose) => purpose.statement.includes('{{workspace}}'))).toBe(
        true,
      )
    })

    it('lets an admin set and change a consent statement', async () => {
      const cookie = await signUp('ada@example.com')
      await createWorkspace(cookie)

      const created = await send(
        'POST',
        '/v1/consent_purposes',
        { slug: 'events', label: 'Events' },
        cookie,
      )
      expect(created.status).toBe(201)
      const purpose: unknown = await created.json()
      expect(readString(purpose, 'statement')).toBe('')

      const updated = await send(
        'PATCH',
        `/v1/consent_purposes/${readString(purpose, 'id')}`,
        { statement: 'I consent to {{workspace}} inviting me to events.' },
        cookie,
      )
      expect(updated.status).toBe(200)
      const after: unknown = await updated.json()
      expect(readString(after, 'statement')).toBe('I consent to {{workspace}} inviting me to events.')
      expect(readString(after, 'label')).toBe('Events')

      const tooLong = await send(
        'PATCH',
        `/v1/consent_purposes/${readString(purpose, 'id')}`,
        { statement: 'x'.repeat(1001) },
        cookie,
      )
      expect(tooLong.status).toBe(422)
    })

    it('shows the consent statement, with the workspace name, on the starter Contact form', async () => {
      const cookie = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(cookie)

      const formsResponse = await send('GET', '/v1/forms', undefined, cookie)
      const contact = readList(await formsResponse.json()).find(
        (form) => readString(form, 'name') === 'Contact',
      )
      if (contact === undefined) {
        throw new Error('Expected the Contact starter form')
      }

      const embed = await send(
        'GET',
        `/v1/public/workspaces/${workspaceId}/forms/${readString(contact, 'id')}/embed`,
      )
      expect(embed.status).toBe(200)
      const html = await embed.text()

      expect(html).toContain(
        'I consent to Acme contacting me and retaining my information for the purpose of handling my enquiry.',
      )
      expect(html).not.toContain('{{workspace}}')
    })

    it('emits workspace.workspace.created after the transaction commits', async () => {
      const seen: string[] = []
      harness.services.events.subscribe('workspace.workspace.created', (event) => {
        seen.push(event.data.name)
      })

      await createWorkspace(await signUp('ada@example.com'))
      await harness.services.events.drain()

      expect(seen).toEqual(['Acme'])
    })

    it('rejects a timezone the platform cannot resolve', async () => {
      const response = await send(
        'POST',
        '/v1/workspaces',
        { ...WORKSPACE, timezone: 'Mars/Olympus' },
        await signUp('ada@example.com'),
      )

      expect(response.status).toBe(422)
      expect(readErrorFields(await response.json())).toEqual(['timezone'])
    })

    it('needs a session', async () => {
      expect((await send('POST', '/v1/workspaces', WORKSPACE)).status).toBe(401)
    })

    it('refuses an account that has not verified its email', async () => {
      const { cookie } = await rawSignUp('ada@example.com')

      const response = await send('POST', '/v1/workspaces', WORKSPACE, cookie)

      expect(response.status).toBe(403)
    })
  })

  describe('reading and updating a workspace', () => {
    it('returns 404 to someone who does not belong to it', async () => {
      const workspaceId = await createWorkspace(await signUp('ada@example.com'))
      const outsider = await signUp('mallory@example.com')

      const response = await send('GET', `/v1/workspaces/${workspaceId}`, undefined, outsider)

      expect(response.status).toBe(404)
    })

    it('lets an owner change the settings', async () => {
      const cookie = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(cookie)

      const response = await send(
        'PATCH',
        `/v1/workspaces/${workspaceId}`,
        { name: 'Acme Corporation' },
        cookie,
      )

      expect(response.status).toBe(200)
      const body = await response.json()
      expect(readString(body, 'name')).toBe('Acme Corporation')
    })

    it('changes the timezone', async () => {
      const cookie = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(cookie)

      const response = await send('PATCH', `/v1/workspaces/${workspaceId}`, { timezone: 'Europe/London' }, cookie)

      expect(response.status).toBe(200)
      expect(readString(await response.json(), 'timezone')).toBe('Europe/London')
    })

    it('refuses a timezone the platform cannot resolve', async () => {
      const cookie = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(cookie)

      const response = await send('PATCH', `/v1/workspaces/${workspaceId}`, { timezone: 'Mars/Olympus' }, cookie)

      expect(response.status).toBe(422)
      expect(readErrorFields(await response.json())).toEqual(['timezone'])
    })

    it('refuses a member changing the settings', async () => {
      const owner = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(owner)
      const grace = await addMember(owner, workspaceId, 'grace@example.com', 'member')

      const response = await send('PATCH', `/v1/workspaces/${workspaceId}`, { name: 'Mine now' }, grace.cookie)

      expect(response.status).toBe(403)
    })
  })

  describe('deleting a workspace', () => {
    it('takes the workspace and everything in it once the owner names it', async () => {
      const cookie = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(cookie)

      const response = await send('DELETE', `/v1/workspaces/${workspaceId}?name=Acme`, undefined, cookie)

      expect(response.status).toBe(204)
      expect(
        await database.db.select().from(handbookPages).where(eq(handbookPages.workspaceId, workspaceId)),
      ).toHaveLength(0)
      expect(
        await database.db.select().from(workspaceMembers).where(eq(workspaceMembers.workspaceId, workspaceId)),
      ).toHaveLength(0)
    })

    it('leaves the signed-in account able to start again', async () => {
      const cookie = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(cookie)
      await send('DELETE', `/v1/workspaces/${workspaceId}?name=Acme`, undefined, cookie)

      const me = await (await send('GET', '/v1/auth/me', undefined, cookie)).json()

      expect(me).toMatchObject({ workspace_id: null, role: null })
    })

    it('refuses a confirmation that does not match the name', async () => {
      const cookie = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(cookie)

      const response = await send('DELETE', `/v1/workspaces/${workspaceId}?name=Acme%20Corp`, undefined, cookie)

      expect(response.status).toBe(422)
      expect((await send('GET', `/v1/workspaces/${workspaceId}`, undefined, cookie)).status).toBe(200)
    })

    it('refuses an admin who is not the owner', async () => {
      const owner = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(owner)
      const grace = await addMember(owner, workspaceId, 'grace@example.com', 'admin')

      const response = await send('DELETE', `/v1/workspaces/${workspaceId}?name=Acme`, undefined, grace.cookie)

      expect(response.status).toBe(403)
    })

    it('emits workspace.workspace.deleted after the transaction commits', async () => {
      const seen: string[] = []
      harness.services.events.subscribe('workspace.workspace.deleted', (event) => {
        seen.push(event.data.name)
      })
      const cookie = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(cookie)

      await send('DELETE', `/v1/workspaces/${workspaceId}?name=Acme`, undefined, cookie)
      await harness.services.events.drain()

      expect(seen).toEqual(['Acme'])
    })
  })

  describe('member roles', () => {
    it('lets an admin promote a member', async () => {
      const owner = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(owner)
      const grace = await addMember(owner, workspaceId, 'grace@example.com', 'member')

      const response = await send(
        'PATCH',
        `/v1/workspaces/${workspaceId}/members/${grace.memberId}`,
        { role: 'admin' },
        owner,
      )

      expect(response.status).toBe(200)
      expect(readString(await response.json(), 'role')).toBe('admin')
      expect(readString(await (await send('GET', '/v1/auth/me', undefined, grace.cookie)).json(), 'role')).toBe('admin')
    })

    it('transfers ownership and leaves the outgoing owner an admin', async () => {
      const owner = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(owner)
      const grace = await addMember(owner, workspaceId, 'grace@example.com', 'admin')

      const response = await send(
        'PATCH',
        `/v1/workspaces/${workspaceId}/members/${grace.memberId}`,
        { role: 'owner' },
        owner,
      )

      expect(response.status).toBe(200)
      expect(readString(await response.json(), 'role')).toBe('owner')

      const members = await database.db
        .select()
        .from(workspaceMembers)
        .where(eq(workspaceMembers.workspaceId, workspaceId))

      expect(members.filter((member) => member.role === 'owner')).toHaveLength(1)
      expect(readString(await (await send('GET', '/v1/auth/me', undefined, owner)).json(), 'role')).toBe('admin')
    })

    async function ownerCount(workspaceId: string): Promise<number> {
      const members = await database.db
        .select()
        .from(workspaceMembers)
        .where(eq(workspaceMembers.workspaceId, workspaceId))

      return members.filter((member) => member.role === 'owner').length
    }

    it('refuses a second owner at the database, whatever wrote it', async () => {
      const owner = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(owner)
      const grace = await addMember(owner, workspaceId, 'grace@example.com', 'admin')

      const refused = await database.db
        .update(workspaceMembers)
        .set({ role: 'owner' })
        .where(eq(workspaceMembers.id, grace.memberId))
        .then(
          () => undefined,
          (error: unknown) => postgresErrorCode(error),
        )

      expect(refused).toBe(UNIQUE_VIOLATION)
      expect(await ownerCount(workspaceId)).toBe(1)
    })

    it('leaves one owner when the owner hands ownership to two members at the same time', async () => {
      const owner = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(owner)
      const grace = await addMember(owner, workspaceId, 'grace@example.com', 'admin')
      const henry = await addMember(owner, workspaceId, 'henry@example.com', 'admin')

      // A second session for the owner. Two requests of one session do not run
      // side by side for long enough to meet.
      const signedIn = await send('POST', '/v1/auth/login', {
        email: 'ada@example.com',
        password: 'correct horse battery staple',
      })
      expect(signedIn.status).toBe(200)
      const secondSession = (signedIn.headers.get('Set-Cookie') ?? '').split(';')[0] ?? ''
      const switched = await send('POST', '/v1/auth/workspace', { workspace_id: workspaceId }, secondSession)
      expect(switched.status).toBe(200)

      const responses = await Promise.all([
        send('PATCH', `/v1/workspaces/${workspaceId}/members/${grace.memberId}`, { role: 'owner' }, owner),
        send('PATCH', `/v1/workspaces/${workspaceId}/members/${henry.memberId}`, { role: 'owner' }, secondSession),
      ])

      // The second transfer waits for the first, and then finds that its caller
      // is the owner no longer.
      expect(responses.map((response) => response.status).sort()).toEqual([200, 403])
      expect(await ownerCount(workspaceId)).toBe(1)
    })

    describe('when ownership moves between the checks and the write', () => {
      beforeEach(async () => {
        await useInterruptibleHarness()
      })

      /** A finished transfer, written as the service writes it: the old owner first. */
      async function moveOwnership(fromMemberId: string, toMemberId: string): Promise<void> {
        await database.db.update(workspaceMembers).set({ role: 'admin' }).where(eq(workspaceMembers.id, fromMemberId))
        await database.db.update(workspaceMembers).set({ role: 'owner' }).where(eq(workspaceMembers.id, toMemberId))
      }

      it('refuses a transfer from a caller who is the owner no longer', async () => {
        const owner = await signUp('ada@example.com')
        const workspaceId = await createWorkspace(owner)
        const ownerId = await ownerMemberId(owner, workspaceId)
        const grace = await addMember(owner, workspaceId, 'grace@example.com', 'admin')
        const henry = await addMember(owner, workspaceId, 'henry@example.com', 'admin')

        beforeNextTransaction = () => moveOwnership(ownerId, henry.memberId)

        const response = await send(
          'PATCH',
          `/v1/workspaces/${workspaceId}/members/${grace.memberId}`,
          { role: 'owner' },
          owner,
        )

        expect(response.status).toBe(403)
        expect(await ownerCount(workspaceId)).toBe(1)
        expect(readString(await (await send('GET', '/v1/auth/me', undefined, henry.cookie)).json(), 'role')).toBe('owner')
      })

      it('refuses the demotion of a member who became the owner', async () => {
        const owner = await signUp('ada@example.com')
        const workspaceId = await createWorkspace(owner)
        const ownerId = await ownerMemberId(owner, workspaceId)
        const grace = await addMember(owner, workspaceId, 'grace@example.com', 'admin')
        const henry = await addMember(owner, workspaceId, 'henry@example.com', 'admin')

        beforeNextTransaction = () => moveOwnership(ownerId, grace.memberId)

        const response = await send(
          'PATCH',
          `/v1/workspaces/${workspaceId}/members/${grace.memberId}`,
          { role: 'member' },
          henry.cookie,
        )

        expect(response.status).toBe(409)
        expect(await ownerCount(workspaceId)).toBe(1)
      })

      it('refuses the removal of a member who became the owner', async () => {
        const owner = await signUp('ada@example.com')
        const workspaceId = await createWorkspace(owner)
        const ownerId = await ownerMemberId(owner, workspaceId)
        const grace = await addMember(owner, workspaceId, 'grace@example.com', 'admin')
        const henry = await addMember(owner, workspaceId, 'henry@example.com', 'admin')

        beforeNextTransaction = () => moveOwnership(ownerId, grace.memberId)

        const response = await send(
          'DELETE',
          `/v1/workspaces/${workspaceId}/members/${grace.memberId}`,
          undefined,
          henry.cookie,
        )

        expect(response.status).toBe(409)
        expect(await ownerCount(workspaceId)).toBe(1)
      })

      it('refuses a removal from a caller who is an admin no longer', async () => {
        const owner = await signUp('ada@example.com')
        const workspaceId = await createWorkspace(owner)
        const grace = await addMember(owner, workspaceId, 'grace@example.com', 'member')
        const henry = await addMember(owner, workspaceId, 'henry@example.com', 'admin')

        beforeNextTransaction = async () => {
          await database.db
            .update(workspaceMembers)
            .set({ role: 'member' })
            .where(eq(workspaceMembers.id, henry.memberId))
        }

        const response = await send(
          'DELETE',
          `/v1/workspaces/${workspaceId}/members/${grace.memberId}`,
          undefined,
          henry.cookie,
        )

        expect(response.status).toBe(403)
        expect(await database.db.select().from(workspaceMembers).where(eq(workspaceMembers.id, grace.memberId))).toHaveLength(1)
      })
    })

    it('leaves one owner when an admin demotes a member who is being made the owner', async () => {
      const owner = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(owner)
      const grace = await addMember(owner, workspaceId, 'grace@example.com', 'admin')
      const henry = await addMember(owner, workspaceId, 'henry@example.com', 'admin')
      const path = `/v1/workspaces/${workspaceId}/members/${grace.memberId}`

      const [transfer, demotion] = await Promise.all([
        send('PATCH', path, { role: 'owner' }, owner),
        send('PATCH', path, { role: 'member' }, henry.cookie),
      ])

      // Either order is correct. The demotion is done first, or it finds an
      // owner and is refused.
      expect(transfer.status).toBe(200)
      expect([200, 409]).toContain(demotion.status)
      expect(await ownerCount(workspaceId)).toBe(1)
    })

    it('leaves one owner when an admin removes a member who is being made the owner', async () => {
      const owner = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(owner)
      const grace = await addMember(owner, workspaceId, 'grace@example.com', 'admin')
      const henry = await addMember(owner, workspaceId, 'henry@example.com', 'admin')
      const path = `/v1/workspaces/${workspaceId}/members/${grace.memberId}`

      const [transfer, removal] = await Promise.all([
        send('PATCH', path, { role: 'owner' }, owner),
        send('DELETE', path, undefined, henry.cookie),
      ])

      // Either order is correct. The removal is done first and the transfer
      // finds no member, or the removal finds an owner and is refused.
      expect([
        [200, 409],
        [404, 204],
      ]).toContainEqual([transfer.status, removal.status])
      expect(await ownerCount(workspaceId)).toBe(1)
    })

    it('refuses an admin trying to hand ownership around', async () => {
      const owner = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(owner)
      const grace = await addMember(owner, workspaceId, 'grace@example.com', 'admin')
      const mallory = await addMember(owner, workspaceId, 'mallory@example.com', 'member')

      const response = await send(
        'PATCH',
        `/v1/workspaces/${workspaceId}/members/${mallory.memberId}`,
        { role: 'owner' },
        grace.cookie,
      )

      expect(response.status).toBe(403)
    })

    it('refuses demoting the owner', async () => {
      const owner = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(owner)
      const ownerId = await ownerMemberId(owner, workspaceId)

      const response = await send(
        'PATCH',
        `/v1/workspaces/${workspaceId}/members/${ownerId}`,
        { role: 'admin' },
        owner,
      )

      expect(response.status).toBe(409)
      expect(readString(await (await send('GET', '/v1/auth/me', undefined, owner)).json(), 'role')).toBe('owner')
    })

    it('refuses a member changing anybody', async () => {
      const owner = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(owner)
      const grace = await addMember(owner, workspaceId, 'grace@example.com', 'member')

      const response = await send(
        'PATCH',
        `/v1/workspaces/${workspaceId}/members/${grace.memberId}`,
        { role: 'admin' },
        grace.cookie,
      )

      expect(response.status).toBe(403)
    })

    it('does not find a member of another workspace', async () => {
      const owner = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(owner)
      const outsider = await signUp('mallory@example.com')
      const otherId = readString(
        await (await send('POST', '/v1/workspaces', { ...WORKSPACE }, outsider)).json(),
        'id',
      )
      const strangerId = await ownerMemberId(outsider, otherId)

      const response = await send(
        'PATCH',
        `/v1/workspaces/${workspaceId}/members/${strangerId}`,
        { role: 'admin' },
        owner,
      )

      expect(response.status).toBe(404)
    })
  })

  describe('removing a member', () => {
    it('takes their access with them', async () => {
      const owner = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(owner)
      const grace = await addMember(owner, workspaceId, 'grace@example.com', 'member')

      const response = await send(
        'DELETE',
        `/v1/workspaces/${workspaceId}/members/${grace.memberId}`,
        undefined,
        owner,
      )

      expect(response.status).toBe(204)
      const me = await (await send('GET', '/v1/auth/me', undefined, grace.cookie)).json()
      expect(me).toMatchObject({ workspace_id: null, role: null })
    })

    it('emits workspace.member.removed after the transaction commits', async () => {
      const seen: string[] = []
      harness.services.events.subscribe('workspace.member.removed', (event) => {
        seen.push(event.target.id)
      })
      const owner = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(owner)
      const grace = await addMember(owner, workspaceId, 'grace@example.com', 'member')

      await send('DELETE', `/v1/workspaces/${workspaceId}/members/${grace.memberId}`, undefined, owner)
      await harness.services.events.drain()

      expect(seen).toEqual([grace.memberId])
    })

    it('refuses to remove the owner', async () => {
      const owner = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(owner)
      const ownerId = await ownerMemberId(owner, workspaceId)

      const response = await send(
        'DELETE',
        `/v1/workspaces/${workspaceId}/members/${ownerId}`,
        undefined,
        owner,
      )

      expect(response.status).toBe(409)
    })

    it('refuses while they still own records, and names what they own', async () => {
      const owner = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(owner)
      const grace = await addMember(owner, workspaceId, 'grace@example.com', 'member')

      const created = await send(
        'POST',
        '/v1/opportunities',
        { name: 'Innovation grant', owner_id: grace.memberId },
        owner,
      )
      expect(created.status).toBe(201)

      const response = await send(
        'DELETE',
        `/v1/workspaces/${workspaceId}/members/${grace.memberId}`,
        undefined,
        owner,
      )

      expect(response.status).toBe(409)
      expect(readErrorFields(await response.json())).toEqual(['opportunity'])
    })

    it('refuses while they own an enquiry, and names it', async () => {
      const owner = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(owner)
      const grace = await addMember(owner, workspaceId, 'grace@example.com', 'member')

      const created = await send(
        'POST',
        '/v1/enquiries',
        { name: 'Website demo request', owner_id: grace.memberId },
        owner,
      )
      expect(created.status).toBe(201)

      const response = await send(
        'DELETE',
        `/v1/workspaces/${workspaceId}/members/${grace.memberId}`,
        undefined,
        owner,
      )

      expect(response.status).toBe(409)
      expect(readErrorFields(await response.json())).toEqual(['enquiry'])
    })

    it('removes a member who wrote notes, and keeps the notes with nobody named', async () => {
      const owner = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(owner)
      const grace = await addMember(owner, workspaceId, 'grace@example.com', 'member')

      const person = await send('POST', '/v1/people', { name: 'Linus Torvalds' }, grace.cookie)
      expect(person.status).toBe(201)

      const written = await send(
        'POST',
        '/v1/notes',
        { target_type: 'person', target_id: readString(await person.json(), 'id'), body: 'Met at the meetup.' },
        grace.cookie,
      )
      expect(written.status).toBe(201)
      const noteId = readString(await written.json(), 'id')

      const response = await send(
        'DELETE',
        `/v1/workspaces/${workspaceId}/members/${grace.memberId}`,
        undefined,
        owner,
      )

      expect(response.status).toBe(204)

      const [stored] = await database.db.select().from(notes).where(eq(notes.id, noteId))
      expect(stored).toMatchObject({ authorId: null, origin: 'member', body: 'Met at the meetup.' })
    })

    it('refuses a member removing anybody', async () => {
      const owner = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(owner)
      const grace = await addMember(owner, workspaceId, 'grace@example.com', 'member')
      const mallory = await addMember(owner, workspaceId, 'mallory@example.com', 'member')

      const response = await send(
        'DELETE',
        `/v1/workspaces/${workspaceId}/members/${mallory.memberId}`,
        undefined,
        grace.cookie,
      )

      expect(response.status).toBe(403)
    })
  })

  describe('invites', () => {
    it('emails a link and lists the invite', async () => {
      const cookie = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(cookie)

      const created = await send(
        'POST',
        `/v1/workspaces/${workspaceId}/invites`,
        { email: 'Grace@Example.com', role: 'member' },
        cookie,
      )

      expect(created.status).toBe(201)
      expect(readString(await created.json(), 'email')).toBe('grace@example.com')
      // The request itself sends nothing: the email is a job.
      expect(harness.services.sentEmails).toHaveLength(0)
      await harness.runQueuedJobs()
      expect(harness.services.sentEmails.at(-1)?.to).toBe('grace@example.com')
      expect(harness.services.sentEmails.at(-1)?.headers).toMatchObject({ 'Auto-Submitted': 'auto-generated' })
      // The link is built server-side from APP_BASE_URL, not from a caller value.
      expect(harness.services.sentEmails.at(-1)?.body).toContain(`${TEST_APP_BASE_URL}/join?token=`)

      const listed = await send('GET', `/v1/workspaces/${workspaceId}/invites`, undefined, cookie)
      expect(readList(await listed.json())).toHaveLength(1)
    })

    it('refuses to invite an owner', async () => {
      const cookie = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(cookie)

      const response = await send(
        'POST',
        `/v1/workspaces/${workspaceId}/invites`,
        { email: 'grace@example.com', role: 'owner' },
        cookie,
      )

      expect(response.status).toBe(422)
    })

    it('refuses an address that already belongs to a member', async () => {
      const cookie = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(cookie)
      // Signing up already sent one verification email; the refusal below must add none.
      const sentBeforeInviting = harness.services.sentEmails.length

      // Mixed case on purpose: the address is normalised before the lookup, and
      // `users.email` is citext, so neither half can be fooled by capitals.
      const response = await send(
        'POST',
        `/v1/workspaces/${workspaceId}/invites`,
        { email: 'Ada@Example.com', role: 'admin' },
        cookie,
      )

      expect(response.status).toBe(409)
      expect(readErrorFields(await response.json())).toEqual(['email'])

      // Nothing was written and nothing was sent: the refusal is the whole of it.
      const listed = await send('GET', `/v1/workspaces/${workspaceId}/invites`, undefined, cookie)
      expect(readList(await listed.json())).toHaveLength(0)
      await harness.runQueuedJobs()
      expect(harness.services.sentEmails).toHaveLength(sentBeforeInviting)
    })

    it.each([
      ['a list', 'grace@example.com, alan@example.com'],
      ['a semicolon list', 'grace@example.com;alan@example.com'],
      ['the display-name form', 'Grace <grace@example.com>'],
      ['markup', '<script>alert(1)</script>@example.com'],
      ['a line break', 'grace@example.com\nBcc: alan@example.com'],
    ])('refuses %s as the address, and writes and sends nothing', async (_label, email) => {
      const cookie = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(cookie)
      const sentBeforeInviting = harness.services.sentEmails.length

      const response = await send('POST', `/v1/workspaces/${workspaceId}/invites`, { email, role: 'member' }, cookie)

      expect(response.status).toBe(422)
      expect(readErrorFields(await response.json())).toEqual(['email'])

      const listed = await send('GET', `/v1/workspaces/${workspaceId}/invites`, undefined, cookie)
      expect(readList(await listed.json())).toHaveLength(0)
      await harness.runQueuedJobs()
      expect(harness.services.sentEmails).toHaveLength(sentBeforeInviting)
    })

    it('refuses an address that is already invited', async () => {
      const cookie = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(cookie)
      // Signing up already sent one verification email; only the accepted invite adds another.
      const sentBeforeInviting = harness.services.sentEmails.length
      const body = { email: 'grace@example.com', role: 'member' }

      expect((await send('POST', `/v1/workspaces/${workspaceId}/invites`, body, cookie)).status).toBe(201)

      const repeated = await send('POST', `/v1/workspaces/${workspaceId}/invites`, body, cookie)

      expect(repeated.status).toBe(409)
      expect(readErrorFields(await repeated.json())).toEqual(['email'])
      await harness.runQueuedJobs()
      expect(harness.services.sentEmails).toHaveLength(sentBeforeInviting + 1)
    })

    it('replaces an expired invitation rather than listing the address twice', async () => {
      const cookie = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(cookie)
      const body = { email: 'grace@example.com', role: 'member' }
      const first = await send('POST', `/v1/workspaces/${workspaceId}/invites`, body, cookie)
      const staleToken = await lastInviteToken()

      // Aged in place: no endpoint makes an invitation old.
      await database.db
        .update(invites)
        .set({ expiresAt: new Date('2026-01-01T00:00:00.000Z') })
        .where(eq(invites.id, readString(await first.json(), 'id')))

      const again = await send('POST', `/v1/workspaces/${workspaceId}/invites`, body, cookie)
      expect(again.status).toBe(201)

      const listed = readList(
        await (await send('GET', `/v1/workspaces/${workspaceId}/invites`, undefined, cookie)).json(),
      )
      expect(listed).toHaveLength(1)
      expect(readString(listed[0], 'status')).toBe('pending')

      const stale = await send('POST', '/v1/invites/accept', { token: staleToken }, await signUp('grace@example.com'))
      expect(stale.status).toBe(401)
    })

    it('refuses an outsider trying to invite', async () => {
      const workspaceId = await createWorkspace(await signUp('ada@example.com'))

      const response = await send(
        'POST',
        `/v1/workspaces/${workspaceId}/invites`,
        { email: 'someone@example.com', role: 'member' },
        await signUp('mallory@example.com'),
      )

      expect(response.status).toBe(404)
    })

    it('refuses a member reading the invitation list', async () => {
      const owner = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(owner)
      const grace = await addMember(owner, workspaceId, 'grace@example.com', 'member')

      const response = await send('GET', `/v1/workspaces/${workspaceId}/invites`, undefined, grace.cookie)

      expect(response.status).toBe(403)
    })

    it('verifies the joining account on accept, with no separate link needed', async () => {
      const owner = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(owner)
      await send(
        'POST',
        `/v1/workspaces/${workspaceId}/invites`,
        { email: 'grace@example.com', role: 'member' },
        owner,
      )

      const { cookie } = await rawSignUp('grace@example.com')
      const accepted = await send('POST', '/v1/invites/accept', { token: await lastInviteToken() }, cookie)
      expect(accepted.status).toBe(200)

      const account = await send('GET', '/v1/account', undefined, cookie)
      expect(await account.json()).toMatchObject({ email_verified: true })

      // Verified now means allowed through the same gate `rawSignUp` alone hits.
      const created = await send('POST', '/v1/workspaces', { ...WORKSPACE }, cookie)
      expect(created.status).toBe(201)
    })

    it('publishes auth.user.email_verified once when an invitation verifies the joining account', async () => {
      const owner = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(owner)
      await send(
        'POST',
        `/v1/workspaces/${workspaceId}/invites`,
        { email: 'grace@example.com', role: 'member' },
        owner,
      )

      const grace = await rawSignUp('grace@example.com')
      const published: AnyEventEnvelope[] = []
      harness.services.events.subscribePrefix('auth.', (event) => {
        published.push(event)
      })

      const accepted = await send('POST', '/v1/invites/accept', { token: await lastInviteToken() }, grace.cookie)
      await harness.services.events.drain()

      expect(accepted.status).toBe(200)
      expect(published).toEqual([
        expect.objectContaining({
          name: 'auth.user.email_verified',
          workspaceId: null,
          actor: { kind: 'user', id: grace.accountId },
          target: { type: 'user', id: grace.accountId },
          data: { userId: grace.accountId, email: 'grace@example.com' },
        }),
      ])
    })

    it('builds the invite link from services.appBaseUrl when set, ignoring APP_BASE_URL in the environment', async () => {
      // The assembly's `kelpie.config.ts` supplies `appBaseUrl` through
      // services. The env var still holds a different value, so the assertion
      // proves services wins — the two values are picked to be visibly
      // different in the emailed link.
      const SERVICES_URL = 'https://services-wins.example'
      const overridden = await createTestApp({
        modules: coreModules,
        environment: { ...TEST_ENVIRONMENT, APP_BASE_URL: 'https://env-loses.example' },
        services: createTestServices({ db: database.db, appBaseUrl: SERVICES_URL }),
      })

      const signupResponse = await overridden.app.request('/v1/auth/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'ada-precedence@example.com',
          name: 'Ada',
          password: 'correct horse battery staple',
        }),
      })
      expect(signupResponse.status).toBe(201)
      const signupCookie = signupResponse.headers.get('Set-Cookie')?.split(';')[0] ?? ''
      const signupPayload: unknown = await signupResponse.json()
      const accountId = isRecord(signupPayload) && isRecord(signupPayload.account) && typeof signupPayload.account.id === 'string' ? signupPayload.account.id : ''
      await database.db.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, accountId))

      const workspaceResponse = await overridden.app.request('/v1/workspaces', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: signupCookie },
        body: JSON.stringify({ ...WORKSPACE }),
      })
      expect(workspaceResponse.status).toBe(201)
      const workspaceId = readString(await workspaceResponse.json(), 'id')

      const inviteResponse = await overridden.app.request(`/v1/workspaces/${workspaceId}/invites`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: signupCookie },
        body: JSON.stringify({ email: 'grace-precedence@example.com', role: 'member' }),
      })
      expect(inviteResponse.status).toBe(201)
      await overridden.runQueuedJobs()

      const body =
        overridden.services.sentEmails
          .filter((message) => INVITE_SUBJECT.test(message.subject))
          .at(-1)?.body ?? ''
      expect(body).toContain(`${SERVICES_URL}/join?token=`)
      expect(body).not.toContain('env-loses.example')
    })
  })

  describe('managing an invitation', () => {
    async function invite(cookie: string, workspaceId: string): Promise<string> {
      const response = await send(
        'POST',
        `/v1/workspaces/${workspaceId}/invites`,
        { email: 'grace@example.com', role: 'member' },
        cookie,
      )
      expect(response.status).toBe(201)

      return readString(await response.json(), 'id')
    }

    it('resends with a fresh token and retires the old one', async () => {
      const cookie = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(cookie)
      const inviteId = await invite(cookie, workspaceId)
      const first = await lastInviteToken()

      const response = await send(
        'POST',
        `/v1/workspaces/${workspaceId}/invites/${inviteId}/resend`,
        {},
        cookie,
      )

      expect(response.status).toBe(200)
      const second = await lastInviteToken()
      expect(second).not.toBe(first)
      expect(harness.services.sentEmails.at(-1)?.to).toBe('grace@example.com')

      const stale = await send('POST', '/v1/invites/accept', { token: first }, await signUp('mallory@example.com'))
      expect(stale.status).toBe(401)

      const fresh = await send('POST', '/v1/invites/accept', { token: second }, await signUp('grace@example.com'))
      expect(fresh.status).toBe(200)
    })

    it('revokes an invitation, and its link stops working', async () => {
      const cookie = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(cookie)
      const inviteId = await invite(cookie, workspaceId)
      const token = await lastInviteToken()

      const response = await send(
        'DELETE',
        `/v1/workspaces/${workspaceId}/invites/${inviteId}`,
        undefined,
        cookie,
      )

      expect(response.status).toBe(204)
      expect(
        readList(await (await send('GET', `/v1/workspaces/${workspaceId}/invites`, undefined, cookie)).json()),
      ).toHaveLength(0)

      const accepted = await send('POST', '/v1/invites/accept', { token }, await signUp('grace@example.com'))
      expect(accepted.status).toBe(401)
    })

    it('refuses a member resending or revoking', async () => {
      const owner = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(owner)
      const inviteId = await invite(owner, workspaceId)
      const mallory = await addMember(owner, workspaceId, 'mallory@example.com', 'member')

      const resent = await send(
        'POST',
        `/v1/workspaces/${workspaceId}/invites/${inviteId}/resend`,
        {},
        mallory.cookie,
      )
      const revoked = await send(
        'DELETE',
        `/v1/workspaces/${workspaceId}/invites/${inviteId}`,
        undefined,
        mallory.cookie,
      )

      expect([resent.status, revoked.status]).toEqual([403, 403])
    })

    it('does not find an invitation belonging to another workspace', async () => {
      const owner = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(owner)
      const inviteId = await invite(owner, workspaceId)
      const outsider = await signUp('mallory@example.com')
      const otherId = readString(
        await (await send('POST', '/v1/workspaces', { ...WORKSPACE }, outsider)).json(),
        'id',
      )

      const response = await send(
        'DELETE',
        `/v1/workspaces/${otherId}/invites/${inviteId}`,
        undefined,
        outsider,
      )

      expect(response.status).toBe(404)
    })

    it('reports an invitation past its expiry as expired', async () => {
      const cookie = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(cookie)
      const inviteId = await invite(cookie, workspaceId)

      // Aged in place rather than through the API, because no endpoint makes an
      // invitation old. Nothing sweeps the table, so the status is derived from
      // this column every time the list is read.
      await database.db
        .update(invites)
        .set({ expiresAt: new Date('2026-01-01T00:00:00.000Z') })
        .where(eq(invites.id, inviteId))

      const listed = readList(
        await (await send('GET', `/v1/workspaces/${workspaceId}/invites`, undefined, cookie)).json(),
      )

      expect(listed).toHaveLength(1)
      expect(readString(listed[0], 'status')).toBe('expired')
    })

    it('makes a resent invitation pending again', async () => {
      const cookie = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(cookie)
      const inviteId = await invite(cookie, workspaceId)
      await database.db
        .update(invites)
        .set({ expiresAt: new Date('2026-01-01T00:00:00.000Z') })
        .where(eq(invites.id, inviteId))

      const response = await send(
        'POST',
        `/v1/workspaces/${workspaceId}/invites/${inviteId}/resend`,
        {},
        cookie,
      )

      expect(readString(await response.json(), 'status')).toBe('pending')
    })

    it('refuses to resend an invitation whose address now belongs to a member', async () => {
      const owner = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(owner)
      await addMember(owner, workspaceId, 'grace@example.com', 'member')

      // No endpoint can create this state today: `invite()` refuses an address
      // that already belongs to a member. This reproduces a row written before
      // that guard existed, for somebody who has since joined.
      const [legacy] = await database.db
        .insert(invites)
        .values({
          id: 'invite_legacy_test',
          workspaceId,
          email: 'grace@example.com',
          role: 'member',
          status: 'pending',
          tokenHash: hashToken('stale-token'),
          expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        })
        .returning()

      if (legacy === undefined) {
        throw new Error('Insert did not return the row')
      }

      const sentBefore = harness.services.sentEmails.length

      const response = await send(
        'POST',
        `/v1/workspaces/${workspaceId}/invites/${legacy.id}/resend`,
        {},
        owner,
      )

      expect(response.status).toBe(409)
      expect(readErrorFields(await response.json())).toEqual(['email'])
      await harness.runQueuedJobs()
      expect(harness.services.sentEmails).toHaveLength(sentBefore)
    })
  })

  /**
   * The invitation email is a job. A mail server that refuses it must not
   * change what the admin sees, because the invitation is already saved.
   */
  describe('the invitation email job', () => {
    function tokenIn(message: EmailMessage | undefined): string {
      return /token=([^\s]+)/u.exec(message?.body ?? '')?.[1] ?? ''
    }

    /** What a test sets on the controlled sender, and what the sender recorded. */
    interface ControlledMail {
      sent: EmailMessage[]
      down: boolean
      /** Addresses the sender refuses permanently. */
      refusing: Set<string>
      /** Every call, sent or not. */
      tried: number
    }

    /** Swaps in an app whose sender refuses every message while `mail.down` is true. */
    async function useControlledSender(): Promise<ControlledMail> {
      const mail: ControlledMail = { sent: [], down: true, refusing: new Set<string>(), tried: 0 }
      const sender: EmailSender = {
        send(message) {
          mail.tried += 1

          if (mail.refusing.has(message.to)) {
            return Promise.reject(new PermanentEmailError(`550 no mailbox ${message.to}`))
          }

          if (mail.down) {
            return Promise.reject(new Error(`mailbox ${message.to} refused the message`))
          }

          mail.sent.push(message)

          return Promise.resolve()
        },
      }

      harness = await createTestApp({
        modules: coreModules,
        environment: TEST_ENVIRONMENT,
        services: { ...createTestServices({ db: database.db }), emailSender: sender },
      })

      return mail
    }

    it('still creates the invitation when the mail server refuses it, and sends a working link on a retry', async () => {
      const mail = await useControlledSender()
      const cookie = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(cookie)

      const created = await send(
        'POST',
        `/v1/workspaces/${workspaceId}/invites`,
        { email: 'grace@example.com', role: 'member' },
        cookie,
      )

      expect(created.status).toBe(201)
      const listed = await send('GET', `/v1/workspaces/${workspaceId}/invites`, undefined, cookie)
      expect(readList(await listed.json())).toHaveLength(1)

      // The job fails and stays queued, as the real queue keeps it for a retry.
      await expect(harness.runQueuedJobs()).rejects.toThrow()
      expect(harness.services.queuedJobs.map((job) => job.name)).toEqual([SEND_INVITE_EMAIL_JOB])
      expect(mail.sent).toHaveLength(0)

      mail.down = false
      await harness.runQueuedJobs()

      expect(mail.sent.map((message) => message.to)).toEqual(['grace@example.com'])
      const accepted = await send(
        'POST',
        '/v1/invites/accept',
        { token: tokenIn(mail.sent[0]) },
        await signUp('grace@example.com'),
      )
      expect(accepted.status).toBe(200)
    })

    it('still answers a resend when the mail server refuses it, and the old link stops at once', async () => {
      const mail = await useControlledSender()
      const cookie = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(cookie)
      const created = await send(
        'POST',
        `/v1/workspaces/${workspaceId}/invites`,
        { email: 'grace@example.com', role: 'member' },
        cookie,
      )
      const inviteId = readString(await created.json(), 'id')

      mail.down = false
      await harness.runQueuedJobs()
      const first = tokenIn(mail.sent.at(-1))
      mail.down = true

      const response = await send('POST', `/v1/workspaces/${workspaceId}/invites/${inviteId}/resend`, {}, cookie)

      expect(response.status).toBe(200)
      await expect(harness.runQueuedJobs()).rejects.toThrow()

      // Retired by the request, not by the job: no email went out, and the
      // first link is dead all the same.
      const stale = await send('POST', '/v1/invites/accept', { token: first }, await signUp('grace@example.com'))
      expect(stale.status).toBe(401)
    })

    it('does not retry an invitation email the mail server refused permanently', async () => {
      const mail = await useControlledSender()
      mail.down = false
      const cookie = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(cookie)
      await harness.runQueuedJobs()
      mail.tried = 0
      mail.refusing.add('grace@example.com')

      const created = await send(
        'POST',
        `/v1/workspaces/${workspaceId}/invites`,
        { email: 'grace@example.com', role: 'member' },
        cookie,
      )

      expect(created.status).toBe(201)

      // The job completes: no throw, and nothing stays queued for a retry.
      await harness.runQueuedJobs()

      expect(mail.tried).toBe(1)
      expect(harness.services.queuedJobs).toEqual([])

      // The invitation stays, so the admin can revoke it.
      const listed = await send('GET', `/v1/workspaces/${workspaceId}/invites`, undefined, cookie)
      expect(readList(await listed.json())).toHaveLength(1)
    })

    /** The one invitation of the workspace, as the list endpoint returns it. */
    async function listedInvite(cookie: string, workspaceId: string): Promise<Record<string, unknown>> {
      const listed = await send('GET', `/v1/workspaces/${workspaceId}/invites`, undefined, cookie)
      const [only, ...rest] = readList(await listed.json())

      if (!isRecord(only) || rest.length > 0) {
        throw new Error('Expected exactly one invitation')
      }

      return only
    }

    /** An owner, a workspace, and one invitation whose email job is queued. */
    async function inviteGrace(mail: ControlledMail): Promise<{ cookie: string; workspaceId: string; created: unknown }> {
      mail.down = false
      const cookie = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(cookie)
      await harness.runQueuedJobs()

      const response = await send(
        'POST',
        `/v1/workspaces/${workspaceId}/invites`,
        { email: 'grace@example.com', role: 'member' },
        cookie,
      )

      expect(response.status).toBe(201)

      return { cookie, workspaceId, created: await response.json() }
    }

    it('returns no email failure for an invitation whose email is on its way or sent', async () => {
      const mail = await useControlledSender()
      const { cookie, workspaceId, created } = await inviteGrace(mail)

      expect(created).toMatchObject({ email_failed_at: null, email_failure: null })

      await harness.runQueuedJobs()

      expect(mail.sent.map((message) => message.to)).toContain('grace@example.com')
      expect(await listedInvite(cookie, workspaceId)).toMatchObject({
        status: 'pending',
        email_failed_at: null,
        email_failure: null,
      })
    })

    it('records on the invitation that the mail server refused the email permanently', async () => {
      const mail = await useControlledSender()
      const { cookie, workspaceId } = await inviteGrace(mail)
      mail.refusing.add('grace@example.com')
      const before = Date.now()

      // The first run, with retries left. A permanent failure is recorded all the same.
      await harness.runQueuedJobs()

      const invite = await listedInvite(cookie, workspaceId)

      expect(invite.status).toBe('pending')
      expect(invite.email_failure).toBe('PermanentEmailError: 550 no mailbox grace@example.com')
      expect(Date.parse(readString(invite, 'email_failed_at'))).toBeGreaterThanOrEqual(before - 1000)
    })

    it('records a failure a retry can clear only on the last run of the job', async () => {
      const mail = await useControlledSender()
      const { cookie, workspaceId } = await inviteGrace(mail)
      mail.down = true

      // A run with a retry left: the queue runs the job again, so nothing is recorded.
      await expect(harness.runQueuedJobs()).rejects.toThrow()
      await expect(harness.runQueuedJobs({ lastAttempt: false })).rejects.toThrow()

      expect(await listedInvite(cookie, workspaceId)).toMatchObject({
        email_failed_at: null,
        email_failure: null,
      })

      // The last run: no retry follows. The job still fails, as the queue expects.
      await expect(harness.runQueuedJobs({ lastAttempt: true })).rejects.toThrow()

      const invite = await listedInvite(cookie, workspaceId)

      expect(invite.email_failure).toBe('Error: mailbox grace@example.com refused the message')
      expect(typeof invite.email_failed_at).toBe('string')
      expect(mail.sent.map((message) => message.to)).not.toContain('grace@example.com')
    })

    it('stores a long failure as one short line', async () => {
      const transcript = `connect to mail-7.internal.example failed\n${'x'.repeat(600)}`

      harness = await createTestApp({
        modules: coreModules,
        environment: TEST_ENVIRONMENT,
        services: {
          ...createTestServices({ db: database.db }),
          emailSender: {
            send: (message) =>
              INVITE_SUBJECT.test(message.subject)
                ? Promise.reject(new PermanentEmailError(transcript))
                : Promise.resolve(),
          },
        },
      })
      const cookie = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(cookie)

      await send('POST', `/v1/workspaces/${workspaceId}/invites`, { email: 'grace@example.com', role: 'member' }, cookie)
      await harness.runQueuedJobs()

      const failure = readString(await listedInvite(cookie, workspaceId), 'email_failure')

      expect(failure).toHaveLength(300)
      expect(failure).not.toContain('\n')
      expect(failure.endsWith('…')).toBe(true)
    })

    it('removes the recorded failure when a later send works', async () => {
      const mail = await useControlledSender()
      const { cookie, workspaceId } = await inviteGrace(mail)
      mail.down = true

      await expect(harness.runQueuedJobs({ lastAttempt: true })).rejects.toThrow()
      expect((await listedInvite(cookie, workspaceId)).email_failed_at).not.toBeNull()

      // The harness keeps a failed job queued. This run is one that works.
      mail.down = false
      await harness.runQueuedJobs()

      expect(mail.sent.map((message) => message.to)).toContain('grace@example.com')
      expect(await listedInvite(cookie, workspaceId)).toMatchObject({
        email_failed_at: null,
        email_failure: null,
      })
    })

    it('removes the recorded failure when a resend is requested, before the new email is sent', async () => {
      const mail = await useControlledSender()
      const { cookie, workspaceId } = await inviteGrace(mail)
      mail.refusing.add('grace@example.com')
      await harness.runQueuedJobs()

      const failed = await listedInvite(cookie, workspaceId)

      expect(failed.email_failed_at).not.toBeNull()

      const resent = await send(
        'POST',
        `/v1/workspaces/${workspaceId}/invites/${readString(failed, 'id')}/resend`,
        {},
        cookie,
      )

      expect(resent.status).toBe(200)
      expect(await resent.json()).toMatchObject({ email_failed_at: null, email_failure: null })
      // The new job is queued and has not run.
      expect(harness.services.queuedJobs.map((job) => job.name)).toEqual([SEND_INVITE_EMAIL_JOB])
      expect(await listedInvite(cookie, workspaceId)).toMatchObject({
        email_failed_at: null,
        email_failure: null,
      })

      // The address is still refused, so the new job records its own failure.
      await harness.runQueuedJobs()

      expect((await listedInvite(cookie, workspaceId)).email_failure).toBe(
        'PermanentEmailError: 550 no mailbox grace@example.com',
      )
    })

    it('refuses a failure time with no reason, and a reason with no time', async () => {
      const mail = await useControlledSender()
      const { cookie, workspaceId } = await inviteGrace(mail)
      const inviteId = readString(await listedInvite(cookie, workspaceId), 'id')

      await expect(
        database.db.update(invites).set({ emailFailedAt: new Date() }).where(eq(invites.id, inviteId)),
      ).rejects.toThrow()
      await expect(
        database.db.update(invites).set({ emailFailure: 'no time' }).where(eq(invites.id, inviteId)),
      ).rejects.toThrow()
    })

    it('sends nothing for an invitation revoked before the job ran', async () => {
      const cookie = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(cookie)
      const created = await send(
        'POST',
        `/v1/workspaces/${workspaceId}/invites`,
        { email: 'grace@example.com', role: 'member' },
        cookie,
      )
      const inviteId = readString(await created.json(), 'id')

      await send('DELETE', `/v1/workspaces/${workspaceId}/invites/${inviteId}`, undefined, cookie)
      await harness.runQueuedJobs()

      expect(harness.services.sentEmails.filter((message) => INVITE_SUBJECT.test(message.subject))).toHaveLength(0)
    })

    /** The invitation emails the controlled sender let through. */
    function emailsToGrace(mail: ControlledMail): EmailMessage[] {
      return mail.sent.filter((message) => message.to === 'grace@example.com')
    }

    /** Asks for a resend, which queues a job for a new email request. */
    async function resend(cookie: string, workspaceId: string, inviteId: string): Promise<void> {
      const response = await send('POST', `/v1/workspaces/${workspaceId}/invites/${inviteId}/resend`, {}, cookie)

      expect(response.status).toBe(200)
    }

    /** Takes the oldest job out of the queue. A test puts it back to run it late, or not at all. */
    function takeOldestJob(): QueuedJob {
      const job = harness.services.queuedJobs.shift()

      if (job === undefined) {
        throw new Error('Expected a queued job')
      }

      return job
    }

    /** Runs the job's `onDeadLetter`, as the worker does for a job in the dead-letter queue. */
    async function arriveInDeadLetterQueue(job: QueuedJob): Promise<void> {
      const definition = harness.jobs?.definitions.get(job.name)

      if (definition?.onDeadLetter === undefined) {
        throw new Error(`Job "${job.name}" has no onDeadLetter`)
      }

      await definition.onDeadLetter({
        id: 'job_dead',
        data: definition.schema.parse(job.data),
        log: createLogger({ level: 'error', transports: [createCaptureTransport(() => undefined)] }),
      })
    }

    describe('with more than one email request', () => {
      it('gives each job the number of its request', async () => {
        const mail = await useControlledSender()
        const { cookie, workspaceId, created } = await inviteGrace(mail)
        const inviteId = readString(created, 'id')

        await resend(cookie, workspaceId, inviteId)
        await resend(cookie, workspaceId, inviteId)

        expect(harness.services.queuedJobs).toEqual([
          { name: SEND_INVITE_EMAIL_JOB, data: { workspaceId, inviteId, request: 0 } },
          { name: SEND_INVITE_EMAIL_JOB, data: { workspaceId, inviteId, request: 1 } },
          { name: SEND_INVITE_EMAIL_JOB, data: { workspaceId, inviteId, request: 2 } },
        ])
      })

      it('does not mark the invitation when an older job fails for the last time after the new email arrived', async () => {
        const mail = await useControlledSender()
        const { cookie, workspaceId, created } = await inviteGrace(mail)
        const inviteId = readString(created, 'id')

        // The first job fails with a retry left, so it stays in the queue.
        mail.down = true
        await expect(harness.runQueuedJobs()).rejects.toThrow()
        await resend(cookie, workspaceId, inviteId)

        // The job of the resend runs first, and its email arrives.
        const older = takeOldestJob()
        mail.down = false
        await harness.runQueuedJobs()

        expect(emailsToGrace(mail)).toHaveLength(1)

        // The last run of the older job, with the mail server down again. It
        // does not try the send, so it does not fail and records nothing.
        mail.down = true
        const tried = mail.tried
        harness.services.queuedJobs.push(older)
        await harness.runQueuedJobs({ lastAttempt: true })

        expect(mail.tried).toBe(tried)
        expect(harness.services.queuedJobs).toEqual([])
        expect(await listedInvite(cookie, workspaceId)).toMatchObject({
          status: 'pending',
          email_failed_at: null,
          email_failure: null,
        })
      })

      it('sends one email, from the newest job, when an older job is still queued', async () => {
        const mail = await useControlledSender()
        const { cookie, workspaceId, created } = await inviteGrace(mail)

        await resend(cookie, workspaceId, readString(created, 'id'))
        // The older job runs first, then the job of the resend.
        await harness.runQueuedJobs()

        expect(emailsToGrace(mail)).toHaveLength(1)
        const accepted = await send(
          'POST',
          '/v1/invites/accept',
          { token: tokenIn(emailsToGrace(mail)[0]) },
          await signUp('grace@example.com'),
        )
        expect(accepted.status).toBe(200)
      })

      it('keeps the link of the new email when an older job runs after it', async () => {
        const mail = await useControlledSender()
        const { cookie, workspaceId, created } = await inviteGrace(mail)

        await resend(cookie, workspaceId, readString(created, 'id'))
        const older = takeOldestJob()
        await harness.runQueuedJobs()

        // The mail server works, so the older job could send. It sends
        // nothing and puts no token of its own on the invitation.
        harness.services.queuedJobs.push(older)
        await harness.runQueuedJobs()

        expect(emailsToGrace(mail)).toHaveLength(1)
        const accepted = await send(
          'POST',
          '/v1/invites/accept',
          { token: tokenIn(emailsToGrace(mail)[0]) },
          await signUp('grace@example.com'),
        )
        expect(accepted.status).toBe(200)
      })

      it('records the failure of the newest job, and only that job tries the send', async () => {
        const mail = await useControlledSender()
        const { cookie, workspaceId, created } = await inviteGrace(mail)
        const inviteId = readString(created, 'id')

        await resend(cookie, workspaceId, inviteId)
        mail.down = true
        const tried = mail.tried

        await expect(harness.runQueuedJobs({ lastAttempt: true })).rejects.toThrow()

        // The older job completed with nothing done. The newer job failed.
        expect(mail.tried).toBe(tried + 1)
        expect(harness.services.queuedJobs).toEqual([
          { name: SEND_INVITE_EMAIL_JOB, data: { workspaceId, inviteId, request: 1 } },
        ])
        expect((await listedInvite(cookie, workspaceId)).email_failure).toBe(
          'Error: mailbox grace@example.com refused the message',
        )
      })
    })

    describe('when the job ends in the dead-letter queue', () => {
      it('marks an invitation that has no failure on record, and does it one time only', async () => {
        const mail = await useControlledSender()
        const { cookie, workspaceId } = await inviteGrace(mail)
        // The worker died during the last run: no handler ran to the end.
        const job = takeOldestJob()

        await arriveInDeadLetterQueue(job)

        const marked = await listedInvite(cookie, workspaceId)

        expect(marked).toMatchObject({ status: 'pending', email_failure: DEAD_INVITE_EMAIL_FAILURE })
        expect(typeof marked.email_failed_at).toBe('string')

        // The queue can run the function again. The record does not change.
        await arriveInDeadLetterQueue(job)

        expect(await listedInvite(cookie, workspaceId)).toEqual(marked)
      })

      it('keeps the reason that the last run of the job recorded', async () => {
        const mail = await useControlledSender()
        const { cookie, workspaceId } = await inviteGrace(mail)
        mail.down = true
        await expect(harness.runQueuedJobs({ lastAttempt: true })).rejects.toThrow()
        const recorded = await listedInvite(cookie, workspaceId)

        expect(recorded.email_failure).toBe('Error: mailbox grace@example.com refused the message')

        await arriveInDeadLetterQueue(takeOldestJob())

        expect(await listedInvite(cookie, workspaceId)).toEqual(recorded)
      })

      it('does not mark an invitation that has a newer email request', async () => {
        const mail = await useControlledSender()
        const { cookie, workspaceId, created } = await inviteGrace(mail)
        const inviteId = readString(created, 'id')
        const older = takeOldestJob()

        // The resend is requested, and its job has not run.
        await resend(cookie, workspaceId, inviteId)
        await arriveInDeadLetterQueue(older)

        expect(await listedInvite(cookie, workspaceId)).toMatchObject({
          email_failed_at: null,
          email_failure: null,
        })

        // The email of the resend arrived.
        await harness.runQueuedJobs()
        await arriveInDeadLetterQueue(older)

        expect(emailsToGrace(mail)).toHaveLength(1)
        expect(await listedInvite(cookie, workspaceId)).toMatchObject({
          email_failed_at: null,
          email_failure: null,
        })
      })

      it('marks the newest request when its own job ends there', async () => {
        const mail = await useControlledSender()
        const { cookie, workspaceId, created } = await inviteGrace(mail)

        await resend(cookie, workspaceId, readString(created, 'id'))
        takeOldestJob()
        await arriveInDeadLetterQueue(takeOldestJob())

        expect((await listedInvite(cookie, workspaceId)).email_failure).toBe(DEAD_INVITE_EMAIL_FAILURE)
      })

      it('does nothing for an invitation that was revoked', async () => {
        const mail = await useControlledSender()
        const { cookie, workspaceId, created } = await inviteGrace(mail)
        const job = takeOldestJob()

        await send('DELETE', `/v1/workspaces/${workspaceId}/invites/${readString(created, 'id')}`, undefined, cookie)

        await expect(arriveInDeadLetterQueue(job)).resolves.toBeUndefined()
      })
    })

    it('adds the job with the invitation on the real queue, and its payload holds no token', async () => {
      await database.jobs.start()
      harness = await createTestApp({
        modules: coreModules,
        environment: TEST_ENVIRONMENT,
        services: createTestServices({ db: database.db, enqueueOnTx: database.jobs.enqueueOnTx }),
      })
      const cookie = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(cookie)

      const created = await send(
        'POST',
        `/v1/workspaces/${workspaceId}/invites`,
        { email: 'grace@example.com', role: 'member' },
        cookie,
      )
      const refused = await send(
        'POST',
        `/v1/workspaces/${workspaceId}/invites`,
        { email: 'grace@example.com', role: 'member' },
        cookie,
      )

      expect(created.status).toBe(201)
      expect(refused.status).toBe(409)

      const rows = await database.db.execute<{ data: unknown }>(
        sql`select data from pgboss.job where name = ${SEND_INVITE_EMAIL_JOB}`,
      )

      expect([...rows].map((row) => row.data)).toEqual([
        { workspaceId, inviteId: readString(await created.json(), 'id'), request: 0 },
      ])
    })
  })

  /** The invitation says which workspace it is for and who made it. */
  describe('the wording of the invitation email', () => {
    /** Invites grace@example.com, runs the job, and gives the email and the invitation id. */
    async function inviteGrace(
      cookie: string,
      workspaceId: string,
      role: 'admin' | 'member' = 'member',
    ): Promise<{ readonly message: EmailMessage; readonly inviteId: string }> {
      const created = await send(
        'POST',
        `/v1/workspaces/${workspaceId}/invites`,
        { email: 'grace@example.com', role },
        cookie,
      )
      expect(created.status).toBe(201)

      return { message: await lastInviteEmail(), inviteId: readString(await created.json(), 'id') }
    }

    async function lastInviteEmail(): Promise<EmailMessage> {
      await harness.runQueuedJobs()
      const message = harness.services.sentEmails.filter((sent) => INVITE_SUBJECT.test(sent.subject)).at(-1)

      if (message === undefined) {
        throw new Error('No invitation email was sent')
      }

      return message
    }

    async function setAccountName(email: string, name: string): Promise<void> {
      await database.db.update(users).set({ name }).where(eq(users.email, email))
    }

    function tokenOf(message: EmailMessage): string {
      return /token=([^\s]+)/u.exec(message.body)?.[1] ?? ''
    }

    it('names the workspace, the inviter, the role and the lifetime', async () => {
      const cookie = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(cookie)
      await setAccountName('ada@example.com', 'Ada Lovelace')

      const { message } = await inviteGrace(cookie, workspaceId, 'admin')
      const token = tokenOf(message)

      expect(message.subject).toBe('Ada Lovelace invited you to Acme on Kelpie')
      expect(token).not.toBe('')
      expect(message.body).toBe(
        [
          'Ada Lovelace (ada@example.com) invited you to join the workspace Acme on Kelpie as an admin.',
          'Accept the invitation within 7 days:',
          `${TEST_APP_BASE_URL}/join?token=${token}`,
          'If you did not expect this invitation, you can ignore this email.',
        ].join('\n\n'),
      )
      expect(message.html).toContain('Ada Lovelace (ada@example.com) invited you to join the workspace Acme')
      // The header of the HTML part shows the workspace, as the form emails do.
      expect(/<a [^>]*class="email-masthead_name"[^>]*>\s*([^<]*?)\s*<\/a>/u.exec(message.html ?? '')?.[1]).toBe('Acme')

      const accepted = await send('POST', '/v1/invites/accept', { token }, await signUp('grace@example.com'))
      expect(accepted.status).toBe(200)
    })

    it('names the member who made the invitation when a different admin resends it', async () => {
      const cookie = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(cookie)
      await setAccountName('ada@example.com', 'Ada Lovelace')
      const second = await addMember(cookie, workspaceId, 'hedy@example.com', 'admin')
      await setAccountName('hedy@example.com', 'Hedy Lamarr')
      const { inviteId } = await inviteGrace(cookie, workspaceId)

      const resent = await send('POST', `/v1/workspaces/${workspaceId}/invites/${inviteId}/resend`, {}, second.cookie)
      expect(resent.status).toBe(200)

      expect((await lastInviteEmail()).subject).toBe('Ada Lovelace invited you to Acme on Kelpie')
    })

    it('uses the address of an inviter who has no name', async () => {
      const cookie = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(cookie)
      await setAccountName('ada@example.com', '  ')

      const { message } = await inviteGrace(cookie, workspaceId)

      expect(message.subject).toBe('ada@example.com invited you to Acme on Kelpie')
      expect(message.body).toContain(
        'ada@example.com invited you to join the workspace Acme on Kelpie as a member.',
      )
    })

    it('names only the workspace when the inviter is no longer a member', async () => {
      const cookie = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(cookie)
      const { inviteId } = await inviteGrace(cookie, workspaceId)

      // What removing the member does to the row: `invited_by` is ON DELETE SET NULL.
      await database.db.update(invites).set({ invitedBy: null }).where(eq(invites.id, inviteId))
      const resent = await send('POST', `/v1/workspaces/${workspaceId}/invites/${inviteId}/resend`, {}, cookie)
      expect(resent.status).toBe(200)
      const message = await lastInviteEmail()

      expect(message.subject).toBe('You are invited to Acme on Kelpie')
      expect(message.body).toContain('You are invited to join the workspace Acme on Kelpie as a member.')
      expect(tokenOf(message)).not.toBe('')
    })

    it('neutralises markup and line breaks in the workspace name and the inviter name', async () => {
      const cookie = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(cookie)
      await database.db
        .update(workspaces)
        .set({ name: '<b>Acme</b>\r\nBcc: thief@example.com' })
        .where(eq(workspaces.id, workspaceId))
      await setAccountName('ada@example.com', 'Ada<script>alert(1)</script>\nX-Injected: yes')

      const { message } = await inviteGrace(cookie, workspaceId)
      const html = message.html ?? ''

      expect(message.subject).toBe(
        'Ada<script>alert(1)</script> X-Injected: yes invited you to <b>Acme</b> Bcc: thief@example.com on Kelpie',
      )
      expect(message.subject).not.toMatch(/[\r\n]/u)
      expect(html).not.toContain('<script>')
      expect(html).not.toContain('<b>Acme')
      expect(html).toContain('Ada&lt;script&gt;alert(1)&lt;/script&gt; X-Injected: yes')
      expect(html).toContain('&lt;b&gt;Acme&lt;/b&gt; Bcc: thief@example.com')
      // The names stay on the first line of the plaintext part, and the link
      // stays on a line of its own.
      const token = tokenOf(message)
      const lines = message.body.split('\n')

      expect(lines[0]).toContain('invited you to join the workspace <b>Acme</b> Bcc: thief@example.com on Kelpie')
      expect(lines).toContain(`${TEST_APP_BASE_URL}/join?token=${token}`)
      expect(lines).toHaveLength(7)
    })

    it('cuts a long name so the subject keeps its last words', () => {
      const long = 'A'.repeat(500)
      const wording = inviteEmailWording(long, { name: displayName(long) }, 'member')

      expect(displayName(long)).toBe(`${'A'.repeat(59)}…`)
      expect(displayName(' two\twords\u0000here\r\n')).toBe('two words here')
      expect(wording.subject).toBe(`${'A'.repeat(59)}… invited you to ${'A'.repeat(59)}… on Kelpie`)
      expect(wording.subject.length).toBeLessThan(160)
    })

    it('leaves the role out for a role it does not know, and names no workspace it cannot find', () => {
      const wording = inviteEmailWording('', undefined, 'auditor')

      expect(wording.subject).toBe('You are invited to a workspace on Kelpie')
      expect(wording.intro).toBe('You are invited to join a workspace on Kelpie.')
    })
  })

  describe('the seat limit', () => {
    it('does not bite when no module provides grants', async () => {
      const cookie = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(cookie)

      for (const email of ['a@example.com', 'b@example.com', 'c@example.com']) {
        const response = await send(
          'POST',
          `/v1/workspaces/${workspaceId}/invites`,
          { email, role: 'member' },
          cookie,
        )

        expect(response.status).toBe(201)
      }
    })

    it('refuses a new invitation once the seats are taken', async () => {
      // Two seats: the owner takes one, so the first invite fits and the second
      // does not. This is the shape the cloud billing module will register.
      const entitlements = createEntitlementRegistry()
      entitlements.provide(() => Promise.resolve({ kind: 'limit', limit: 2 }))

      const limited = await createTestApp({
        modules: coreModules,
        environment: TEST_ENVIRONMENT,
        services: createTestServices({ db: database.db }),
        entitlements,
      })

      const signup = await limited.app.request('/v1/auth/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'ada@example.com',
          name: 'Ada',
          password: 'correct horse battery',
            }),
      })
      const cookie = (signup.headers.get('Set-Cookie') ?? '').split(';')[0] ?? ''
      const signedUp: unknown = await signup.json()

      if (!isRecord(signedUp) || !isRecord(signedUp.account) || typeof signedUp.account.id !== 'string') {
        throw new Error(`Expected a signed-up account, got ${JSON.stringify(signedUp)}`)
      }

      await database.db
        .update(users)
        .set({ emailVerifiedAt: new Date() })
        .where(eq(users.id, signedUp.account.id))

      const created = await limited.app.request('/v1/workspaces', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify(WORKSPACE),
      })
      const workspaceId = readString(await created.json(), 'id')

      function invite(email: string): Promise<Response> {
        return Promise.resolve(
          limited.app.request(`/v1/workspaces/${workspaceId}/invites`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: cookie },
            body: JSON.stringify({ email, role: 'member' }),
          }),
        )
      }

      expect((await invite('first@example.com')).status).toBe(201)

      const refused = await invite('second@example.com')
      expect(refused.status).toBe(403)
      expect(await refused.json()).toMatchObject({ error: { code: 'entitlement_required' } })
    })
  })

  describe('accepting an invite', () => {
    async function inviteToken(cookie: string, workspaceId: string, role: string): Promise<string> {
      await send(
        'POST',
        `/v1/workspaces/${workspaceId}/invites`,
        { email: 'grace@example.com', role },
        cookie,
      )

      return await lastInviteToken()
    }

    it('joins the workspace with the invited role', async () => {
      const owner = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(owner)
      const token = await inviteToken(owner, workspaceId, 'admin')
      const joiner = await signUp('grace@example.com')

      const accepted = await send('POST', '/v1/invites/accept', { token }, joiner)

      expect(accepted.status).toBe(200)
      expect(readString(await accepted.json(), 'id')).toBe(workspaceId)

      const me = await (await send('GET', '/v1/auth/me', undefined, joiner)).json()
      expect(readString(me, 'workspace_id')).toBe(workspaceId)
      expect(readString(me, 'role')).toBe('admin')
    })

    it('leaves exactly one owner in the workspace', async () => {
      const owner = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(owner)
      const token = await inviteToken(owner, workspaceId, 'admin')
      await send('POST', '/v1/invites/accept', { token }, await signUp('grace@example.com'))

      const members = await database.db
        .select()
        .from(workspaceMembers)
        .where(eq(workspaceMembers.workspaceId, workspaceId))

      expect(members).toHaveLength(2)
      expect(members.filter((member) => member.role === 'owner')).toHaveLength(1)
    })

    it('refuses a token that has already been accepted', async () => {
      const owner = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(owner)
      const token = await inviteToken(owner, workspaceId, 'member')
      await send('POST', '/v1/invites/accept', { token }, await signUp('grace@example.com'))

      const replay = await send('POST', '/v1/invites/accept', { token }, await signUp('mallory@example.com'))

      expect(replay.status).toBe(401)
    })

    it('refuses a token from somebody who already belongs, and leaves the invitation alive', async () => {
      const owner = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(owner)
      const grace = await addMember(owner, workspaceId, 'grace@example.com', 'member')

      const invited = await send(
        'POST',
        `/v1/workspaces/${workspaceId}/invites`,
        { email: 'henry@example.com', role: 'member' },
        owner,
      )
      expect(invited.status).toBe(201)

      const response = await send('POST', '/v1/invites/accept', { token: await lastInviteToken() }, grace.cookie)

      expect(response.status).toBe(409)

      // Henry's, not Grace's. Her clicking his link must not take it from him.
      const listed = readList(
        await (await send('GET', `/v1/workspaces/${workspaceId}/invites`, undefined, owner)).json(),
      )
      expect(listed).toHaveLength(1)
      expect(readString(listed[0], 'email')).toBe('henry@example.com')
    })

    it('refuses a token whose address does not match the accepting account, and leaves it alive for the real invitee', async () => {
      const owner = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(owner)
      await send(
        'POST',
        `/v1/workspaces/${workspaceId}/invites`,
        { email: 'henry@example.com', role: 'admin' },
        owner,
      )
      const henryToken = await lastInviteToken()

      // Grace clicks the link addressed to Henry. An invitation names an
      // address, not a person: accepting it as somebody else would let a
      // leaked or forwarded token seat anyone, and would let that account
      // claim credit for proving control of an address it never controlled.
      const mismatched = await send(
        'POST',
        '/v1/invites/accept',
        { token: henryToken },
        await signUp('grace@example.com'),
      )
      expect(mismatched.status).toBe(401)

      const listed = readList(
        await (await send('GET', `/v1/workspaces/${workspaceId}/invites`, undefined, owner)).json(),
      )
      expect(listed).toHaveLength(1)
      expect(readString(listed[0], 'email')).toBe('henry@example.com')

      // Henry's own link still works.
      const accepted = await send(
        'POST',
        '/v1/invites/accept',
        { token: henryToken },
        await signUp('henry@example.com'),
      )
      expect(accepted.status).toBe(200)
    })

    describe('when something changes between the checks and the write', () => {
      beforeEach(async () => {
        await useInterruptibleHarness()
      })

      async function membershipCount(workspaceId: string): Promise<number> {
        const members = await database.db
          .select()
          .from(workspaceMembers)
          .where(eq(workspaceMembers.workspaceId, workspaceId))

        return members.length
      }

      it('does not verify an address that the account moved to after the invitation matched', async () => {
        const owner = await signUp('ada@example.com')
        const workspaceId = await createWorkspace(owner)
        const token = await inviteToken(owner, workspaceId, 'member')
        const grace = await rawSignUp('grace@example.com')

        beforeNextTransaction = async () => {
          await database.db
            .update(users)
            .set({ email: 'somebody-else@example.com' })
            .where(eq(users.id, grace.accountId))
        }

        const accepted = await send('POST', '/v1/invites/accept', { token }, grace.cookie)

        // The token is proof of the mailbox it was sent to, and of no other.
        expect(accepted.status).toBe(200)

        const [account] = await database.db.select().from(users).where(eq(users.id, grace.accountId))
        expect(account?.email).toBe('somebody-else@example.com')
        expect(account?.emailVerifiedAt).toBeNull()
      })

      it('refuses an invitation that is revoked while it is accepted', async () => {
        const owner = await signUp('ada@example.com')
        const workspaceId = await createWorkspace(owner)
        const token = await inviteToken(owner, workspaceId, 'member')
        const grace = await rawSignUp('grace@example.com')

        beforeNextTransaction = async () => {
          await database.db.delete(invites).where(eq(invites.workspaceId, workspaceId))
        }

        const accepted = await send('POST', '/v1/invites/accept', { token }, grace.cookie)

        expect(accepted.status).toBe(401)
        expect(await membershipCount(workspaceId)).toBe(1)

        const [account] = await database.db.select().from(users).where(eq(users.id, grace.accountId))
        expect(account?.emailVerifiedAt).toBeNull()
      })

      it('refuses the old link when the invitation is resent while it is accepted', async () => {
        const owner = await signUp('ada@example.com')
        const workspaceId = await createWorkspace(owner)
        const token = await inviteToken(owner, workspaceId, 'member')
        const grace = await rawSignUp('grace@example.com')

        beforeNextTransaction = async () => {
          await database.db
            .update(invites)
            .set({ tokenHash: hashToken('the token of the newer email') })
            .where(eq(invites.workspaceId, workspaceId))
        }

        const accepted = await send('POST', '/v1/invites/accept', { token }, grace.cookie)

        expect(accepted.status).toBe(401)
        expect(await membershipCount(workspaceId)).toBe(1)

        // The invitation is still there for the newer link.
        const open = await database.db.select().from(invites).where(eq(invites.workspaceId, workspaceId))
        expect(open).toHaveLength(1)
      })
    })

    it('refuses a token nobody issued', async () => {
      const response = await send(
        'POST',
        '/v1/invites/accept',
        { token: 'not-a-real-token' },
        await signUp('grace@example.com'),
      )

      expect(response.status).toBe(401)
    })

    it('refuses an expired invitation', async () => {
      const past = new Date('2026-01-01T00:00:00.000Z')
      const stale = await createTestApp({
        modules: coreModules,
        environment: TEST_ENVIRONMENT,
        services: createTestServices({ db: database.db, now: () => past }),
      })

      const signup = await stale.app.request('/v1/auth/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'ada@example.com',
          name: 'Ada',
          password: 'correct horse battery',
            }),
      })
      const ownerCookie = (signup.headers.get('Set-Cookie') ?? '').split(';')[0] ?? ''
      const signedUp: unknown = await signup.json()

      if (!isRecord(signedUp) || !isRecord(signedUp.account) || typeof signedUp.account.id !== 'string') {
        throw new Error(`Expected a signed-up account, got ${JSON.stringify(signedUp)}`)
      }

      await database.db
        .update(users)
        .set({ emailVerifiedAt: new Date() })
        .where(eq(users.id, signedUp.account.id))

      const created = await stale.app.request('/v1/workspaces', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
        body: JSON.stringify(WORKSPACE),
      })
      const workspaceId = readString(await created.json(), 'id')

      await stale.app.request(`/v1/workspaces/${workspaceId}/invites`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
        body: JSON.stringify({
          email: 'grace@example.com',
          role: 'member',
        }),
      })
      await stale.runQueuedJobs()
      const token = /token=([^\s]+)/u.exec(stale.services.sentEmails.at(-1)?.body ?? '')?.[1] ?? ''

      // The default harness clock is now, months past the seven-day window.
      const response = await send('POST', '/v1/invites/accept', { token }, await signUp('grace@example.com'))

      expect(response.status).toBe(401)
    })
  })

  describe('module settings', () => {
    it('lists every toggleable module as enabled by default', async () => {
      const cookie = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(cookie)

      const list = readList(await (await send('GET', `/v1/workspaces/${workspaceId}/modules`, undefined, cookie)).json())

      expect(list.length).toBeGreaterThan(0)
      expect(list.every((entry) => readString(entry, 'module_id').length > 0)).toBe(true)
      const deals = findByModuleId(
        await (await send('GET', `/v1/workspaces/${workspaceId}/modules`, undefined, cookie)).json(),
        'deals',
      )
      expect(deals).toMatchObject({ enabled: true, locked: false })

      // Structural modules never appear: there is nothing for the settings
      // screen to offer a checkbox for.
      expect(list.some((entry) => readString(entry, 'module_id') === 'people')).toBe(false)
    })

    it('blocks the disabled module\'s own REST routes once toggled off, and restores them when toggled back on', async () => {
      const cookie = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(cookie)

      expect((await send('GET', '/v1/deals', undefined, cookie)).status).toBe(200)

      const disabled = await send('PATCH', `/v1/workspaces/${workspaceId}/modules/deals`, { enabled: false }, cookie)
      expect(disabled.status).toBe(200)
      expect(await disabled.json()).toEqual({ module_id: 'deals', enabled: false, locked: false })

      const blocked = await send('GET', '/v1/deals', undefined, cookie)
      expect(blocked.status).toBe(403)
      expect(readErrorCode(await blocked.json())).toBe('entitlement_required')

      const reEnabled = await send('PATCH', `/v1/workspaces/${workspaceId}/modules/deals`, { enabled: true }, cookie)
      expect(reEnabled.status).toBe(200)
      expect((await send('GET', '/v1/deals', undefined, cookie)).status).toBe(200)
    })

    it('rejects toggling a structural or unknown module id', async () => {
      const cookie = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(cookie)

      const structural = await send(
        'PATCH',
        `/v1/workspaces/${workspaceId}/modules/people`,
        { enabled: false },
        cookie,
      )
      expect(structural.status).toBe(404)

      const unknown = await send(
        'PATCH',
        `/v1/workspaces/${workspaceId}/modules/not-a-module`,
        { enabled: false },
        cookie,
      )
      expect(unknown.status).toBe(404)
    })

    it('refuses a non-admin member toggling a module', async () => {
      const cookie = await signUp('ada@example.com')
      const workspaceId = await createWorkspace(cookie)
      const { cookie: memberCookie } = await addMember(cookie, workspaceId, 'grace@example.com', 'member')

      const response = await send(
        'PATCH',
        `/v1/workspaces/${workspaceId}/modules/deals`,
        { enabled: false },
        memberCookie,
      )

      expect(response.status).toBe(403)
    })

    it('reports a config-locked module and refuses to toggle it', async () => {
      const locked = await createTestApp({
        modules: coreModules,
        environment: TEST_ENVIRONMENT,
        services: createTestServices({ db: database.db }),
        resolveActor: (context) => resolveActorFrom({ db: database.db, now: () => new Date() }, context),
        moduleConfig: { deals: false },
      })

      const send2 = (method: string, path: string, body?: unknown, cookie?: string): Promise<Response> =>
        Promise.resolve(
          locked.app.request(path, {
            method,
            headers: {
              'Content-Type': 'application/json',
              ...(cookie === undefined ? {} : { Cookie: cookie }),
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          }),
        )

      const signup = await send2('POST', '/v1/auth/signup', {
        email: 'ada@example.com',
        name: 'Ada',
        password: 'correct horse battery staple',
        })
      const cookie = (signup.headers.get('Set-Cookie') ?? '').split(';')[0] ?? ''
      const signedUp: unknown = await signup.json()

      if (!isRecord(signedUp) || !isRecord(signedUp.account) || typeof signedUp.account.id !== 'string') {
        throw new Error(`Expected a signed-up account, got ${JSON.stringify(signedUp)}`)
      }

      await database.db
        .update(users)
        .set({ emailVerifiedAt: new Date() })
        .where(eq(users.id, signedUp.account.id))

      const created = await send2('POST', '/v1/workspaces', WORKSPACE, cookie)
      const workspaceId = readString(await created.json(), 'id')

      const settings = await (await send2('GET', `/v1/workspaces/${workspaceId}/modules`, undefined, cookie)).json()
      expect(findByModuleId(settings, 'deals')).toMatchObject({ enabled: false, locked: true })

      const attempt = await send2(
        'PATCH',
        `/v1/workspaces/${workspaceId}/modules/deals`,
        { enabled: true },
        cookie,
      )
      expect(attempt.status).toBe(409)

      expect((await send2('GET', '/v1/deals', undefined, cookie)).status).toBe(403)
    })
  })
})
