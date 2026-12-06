import { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'

import { AppError } from '../lib/errors.ts'
import { createCaptureTransport, createLogger } from '../lib/logger.ts'
import { TEST_EMAIL_FROM, TEST_EMAIL_PROVIDER, createTestServices } from '../testing/services.ts'
import { createTestApp } from '../testing/app.ts'
import { connectTestDatabase, testDatabaseUrl } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { workspaceKeyActor } from '../testing/fixtures.ts'
import type { EmailMessage, EmailSender } from '../lib/email.ts'
import type { Environment, RuntimeMode } from '../lib/config.ts'
import type {
  AccountDeletion,
  AccountDeletionHandler,
  AppRateLimitOptions,
  EmailChangeAttempt,
  EmailChangeGuard,
  KelpieModule,
  SignUpAttempt,
  SignUpGuard,
  SignUpVerdict,
} from './module.ts'
import { ModuleBootError } from './order.ts'
import { registerModules } from './registry.ts'

const connectionString = testDatabaseUrl(process.env)

/**
 * The module under test contributes one of each kind of thing a module can
 * contribute, so the assertions below cover the whole `ModuleContext` surface.
 */
const greetingSchema = z.object({ GREETING_WORD: z.string().min(1) })

const greetingModule: KelpieModule = {
  id: 'greeting',
  async register(context) {
    const config = context.config(greetingSchema)

    context.routes((router) => {
      router.get('/greetings/:name', (requestContext) =>
        requestContext.json({ greeting: `${config.GREETING_WORD}, ${requestContext.req.param('name')}` }),
      )
    })

    context.schema({ greetings: 'greetings-table' }, '/modules/greeting/migrations')

    context.mcp.tool({
      name: 'greeting.say',
      description: 'Returns a greeting for a name.',
      scope: 'search:read',
      inputSchema: z.object({ name: z.string() }),
      invoke: (input, actor) =>
        Promise.resolve({
          greeting: `${config.GREETING_WORD}, ${input.name}`,
          workspaceId: actor.workspaceId,
        }),
    })

    return Promise.resolve()
  },
}

/**
 * A module contributing one endpoint of each kind.
 *
 * Both on the same module on purpose: what decides whether an endpoint is public
 * is which method registered it, not which module it came from. Whether a
 * credentialled endpoint answers 401 is the route's own business and is asserted
 * against real auth in the forms suite.
 */
const doorwayModule: KelpieModule = {
  id: 'doorway',
  register(context) {
    context.routes((router) => {
      router.get('/doorway/inside', (requestContext) => requestContext.json({ inside: true }))
    })

    context.publicRoutes((router) => {
      router.get('/doorway/open', (requestContext) => requestContext.json({ open: true }))
    })

    return Promise.resolve()
  },
}

function silentLogger(): ReturnType<typeof createLogger> {
  return createLogger({ level: 'error', transports: [createCaptureTransport(() => undefined)] })
}

describe('module routes', () => {
  it('serves a module route under /v1 through the assembled app', async () => {
    const { app } = await createTestApp({
      modules: [greetingModule],
      environment: { GREETING_WORD: 'Hello' },
    })

    const response = await app.request('/v1/greetings/ada')

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ greeting: 'Hello, ada' })
  })

  it('leaves unmatched paths under /v1 as 404 in the API error shape', async () => {
    const { app } = await createTestApp({
      modules: [greetingModule],
      environment: { GREETING_WORD: 'Hello' },
    })

    const response = await app.request('/v1/nothing-here')

    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ error: { code: 'not_found', message: 'Not found' } })
  })
})

describe('module public routes', () => {
  const openApp = (): ReturnType<typeof createTestApp> => createTestApp({ modules: [doorwayModule] })

  it('serves a public route under /v1/public', async () => {
    const { app } = await openApp()
    const response = await app.request('/v1/public/doorway/open')

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ open: true })
  })

  /** One prefix answers "is this endpoint public?", so a public route is only there. */
  it('does not also serve the public route under /v1', async () => {
    const { app } = await openApp()

    expect((await app.request('/v1/doorway/open')).status).toBe(404)
  })

  it('leaves the module credentialled route where it was', async () => {
    const { app } = await openApp()
    const response = await app.request('/v1/doorway/inside')

    expect(response.status).toBe(200)
    expect((await app.request('/v1/public/doorway/inside')).status).toBe(404)
  })

  it('answers a CORS preflight on a public route', async () => {
    const { app } = await openApp()
    const response = await app.request('/v1/public/doorway/open', {
      method: 'OPTIONS',
      headers: { Origin: 'https://example.com', 'Access-Control-Request-Method': 'GET' },
    })

    expect(response.status).toBe(204)
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*')
  })

  /**
   * No `Allow-Credentials` on the public prefix, so a browser never attaches a
   * reader's session cookie to a cross-origin call, and nothing under `/v1` is
   * reachable cross-origin at all.
   */
  it('opens up nothing beyond the public prefix', async () => {
    const { app } = await openApp()
    const open = await app.request('/v1/public/doorway/open', {
      headers: { Origin: 'https://example.com' },
    })
    const inside = await app.request('/v1/doorway/inside', {
      headers: { Origin: 'https://example.com' },
    })

    expect(open.headers.get('Access-Control-Allow-Credentials')).toBeNull()
    expect(inside.headers.get('Access-Control-Allow-Origin')).toBeNull()
  })

  it('collects public routers apart from the rest', async () => {
    const { contributions } = await openApp()

    expect(contributions.publicRouters.map((entry) => entry.moduleId)).toEqual(['doorway'])
    expect(contributions.routers.map((entry) => entry.moduleId)).toEqual(['doorway'])
  })
})

/**
 * A module declaring routes and middleware on the app itself, outside /v1.
 * Two modules on purpose: the property that matters most is one module's
 * pattern covering another module's routes, which no single-module test can
 * show.
 */
const consoleModule: KelpieModule = {
  id: 'console',
  register(context) {
    context.appMiddleware('/console/api/*', async (requestContext, next) => {
      if (requestContext.req.header('X-Console-Key') !== 'sesame') {
        throw AppError.unauthorized()
      }

      await next()
    })

    context.appRoute('GET', '/console/api/ping', (requestContext) => requestContext.json({ pong: true }))

    return Promise.resolve()
  },
}

const gadgetModule: KelpieModule = {
  id: 'gadget',
  register(context) {
    context.appRoute('GET', '/console/api/gadget', (requestContext) =>
      requestContext.json({ gadget: true }),
    )

    return Promise.resolve()
  },
}

