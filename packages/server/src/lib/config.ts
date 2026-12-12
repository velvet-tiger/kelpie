import type { PublicRegion } from '@kelpie/schemas'
import { z } from 'zod'

import { DEFAULT_DATABASE_POOL } from './databasePool.ts'
import type { DatabasePoolConfig } from './databasePool.ts'
import { emailConfigSchema } from './email.ts'
import type { EmailConfig } from './email.ts'
import { describeValidationIssue } from './errors.ts'
// `EmailConfig` is `{ EMAIL_PROVIDER, EMAIL_FROM }`. `EMAIL_PROVIDER` names one
// of the registered senders; `'log'` is always available, other names come
// from provider modules. Provider-specific config (SMTP settings, an API key)
// belongs to the module that reads it through `context.config(...)`.
import type { LoggingDestination } from './logger.ts'
import { rateLimitConfigFrom, rateLimitConfigSchema } from './rateLimit.ts'
import type { RateLimitConfig } from './rateLimit.ts'
import type { SecretEncryptionConfig } from './secrets.ts'

/**
 * The single place the service reads environment variables. Every other module
 * receives configuration as an argument. Nothing defaults silently: a missing or
 * malformed variable stops boot with the full list of problems.
 */

export type Environment = Readonly<Record<string, string | undefined>>

export type RuntimeMode = 'development' | 'test' | 'production'

export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

/** Whether `POST /v1/auth/signup` and external-sign-in provisioning accept a brand-new account. */
export type SignupsMode = 'open' | 'closed'

/**
 * Everything the logger needs to boot: the minimum severity to emit, and the
 * ordered list of destinations each line is written to. Stdout is one such
 * destination; adding a file or a hosted collector means adding an entry to
 * `destinations` and extending `LoggingDestination` in `lib/logger.ts`.
 */
export interface LoggingConfig {
  readonly level: LogLevel
  readonly destinations: readonly LoggingDestination[]
}

export interface KelpieConfig {
  readonly runtimeMode: RuntimeMode
  readonly port: number
  readonly databaseUrl: string
  /**
   * How many connections each pool in a process may hold, and how long an idle
   * one stays open. A small managed database needs these lowered so every
   * process of a deploy fits at once. See `DatabasePoolConfig`.
   */
  readonly databasePool: DatabasePoolConfig
  /**
   * Human-readable name of this deployment ("dev", "demo", "cloud", or
   * whatever the self-hoster picks). Undefined is normal. Exposed to the
   * browser through `GET /v1/public/config` so a non-production UI can name
   * the site it is on. Ignored when `runtimeMode` is `production`.
   */
  readonly siteName: string | undefined
  readonly logging: LoggingConfig
  /**
   * The provider name the module runtime looks up in its registry, and the
   * from address every outgoing message uses. See `lib/email.ts` for the
   * shape and rules; `'log'` is always available, `'smtp'` is registered by
   * the built-in `smtp-email` core module, and other names come from
   * third-party provider modules.
   */
  readonly email: EmailConfig
  /**
   * Path to the deploy-time module override file (`lib/moduleConfig.ts`).
   * Undefined is the ordinary case: no file, so each workspace's own module
   * settings decide.
   */
  readonly moduleConfigPath: string | undefined
  /**
   * Directory holding the built web bundle, served from the same origin as the
   * API (`webBundle.ts`). Undefined is the development case: the Vite dev server
   * builds the pages and proxies the API, so there is no bundle on disk to serve.
   */
  readonly webBundleDirectory: string | undefined
  readonly rateLimit: RateLimitConfig
  /**
   * How many trusted proxies stand in front of the service. Zero means it is
   * reached directly and the socket address is the client. Positive means the
   * client IP is read from `X-Forwarded-For` (`lib/clientIp.ts`).
   */
  readonly trustedProxyHopCount: number
  /**
   * What modules see through `context.config(schema)`. `resolveKelpieConfig`
   * produces this by merging any `env` section in `kelpie.config.ts` over
   * `process.env`, so a key in the config file wins for that key and unset
   * keys pass through. `loadConfig` sets it to the environment it was given,
   * so an old caller keeps the same behaviour.
   */
  readonly env: Environment
  /**
   * The deployment's base URL, source of every emailed link. Optional so an
   * older assembly that omits it from `kelpie.config.ts` still boots: modules
   * that need it fall back to `context.config(appUrlConfigSchema)` when unset.
   * A new assembly declares it as a first-class field.
   */
  readonly appBaseUrl: string | undefined
  /**
   * The key(s) that seal stored secrets. Optional for the same reason
   * `appBaseUrl` is: modules that need it fall back to
   * `context.config(secretEncryptionConfigSchema)`. The base assembly declares
   * it, so both webhooks and agent-tasks receive it through `services`.
   */
  readonly secretEncryption: SecretEncryptionConfig | undefined
  /**
   * Whether the instance accepts a brand-new account, through password signup
   * or external-sign-in provisioning. Defaults to `'open'`, so a self-hoster
   * who never sets `SIGNUPS` sees no change in behaviour. Joining an existing
   * workspace via invite, and workspace creation by an already-verified
   * account, are unaffected either way.
   */
  readonly signups: SignupsMode
  /**
   * Origins a multi-region assembly advertises on signed-out pages. Empty
   * (the default) hides the switcher. Two or more draws it. Exposed through
   * `GET /v1/public/config`.
   */
  readonly regions: readonly PublicRegion[]
}

