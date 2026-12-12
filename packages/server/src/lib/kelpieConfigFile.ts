import type { PublicRegion } from '@kelpie/schemas'
import { publicRegionSchema } from '@kelpie/schemas'

import type { KelpieModule } from '../runtime/module.ts'
import {
  ConfigurationError,
  type Environment,
  type KelpieConfig,
  type LogLevel,
  type RuntimeMode,
  type SignupsMode,
} from './config.ts'
import { DEFAULT_DATABASE_POOL } from './databasePool.ts'
import type { DatabasePoolConfig } from './databasePool.ts'
import { EMAIL_FROM_PROBLEM } from './email.ts'
import type { EmailConfig } from './email.ts'
import { parseSenderAddress } from './emailAddress.ts'
import { describeValidationIssue } from './errors.ts'
import { type ConfigValue, resolveMarkers } from './fromEnv.ts'
import type { LoggingDestination } from './logger.ts'
import type { RateLimitConfig } from './rateLimit.ts'
import type { SecretEncryptionConfig } from './secrets.ts'

/**
 * The shape a `kelpie.config.ts` file declares.
 *
 * Every leaf is either a literal value the assembly commits to git, or a
 * `fromEnv(...)` marker the deployment fills in. The resolver walks this
 * object, replaces markers with parsed values, and returns a fully-populated
 * `KelpieConfig`.
 *
 * The file is the map. `fromEnv(...)` marks the leaves a deployment overrides.
 * Nothing in the app reads `process.env` for these fields after boot.
 */

export interface KelpieConfigInput {
  readonly runtimeMode: ConfigValue<RuntimeMode>
  readonly port: ConfigValue<number>
  readonly databaseUrl: ConfigValue<string>
  /**
   * Optional; each unset field takes `DEFAULT_DATABASE_POOL`. Lower these on a
   * small managed database so every process of a deploy fits at once.
   */
  readonly databasePool?: DatabasePoolInput
  readonly logging: LoggingInput
  /** Optional; unset in development, set to the built web bundle in a deployment. */
  readonly webBundleDirectory?: ConfigValue<string | undefined>
  /** Optional; unset in development, set to the deploy-time module override file. */
  readonly moduleConfigPath?: ConfigValue<string | undefined>
  /**
   * Human-readable name of this deployment ("dev", "demo", "cloud"). Optional.
   * Read by the browser through `GET /v1/public/config` so a non-production UI
   * can name the site it is on. Ignored when `runtimeMode` is `production`.
   */
  readonly siteName?: ConfigValue<string | undefined>
  /** Optional; defaults to 0 (no proxy in front). */
  readonly trustedProxyHopCount?: ConfigValue<number>
  /**
   * Whether the instance accepts a brand-new account. Optional; defaults to
   * `'open'`, matching `loadConfig`'s default, so an assembly that never sets
   * this sees no change in behaviour.
   */
  readonly signups?: ConfigValue<SignupsMode>
  /**
   * Origins a multi-region assembly advertises on signed-out pages. Optional;
   * omitted or empty hides the switcher, matching a self-hosted install.
   * Two or more draws it. Each `id` and `origin` must be unique, and each
   * `origin` must be an absolute `http:` or `https:` origin.
   */
  readonly regions?: ConfigValue<readonly PublicRegion[]>
  /**
   * The deployment's base URL. Every emailed link (password reset, email
   * verification, invite) is built from it. Required by the workspace and auth
   * modules. Optional here so an older assembly can omit it and let those
   * modules fall back to the `context.config(appUrlConfigSchema)` path.
   */
  readonly appBaseUrl?: ConfigValue<string>
  /**
   * Keys that seal stored secrets (webhook signing secrets, agent-task auth
   * headers). Required by the webhooks and agent-tasks modules. Optional here
   * for the same reason `appBaseUrl` is.
   */
  readonly secretEncryption?: SecretEncryptionInput
  readonly email: EmailInput
  /** Optional; each unset field falls back to the same defaults `loadConfig` used. */
  readonly rateLimit?: RateLimitInput
  /**
   * Env-keyed values the assembly can lock in code, or defer to the
   * environment. Modules read this through `context.config(schema)`; each
   * module's own Zod schema still names the keys and validates them.
   *
   * A key present here overrides the same key in `process.env`. A key absent
   * here falls through to `process.env` unchanged, so the section is a
   * progressive migration: lock what you want to lock, leave the rest.
   *
   * Literal: `SECRET_ENCRYPTION_KEY: 'a-committed-key'` (don't do this for
   * secrets — the point is you can, if the value is not a secret).
   * Marker: `SECRET_ENCRYPTION_KEY: fromEnv('SECRET_ENCRYPTION_KEY', z.string())`
   * defers to the environment, same as today.
   */
  readonly env?: Readonly<Record<string, ConfigValue<string | undefined>>>
  /** The module list the assembly composes. Same shape it had before. */
  readonly modules: readonly KelpieModule[]
}