describe('module app routes and middleware', () => {
  const consoleApp = (): ReturnType<typeof createTestApp> =>
    createTestApp({ modules: [consoleModule, gadgetModule] })

  it('serves a declared route at its full path', async () => {
    const { app } = await consoleApp()
    const response = await app.request('/console/api/ping', { headers: { 'X-Console-Key': 'sesame' } })

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ pong: true })
  })

  it('runs declared middleware ahead of the route', async () => {
    const { app } = await consoleApp()
    const response = await app.request('/console/api/ping')

    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({ error: { code: 'unauthorized' } })
  })

  /** What makes a declared pattern a surface: it covers later modules' routes too. */
  it("covers another module's route with the declaring module's middleware", async () => {
    const { app } = await consoleApp()

    expect((await app.request('/console/api/gadget')).status).toBe(401)

    const allowed = await app.request('/console/api/gadget', { headers: { 'X-Console-Key': 'sesame' } })
    expect(allowed.status).toBe(200)
    expect(await allowed.json()).toEqual({ gadget: true })
  })

  it('does not also serve the declared route under /v1', async () => {
    const { app } = await consoleApp()

    expect((await app.request('/v1/console/api/ping')).status).toBe(404)
  })

  it('collects the declarations with their modules', async () => {
    const { contributions } = await consoleApp()

    expect(contributions.appMiddleware.map((entry) => [entry.moduleId, entry.pattern])).toEqual([
      ['console', '/console/api/*'],
    ])
    expect(contributions.appRoutes.map((entry) => [entry.moduleId, entry.method, entry.path])).toEqual([
      ['console', 'GET', '/console/api/ping'],
      ['gadget', 'GET', '/console/api/gadget'],
    ])
  })

  it.each([
    ['/v1/console', 'under "/v1"'],
    ['/mcp/console', 'under "/mcp"'],
    ['/healthz', 'under "/healthz"'],
  ])('refuses the reserved path %s at boot', async (path, reason) => {
    const trespasser: KelpieModule = {
      id: 'trespasser',
      register(context) {
        context.appRoute('GET', path, (requestContext) => requestContext.json({}))
        return Promise.resolve()
      },
    }

    await expect(
      registerModules({
        modules: [trespasser],
        environment: {},
        logger: silentLogger(),
        services: createTestServices(),
        email: { provider: 'log', from: TEST_EMAIL_FROM },
      }),
    ).rejects.toThrow(new RegExp(`module "trespasser".*${reason}`))
  })

  it('refuses a middleware pattern with no leading slash at boot', async () => {
    const crooked: KelpieModule = {
      id: 'crooked',
      register(context) {
        context.appMiddleware('console/*', async (_requestContext, next) => next())
        return Promise.resolve()
      },
    }

    await expect(
      registerModules({
        modules: [crooked],
        environment: {},
        logger: silentLogger(),
        services: createTestServices(),
        email: { provider: 'log', from: TEST_EMAIL_FROM },
      }),
    ).rejects.toThrow(/module "crooked".*must start with "\/"/)
  })

  type AppDeclarationKind = 'app route' | 'app middleware' | 'rate limit'

  const APP_DECLARATION_KINDS: readonly AppDeclarationKind[] = ['app route', 'app middleware', 'rate limit']

  /** Boots one module that makes one declaration on the app, and nothing else. */
  const bootDeclaring = (kind: AppDeclarationKind, path: string): ReturnType<typeof registerModules> => {
    const trespasser: KelpieModule = {
      id: 'trespasser',
      register(context) {
        if (kind === 'app route') {
          context.appRoute('GET', path, (requestContext) => requestContext.json({}))
        } else if (kind === 'app middleware') {
          context.appMiddleware(path, async (_requestContext, next) => next())
        } else {
          context.rateLimit(path, { limit: 10, windowSeconds: 60, key: 'ip' })
        }

        return Promise.resolve()
      },
    }

    return registerModules({
      modules: [trespasser],
      environment: {},
      logger: silentLogger(),
      services: createTestServices(),
      email: { provider: 'log', from: TEST_EMAIL_FROM },
    })
  }

  /**
   * Each of these passed a compare of text against the reserved prefixes. The
   * app applies a declaration after the `/v1` and `/mcp` routes and before
   * `/healthz`. So `/*` answered for `/healthz`, and for each path under `/v1`
   * or `/mcp` that no core route answers.
   */
  const NON_LITERAL_FIRST_SEGMENTS: readonly string[] = [
    '/*',
    '/:any',
    '/:any/people',
    '/:any/*',
    '/:v{v1}/x',
    '/:v?',
    '/v1?',
    '/v1*',
    '/{v1}/x',
    '/%76%31/x',
  ]

  describe.each(APP_DECLARATION_KINDS)('a declared %s', (kind) => {
    it.each(NON_LITERAL_FIRST_SEGMENTS)(
      'is refused at boot when its first segment is not literal: %s',
      async (path) => {
        await expect(bootDeclaring(kind, path)).rejects.toThrow(
          `module "trespasser" declares ${kind} "${path}", which must start with a literal segment`,
        )
      },
    )

    it.each(['/', '//x', '//v1/x'])('is refused at boot when its first segment is empty: %s', async (path) => {
      await expect(bootDeclaring(kind, path)).rejects.toThrow(
        `module "trespasser" declares ${kind} "${path}", which must start with a literal segment`,
      )
    })

    it.each([
      ['/V1/x', '/v1'],
      ['/V1', '/v1'],
      ['/Mcp', '/mcp'],
      ['/MCP/x', '/mcp'],
      ['/HealthZ', '/healthz'],
      ['/v1/x', '/v1'],
      ['/mcp', '/mcp'],
      ['/healthz/', '/healthz'],
    ])('is refused at boot under a reserved name in any letter case: %s', async (path, reserved) => {
      await expect(bootDeclaring(kind, path)).rejects.toThrow(
        `module "trespasser" declares ${kind} "${path}" under "${reserved}", which is core's surface`,
      )
    })

    /** Paths that core's modules, these suites and assemblies declare. A later segment may be a pattern. */
    it.each([
      '/oauth/authorize',
      '/.well-known/oauth-authorization-server',
      '/.well-known/oauth-protected-resource',
      '/.well-known/oauth-protected-resource/mcp',
      '/console/api/*',
      '/console/api/ping',
      '/consumer/sign-in',
      '/test-identity/complete',
      '/auth/:provider/start',
      '/auth/:provider/callback',
      '/operator/api/*',
      '/operator/api/workspaces/:id',
      '/integrations/oauth/:providerId/callback',
      '/v1x/thing',
      '/v1.5/thing',
      '/healthz-deep',
    ])('is accepted when its first segment is literal: %s', async (path) => {
      await expect(bootDeclaring(kind, path)).resolves.toBeDefined()
    })
  })
})

describe('module rate limits', () => {
  /** Boots one module that declares the given budgets on `/portal/*`, and nothing else. */
  const bootWithBudgets = (budgets: readonly AppRateLimitOptions[]): ReturnType<typeof registerModules> => {
    const portal: KelpieModule = {
      id: 'portal',
      register(context) {
        for (const budget of budgets) {
          context.rateLimit('/portal/*', budget)
        }

        return Promise.resolve()
      },
    }

    return registerModules({
      modules: [portal],
      environment: {},
      logger: silentLogger(),
      services: createTestServices(),
      email: { provider: 'log', from: TEST_EMAIL_FROM },
    })
  }

  it('collects the declaration with its module and the window in milliseconds', async () => {
    const contributions = await bootWithBudgets([{ limit: 30, windowSeconds: 60, key: 'ip' }])

    expect(contributions.appRateLimits).toEqual([
      { moduleId: 'portal', pattern: '/portal/*', limit: 30, windowMs: 60_000, key: 'ip' },
    ])
  })

  it('declares nothing for an assembly whose modules declare no budget', async () => {
    const { contributions } = await createTestApp({ modules: [consoleModule, gadgetModule] })

    expect(contributions.appRateLimits).toEqual([])
  })

  it.each([0, -1, 1.5, Number.NaN])('refuses a limit of %s at boot', async (limit) => {
    await expect(bootWithBudgets([{ limit, windowSeconds: 60, key: 'ip' }])).rejects.toThrow(
      /module "portal" declares rate limit "\/portal\/\*" with limit .*, which must be a positive integer/,
    )
  })

  it.each([0, -60, 0.5, Number.POSITIVE_INFINITY])('refuses a window of %s seconds at boot', async (windowSeconds) => {
    await expect(bootWithBudgets([{ limit: 10, windowSeconds, key: 'ip' }])).rejects.toThrow(
      /module "portal" declares rate limit "\/portal\/\*" with windowSeconds .*, which must be a positive integer/,
    )
  })

  it('refuses a window longer than a day at boot', async () => {
    await expect(bootWithBudgets([{ limit: 10, windowSeconds: 86_401, key: 'ip' }])).rejects.toThrow(
      /with windowSeconds 86401, which must be at most 86400/,
    )
  })

  it('accepts a window of exactly a day', async () => {
    await expect(bootWithBudgets([{ limit: 10, windowSeconds: 86_400, key: 'ip' }])).resolves.toBeDefined()
  })

  it('refuses a pattern longer than 200 characters at boot', async () => {
    const portal: KelpieModule = {
      id: 'portal',
      register(context) {
        context.rateLimit(`/portal/${'a'.repeat(200)}`, { limit: 10, windowSeconds: 60, key: 'ip' })
        return Promise.resolve()
      },
    }

    await expect(
      registerModules({
        modules: [portal],
        environment: {},
        logger: silentLogger(),
        services: createTestServices(),
        email: { provider: 'log', from: TEST_EMAIL_FROM },
      }),
    ).rejects.toThrow(/a rate limit on a pattern of 208 characters, which must be at most 200/)
  })

  /** Plain JavaScript can pass a key the type does not allow. */
  it('refuses a key other than ip at boot', async () => {
    const budget = { limit: 10, windowSeconds: 60, key: 'account' } as unknown as AppRateLimitOptions

    await expect(bootWithBudgets([budget])).rejects.toThrow(/with key "account". The only key is "ip"/)
  })

  it('refuses the same pattern declared twice by one module at boot', async () => {
    const budget: AppRateLimitOptions = { limit: 10, windowSeconds: 60, key: 'ip' }

    await expect(bootWithBudgets([budget, budget])).rejects.toThrow(
      'module "portal" declares rate limit "/portal/*" twice',
    )
  })
})

describe('external sign-in', () => {
  const signInIdentity = {
    email: 'ada@example.com',
    emailVerified: true,
    name: null,
    verifiedBy: 'first',
    provision: 'create',
  } as const

  function providerModule(id: string): KelpieModule {
    return {
      id,
      register(context) {
        context.provideExternalSignIn(() =>
          Promise.resolve({
            account: { id: 'usr_1', email: 'ada@example.com', name: 'Ada', emailVerified: true },
            created: false,
            activeWorkspaceId: null,
          }),
        )

        return Promise.resolve()
      },
    }
  }

  it('fails boot when a second module provides it, naming both', async () => {
    await expect(
      registerModules({
        modules: [providerModule('first'), providerModule('second')],
        environment: {},
        logger: silentLogger(),
        services: createTestServices(),
        email: { provider: 'log', from: TEST_EMAIL_FROM },
      }),
    ).rejects.toThrow(/module "second".*module "first"/su)
  })

  /**
   * An assembly built without the auth module. Rejecting says which module is
   * missing rather than failing somewhere inside a provider's callback.
   */
  it('rejects when nothing installed an implementation', async () => {
    let completed: Promise<unknown> | undefined

    const consumer: KelpieModule = {
      id: 'consumer',
      register(context) {
        context.appRoute('GET', '/consumer/sign-in', (requestContext) => {
          completed = context.completeExternalSignIn(requestContext, signInIdentity)

          return requestContext.json({ ok: true })
        })

        return Promise.resolve()
      },
    }

    const { app } = await createTestApp({
      modules: [consumer],
      environment: {},
      services: createTestServices(),
    })

    await app.request('/consumer/sign-in')

    await expect(completed).rejects.toThrow(/auth module/u)
  })
})

