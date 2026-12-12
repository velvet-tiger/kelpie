import { describe, expect, it } from 'vitest'

import { ConfigurationError, loadConfig } from './config.ts'

const validEnvironment = {
  NODE_ENV: 'development',
  PORT: '3000',
  DATABASE_URL: 'postgres://kelpie:kelpie@localhost:5432/kelpie_dev',
  LOG_LEVEL: 'debug',
  EMAIL_PROVIDER: 'log',
  EMAIL_FROM: 'kelpie@example.com',
}

describe('loadConfig', () => {
  it('parses a complete environment', () => {
    expect(loadConfig(validEnvironment)).toEqual({
      runtimeMode: 'development',
      port: 3000,
      databaseUrl: 'postgres://kelpie:kelpie@localhost:5432/kelpie_dev',
      databasePool: { max: 10, idleTimeoutSeconds: 30, jobsMax: 10 },
      logging: {
        level: 'debug',
        destinations: [{ kind: 'stdout' }],
      },
      email: { EMAIL_PROVIDER: 'log', EMAIL_FROM: 'kelpie@example.com' },
      rateLimit: {
        forms: { limit: 20, windowMs: 60_000 },
        auth: { limit: 10, windowMs: 60_000 },
        loginAccount: { limit: 10, windowMs: 900_000 },
        api: { limit: 600, windowMs: 60_000 },
        oauth: { limit: 60, windowMs: 60_000 },
      },
      trustedProxyHopCount: 0,
      signups: 'open',
      env: validEnvironment,
      appBaseUrl: undefined,
      secretEncryption: undefined,
      moduleConfigPath: undefined,
      siteName: undefined,
      webBundleDirectory: undefined,
      regions: [],
    })
  })

  it('reads the pool settings', () => {
    const config = loadConfig({
      ...validEnvironment,
      DATABASE_POOL_MAX: '3',
      DATABASE_IDLE_TIMEOUT_SECONDS: '15',
      JOBS_POOL_MAX: '2',
    })

    expect(config.databasePool).toEqual({ max: 3, idleTimeoutSeconds: 15, jobsMax: 2 })
  })

  it.each([
    ['DATABASE_POOL_MAX', '0'],
    ['DATABASE_IDLE_TIMEOUT_SECONDS', '-5'],
    ['JOBS_POOL_MAX', '1.5'],
    ['JOBS_POOL_MAX', 'many'],
  ])('refuses %s=%s rather than falling back', (key, value) => {
    expect(() => loadConfig({ ...validEnvironment, [key]: value })).toThrow(new RegExp(key))
  })

  it('defaults signups to open when SIGNUPS is unset', () => {
    expect(loadConfig(validEnvironment).signups).toBe('open')
  })

  it('parses SIGNUPS=closed', () => {
    expect(loadConfig({ ...validEnvironment, SIGNUPS: 'closed' }).signups).toBe('closed')
  })

  it('rejects an unknown SIGNUPS value rather than falling back', () => {
    expect(() => loadConfig({ ...validEnvironment, SIGNUPS: 'invite' })).toThrow(ConfigurationError)
  })

  it('reports every missing variable at once', () => {
    let thrown: unknown

    try {
      loadConfig({})
    } catch (error: unknown) {
      thrown = error
    }

    expect(thrown).toBeInstanceOf(ConfigurationError)
    if (!(thrown instanceof ConfigurationError)) {
      throw thrown
    }

    const problems = thrown.problems.join('\n')
    expect(problems).toContain('NODE_ENV')
    expect(problems).toContain('PORT')
    expect(problems).toContain('DATABASE_URL')
    expect(problems).toContain('LOG_LEVEL')
    expect(problems).toContain('EMAIL_PROVIDER')
    expect(problems).toContain('EMAIL_FROM')
  })

  it('accepts EMAIL_FROM with a display name', () => {
    const config = loadConfig({ ...validEnvironment, EMAIL_FROM: 'Kelpie <kelpie@example.com>' })

    expect(config.email.EMAIL_FROM).toBe('Kelpie <kelpie@example.com>')
  })

  it('stops with an error that names EMAIL_FROM when it is not an address', () => {
    expect(() => loadConfig({ ...validEnvironment, EMAIL_FROM: 'the sales team' })).toThrow(
      'EMAIL_FROM: must be an email address (kelpie@example.com) or a name and an address (Kelpie <kelpie@example.com>)',
    )
    expect(() => loadConfig({ ...validEnvironment, EMAIL_FROM: 'the sales team' })).toThrow(ConfigurationError)
  })

  it('rejects a non-postgres database url', () => {
    expect(() => loadConfig({ ...validEnvironment, DATABASE_URL: 'mysql://localhost/kelpie' })).toThrow(
      ConfigurationError,
    )
  })

  it('rejects a port that is not a number', () => {
    expect(() => loadConfig({ ...validEnvironment, PORT: 'http' })).toThrow(ConfigurationError)
  })

  it('rejects an unknown log level rather than falling back', () => {
    expect(() => loadConfig({ ...validEnvironment, LOG_LEVEL: 'verbose' })).toThrow(ConfigurationError)
  })
})
