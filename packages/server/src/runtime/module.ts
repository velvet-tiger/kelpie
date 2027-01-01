import type { ApiKeyGranularScope } from '@kelpie/schemas'
import type { Context, Handler, Hono, MiddlewareHandler } from 'hono'
import type { ZodType } from 'zod'

import type { Actor } from '../lib/actor.ts'
import type { Database } from '../lib/database.ts'
import type { CaptchaAccess, CaptchaProvider } from '../lib/captcha.ts'
import type { EmailSender } from '../lib/email.ts'
import type { IdFactory } from '../lib/ids.ts'
import type { JobRegistry } from '../lib/jobs.ts'
import type { Logger } from '../lib/logger.ts'
import type { RouteDescription } from '../lib/routeDescriptions.ts'
import type { SecretEncryptionConfig } from '../lib/secrets.ts'
import type { BulkActionRegistry } from './bulkActions.ts'
import type { EntitlementRegistry } from './entitlements.ts'
import type { EventBus } from './events.ts'
import type { TransactionContext, TransactionScope } from './transaction.ts'

/**
 * The module contract, described in `docs/extending/writing-a-module.md`. Core
 * features register through this same runtime, so anything core can do, a
 * module can do.
 *
 * Composition is build-time: an assembly lists its modules in `kelpie.config.ts`
 * and the runtime registers them. There is no runtime plugin loading.
 */

/** A module's Drizzle tables plus the directory holding its migrations. */
export interface SchemaContribution {
  readonly moduleId: string
  /** The module's schema namespace: table, relation, and enum exports. */
  readonly tables: Readonly<Record<string, unknown>>
  readonly migrationsDir: string
}

/**
 * A tool as a module declares it. The input schema is the same one the matching
 * REST route validates with, so the two surfaces cannot drift.
 *
 * `invoke` receives the caller for the same reason a route handler resolves one:
 * every service call is authorized against an actor and scoped to its workspace.
 * The MCP endpoint resolves it once per request from the bearer key and hands it
 * down, so a tool never reads identity from anywhere but its own arguments.
 */
export interface McpToolDefinition<Input> {
  readonly name: string
  readonly description: string
  /**
   * The scope a bearer caller needs: the same one the matching REST route
   * needs in `lib/apiKeyScopes.ts`. Checked on every call, over MCP or
   * in-process, before the arguments are parsed.
   */
  readonly scope: ApiKeyGranularScope
  readonly inputSchema: ZodType<Input>
  readonly invoke: (input: Input, actor: Actor) => Promise<unknown>
}

/**
 * A tool as the registry holds it. Registration erases the input type behind a
 * parse, so every call is validated before the tool body sees it.
 */
export interface McpTool {
  readonly name: string
  readonly description: string
  readonly scope: ApiKeyGranularScope
  readonly inputSchema: ZodType
  readonly invoke: (rawInput: unknown, actor: Actor) => Promise<unknown>
}

export interface McpToolRegistry {
  tool<Input>(definition: McpToolDefinition<Input>): void
  /**
   * Every tool the assembly registered, from every module.
   *
   * The list is complete only after registration has finished, so call this
   * at run time (in a route, a job, or an event handler), never inside
   * `register`. A module that acts through other modules' tools in-process,
   * such as `ai`, reads it here rather than asking its entry point to hand the
   * list back in after boot.
   */
  list(): readonly McpTool[]
}

/**
 * The scope a scoped API key needs for one of a module's `/v1` routes.
 *
 * A module declares one for each route a scoped key may call. A route with no
 * declaration is refused to a scoped key: only a full-access key and a
 * session reach it.
 */
export interface RouteScopeDeclaration {
  readonly methods: readonly ('GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE')[]
  /**
   * The route path as given to the router, so under `/v1`: `/invoices/:id`.
   * A `:name` segment matches one path segment. A last segment of `*` matches
   * the path before it and everything below.
   */
  readonly path: string
  readonly scope: ApiKeyGranularScope
}

/** A budget a module declares with `rateLimit`. */
export interface AppRateLimitOptions {
  /** How many requests one client may make in a window. A positive integer. */
  readonly limit: number
  /** The length of the fixed window. A positive integer, at most 86400 (one day). */
  readonly windowSeconds: number
  /**
   * Who a request is counted against. `'ip'` is the client address, resolved
   * behind trusted proxies the way core's own budgets resolve it, and an IPv6
   * client counted by its `/64`.
   */
  readonly key: 'ip'
}