describe('sign-up guards', () => {
  const attempt: SignUpAttempt = {
    email: 'ada@example.com',
    name: 'Ada',
    method: 'password',
    verifiedBy: null,
  }

  function guardModule(id: string, guard: SignUpGuard): KelpieModule {
    return {
      id,
      register(context) {
        context.guardSignUp(guard)

        return Promise.resolve()
      },
    }
  }

  /** Boots `modules` plus a consumer, and hands back the consumer's `checkSignUp`. */
  async function checkerFor(
    modules: readonly KelpieModule[],
  ): Promise<(attempt: SignUpAttempt) => Promise<SignUpVerdict>> {
    let checker: ((attempt: SignUpAttempt) => Promise<SignUpVerdict>) | undefined

    const consumer: KelpieModule = {
      id: 'consumer',
      register(context) {
        checker = (value) => context.checkSignUp(value)

        return Promise.resolve()
      },
    }

    await createTestApp({ modules: [consumer, ...modules], environment: {}, services: createTestServices() })

    if (checker === undefined) {
      throw new Error('the consumer module did not register')
    }

    return checker
  }

  it('allows a sign-up when no module added a guard', async () => {
    const check = await checkerFor([])

    expect(await check(attempt)).toEqual({ allowed: true })
  })

  it('runs guards in registration order and returns the first rejection', async () => {
    const calls: string[] = []
    const check = await checkerFor([
      guardModule('first', () => {
        calls.push('first')
        return Promise.resolve({ allowed: true })
      }),
      guardModule('second', () => {
        calls.push('second')
        return Promise.resolve({ allowed: false, message: 'Second says no' })
      }),
      guardModule('third', () => {
        calls.push('third')
        return Promise.resolve({ allowed: false, message: 'Third says no' })
      }),
    ])

    expect(await check(attempt)).toEqual({ allowed: false, message: 'Second says no' })
    expect(calls).toEqual(['first', 'second'])
  })

  it('rejects, naming the module, when a guard refuses without a message', async () => {
    const check = await checkerFor([guardModule('quiet', () => Promise.resolve({ allowed: false, message: '  ' }))])

    await expect(check(attempt)).rejects.toThrow('sign-up guard of module "quiet" rejected a sign-up without a message')
  })

  it('wraps a guard that throws with the module id and keeps the cause', async () => {
    const cause = new Error('directory unreachable')
    const check = await checkerFor([guardModule('directory', () => Promise.reject(cause))])

    await expect(check(attempt)).rejects.toMatchObject({
      message: 'sign-up guard of module "directory" failed: Error: directory unreachable',
      cause,
    })
  })
})

describe('email-change guards', () => {
  const change: EmailChangeAttempt = {
    userId: 'user_1',
    previousEmail: 'ada@example.com',
    email: 'ada.king@example.com',
  }

  function guardModule(id: string, guard: EmailChangeGuard): KelpieModule {
    return {
      id,
      register(context) {
        context.guardEmailChange(guard)

        return Promise.resolve()
      },
    }
  }

  /** Boots `modules` plus a consumer, and hands back the consumer's `checkEmailChange`. */
  async function checkerFor(
    modules: readonly KelpieModule[],
  ): Promise<(attempt: EmailChangeAttempt) => Promise<SignUpVerdict>> {
    let checker: ((attempt: EmailChangeAttempt) => Promise<SignUpVerdict>) | undefined

    const consumer: KelpieModule = {
      id: 'consumer',
      register(context) {
        checker = (value) => context.checkEmailChange(value)

        return Promise.resolve()
      },
    }

    await createTestApp({ modules: [consumer, ...modules], environment: {}, services: createTestServices() })

    if (checker === undefined) {
      throw new Error('the consumer module did not register')
    }

    return checker
  }

  it('allows a change when no module added a guard', async () => {
    const check = await checkerFor([])

    expect(await check(change)).toEqual({ allowed: true })
  })

  it('runs guards in registration order and returns the first rejection', async () => {
    const calls: string[] = []
    const check = await checkerFor([
      guardModule('first', () => {
        calls.push('first')
        return Promise.resolve({ allowed: true })
      }),
      guardModule('second', () => {
        calls.push('second')
        return Promise.resolve({ allowed: false, message: 'Second says no' })
      }),
      guardModule('third', () => {
        calls.push('third')
        return Promise.resolve({ allowed: false, message: 'Third says no' })
      }),
    ])

    expect(await check(change)).toEqual({ allowed: false, message: 'Second says no' })
    expect(calls).toEqual(['first', 'second'])
  })

  it('does not run a sign-up guard for an address change', async () => {
    const signUpRefuses: KelpieModule = {
      id: 'sign-up-only',
      register(context) {
        context.guardSignUp(() => Promise.resolve({ allowed: false, message: 'No sign-ups' }))

        return Promise.resolve()
      },
    }
    const check = await checkerFor([signUpRefuses])

    expect(await check(change)).toEqual({ allowed: true })
  })

  it('rejects, naming the module, when a guard refuses without a message', async () => {
    const check = await checkerFor([guardModule('quiet', () => Promise.resolve({ allowed: false, message: '  ' }))])

    await expect(check(change)).rejects.toThrow(
      'email-change guard of module "quiet" rejected a change without a message',
    )
  })

  it('wraps a guard that throws with the module id and keeps the cause', async () => {
    const cause = new Error('directory unreachable')
    const check = await checkerFor([guardModule('directory', () => Promise.reject(cause))])

    await expect(check(change)).rejects.toMatchObject({
      message: 'email-change guard of module "directory" failed: Error: directory unreachable',
      cause,
    })
  })
})

describe.skipIf(connectionString === undefined)('account-deletion handlers', () => {
  let database: TestDatabase

  beforeAll(async () => {
    if (connectionString === undefined) {
      throw new Error('unreachable: the suite is skipped without a connection string')
    }

    database = await connectTestDatabase(connectionString)
  })

  afterAll(async () => {
    await database.close()
  })

  function handlerModule(id: string, handler: AccountDeletionHandler): KelpieModule {
    return {
      id,
      register(context) {
        context.handleAccountDeletion(handler)

        return Promise.resolve()
      },
    }
  }

  type Runner = (deletion: AccountDeletion) => Promise<void>

  /** Boots `modules` after a consumer, and hands back the consumer's runner, the contributions' one, and a transaction scope. */
  async function runnersFor(modules: readonly KelpieModule[]): Promise<{
    readonly fromContext: Runner
    readonly fromContributions: Runner
    readonly inTransaction: (runner: Runner) => Promise<void>
  }> {
    let fromContext: Runner | undefined

    const consumer: KelpieModule = {
      id: 'consumer',
      register(context) {
        fromContext = (value) => context.runAccountDeletionHandlers(value)

        return Promise.resolve()
      },
    }

    const services = createTestServices({ db: database.db })
    const { contributions } = await createTestApp({ modules: [consumer, ...modules], environment: {}, services })

    if (fromContext === undefined) {
      throw new Error('the consumer module did not register')
    }

    // A real transaction, so a handler gets the parts it would in a deletion.
    const inTransaction = (runner: Runner): Promise<void> =>
      services.transaction((context) => runner({ ...context, userId: 'usr_1', email: 'ada@example.com' }))

    return { fromContext, fromContributions: contributions.runAccountDeletionHandlers, inTransaction }
  }

  it('runs every handler in registration order, with the deletion it was given', async () => {
    const calls: string[] = []
    const record =
      (id: string): AccountDeletionHandler =>
      (value) => {
        calls.push(`${id}:${value.userId}:${value.email}`)
        return Promise.resolve()
      }
    const { fromContext, fromContributions, inTransaction } = await runnersFor([
      handlerModule('first', record('first')),
      handlerModule('second', record('second')),
    ])

    await inTransaction(fromContext)
    await inTransaction(fromContributions)

    expect(calls).toEqual([
      'first:usr_1:ada@example.com',
      'second:usr_1:ada@example.com',
      'first:usr_1:ada@example.com',
      'second:usr_1:ada@example.com',
    ])
  })

  it('passes a refusal on unchanged and runs no later handler', async () => {
    const calls: string[] = []
    const refusal = AppError.conflict('Owns a workspace')
    const { fromContext, inTransaction } = await runnersFor([
      handlerModule('refuses', () => Promise.reject(refusal)),
      handlerModule('later', () => {
        calls.push('later')
        return Promise.resolve()
      }),
    ])

    await expect(inTransaction(fromContext)).rejects.toBe(refusal)
    expect(calls).toEqual([])
  })

  it('passes a deadlock or a serialization failure on unchanged, so the deletion can run again', async () => {
    for (const code of ['40P01', '40001']) {
      const transient = Object.assign(new Error('aborted by Postgres'), { code })
      const { fromContext, inTransaction } = await runnersFor([handlerModule('contended', () => Promise.reject(transient))])

      await expect(inTransaction(fromContext)).rejects.toBe(transient)
    }
  })

  it('wraps a handler that fails with the module id and keeps the cause', async () => {
    const cause = new Error('table missing')
    const { fromContext, inTransaction } = await runnersFor([handlerModule('broken', () => Promise.reject(cause))])

    await expect(inTransaction(fromContext)).rejects.toMatchObject({
      message: 'account-deletion handler of module "broken" failed: Error: table missing',
      cause,
    })
  })

  it('resolves when no module added a handler', async () => {
    const { fromContext, inTransaction } = await runnersFor([])

    await expect(inTransaction(fromContext)).resolves.toBeUndefined()
  })
})

describe('module config', () => {
  it('gives the module its validated slice of the environment', async () => {
    const { app } = await createTestApp({
      modules: [greetingModule],
      environment: { GREETING_WORD: 'Gday', UNRELATED: 'ignored' },
    })

    expect(await (await app.request('/v1/greetings/grace')).json()).toEqual({ greeting: 'Gday, grace' })
  })

  it('fails boot naming the module when its config is invalid', async () => {
    await expect(
      registerModules({ modules: [greetingModule], environment: {}, logger: silentLogger(), services: createTestServices(), email: { provider: 'log', from: TEST_EMAIL_FROM } }),
    ).rejects.toThrow(/module "greeting" config GREETING_WORD/)
  })
})

describe('module schema contributions', () => {
  it('collects tables and the migrations directory against the module id', async () => {
    const { contributions } = await createTestApp({
      modules: [greetingModule],
      environment: { GREETING_WORD: 'Hello' },
    })

    expect(contributions.schemas).toEqual([
      {
        moduleId: 'greeting',
        tables: { greetings: 'greetings-table' },
        migrationsDir: '/modules/greeting/migrations',
      },
    ])
  })
})