/**
 * The `logging` sub-tree of the assembly config.
 *
 * `level` is the minimum severity to emit. `destinations` is the ordered list
 * of destinations each line writes to; stdout is the default entry in the
 * template assembly, and a self-hoster adds another by extending
 * `LoggingDestination` in `@kelpie/server` and putting a matching entry here.
 */
export interface LoggingInput {
  readonly level: ConfigValue<LogLevel>
  readonly destinations: readonly LoggingDestination[]
}

/** The `databasePool` sub-tree of the assembly config. See `DatabasePoolConfig`. */
export interface DatabasePoolInput {
  readonly max?: ConfigValue<number>
  readonly idleTimeoutSeconds?: ConfigValue<number>
  readonly jobsMax?: ConfigValue<number>
}

/**
 * The `email` sub-tree of the assembly config.
 *
 * `provider` names one entry in the runtime's provider registry. `'log'` is a
 * built-in the runtime always registers; `'smtp'` is registered by the
 * built-in `smtp-email` core module; third-party provider modules register
 * their own names (an API-based provider might register `'resend'` or
 * `'postmark'`, and so on). Free-string so a self-hoster can install a
 * module core has never heard of.
 *
 * `from` is the address on every outgoing message. Provider-specific config
 * (SMTP host and credentials, an API key) belongs to the provider module,
 * which reads it through `context.config(...)`; putting it here would tie the
 * assembly config to a single transport.
 */
export interface EmailInput {
  readonly provider: ConfigValue<string>
  readonly from: ConfigValue<string>
}

export interface SecretEncryptionInput {
  readonly key: ConfigValue<string>
  /** Absent (or blank) is normal; only set while rotating away from an older key. */
  readonly previousKey?: ConfigValue<string | undefined>
}

export interface RateLimitBudgetInput {
  readonly limit?: ConfigValue<number>
  readonly windowSeconds?: ConfigValue<number>
}

export interface RateLimitInput {
  readonly forms?: RateLimitBudgetInput
  readonly auth?: RateLimitBudgetInput
  readonly loginAccount?: RateLimitBudgetInput
  readonly api?: RateLimitBudgetInput
  readonly oauth?: RateLimitBudgetInput
}

/**
 * The defaults for each rate-limit budget, from `lib/rateLimit.ts`. Kept in
 * this file so the assembly can leave `rateLimit` unset and still get the same
 * numbers `loadConfig` produced.
 */
const RATE_LIMIT_DEFAULTS = {
  forms: { limit: 20, windowSeconds: 60 },
  auth: { limit: 10, windowSeconds: 60 },
  loginAccount: { limit: 10, windowSeconds: 900 },
  api: { limit: 600, windowSeconds: 60 },
  oauth: { limit: 60, windowSeconds: 60 },
} as const

/**
 * Identity helper for the assembly's config file. It exists for the type-check
 * only: `defineKelpieConfig({...})` makes TypeScript check the object against
 * `KelpieConfigInput` at the call site, so a wrong-shape field is caught in
 * the assembly rather than at boot.
 */
export function defineKelpieConfig(input: KelpieConfigInput): KelpieConfigInput {
  return input
}

/**
 * Resolves an assembly's config against an environment.
 *
 * Every `fromEnv` marker is resolved. Missing required variables and parse
 * failures are collected together, so a self-hoster fixes them in one pass.
 *
 * @throws ConfigurationError listing every problem.
 */