/** How an agent dispatch ended. The same shape whether it went over HTTP or in-process. */
export interface AgentDispatchOutcome {
  readonly delivered: boolean
  /** An HTTP-style status, or null when there was none to report. */
  readonly status: number | null
  /** Why it failed, for the run log. Null on success. */
  readonly reason: string | null
}

/**
 * Receives an agent-task dispatch in-process.
 *
 * `payload` is the same object core would POST to a registered agent's
 * endpoint (`run_id`, `workspace_id`, the resolved task). Validate it as you
 * would a request body. Answer quickly: like an HTTP receiver, queue the work
 * and return; core records the outcome on the run as soon as this resolves.
 */
export type AgentDispatcher = (payload: Readonly<Record<string, unknown>>) => Promise<AgentDispatchOutcome>

/**
 * In-process dispatch for the agent rows a module manages.
 *
 * A module that writes `agent_registrations` rows with `managed_by` set to its
 * own id provides a dispatcher here, and core's agent-tasks engine calls it
 * for those rows instead of POSTing to their endpoint. No URL to go stale, no
 * loopback through a public address, and no secret on the wire.
 */
export interface AgentDispatchRegistry {
  /** Provides the dispatcher for rows whose `managed_by` is this module's id. Once per module. */
  provide(dispatcher: AgentDispatcher): void
  /** The dispatcher for a `managed_by` value, if a module in the assembly provides one. Run time only. */
  find(managedBy: string): AgentDispatcher | undefined
}

/**
 * An identity a module verified somewhere else, handed back for core to sign in.
 *
 * Core never learns what OIDC or SAML is. Verification is the module's job and
 * core does not redo it; core's job is that everything downstream of the cookie
 * is identical to a password sign-in.
 */
export interface VerifiedIdentity {
  readonly email: string
  /** Core refuses the identity when false, rather than assuming the module checked. */
  readonly emailVerified: boolean
  /** The provider's display name, when it has one. The local part of the address is used otherwise. */
  readonly name: string | null
  /** Who verified it, recorded on the session: the module id, optionally suffixed (`sign-in:google`). */
  readonly verifiedBy: string
  /**
   * What to do with an address core has never seen. The policy is the module's,
   * because only it knows whether its provider vouches for strangers; executing
   * it is core's.
   */
  readonly provision: 'create' | 'refuse'
}

/** The account a completed sign-in belongs to. */
export interface CompletedSignInAccount {
  readonly id: string
  readonly email: string
  readonly name: string
  readonly emailVerified: boolean
}

export interface CompletedSignIn {
  readonly account: CompletedSignInAccount
  /** True when this sign-in provisioned the account rather than finding it. */
  readonly created: boolean
  readonly activeWorkspaceId: string | null
}

/**
 * Completes a sign-in. Takes the Hono context because writing the session
 * cookie on it is the point.
 */
export type ExternalSignInHandler = (
  context: Context,
  identity: VerifiedIdentity,
) => Promise<CompletedSignIn>

/**
 * A brand-new account core is about to create, as a sign-up guard sees it.
 *
 * Never the password. A guard decides on the address and how it arrived.
 */
export interface SignUpAttempt {
  /** Normalised the way core stores it: trimmed and lowercase. */
  readonly email: string
  readonly name: string
  /** `password` for `POST /v1/auth/signup`, `external` for a provisioning `completeExternalSignIn`. */
  readonly method: 'password' | 'external'
  /** The `verifiedBy` of an external sign-up. Null for a password one. */
  readonly verifiedBy: string | null
}

/**
 * A guard's answer. `message` is shown to the person signing up, so it says
 * what to do next ("Try again in a minute"), not why internally.
 */
export type SignUpVerdict =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly message: string }

/**
 * Runs before core commits a new account, on both creation paths. Returning a
 * rejection stops the sign-up. Throwing is a fault, not a refusal: the
 * sign-up fails with a `500` and the error is logged, message and all. Keep
 * the address and the name out of anything a guard throws.
 */
export type SignUpGuard = (attempt: SignUpAttempt) => Promise<SignUpVerdict>

/**
 * An address change an existing account is about to make, as an email-change
 * guard sees it. The account already exists: only its sign-in address moves.
 *
 * Never the password. A guard decides on the two addresses and the account id.
 */
export interface EmailChangeAttempt {
  /** The account whose address is changing. */
  readonly userId: string
  /** Normalised the way core stores it: the address on file before the change. */
  readonly previousEmail: string
  /** Normalised the way core stores it: the address the account is moving to. */
  readonly email: string
}