describe('module MCP tools', () => {
  it('registers the tool, validates arguments, and hands it the caller', async () => {
    const { contributions } = await createTestApp({
      modules: [greetingModule],
      environment: { GREETING_WORD: 'Hello' },
    })

    const tool = contributions.mcpTools[0]
    expect(tool?.name).toBe('greeting.say')

    expect(await tool?.invoke({ name: 'ada' }, workspaceKeyActor('ws_greeting'))).toEqual({
      greeting: 'Hello, ada',
      workspaceId: 'ws_greeting',
    })
  })

  it('refuses a key without the tool scope before it reads the arguments', async () => {
    const { contributions } = await createTestApp({
      modules: [greetingModule],
      environment: { GREETING_WORD: 'Hello' },
    })
    const tool = contributions.mcpTools[0]
    const scoped = { ...workspaceKeyActor('ws_greeting'), scopes: ['people:read' as const] }

    await expect(tool?.invoke({ name: 42 }, scoped)).rejects.toMatchObject({ code: 'forbidden' })
    expect(
      await tool?.invoke({ name: 'ada' }, { ...scoped, scopes: ['search:read' as const] }),
    ).toMatchObject({ greeting: 'Hello, ada' })
  })

  it('rejects bad arguments with the same error a REST route would return', async () => {
    const { contributions } = await createTestApp({
      modules: [greetingModule],
      environment: { GREETING_WORD: 'Hello' },
    })

    let thrown: unknown

    try {
      await contributions.mcpTools[0]?.invoke({ name: 42 }, workspaceKeyActor('ws_greeting'))
    } catch (error: unknown) {
      thrown = error
    }

    expect(thrown).toBeInstanceOf(AppError)
    if (!(thrown instanceof AppError)) {
      throw thrown
    }

    expect(thrown.code).toBe('validation_failed')
    expect(thrown.status).toBe(422)
    expect(thrown.details).toEqual([{ field: 'name', message: 'Invalid input: expected string, received number' }])
  })

  it('rejects two tools with the same name', async () => {
    const doubleDeclaring: KelpieModule = {
      id: 'double',
      register(context) {
        const definition = {
          name: 'thing.do',
          description: 'Does the thing.',
          scope: 'search:read' as const,
          inputSchema: z.object({}),
          invoke: () => Promise.resolve(null),
        }
        context.mcp.tool(definition)
        context.mcp.tool(definition)

        return Promise.resolve()
      },
    }

    await expect(
      registerModules({ modules: [doubleDeclaring], environment: {}, logger: silentLogger(), services: createTestServices(), email: { provider: 'log', from: TEST_EMAIL_FROM } }),
    ).rejects.toThrow(ModuleBootError)
  })
})

describe('context.mcp.list', () => {
  it('returns every module’s tools once registration has finished', async () => {
    let list: (() => readonly { readonly name: string }[]) | undefined

    const reader: KelpieModule = {
      id: 'reader',
      register(context) {
        context.mcp.tool({
          name: 'reader.own',
          description: 'Registered by the reader.',
          scope: 'search:read',
          inputSchema: z.object({}),
          invoke: () => Promise.resolve(null),
        })
        // Captured during register, called after boot: the order a module
        // that acts through other modules' tools uses it in.
        list = () => context.mcp.list()

        return Promise.resolve()
      },
    }
    const later: KelpieModule = {
      id: 'later',
      register(context) {
        context.mcp.tool({
          name: 'later.tool',
          description: 'Registered after the reader.',
          scope: 'search:read',
          inputSchema: z.object({}),
          invoke: () => Promise.resolve(null),
        })

        return Promise.resolve()
      },
    }

    const contributions = await registerModules({
      modules: [reader, later],
      environment: {},
      logger: silentLogger(),
      services: createTestServices(),
      email: { provider: 'log', from: TEST_EMAIL_FROM },
    })

    expect(list?.().map((tool) => tool.name)).toEqual(['reader.own', 'later.tool'])
    expect(list?.()).toBe(contributions.mcpTools)
  })
})

describe('context.agentDispatch', () => {
  it('finds a dispatcher by the providing module’s id, whichever module asks', async () => {
    let find: ((managedBy: string) => unknown) | undefined
    const asker: KelpieModule = {
      id: 'asker',
      register(context) {
        find = (managedBy) => context.agentDispatch.find(managedBy)
        return Promise.resolve()
      },
    }
    const dispatcher = (): Promise<{ delivered: boolean; status: number | null; reason: string | null }> =>
      Promise.resolve({ delivered: true, status: 202, reason: null })
    const provider: KelpieModule = {
      id: 'provider',
      register(context) {
        context.agentDispatch.provide(dispatcher)
        return Promise.resolve()
      },
    }

    const contributions = await registerModules({
      modules: [asker, provider],
      environment: {},
      logger: silentLogger(),
      services: createTestServices(),
      email: { provider: 'log', from: TEST_EMAIL_FROM },
    })

    expect(find?.('provider')).toBe(dispatcher)
    expect(find?.('nobody')).toBeUndefined()
    expect(contributions.agentDispatchers.get('provider')).toBe(dispatcher)
  })

  it('refuses a second dispatcher from one module', async () => {
    const twice: KelpieModule = {
      id: 'twice',
      register(context) {
        const dispatcher = (): Promise<{ delivered: boolean; status: number | null; reason: string | null }> =>
          Promise.resolve({ delivered: true, status: 202, reason: null })
        context.agentDispatch.provide(dispatcher)
        context.agentDispatch.provide(dispatcher)
        return Promise.resolve()
      },
    }

    await expect(
      registerModules({ modules: [twice], environment: {}, logger: silentLogger(), services: createTestServices(), email: { provider: 'log', from: TEST_EMAIL_FROM } }),
    ).rejects.toThrow(ModuleBootError)
  })
})

describe('module event subscriptions', () => {
  function envelope(name: string, target: { type: string; id: string }, data: unknown = {}) {
    return {
      id: `ev_${name}_${target.id}`,
      name,
      workspaceId: 'ws_1',
      actor: { kind: 'system' as const },
      occurredAt: '2026-08-21T00:00:00.000Z',
      target,
      data,
    }
  }

  it('delivers an event to a module that subscribed during registration', async () => {
    const received: string[] = []
    const listening: KelpieModule = {
      id: 'listener',
      register(context) {
        context.events.subscribe('workspace.workspace.created' as never, (event) => {
          received.push(event.target.id)
        })

        return Promise.resolve()
      },
    }

    const { contributions } = await createTestApp({ modules: [listening] })
    await contributions.events.publish(
      envelope('workspace.workspace.created', { type: 'workspace', id: 'ws_acme' }) as never,
    )

    expect(received).toEqual(['ws_acme'])
  })

  it('lets two modules subscribe to the same event without shadowing each other', async () => {
    const received: string[] = []
    const subscriber = (id: string): KelpieModule => ({
      id,
      register(context) {
        context.events.subscribe('workspace.member.joined' as never, (event) => {
          received.push(`${id}:${event.target.id}`)
        })

        return Promise.resolve()
      },
    })

    const { contributions } = await createTestApp({
      modules: [subscriber('audit'), subscriber('billing')],
    })
    await contributions.events.publish(
      envelope('workspace.member.joined', { type: 'member', id: 'mem_1' }, {
        userId: 'usr_1',
      }) as never,
    )

    expect(received.toSorted()).toEqual(['audit:mem_1', 'billing:mem_1'])
  })
})