/** Thrown at boot when the environment cannot produce a valid configuration. */
export class ConfigurationError extends Error {
  readonly problems: readonly string[]

  constructor(problems: readonly string[]) {
    super(`Invalid environment configuration:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`)
    this.name = 'ConfigurationError'
    this.problems = problems
  }
}

function isPostgresUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value)
    return protocol === 'postgres:' || protocol === 'postgresql:'
  } catch {
    return false
  }
}

const environmentSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']),
  PORT: z.coerce.number().int().positive().max(65535),
  DATABASE_URL: z
    .string()
    .refine(isPostgresUrl, { message: 'must be a postgres:// or postgresql:// connection string' }),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']),
  KELPIE_MODULE_CONFIG_PATH: z.string().min(1).optional(),
  KELPIE_SITE_NAME: z.string().min(1).optional(),
  WEB_BUNDLE_DIR: z.string().min(1).optional(),
  TRUSTED_PROXY_HOP_COUNT: z.coerce.number().int().nonnegative().default(0),
  DATABASE_POOL_MAX: z.coerce.number().int().positive().default(DEFAULT_DATABASE_POOL.max),
  DATABASE_IDLE_TIMEOUT_SECONDS: z.coerce.number().int().positive().default(DEFAULT_DATABASE_POOL.idleTimeoutSeconds),
  JOBS_POOL_MAX: z.coerce.number().int().positive().default(DEFAULT_DATABASE_POOL.jobsMax),
  SIGNUPS: z.enum(['open', 'closed']).default('open'),
  ...rateLimitConfigSchema.shape,
})

/**
 * Parses an environment into a validated config.
 *
 * The email variables are parsed separately so a caller sees every missing
 * variable at once, rather than one at a time.
 *
 * @param environment Raw variables, normally `process.env`.
 * @throws ConfigurationError listing every invalid or missing variable.
 */
export function loadConfig(environment: Environment): KelpieConfig {
  const environmentResult = environmentSchema.safeParse(environment)
  const emailResult = emailConfigSchema.safeParse(environment)

  if (!environmentResult.success || !emailResult.success) {
    const problems = [
      ...(environmentResult.success ? [] : environmentResult.error.issues.map(describeValidationIssue)),
      ...(emailResult.success ? [] : emailResult.error.issues.map(describeValidationIssue)),
    ]

    throw new ConfigurationError(problems)
  }

  return {
    runtimeMode: environmentResult.data.NODE_ENV,
    port: environmentResult.data.PORT,
    databaseUrl: environmentResult.data.DATABASE_URL,
    databasePool: {
      max: environmentResult.data.DATABASE_POOL_MAX,
      idleTimeoutSeconds: environmentResult.data.DATABASE_IDLE_TIMEOUT_SECONDS,
      jobsMax: environmentResult.data.JOBS_POOL_MAX,
    },
    logging: {
      level: environmentResult.data.LOG_LEVEL,
      destinations: [{ kind: 'stdout' }],
    },
    email: emailResult.data,
    moduleConfigPath: environmentResult.data.KELPIE_MODULE_CONFIG_PATH,
    siteName: environmentResult.data.KELPIE_SITE_NAME,
    webBundleDirectory: environmentResult.data.WEB_BUNDLE_DIR,
    rateLimit: rateLimitConfigFrom(environmentResult.data),
    trustedProxyHopCount: environmentResult.data.TRUSTED_PROXY_HOP_COUNT,
    env: environment,
    appBaseUrl: undefined,
    secretEncryption: undefined,
    signups: environmentResult.data.SIGNUPS,
    regions: [],
  }
}