/** A guard's answer on an address change. The same shape as a sign-up verdict. */
export type EmailChangeVerdict = SignUpVerdict

/**
 * Runs before core commits an address change. Returning a rejection stops the
 * change. Throwing is a fault, not a refusal: the change fails with a `500` and
 * the error is logged, message and all. Keep both addresses out of anything a
 * guard throws.
 */
export type EmailChangeGuard = (attempt: EmailChangeAttempt) => Promise<EmailChangeVerdict>

/**
 * An account core is deleting, as a deletion handler sees it.
 *
 * `tx`, `events` and `jobs` belong to the deletion's one transaction. A write
 * made through them commits with the deletion or not at all. The account row
 * still exists while handlers run, and is locked, so nothing new can attach
 * itself to it until the transaction ends.
 *
 * The scope carries no workspace, because an account belongs to none. A
 * handler that emits a workspace event names the workspace on the call
 * (`events.emit(name, target, data, { workspaceId })`).
 */
export interface AccountDeletion extends TransactionContext {
  readonly userId: string
  /** The address the account has, normalised. Read under the row lock. */
  readonly email: string
}

/**
 * Runs inside the transaction that deletes an account, before the row goes.
 *
 * A handler does two jobs. It refuses a deletion its module cannot allow,
 * by throwing an `AppError`: the transaction rolls back, nothing anywhere is
 * deleted, and the caller gets that error as it was thrown. And it clears
 * what its module holds that would otherwise stop the delete or outlive the
 * account, such as a row that refers to the account with no cascade.
 *
 * Any other throw is a fault, not a refusal: the deletion fails with a `500`
 * and the error is logged with the module id.
 */
export type AccountDeletionHandler = (deletion: AccountDeletion) => Promise<void>

/**
 * How an MCP client learns to authenticate, installed by the module that runs
 * the authorization server (core's `oauth`).
 *
 * The MCP endpoint is mounted by the app, not by a module, so it cannot read a
 * module's configuration. This is the one thing it needs from one: where the
 * protected resource metadata lives, and which scopes to ask a client for. Its
 * `401` then carries `resource_metadata` and `scope`. Without an installer the
 * challenge is a bare `Bearer`, which is what an assembly with no OAuth needs.
 */
export interface McpAuthorization {
  /** Absolute URL of the RFC 9728 protected resource metadata for `/mcp`. */
  readonly resourceMetadataUrl: string
  /** Scopes a client should ask for when it has no better information. */
  readonly defaultScopes: readonly string[]
}

/**
 * What a module gets to build with, beyond its own contributions.
 *
 * The module contract does not list these. A module that contributes tables has no way
 * to query them without a handle, and every write needs the transaction scope so
 * its events publish after commit rather than during. Recorded here as the
 * builder decision the contract left open.
 */
export interface ModuleServices {
  readonly db: Database
  /** Runs work in one transaction and publishes its events after commit. */
  readonly transaction: TransactionScope
  /** Generates `<prefix>_<ulid>` ids. Injected so tests can pin them. */
  readonly createId: IdFactory
  /** The current time, injected so expiry logic is testable. */
  readonly now: () => Date
  /**
   * The deployment's base URL, when the assembly declares `appBaseUrl` in
   * `kelpie.config.ts`. Modules that need it prefer this over
   * `context.config(appUrlConfigSchema)`, which they fall back to when this is
   * undefined (older assemblies).
   */
  readonly appBaseUrl?: string | undefined
  /**
   * The keys that seal stored secrets, when the assembly declares
   * `secretEncryption`. Same fallback pattern as `appBaseUrl`.
   */
  readonly secretEncryption?: SecretEncryptionConfig | undefined
  /**
   * Whether the instance accepts a brand-new account, from `kelpie.config.ts`'s
   * `signups` (or `SIGNUPS`). Undefined defaults to `true` (open), the same
   * default `loadConfig` and `resolveKelpieConfig` use, so a caller that has
   * not thought about it — a test, an older assembly — sees no change in
   * behaviour.
   */
  readonly signupsEnabled?: boolean
}