describe('registration failures', () => {
  it('wraps a module that throws, naming it and keeping the cause', async () => {
    const broken: KelpieModule = {
      id: 'broken',
      register() {
        return Promise.reject(new Error('upstream unavailable'))
      },
    }

    let thrown: unknown

    try {
      await registerModules({ modules: [broken], environment: {}, logger: silentLogger(), services: createTestServices(), email: { provider: 'log', from: TEST_EMAIL_FROM } })
    } catch (error: unknown) {
      thrown = error
    }

    expect(thrown).toBeInstanceOf(ModuleBootError)
    if (!(thrown instanceof ModuleBootError)) {
      throw thrown
    }

    expect(thrown.problems[0]).toContain('module "broken" failed to register')
    expect(thrown.problems[0]).toContain('upstream unavailable')
    expect(thrown.cause).toBeInstanceOf(Error)
  })

  describe('email provider registry', () => {
    it("resolves the 'log' provider from the runtime without any module", async () => {
      // 'log' is always registered, so a bare install with no provider module
      // still boots. This proves it: no modules, no additionalEmailProviders,
      // just email.provider = 'log'.
      await registerModules({
        modules: [],
        environment: {},
        logger: silentLogger(),
        services: createTestServices(),
        email: { provider: 'log', from: TEST_EMAIL_FROM },
      })
    })

    describe("the 'log' provider", () => {
      const resetMessage: EmailMessage = {
        to: 'ada@example.com',
        subject: 'Reset your password',
        body: 'Use this link:\n\nhttps://kelpie.test/reset?token=abc123\n',
      }

      /** Boots with the log provider, sends one reset email, and gives back every log line. */
      async function logLinesFor(
        runtimeMode: RuntimeMode | undefined,
        environment: Environment,
      ): Promise<Record<string, unknown>[]> {
        const lines: string[] = []
        let email: EmailSender | undefined

        await registerModules({
          modules: [
            {
              id: 'consumer',
              register(context) {
                email = context.email
                return Promise.resolve()
              },
            },
          ],
          environment,
          logger: createLogger({ level: 'info', transports: [createCaptureTransport((line) => lines.push(line))] }),
          services: createTestServices(),
          email: { provider: 'log', from: TEST_EMAIL_FROM, ...(runtimeMode === undefined ? {} : { runtimeMode }) },
        })

        if (email === undefined) {
          throw new Error('the consumer module did not register')
        }

        await email.send(resetMessage)

        return lines.map((line) => JSON.parse(line) as Record<string, unknown>)
      }

      const warnings = (lines: readonly Record<string, unknown>[]): string[] =>
        lines.filter((line) => line.level === 'warn').map((line) => String(line.message))
      const sent = (lines: readonly Record<string, unknown>[]): Record<string, unknown> | undefined =>
        lines.find((line) => line.message === 'email not sent: no provider module registered')

      it.each(['development', 'test'] as const)('writes the body and gives no warning in %s mode', async (mode) => {
        const lines = await logLinesFor(mode, {})

        expect(sent(lines)?.body).toBe(resetMessage.body)
        expect(warnings(lines)).toEqual([])
      })

      it('keeps the body out of the log in production, and warns that no email is sent', async () => {
        const lines = await logLinesFor('production', {})

        expect(sent(lines)).toMatchObject({ to: resetMessage.to, subject: resetMessage.subject })
        expect(sent(lines)).not.toHaveProperty('body')
        expect(JSON.stringify(lines)).not.toContain('token=')
        expect(warnings(lines)).toHaveLength(1)
        expect(warnings(lines)[0]).toContain('EMAIL_PROVIDER is "log" in production')
      })

      it('uses the production rule when the assembly gives no mode', async () => {
        const lines = await logLinesFor(undefined, {})

        expect(sent(lines)).not.toHaveProperty('body')
        expect(JSON.stringify(lines)).not.toContain('token=')
        expect(warnings(lines)).toHaveLength(1)
      })

      it('writes the body in production when EMAIL_LOG_BODY is true, and warns that the links are in the log', async () => {
        const lines = await logLinesFor('production', { EMAIL_LOG_BODY: 'true' })

        expect(sent(lines)?.body).toBe(resetMessage.body)
        expect(warnings(lines)).toHaveLength(1)
        expect(warnings(lines)[0]).toContain('each message body is in the log')
      })

      it('keeps the body out of the log in development when EMAIL_LOG_BODY is false', async () => {
        const lines = await logLinesFor('development', { EMAIL_LOG_BODY: 'false' })

        expect(sent(lines)).not.toHaveProperty('body')
        expect(warnings(lines)).toEqual([])
      })

      it('fails boot on an EMAIL_LOG_BODY that is not true or false, naming the key', async () => {
        const thrown: unknown = await logLinesFor('production', { EMAIL_LOG_BODY: 'yes' }).catch(
          (error: unknown) => error,
        )

        expect(thrown).toBeInstanceOf(ModuleBootError)
        expect((thrown as ModuleBootError).problems[0]).toContain('EMAIL_LOG_BODY')
      })
    })

    it('gives no log-provider warning in production when another provider is picked', async () => {
      const lines: string[] = []

      await registerModules({
        modules: [],
        environment: {},
        logger: createLogger({ level: 'info', transports: [createCaptureTransport((line) => lines.push(line))] }),
        services: createTestServices(),
        email: { provider: TEST_EMAIL_PROVIDER, from: TEST_EMAIL_FROM, runtimeMode: 'production' },
        additionalEmailProviders: new Map([[TEST_EMAIL_PROVIDER, { send: () => Promise.resolve() }]]),
      })

      expect(lines.join('\n')).not.toContain('EMAIL_PROVIDER is "log"')
    })

    it('routes sends through the module registered under the picked name', async () => {
      const services = createTestServices()
      const providerSent: string[] = []
      let capturedProxy: EmailSender | undefined

      const consumer: KelpieModule = {
        id: 'consumer',
        register(context) {
          capturedProxy = context.email
          return Promise.resolve()
        },
      }

      const smtpLikeProvider: KelpieModule = {
        id: 'smtp-like',
        register(context) {
          context.provideEmailSender('smtp', () => ({
            send(message) {
              providerSent.push(message.to)
              return Promise.resolve()
            },
          }))
          return Promise.resolve()
        },
      }

      await registerModules({
        modules: [consumer, smtpLikeProvider],
        environment: {},
        logger: silentLogger(),
        services,
        email: { provider: 'smtp', from: TEST_EMAIL_FROM },
      })

      await capturedProxy?.send({ to: 'a@example.com', subject: 's', body: 'b' })

      // The proxy captured before the provider ran now delegates to the
      // provider the config picked, not the log fallback.
      expect(providerSent).toEqual(['a@example.com'])
      expect(services.sentEmails).toHaveLength(0)
    })

    it('checks the headers of a message before the chosen provider gets it', async () => {
      const providerSent: EmailMessage[] = []
      let capturedProxy: EmailSender | undefined

      const provider: KelpieModule = {
        id: 'resend-like',
        register(context) {
          capturedProxy = context.email
          context.provideEmailSender('resend', () => ({
            send(message) {
              providerSent.push(message)
              return Promise.resolve()
            },
          }))
          return Promise.resolve()
        },
      }

      await registerModules({
        modules: [provider],
        environment: {},
        logger: silentLogger(),
        services: createTestServices(),
        email: { provider: 'resend', from: TEST_EMAIL_FROM },
      })

      const message: EmailMessage = { to: 'a@example.com', subject: 's', body: 'b' }

      await expect(
        capturedProxy?.send({ ...message, headers: { 'Auto-Submitted': 'auto-replied\r\nBcc: b@example.com' } }),
      ).rejects.toThrow('email header "Auto-Submitted" has an empty value, or a value with a line break')
      await expect(capturedProxy?.send({ ...message, headers: { Bcc: 'b@example.com' } })).rejects.toThrow(
        'email header "Bcc" is set by the email port',
      )
      expect(providerSent).toEqual([])

      await capturedProxy?.send({ ...message, headers: { 'Auto-Submitted': 'auto-replied' } })

      expect(providerSent).toEqual([{ ...message, headers: { 'Auto-Submitted': 'auto-replied' } }])
    })

    it('lets several provider modules register different names side by side', async () => {
      let smtpBuilt = 0
      let resendBuilt = 0

      // Both modules register at once and boot succeeds. Only the chosen
      // provider's factory runs: the unpicked one never asks for its env.
      await registerModules({
        modules: [
          {
            id: 'smtp-mod',
            register(context) {
              context.provideEmailSender('smtp', () => {
                smtpBuilt += 1
                return { send: () => Promise.resolve() }
              })
              return Promise.resolve()
            },
          },
          {
            id: 'resend-mod',
            register(context) {
              context.provideEmailSender('resend', () => {
                resendBuilt += 1
                return { send: () => Promise.resolve() }
              })
              return Promise.resolve()
            },
          },
        ],
        environment: {},
        logger: silentLogger(),
        services: createTestServices(),
        email: { provider: 'resend', from: TEST_EMAIL_FROM },
      })

      expect(resendBuilt).toBe(1)
      expect(smtpBuilt).toBe(0)
    })

    it('fails boot when two modules register the same name', async () => {
      const first: KelpieModule = {
        id: 'first',
        register(context) {
          context.provideEmailSender('smtp', () => ({ send: () => Promise.resolve() }))
          return Promise.resolve()
        },
      }
      const second: KelpieModule = {
        id: 'second',
        requires: ['first'],
        register(context) {
          context.provideEmailSender('smtp', () => ({ send: () => Promise.resolve() }))
          return Promise.resolve()
        },
      }

      await expect(
        registerModules({
          modules: [first, second],
          environment: {},
          logger: silentLogger(),
          services: createTestServices(),
          email: { provider: 'smtp', from: TEST_EMAIL_FROM },
        }),
      ).rejects.toThrow(/module "second" registers email provider "smtp", but module "first" already did/)
    })

    it("refuses a module that tries to shadow the built-in 'log' provider", async () => {
      const impostor: KelpieModule = {
        id: 'impostor',
        register(context) {
          context.provideEmailSender('log', () => ({ send: () => Promise.resolve() }))
          return Promise.resolve()
        },
      }

      await expect(
        registerModules({
          modules: [impostor],
          environment: {},
          logger: silentLogger(),
          services: createTestServices(),
          email: { provider: 'log', from: TEST_EMAIL_FROM },
        }),
      ).rejects.toThrow(/module "impostor" registers email provider "log", which is reserved by the runtime/)
    })

    it('fails boot when email.provider names something nothing registered', async () => {
      await expect(
        registerModules({
          modules: [],
          environment: {},
          logger: silentLogger(),
          services: createTestServices(),
          email: { provider: 'postmark', from: TEST_EMAIL_FROM },
        }),
      ).rejects.toThrow(/email.provider is "postmark", which no module registered. Available: log/)
    })

    it('wraps a chosen provider factory that throws with the module id', async () => {
      const broken: KelpieModule = {
        id: 'broken',
        register(context) {
          context.provideEmailSender('resend', () => {
            throw new Error('RESEND_API_KEY is required')
          })
          return Promise.resolve()
        },
      }

      await expect(
        registerModules({
          modules: [broken],
          environment: {},
          logger: silentLogger(),
          services: createTestServices(),
          email: { provider: 'resend', from: TEST_EMAIL_FROM },
        }),
      ).rejects.toThrow(/email provider "resend" \(broken\) failed to build: Error: RESEND_API_KEY is required/)
    })

    it('seeds a test provider through additionalEmailProviders', async () => {
      // The path createTestApp uses: give registerModules a preseeded sender
      // under a name, then point email.provider at it. `services.sentEmails`
      // sees every send that reaches through the proxy.
      const services = createTestServices()
      let capturedProxy: EmailSender | undefined

      await registerModules({
        modules: [
          {
            id: 'capturing',
            register(context) {
              capturedProxy = context.email
              return Promise.resolve()
            },
          },
        ],
        environment: {},
        logger: silentLogger(),
        services,
        email: { provider: TEST_EMAIL_PROVIDER, from: TEST_EMAIL_FROM },
        additionalEmailProviders: new Map([[TEST_EMAIL_PROVIDER, services.emailSender]]),
      })

      await capturedProxy?.send({ to: 'a@example.com', subject: 's', body: 'b' })

      expect(services.sentEmails).toHaveLength(1)
      expect(services.sentEmails[0]).toMatchObject({ to: 'a@example.com' })
    })
  })

  it('registers each module exactly once', async () => {
    let registrations = 0
    const counting: KelpieModule = {
      id: 'counting',
      register() {
        registrations += 1

        return Promise.resolve()
      },
    }

    await registerModules({ modules: [counting], environment: {}, logger: silentLogger(), services: createTestServices(), email: { provider: 'log', from: TEST_EMAIL_FROM } })

    expect(registrations).toBe(1)
  })
})