export function resolveKelpieConfig(input: KelpieConfigInput, environment: Environment): KelpieConfig {
  const walked = resolveMarkers(input, environment)
  const problems = [...walked.problems.map((problem) => (problem.path.length > 0 ? `${problem.path}: ${problem.message}` : problem.message))]

  // Even when problems exist, the walk still produced a partial object. Reshape
  // it now: any field a problem covered will be undefined, which is fine, since
  // we throw before returning.
  const resolved = walked.value as ResolvedInput

  const email = buildEmailConfig(resolved.email)
  const rateLimit = buildRateLimitConfig(resolved.rateLimit)
  const env = mergeEnv(environment, resolved.env)
  const secretEncryption = buildSecretEncryptionConfig(resolved.secretEncryption)
  const regions = resolved.regions ?? []

  // The assembly's own schema for `email.from` can accept any text, and the
  // field can be a literal, so the sender is checked here for every assembly.
  // A value the walker already refused is undefined, and is not reported twice.
  if (typeof resolved.email?.from === 'string' && parseSenderAddress(resolved.email.from) === undefined) {
    problems.push(`email.from: EMAIL_FROM: ${EMAIL_FROM_PROBLEM}`)
  }

  problems.push(...describeRegionProblems(regions))
  problems.push(...describeDatabasePoolProblems(resolved.databasePool))

  if (problems.length > 0) {
    throw new ConfigurationError(problems)
  }

  return {
    runtimeMode: resolved.runtimeMode,
    port: resolved.port,
    databaseUrl: resolved.databaseUrl,
    databasePool: buildDatabasePoolConfig(resolved.databasePool),
    logging: {
      level: resolved.logging.level,
      destinations: resolved.logging.destinations,
    },
    email,
    moduleConfigPath: resolved.moduleConfigPath,
    siteName: resolved.siteName,
    webBundleDirectory: resolved.webBundleDirectory,
    rateLimit,
    trustedProxyHopCount: resolved.trustedProxyHopCount ?? 0,
    env,
    appBaseUrl: resolved.appBaseUrl,
    secretEncryption,
    signups: resolved.signups ?? 'open',
    regions,
  }
}

/**
 * A literal in `kelpie.config.ts` skips the `fromEnv` schema, so each pool
 * field is checked here for every assembly. A pool of zero connections, or a
 * fraction, would fail at the first query instead of at boot.
 */
function describeDatabasePoolProblems(input: ResolvedInput['databasePool']): string[] {
  const fields = [
    ['max', input?.max],
    ['idleTimeoutSeconds', input?.idleTimeoutSeconds],
    ['jobsMax', input?.jobsMax],
  ] as const

  return fields.flatMap(([field, value]) =>
    value === undefined || (Number.isInteger(value) && value > 0)
      ? []
      : [`databasePool.${field}: must be a whole number greater than 0`],
  )
}

/** Fills each pool field the assembly left unset from `DEFAULT_DATABASE_POOL`. */
function buildDatabasePoolConfig(input: ResolvedInput['databasePool']): DatabasePoolConfig {
  return {
    max: input?.max ?? DEFAULT_DATABASE_POOL.max,
    idleTimeoutSeconds: input?.idleTimeoutSeconds ?? DEFAULT_DATABASE_POOL.idleTimeoutSeconds,
    jobsMax: input?.jobsMax ?? DEFAULT_DATABASE_POOL.jobsMax,
  }
}

/**
 * `kelpie.config.ts` env wins per-key; unset keys pass through from `environment`.
 * Absent env section returns `environment` unchanged, so a self-hoster who has
 * not opted in gets the same behaviour they had before pass 2.
 */
function mergeEnv(
  environment: Environment,
  resolvedEnv: Readonly<Record<string, string | undefined>> | undefined,
): Environment {
  if (resolvedEnv === undefined) {
    return environment
  }

  return { ...environment, ...resolvedEnv }
}