export interface ModuleContext extends ModuleServices {
  /**
   * Registers routes. They mount under `/v1` and are public API like any other.
   *
   * For a toggleable module the runtime checks each path at boot. A verb,
   * `on`, `use` or `route` call must name its path as a string, and the path
   * must start with a literal segment (`/things/:id`), so that it cannot
   * match the routes of another module. `/` is the one route at `/v1` itself,
   * and passes on a verb and on `on` only. The router provides those calls
   * and no other member of a Hono router: `mount`, `basePath`, `notFound`
   * and `onError` fail at boot.
   */
  routes(mount: (router: Hono) => void): void
  /**
   * Declares the scope a scoped API key needs for routes this module mounts
   * with `routes`. The scope is one of core's: the one that names the data the
   * route reads or changes (`'people:read'`), or an admin one
   * (`'workspace:write'`) for a route that manages the module.
   *
   * Without a declaration, a route is refused to every scoped key. Core's own
   * rules are read first, so a declaration cannot change a core route. A GET
   * declaration covers HEAD. A path this cannot read fails boot.
   */
  routeScopes(declarations: readonly RouteScopeDeclaration[]): void
  /**
   * Describes this module's `/v1` routes for `GET /v1/openapi.json`, both the
   * ones from `routes` and the ones from `publicRoutes`. Changes nothing about
   * how they behave. A route with no description works and is absent from the
   * document, which anybody can read: leave out a route whose existence should
   * not be public.
   */
  describeRoutes(descriptions: readonly RouteDescription[]): void
  /**
   * Registers a named transactional-mail provider. `name` is what the assembly
   * puts in `kelpie.config.ts`'s `email.provider`; the runtime resolves that
   * field against the registry after every module has registered.
   *
   * `build` is a factory the runtime calls exactly once, and only for the
   * provider `email.provider` picked. A provider that is registered but never
   * picked never has its factory called, so a module can register itself
   * without demanding its own env up front: a self-hoster who leaves the
   * built-in `smtp-email` core module in `coreModules` while running on
   * `EMAIL_PROVIDER=log` will not be asked for SMTP credentials at boot.
   * The factory may throw; the runtime wraps the error with the module id.
   *
   * Any number of modules may register different names side by side. Two
   * modules registering the same name fails boot. `'log'` is registered by
   * the runtime itself, so a module that tries to shadow it fails boot too.
   *
   * `context.email` is a proxy: every module receives the same object, and
   * its `send` delegates to whichever provider `email.provider` picked.
   * Consumer modules capture the proxy at register time; registration order
   * does not matter.
   */
  provideEmailSender(name: string, build: () => EmailSender): void
  /**
   * Transactional mail. Every module receives the same proxy; `.send()`
   * delegates to the provider `email.provider` picked.
   */
  readonly email: EmailSender
  /**
   * Registers a named CAPTCHA provider. `name` is what the deployment puts in
   * `CAPTCHA_PROVIDER`; the runtime resolves it after every module has
   * registered, and an unknown name fails boot with the registered names.
   *
   * The same rules as `provideEmailSender`: `build` runs once and only for the
   * provider that was picked, so a module can register without demanding its
   * keys from a deployment that does not use it. Two modules registering one
   * name fails boot.
   */
  provideCaptcha(name: string, build: () => CaptchaProvider): void
  /**
   * The CAPTCHA provider the deployment picked. `current()` answers
   * `undefined` when `CAPTCHA_PROVIDER` is unset, which is the default. Call
   * it at request time, never inside `register`.
   */
  readonly captcha: CaptchaAccess
  /**
   * Installs the one implementation of external sign-in. Core's `auth` module
   * calls this; a second caller fails boot.
   *
   * The same shape as `provideEmailSender`: a capability only one module owns,
   * reached by every module through a proxy, so registration order does not
   * matter to a consumer.
   */
  provideExternalSignIn(handler: ExternalSignInHandler): void
  /**
   * Completes a sign-in for an identity this module already verified: finds or
   * provisions the account, issues a session, and writes the session cookie on
   * `context`.
   *
   * The alternative is a module writing core's `sessions` table itself, which
   * ties it to core's token hashing, cookie flags and expiry with nothing
   * keeping the two in step.
   *
   * @throws ExternalSignInError when the identity is unverified, or unknown and
   *   the module asked for `provision: 'refuse'`.
   */
  completeExternalSignIn(context: Context, identity: VerifiedIdentity): Promise<CompletedSignIn>
  /**
   * Adds a sign-up guard. Any number of modules may add one. Guards run in
   * module registration order and the first rejection wins; later guards do
   * not run.
   *
   * A guard runs after core's own checks (signups closed, password length,
   * the provider's `provision` policy) and outside the transaction that
   * inserts the account, so a slow guard holds no database locks. The cost is
   * that a guard can allow a sign-up that then fails, for example on an
   * address that is already registered. Anything a guard records must
   * therefore be safe to record again. A record with no matching
   * `auth.user.created` after a while is one such failure, and is the
   * guard's to reconcile: core sends no signal for it.
   *
   * Signing in to an existing account, by either path, runs no guard.
   */
  guardSignUp(guard: SignUpGuard): void
  /**
   * Runs every sign-up guard in registration order. Core's `auth` module
   * calls this; other modules have no reason to.
   */
  checkSignUp(attempt: SignUpAttempt): Promise<SignUpVerdict>
  /**
   * Adds an email-change guard. Any number of modules may add one. Guards run
   * in module registration order and the first rejection wins; later guards do
   * not run.
   *
   * A guard runs only when an account's address really changes, after the
   * current-password check and outside the transaction that makes the change.
   * So a slow guard holds no database locks, and a guard can allow a change
   * that then fails, for example on an address already registered. Whatever a
   * guard records must be safe to record again. Core sends no signal for a
   * change that then fails. `auth.user.email_changed` reports one that committed.
   *
   * Renaming an account, or saving the address already on file, runs no guard.
   */
  guardEmailChange(guard: EmailChangeGuard): void
  /**
   * Runs every email-change guard in registration order. Core's `auth` module
   * calls this; other modules have no reason to.
   */
  checkEmailChange(attempt: EmailChangeAttempt): Promise<EmailChangeVerdict>
  /**
   * Adds an account-deletion handler. Any number of modules may add one.
   * Handlers run in module registration order, one after the other, inside
   * the transaction that deletes the account. The first refusal wins; later
   * handlers do not run, and nothing is deleted.
   *
   * Unlike a sign-up guard, a handler runs inside the transaction. It has to:
   * its writes must commit with the deletion or not at all, and a check it
   * makes must still hold when the row goes. The cost is that a handler holds
   * the deletion's locks while it runs, so it makes no network call. Work
   * outside the database belongs on `jobs`, or in a subscriber to
   * `auth.user.deleted`, which publishes after commit.
   *
   * Both deletion paths run the handlers: the account deleting itself, and
   * an operator deleting it by address.
   */
  handleAccountDeletion(handler: AccountDeletionHandler): void
  /**
   * Runs every account-deletion handler in registration order, on the
   * deletion's transaction. Core's `auth` module calls this; other modules
   * have no reason to.
   */
  runAccountDeletionHandlers(deletion: AccountDeletion): Promise<void>
  /**
   * Installs what the MCP endpoint's `401` tells a client about OAuth. Core's
   * `oauth` module calls this; a second caller fails boot.
   */
  provideMcpAuthorization(authorization: McpAuthorization): void
  /**
   * Registers routes that mount under `/v1/public`, take no credentials, and
   * answer cross-origin requests from any site.
   *
   * A second method rather than an argument to `routes`, because the auth
   * boundary is then visible at the call site: a reader of a module's `register`
   * can see which of its endpoints anyone on the internet may call.
   *
   * A handler here has no `Actor` and therefore no workspace. It must resolve one
   * from something in the request that identifies it — the workspace id in a form URL — and
   * scope every query to that. There is no other way in.
   */
  publicRoutes(mount: (router: Hono) => void): void
  /**
   * Declares one route at its real, full path on the app itself, outside
   * `/v1`. Core applies the declaration; no router exists between the module
   * and the app.
   *
   * Nothing is put in front of it: no actor resolution, no workspace, no
   * `module.<id>` capability gate, and workspace settings cannot toggle it.
   * A surface declared this way owns its access rules, normally by pairing
   * these with `appMiddleware`. Paths at or under `/v1`, `/mcp`, or
   * `/healthz` are refused at boot: those are core's surfaces, and `routes`
   * is the only way under `/v1`.
   *
   * The first segment must be literal: letters, digits, `.`, `_`, `~` or
   * `-`. A pattern there (`/*`, `/:name/x`) is refused at boot, because it
   * can match core's surfaces. The reserved names are compared without regard
   * to letter case. Later segments may be patterns (`/auth/:provider/start`).
   */
  appRoute(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, handler: Handler): void
  /**
   * Declares middleware for a path pattern (`/operator/api/*`), the other
   * half of `appRoute`.
   *
   * The app applies every declared middleware before any declared route, in
   * module registration order, so a pattern covers matching routes from
   * every module, later-registered ones included. That is what lets one
   * module guard a surface other modules add routes to. The pattern follows
   * the path rules of `appRoute`: a literal first segment that is not a
   * reserved name.
   */
  appMiddleware(pattern: string, handler: MiddlewareHandler): void
  /**
   * Declares a request budget for a path pattern (`/auth/*`), counted with
   * core's own limiter. A request over it answers `429` with `Retry-After`.
   *
   * A surface declared with `appRoute` has no budget otherwise. This is the
   * way to give it one without a copy of the limiter, and without a copy of
   * the `TRUSTED_PROXY_HOP_COUNT` rule that finds the real client address
   * behind a proxy.
   *
   * The app checks every declared budget before any declared middleware, so
   * a caller over budget never reaches a guard that does database work. That
   * includes a module's CORS middleware: a `429` carries no CORS headers. The
   * budget counts every method on every path the pattern matches, preflight
   * `OPTIONS` and paths no route answers included, as one counter per
   * client. Budgets do not share counters: two declarations that match one
   * request, from one module or two, both apply.
   *
   * The pattern follows the path rules of `appRoute` and has at most 200
   * characters. The window is at most 86400 seconds. A module that declares
   * the same pattern twice fails boot.
   */
  rateLimit(pattern: string, options: AppRateLimitOptions): void
  schema(tables: Readonly<Record<string, unknown>>, migrationsDir: string): void
  readonly mcp: McpToolRegistry
  /**
   * Bulk actions: a record module registers its type as a target, and any
   * module registers actions for the bulk job runner (`runtime/bulkActions.ts`).
   */
  readonly bulkActions: BulkActionRegistry
  /** In-process dispatch for the agent rows this module manages. */
  readonly agentDispatch: AgentDispatchRegistry
  /**
   * Subscribe to domain events. Handlers run after the emitting transaction
   * commits, and must be idempotent.
   */
  readonly events: EventBus
  /**
   * Declares a background job. Modules call `context.jobs.define(...)` at
   * register time and receive a typed handle to enqueue against. The insert
   * lives inside the caller's transaction (`services.transaction`) so a
   * rollback discards the job.
   *
   * A second `define` with the same name fails boot. Handlers run out of
   * process on the worker entry point, or inline when the API runs its own
   * worker.
   */
  readonly jobs: JobRegistry
  /**
   * Declare capabilities and check grants. Every check is granted and unlimited
   * until a module registers a provider.
   */
  readonly entitlements: EntitlementRegistry
  /** Validates this module's slice of the environment. Fails boot when invalid. */
  config<T>(schema: ZodType<T>): T
  readonly log: Logger
  /**
   * Every module in the assembly, id and `structural` flag only. The workspace
   * module's settings screen is the one reader today: it needs the toggleable
   * id list and cannot import `modules/core.ts` itself without a cycle, since
   * that file is what constructs the workspace module in the first place.
   */
  readonly moduleCatalog: readonly ModuleCatalogEntry[]
  /**
   * The deploy-time module override (`lib/moduleConfig.ts`), unparsed into
   * grants. The workspace module reads this to answer whether a module's value
   * is locked, which `EntitlementRegistry.check`'s single merged answer cannot
   * tell a caller on its own.
   */
  readonly moduleConfig: Readonly<Record<string, boolean>> | undefined
}

export interface ModuleCatalogEntry {
  readonly id: string
  readonly structural: boolean
}

/**
 * A module's event catalog: the Zod schema for every event name the module
 * publishes. Registered with the bus at boot; two modules cannot claim the same
 * name.
 */
export interface ModuleEventCatalog {
  readonly [eventName: string]: ZodType
}

export interface KelpieModule {
  readonly id: string
  /** Ids of modules that must register first. Missing ones fail boot. */
  readonly requires?: readonly string[]
  /**
   * Marks a module as always enabled: no `module.<id>` capability is declared for
   * it, its routes and MCP tools are never gated, and a deploy-time module config
   * file or a workspace's own settings may not name it. True for the modules the
   * rest of the app cannot function without.
   *
   * Absent (or false) means toggleable, which is the default a new module gets
   * without its author having to opt in.
   */
  readonly structural?: boolean
  /**
   * The events this module publishes, as a runtime catalog. Optional: a module
   * that only consumes events, or contributes none, may omit it.
   */
  readonly events?: ModuleEventCatalog
  register(context: ModuleContext): Promise<void>
}