describe('module toggling', () => {
  const structuralModule: KelpieModule = {
    id: 'structural-thing',
    structural: true,
    register(context) {
      context.routes((router) => {
        router.get('/structural-thing', (requestContext) => requestContext.json({ ok: true }))
      })

      return Promise.resolve()
    },
  }

  it('declares a module.<id> capability for a non-structural module', async () => {
    const { contributions } = await createTestApp({
      modules: [greetingModule],
      environment: { GREETING_WORD: 'Hello' },
    })

    expect(contributions.entitlements.capabilities().map((capability) => capability.name)).toContain(
      'module.greeting',
    )
  })

  it('declares no capability for a structural module, so it can never be locked', async () => {
    const { contributions } = await createTestApp({ modules: [structuralModule] })

    expect(contributions.entitlements.capabilities().map((capability) => capability.name)).not.toContain(
      'module.structural-thing',
    )
  })

  it('rejects a REST request for a module a deploy-time config file disabled', async () => {
    const { app } = await createTestApp({
      modules: [greetingModule],
      environment: { GREETING_WORD: 'Hello' },
      moduleConfig: { greeting: false },
      resolveActor: () => Promise.resolve(workspaceKeyActor('ws_1')),
    })

    const response = await app.request('/v1/greetings/ada')

    expect(response.status).toBe(403)
    expect((await response.json()) as { error: { code: string } }).toMatchObject({
      error: { code: 'entitlement_required' },
    })
  })

  it('allows a REST request for a module with no override', async () => {
    const { app } = await createTestApp({
      modules: [greetingModule],
      environment: { GREETING_WORD: 'Hello' },
      resolveActor: () => Promise.resolve(workspaceKeyActor('ws_1')),
    })

    expect((await app.request('/v1/greetings/ada')).status).toBe(200)
  })

  it('never gates a structural module route, even when resolveActor is supplied', async () => {
    const { app } = await createTestApp({
      modules: [structuralModule],
      resolveActor: () => Promise.reject(new Error('a structural route must not resolve an actor')),
    })

    expect((await app.request('/v1/structural-thing')).status).toBe(200)
  })

  it('rejects an MCP tool call for a module a deploy-time config file disabled', async () => {
    const { contributions } = await createTestApp({
      modules: [greetingModule],
      environment: { GREETING_WORD: 'Hello' },
      moduleConfig: { greeting: false },
    })

    let thrown: unknown

    try {
      await contributions.mcpTools[0]?.invoke({ name: 'ada' }, workspaceKeyActor('ws_1'))
    } catch (error: unknown) {
      thrown = error
    }

    expect(thrown).toBeInstanceOf(AppError)
    if (!(thrown instanceof AppError)) {
      throw thrown
    }

    expect(thrown.code).toBe('entitlement_required')
  })

  it('fails boot when a module config names an id outside the module list', async () => {
    await expect(
      registerModules({
        modules: [greetingModule],
        environment: { GREETING_WORD: 'Hello' },
        logger: silentLogger(),
        services: createTestServices(),
        email: { provider: 'log', from: TEST_EMAIL_FROM },
        moduleConfig: { nonexistent: false },
      }),
    ).rejects.toThrow(/module config names "nonexistent", which is not in the module list/)
  })

  it('fails boot when a module config names a structural module', async () => {
    await expect(
      registerModules({
        modules: [structuralModule],
        environment: {},
        logger: silentLogger(),
        services: createTestServices(),
        email: { provider: 'log', from: TEST_EMAIL_FROM },
        moduleConfig: { 'structural-thing': false },
      }),
    ).rejects.toThrow(/module config names "structural-thing", which is structural and cannot be disabled/)
  })
})

/**
 * Two independent gated modules mounted at `/v1`. Hono flattens each module's
 * router onto the parent prefix, so a naive `router.use('*', gate)` would
 * attach at `/v1/*` on the app and fire for every module's routes, not just
 * the one that declared it. The assertions below hold both directions of that
 * leak: neither module's gate may fire on the other's route, whichever loads
 * first.
 */