interface ResolvedInput {
  readonly runtimeMode: RuntimeMode
  readonly port: number
  readonly databaseUrl: string
  readonly databasePool?: {
    readonly max?: number
    readonly idleTimeoutSeconds?: number
    readonly jobsMax?: number
  }
  readonly logging: {
    readonly level: LogLevel
    readonly destinations: readonly LoggingDestination[]
  }
  readonly webBundleDirectory?: string | undefined
  readonly moduleConfigPath?: string | undefined
  readonly siteName?: string | undefined
  readonly trustedProxyHopCount?: number
  readonly signups?: SignupsMode
  readonly regions?: readonly PublicRegion[]
  readonly appBaseUrl?: string
  readonly secretEncryption?: ResolvedSecretEncryption
  readonly email: ResolvedEmail
  readonly rateLimit?: ResolvedRateLimit
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly modules: readonly KelpieModule[]
}

interface ResolvedSecretEncryption {
  readonly key: string
  readonly previousKey?: string
}

interface ResolvedEmail {
  readonly provider: string
  readonly from: string
}

interface ResolvedRateLimit {
  readonly forms?: { readonly limit?: number; readonly windowSeconds?: number }
  readonly auth?: { readonly limit?: number; readonly windowSeconds?: number }
  readonly loginAccount?: { readonly limit?: number; readonly windowSeconds?: number }
  readonly api?: { readonly limit?: number; readonly windowSeconds?: number }
  readonly oauth?: { readonly limit?: number; readonly windowSeconds?: number }
}

function describeRegionProblems(regions: readonly unknown[]): string[] {
  const problems: string[] = []
  const ids = new Set<string>()
  const origins = new Set<string>()

  for (const [index, region] of regions.entries()) {
    const parsed = publicRegionSchema.safeParse(region)

    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        problems.push(
          describeValidationIssue({
            path: ['regions', index, ...issue.path],
            message: issue.message,
          }),
        )
      }

      continue
    }

    if (ids.has(parsed.data.id)) {
      problems.push(`regions.${String(index)}.id: duplicate id '${parsed.data.id}'`)
    }

    ids.add(parsed.data.id)

    if (origins.has(parsed.data.origin)) {
      problems.push(`regions.${String(index)}.origin: duplicate origin '${parsed.data.origin}'`)
    }

    origins.add(parsed.data.origin)
  }

  return problems
}

function buildEmailConfig(resolved: ResolvedEmail | undefined): EmailConfig {
  // Missing `email.provider` or `email.from` is already recorded by the
  // walker; return a placeholder so `resolveKelpieConfig` reaches its throw
  // below.
  return {
    EMAIL_PROVIDER: resolved?.provider ?? '',
    EMAIL_FROM: resolved?.from ?? '',
  }
}

/**
 * Reshape the resolved leaves into the `SecretEncryptionConfig` shape modules
 * already consume. Returns undefined when the config file omits the field, in
 * which case a module falls back to reading `context.config(...)`.
 */
function buildSecretEncryptionConfig(
  resolved: ResolvedSecretEncryption | undefined,
): SecretEncryptionConfig | undefined {
  if (resolved === undefined) {
    return undefined
  }

  return resolved.previousKey === undefined
    ? { SECRET_ENCRYPTION_KEY: resolved.key }
    : { SECRET_ENCRYPTION_KEY: resolved.key, SECRET_ENCRYPTION_KEY_PREVIOUS: resolved.previousKey }
}

function buildRateLimitConfig(resolved: ResolvedRateLimit | undefined): RateLimitConfig {
  return {
    forms: budget('forms', resolved?.forms),
    auth: budget('auth', resolved?.auth),
    loginAccount: budget('loginAccount', resolved?.loginAccount),
    api: budget('api', resolved?.api),
    oauth: budget('oauth', resolved?.oauth),
  }
}

function budget(
  key: keyof typeof RATE_LIMIT_DEFAULTS,
  input: { readonly limit?: number; readonly windowSeconds?: number } | undefined,
): { readonly limit: number; readonly windowMs: number } {
  const defaults = RATE_LIMIT_DEFAULTS[key]

  return {
    limit: input?.limit ?? defaults.limit,
    windowMs: (input?.windowSeconds ?? defaults.windowSeconds) * 1000,
  }
}