describe('module gate isolation', () => {
  const gatedAModule: KelpieModule = {
    id: 'gated-a',
    register(context) {
      context.routes((router) => {
        router.get('/gated-a/thing', (requestContext) => requestContext.json({ a: true }))
      })
      return Promise.resolve()
    },
  }

  const gatedBModule: KelpieModule = {
    id: 'gated-b',
    register(context) {
      context.routes((router) => {
        router.get('/gated-b/thing', (requestContext) => requestContext.json({ b: true }))
      })
      return Promise.resolve()
    },
  }

  it("does not run an earlier disabled module's gate on a later module's route", async () => {
    const { app } = await createTestApp({
      modules: [gatedAModule, gatedBModule],
      moduleConfig: { 'gated-a': false },
      resolveActor: () => Promise.resolve(workspaceKeyActor('ws_1')),
    })

    const response = await app.request('/v1/gated-b/thing')

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ b: true })
  })

  it("does not run a later disabled module's gate on an earlier module's route", async () => {
    const { app } = await createTestApp({
      modules: [gatedAModule, gatedBModule],
      moduleConfig: { 'gated-b': false },
      resolveActor: () => Promise.resolve(workspaceKeyActor('ws_1')),
    })

    const response = await app.request('/v1/gated-a/thing')

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ a: true })
  })

  it("still gates the disabled module's own route", async () => {
    const { app } = await createTestApp({
      modules: [gatedAModule, gatedBModule],
      moduleConfig: { 'gated-a': false },
      resolveActor: () => Promise.resolve(workspaceKeyActor('ws_1')),
    })

    const response = await app.request('/v1/gated-a/thing')

    expect(response.status).toBe(403)
    expect((await response.json()) as { error: { code: string } }).toMatchObject({
      error: { code: 'entitlement_required' },
    })
  })

  it('gates a middleware attached at a specific module path', async () => {
    const middlewareModule: KelpieModule = {
      id: 'middleware-thing',
      register(context) {
        context.routes((router) => {
          router.use('/middleware-thing/*', async (_requestContext, next) => next())
          router.get('/middleware-thing/inner', (requestContext) => requestContext.json({ inner: true }))
        })
        return Promise.resolve()
      },
    }

    const { app } = await createTestApp({
      modules: [middlewareModule],
      moduleConfig: { 'middleware-thing': false },
      resolveActor: () => Promise.resolve(workspaceKeyActor('ws_1')),
    })

    expect((await app.request('/v1/middleware-thing/inner')).status).toBe(403)
  })

  it('gates a nested sub-router the module mounts through router.route', async () => {
    const nestedModule: KelpieModule = {
      id: 'nested',
      register(context) {
        context.routes((router) => {
          const inner = new Hono()
          inner.get('/deep', (requestContext) => requestContext.json({ deep: true }))
          router.route('/nested', inner)
        })
        return Promise.resolve()
      },
    }

    const { app } = await createTestApp({
      modules: [nestedModule],
      moduleConfig: { nested: false },
      resolveActor: () => Promise.resolve(workspaceKeyActor('ws_1')),
    })

    expect((await app.request('/v1/nested/deep')).status).toBe(403)
  })

  /**
   * The gate of each sub-router route was keyed on `${method} ${path}`. A method
   * name with a space and a slash then shared a key with a real route, and the
   * real route got no gate.
   */
  it('gates a sub-router route whose method and path join to the key of another', async () => {
    const collidingModule: KelpieModule = {
      id: 'colliding',
      register(context) {
        context.routes((router) => {
          const inner = new Hono()
          inner.on('GET /A', '/b', (requestContext) => requestContext.json({ odd: true }))
          inner.get('/A /b', (requestContext) => requestContext.json({ real: true }))
          router.route('/colliding', inner)
        })
        return Promise.resolve()
      },
    }

    const { app } = await createTestApp({
      modules: [collidingModule],
      moduleConfig: { colliding: false },
      resolveActor: () => Promise.resolve(workspaceKeyActor('ws_1')),
    })

    expect((await app.request('/v1/colliding/A%20/b')).status).toBe(403)
  })

  /** Boots one gated module whose only contribution is what `mount` puts on its router. */
  const bootMounting = (id: string, mount: (router: Hono) => void): ReturnType<typeof registerModules> => {
    const mounting: KelpieModule = {
      id,
      register(context) {
        context.routes(mount)
        return Promise.resolve()
      },
    }

    return registerModules({
      modules: [mounting],
      environment: {},
      logger: silentLogger(),
      services: createTestServices(),
      email: { provider: 'log', from: TEST_EMAIL_FROM },
      resolveActor: () => Promise.resolve(workspaceKeyActor('ws_1')),
    })
  }

  /**
   * Hono reads a verb call with no path string as "the path of the last
   * call". The wrapper then passed the handler where the path goes, so Hono
   * registered the handler first and the gate after it, and the route
   * answered for a workspace that had the module off.
   */
  it('refuses a chained verb call that names no path at boot, naming the module', async () => {
    await expect(
      bootMounting('chained', (router) => {
        router
          .get('/chained/thing', (requestContext) => requestContext.json({ read: true }))
          .post((requestContext) => requestContext.json({ written: true }))
      }),
    ).rejects.toThrow('module "chained" called router.post() without a path')
  })

  it.each([
    ['get', (router: Hono): Hono => router.get((requestContext) => requestContext.json({}))],
    ['post', (router: Hono): Hono => router.post((requestContext) => requestContext.json({}))],
    ['put', (router: Hono): Hono => router.put((requestContext) => requestContext.json({}))],
    ['patch', (router: Hono): Hono => router.patch((requestContext) => requestContext.json({}))],
    ['delete', (router: Hono): Hono => router.delete((requestContext) => requestContext.json({}))],
    ['options', (router: Hono): Hono => router.options((requestContext) => requestContext.json({}))],
    ['all', (router: Hono): Hono => router.all((requestContext) => requestContext.json({}))],
    ['query', (router: Hono): Hono => router.query((requestContext) => requestContext.json({}))],
  ] as const)('refuses router.%s() with a handler and no path at boot', async (verb, call) => {
    await expect(bootMounting('pathless', call)).rejects.toThrow(
      `module "pathless" called router.${verb}() without a path`,
    )
  })

  it('gates every call of a chain that names its path each time', async () => {
    const chainedModule: KelpieModule = {
      id: 'chained',
      register(context) {
        context.routes((router) => {
          router
            .get('/chained/thing', (requestContext) => requestContext.json({ read: true }))
            .post('/chained/thing', (requestContext) => requestContext.json({ written: true }))
        })
        return Promise.resolve()
      },
    }

    const { app } = await createTestApp({
      modules: [chainedModule],
      moduleConfig: { chained: false },
      resolveActor: () => Promise.resolve(workspaceKeyActor('ws_1')),
    })

    expect((await app.request('/v1/chained/thing')).status).toBe(403)
    expect((await app.request('/v1/chained/thing', { method: 'POST' })).status).toBe(403)
  })

  /**
   * Each of these matches a route of another module once Hono flattens the
   * router onto `/v1`, so the gate of this module answered there.
   */
  const NON_LITERAL_ROUTE_PATHS: readonly string[] = [
    '*',
    '/*',
    '/:any',
    '/:any/*',
    '/:any{.+}',
    '/:any?',
    '/:name{gated-b}/thing',
    '/*/thing',
    '//thing',
    'gated*',
  ]

  it.each(NON_LITERAL_ROUTE_PATHS)(
    'refuses a verb path that does not start with a literal segment at boot: %s',
    async (path) => {
      await expect(
        bootMounting('spanning', (router) => {
          router.get(path, (requestContext) => requestContext.json({}))
        }),
      ).rejects.toThrow(
        `module "spanning" called router.get() with a path that does not start with a literal segment ("${path}")`,
      )
    },
  )

  it.each(NON_LITERAL_ROUTE_PATHS)(
    'refuses a router.on path that does not start with a literal segment at boot: %s',
    async (path) => {
      await expect(
        bootMounting('spanning', (router) => {
          router.on('GET', ['/spanning/thing', path], (requestContext) => requestContext.json({}))
        }),
      ).rejects.toThrow(
        `module "spanning" called router.on() with a path that does not start with a literal segment ("${path}")`,
      )
    },
  )

  it('refuses a router.on path that is not a string at boot, naming the module', async () => {
    await expect(
      bootMounting('pathless', (router) => {
        // `on` has no form without a path, so a call that leaves the path out
        // puts the first handler there. Hono's types refuse that call, which
        // is why this one goes through `Reflect.apply`.
        const handler = (): Response => new Response(null)

        Reflect.apply(router.on, router, ['GET', handler, handler])
      }),
    ).rejects.toThrow('module "pathless" called router.on() with a path that is not a string')
  })

  it("serves a module's root route at /v1 and keeps its gate there", async () => {
    const rootModule: KelpieModule = {
      id: 'rooted',
      register(context) {
        context.routes((router) => {
          router.get('/', (requestContext) => requestContext.json({ root: true }))
        })
        return Promise.resolve()
      },
    }

    const { app } = await createTestApp({
      modules: [rootModule, gatedBModule],
      moduleConfig: { rooted: false },
      resolveActor: () => Promise.resolve(workspaceKeyActor('ws_1')),
    })

    expect((await app.request('/v1')).status).toBe(403)
    expect((await app.request('/v1/gated-b/thing')).status).toBe(200)
  })

  it('gates every path of a router.on call', async () => {
    const listedModule: KelpieModule = {
      id: 'listed',
      register(context) {
        context.routes((router) => {
          router.on(['GET', 'POST'], ['/listed/one', '/listed/two/:id'], (requestContext) =>
            requestContext.json({ listed: true }),
          )
        })
        return Promise.resolve()
      },
    }

    const { app } = await createTestApp({
      modules: [listedModule, gatedBModule],
      moduleConfig: { listed: false },
      resolveActor: () => Promise.resolve(workspaceKeyActor('ws_1')),
    })

    expect((await app.request('/v1/listed/one')).status).toBe(403)
    expect((await app.request('/v1/listed/two/7', { method: 'POST' })).status).toBe(403)
    expect((await app.request('/v1/gated-b/thing')).status).toBe(200)
  })

  it.each([
    ['*', '"\\*"'],
    ['/*', '"/\\*"'],
  ])('refuses an app-wide router.use(%s) at boot, naming the module', async (pattern, quoted) => {
    const spanning: KelpieModule = {
      id: 'spanning',
      register(context) {
        context.routes((router) => {
          router.use(pattern, async (_requestContext, next) => next())
        })
        return Promise.resolve()
      },
    }

    await expect(
      registerModules({
        modules: [spanning],
        environment: {},
        logger: silentLogger(),
        services: createTestServices(),
        email: { provider: 'log', from: TEST_EMAIL_FROM },
        resolveActor: () => Promise.resolve(workspaceKeyActor('ws_1')),
      }),
    ).rejects.toThrow(new RegExp(`module "spanning".*app-wide pattern \\(${quoted}\\)`))
  })

  it('refuses router.use with a middleware and no path at boot, naming the module', async () => {
    await expect(
      bootMounting('spanning', (router) => {
        router.use(async (_requestContext, next) => next())
      }),
    ).rejects.toThrow('module "spanning" called router.use() with an app-wide pattern (no path)')
  })

  /**
   * Once Hono flattens the router onto `/v1`, a `use` at the root runs for
   * `/v1` alone. It covers no route of the module, so a guard there guards
   * nothing.
   */
  it.each(['/', ''])('refuses router.use at the root path "%s" at boot, naming the module', async (pattern) => {
    await expect(
      bootMounting('spanning', (router) => {
        router.use(pattern, async (_requestContext, next) => next())
      }),
    ).rejects.toThrow(`module "spanning" called router.use() with the path "${pattern}"`)
  })

  /** The gate goes ahead of the middleware, so each of these ran the gate for the routes of other modules. */
  it.each(['/:any/*', '/:any{.+}', '/*/thing', '*/thing', '/:any', '//thing', '//'])(
    'refuses a router.use pattern that does not start with a literal segment at boot: %s',
    async (pattern) => {
      await expect(
        bootMounting('spanning', (router) => {
          router.use(pattern, async (_requestContext, next) => next())
        }),
      ).rejects.toThrow(
        `module "spanning" called router.use() with a path that does not start with a literal segment ("${pattern}")`,
      )
    },
  )

  it.each(['/usable/*', '/usable/:id', 'usable/*'])(
    'keeps a router.use pattern below a literal segment local to the module: %s',
    async (pattern) => {
      const usableModule: KelpieModule = {
        id: 'usable',
        register(context) {
          context.routes((router) => {
            router.use(pattern, async (_requestContext, next) => next())
            router.get('/usable/7', (requestContext) => requestContext.json({ usable: true }))
          })
          return Promise.resolve()
        },
      }

      const { app } = await createTestApp({
        modules: [usableModule, gatedBModule],
        moduleConfig: { usable: false },
        resolveActor: () => Promise.resolve(workspaceKeyActor('ws_1')),
      })

      expect((await app.request('/v1/usable/7')).status).toBe(403)
      expect((await app.request('/v1/gated-b/thing')).status).toBe(200)
    },
  )

  /** At the root a route of the sub-router, and its gate, can match the routes of other modules. */
  it.each(['/', ''])(
    'refuses router.route at the root path "%s" at boot, naming the module',
    async (path) => {
      await expect(
        bootMounting('spanning', (router) => {
          router.route(path, new Hono())
        }),
      ).rejects.toThrow(`module "spanning" called router.route() with the path "${path}"`)
    },
  )

  it.each(['/:x', '/:x/things', '/*', '*', '/:x{.+}', '//things', '///'])(
    'refuses a router.route path that does not start with a literal segment at boot: %s',
    async (path) => {
      await expect(
        bootMounting('spanning', (router) => {
          router.route(path, new Hono())
        }),
      ).rejects.toThrow(
        `module "spanning" called router.route() with a path that does not start with a literal segment ("${path}")`,
      )
    },
  )

  it('refuses a router.route path that is not a string at boot, naming the module', async () => {
    await expect(
      bootMounting('spanning', (router) => {
        // Hono's types refuse this call, which is why it goes through `Reflect.apply`.
        Reflect.apply(router.route, router, [new Hono()])
      }),
    ).rejects.toThrow('module "spanning" called router.route() with a path that is not a string')
  })

  /** A gated module whose only routes are those of one sub-router, mounted at `mountPath`. */
  const nestedModuleAt = (mountPath: string, subPaths: readonly string[]): KelpieModule => ({
    id: 'nested',
    register(context) {
      context.routes((router) => {
        const inner = new Hono()

        for (const subPath of subPaths) {
          inner.get(subPath, (requestContext) => requestContext.json({ nested: true }))
        }

        router.route(mountPath, inner)
      })
      return Promise.resolve()
    },
  })

  /** Boots `nestedModuleAt` beside another module, with the nested module on or off for the workspace. */
  const nestedApp = async (
    mountPath: string,
    subPaths: readonly string[],
    enabled: boolean,
  ): Promise<Awaited<ReturnType<typeof createTestApp>>['app']> => {
    const { app } = await createTestApp({
      modules: [nestedModuleAt(mountPath, subPaths), gatedBModule],
      moduleConfig: { nested: enabled },
      resolveActor: () => Promise.resolve(workspaceKeyActor('ws_1')),
    })

    return app
  }

  /**
   * The last three ended with an optional parameter. Hono makes two routes
   * from such a path, one with the parameter and one without it. The gate was
   * a middleware on `<mount path>/*`, which Hono does not expand, so the route
   * without the parameter answered for a workspace that had the module off.
   */
  it.each([
    ['/nested', ['/v1/nested', '/v1/nested/deep']],
    ['/nested/', ['/v1/nested/', '/v1/nested/deep']],
    ['nested', ['/v1/nested', '/v1/nested/deep']],
    ['/nested/:group', ['/v1/nested/a', '/v1/nested/a/deep']],
    ['/nested/:group?', ['/v1/nested', '/v1/nested/a', '/v1/nested/a/deep']],
    ['/nested/:a?/:b?', ['/v1/nested', '/v1/nested/a', '/v1/nested/a/b', '/v1/nested/a/b/deep']],
    ['/nested/:id{[0-9]+}?', ['/v1/nested', '/v1/nested/7']],
  ] as const)(
    'gates each route of a sub-router mounted at %s, and no route of another module',
    async (mountPath, urls) => {
      const on = await nestedApp(mountPath, ['/', '/deep'], true)

      for (const url of urls) {
        expect([url, (await on.request(url)).status]).toEqual([url, 200])
      }

      const off = await nestedApp(mountPath, ['/', '/deep'], false)

      for (const url of urls) {
        expect([url, (await off.request(url)).status]).toEqual([url, 403])
      }

      expect((await off.request('/v1/gated-b/thing')).status).toBe(200)
    },
  )

  /**
   * The gate goes on the method and the path of each route of the sub-router,
   * so no form of mount path can leave a route without it. For each mount
   * path, no request below the mount point gets an answer from a handler.
   */
  it.each([
    '/nested',
    '/nested/',
    '/nested//',
    '/nested//sub',
    '/nested/:group',
    '/nested/:group?',
    '/nested/:group?/x',
    '/nested/:a?/:b?',
    '/nested/:id{[0-9]+}',
    '/nested/:id{[0-9]+}?',
    '/nested/:rest{.+}',
    '/nested/:rest{a/b}',
    '/nested/*',
    '/nested/*/x',
    'nested/:group?',
  ])('serves no route of a sub-router mounted at %s for a workspace that has the module off', async (mountPath) => {
    const middles = ['', '/', '/a', '/7', '/a/b', '/a/x', '//', '//sub', '/*', '/a/b/c', '/7/x']
    const tails = ['', '/', '/leaf', '/deep/er', '/other', '/other/more']
    const answered: string[] = []

    for (const subPath of ['/', '', '/leaf', '/deep/er', '/:leaf', '/*', '*']) {
      const app = await nestedApp(mountPath, [subPath], false)

      for (const middle of middles) {
        for (const tail of tails) {
          const url = `/v1/nested${middle}${tail}`

          if ((await app.request(url)).status === 200) {
            answered.push(`${subPath} ${url}`)
          }
        }
      }
    }

    expect(answered).toEqual([])
  })

  /** The gate is on the routes and not on the whole mount path, as for a route from a verb call. */
  it('answers 404 below a sub-router for a path that matches no route, with the module off', async () => {
    const app = await nestedApp('/nested', ['/deep'], false)

    expect((await app.request('/v1/nested/deep')).status).toBe(403)
    expect((await app.request('/v1/nested/no-such-route')).status).toBe(404)
  })

  it('gates both routes of a verb path that ends with an optional parameter', async () => {
    const optionalModule: KelpieModule = {
      id: 'optional',
      register(context) {
        context.routes((router) => {
          router.get('/optional/:group?', (requestContext) => requestContext.json({ optional: true }))
        })
        return Promise.resolve()
      },
    }

    const { app } = await createTestApp({
      modules: [optionalModule],
      moduleConfig: { optional: false },
      resolveActor: () => Promise.resolve(workspaceKeyActor('ws_1')),
    })

    expect((await app.request('/v1/optional')).status).toBe(403)
    expect((await app.request('/v1/optional/a')).status).toBe(403)
  })

  /** `QUERY` is a verb in this Hono version. The wrapper did not know it, so its routes had no gate. */
  it('gates a route for the QUERY method', async () => {
    const queryModule: KelpieModule = {
      id: 'querying',
      register(context) {
        context.routes((router) => {
          router.query('/querying/thing', (requestContext) => requestContext.json({ queried: true }))
        })
        return Promise.resolve()
      },
    }

    const { app } = await createTestApp({
      modules: [queryModule],
      moduleConfig: { querying: false },
      resolveActor: () => Promise.resolve(workspaceKeyActor('ws_1')),
    })

    const response = await app.request('/v1/querying/thing', { method: 'QUERY' })

    expect(response.status).toBe(403)
    expect((await response.json()) as { error: { code: string } }).toMatchObject({
      error: { code: 'entitlement_required' },
    })
  })

  it('serves a QUERY route of a module that is on', async () => {
    const queryModule: KelpieModule = {
      id: 'querying',
      register(context) {
        context.routes((router) => {
          router.query('/querying/thing', (requestContext) => requestContext.json({ queried: true }))
        })
        return Promise.resolve()
      },
    }

    const { app } = await createTestApp({
      modules: [queryModule],
      resolveActor: () => Promise.resolve(workspaceKeyActor('ws_1')),
    })

    const response = await app.request('/v1/querying/thing', { method: 'QUERY' })

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ queried: true })
  })

  it('refuses a router.query path that does not start with a literal segment at boot', async () => {
    await expect(
      bootMounting('spanning', (router) => {
        router.query('/*', (requestContext) => requestContext.json({}))
      }),
    ).rejects.toThrow(
      'module "spanning" called router.query() with a path that does not start with a literal segment ("/*")',
    )
  })

  /**
   * The wrapper fails closed. A member of the router that it does not wrap is
   * a way to register that the gate does not cover: `mount`, `basePath`, the
   * `routes` list, or a verb that a later Hono version adds.
   */
  it.each([
    ['mount', (router: Hono): unknown => router.mount('/unwrapped', () => new Response(null))],
    ['basePath', (router: Hono): unknown => router.basePath('/unwrapped')],
    ['fire', (router: Hono): unknown => router.fire],
    ['fetch', (router: Hono): unknown => router.fetch],
    ['request', (router: Hono): unknown => router.request],
    ['routes', (router: Hono): unknown => router.routes],
    ['router', (router: Hono): unknown => router.router],
  ] as const)('refuses router.%s at boot, naming the module', async (member, use) => {
    await expect(
      bootMounting('unwrapped', (router) => {
        use(router)
      }),
    ).rejects.toThrow(`module "unwrapped" used router.${member}, which the module gate does not cover`)
  })

  it('hands over what every object has, and what is not a function or an object', async () => {
    const seen: unknown[] = []

    await bootMounting('plain', (router) => {
      seen.push(typeof router.toString, typeof router.constructor, Reflect.get(router, 'then'))
    })

    expect(seen).toEqual(['function', 'function', undefined])
  })

  it('refuses router.notFound at boot, naming the module', async () => {
    const catcher: KelpieModule = {
      id: 'catcher',
      register(context) {
        context.routes((router) => {
          router.notFound((requestContext) => requestContext.json({ nope: true }, 404))
        })
        return Promise.resolve()
      },
    }

    await expect(
      registerModules({
        modules: [catcher],
        environment: {},
        logger: silentLogger(),
        services: createTestServices(),
        email: { provider: 'log', from: TEST_EMAIL_FROM },
        resolveActor: () => Promise.resolve(workspaceKeyActor('ws_1')),
      }),
    ).rejects.toThrow(/module "catcher" called router\.notFound\(\)/)
  })

  it('refuses router.onError at boot, naming the module', async () => {
    const shielded: KelpieModule = {
      id: 'shielded',
      register(context) {
        context.routes((router) => {
          router.onError((_error, requestContext) => requestContext.json({ oops: true }, 500))
        })
        return Promise.resolve()
      },
    }

    await expect(
      registerModules({
        modules: [shielded],
        environment: {},
        logger: silentLogger(),
        services: createTestServices(),
        email: { provider: 'log', from: TEST_EMAIL_FROM },
        resolveActor: () => Promise.resolve(workspaceKeyActor('ws_1')),
      }),
    ).rejects.toThrow(/module "shielded" called router\.onError\(\)/)
  })
})

describe('an assembly with no modules', () => {
  it('still serves the app with empty contributions', async () => {
    const { app, contributions } = await createTestApp()

    expect(contributions.routers).toEqual([])
    expect(contributions.publicRouters).toEqual([])
    expect(contributions.schemas).toEqual([])
    expect(contributions.mcpTools).toEqual([])
    expect((await app.request('/healthz')).status).toBe(200)
  })
})
