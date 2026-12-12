import { randomUUID } from 'node:crypto'

import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'

import { createJobsRuntime } from '../runtime/jobs.ts'
import { connectTestDatabase, testDatabaseUrl } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { connectDatabase } from './database.ts'
import { createCaptureTransport, createLogger } from './logger.ts'

/**
 * The pool bounds against a real Postgres. Each pool under test connects with
 * its own `application_name`, so the count in `pg_stat_activity` is its own
 * connections and nothing else in the test database.
 */

const connectionString = testDatabaseUrl(process.env)
const silentLogger = createLogger({ level: 'error', transports: [createCaptureTransport(() => undefined)] })

/** The test database's URL with a fresh `application_name`, and that name. */
function labelledUrl(base: string, prefix: string): { readonly url: string; readonly name: string } {
  const name = `${prefix}_${randomUUID().slice(0, 8)}`
  const url = new URL(base)
  url.searchParams.set('application_name', name)

  return { url: url.toString(), name }
}

async function sleep(milliseconds: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, milliseconds))
}

describe.skipIf(connectionString === undefined)('database pool bounds', () => {
  let observer: TestDatabase

  beforeAll(async () => {
    if (connectionString === undefined) {
      throw new Error('unreachable: the suite is skipped without a connection string')
    }
    observer = await connectTestDatabase(connectionString)
  })

  afterAll(async () => {
    await observer.close()
  })

  async function connectionsNamed(name: string): Promise<number> {
    const rows = await observer.db.execute(
      sql`select count(*)::int as count from pg_stat_activity where application_name = ${name}`,
    )
    const [row] = z.array(z.object({ count: z.number() })).parse(rows)

    return row?.count ?? 0
  }

  /** Runs `work` while sampling the named connections, and returns the highest count seen. */
  async function peakConnectionsDuring(name: string, work: Promise<unknown>): Promise<number> {
    let peak = 0
    let finished = false
    const sampling = (async (): Promise<void> => {
      while (!finished) {
        peak = Math.max(peak, await connectionsNamed(name))
        await sleep(20)
      }
    })()

    try {
      await work
    } finally {
      finished = true
      await sampling
    }

    return Math.max(peak, await connectionsNamed(name))
  }

  it('opens no more than max connections for core queries, and closes them when idle', async () => {
    if (connectionString === undefined) {
      throw new Error('unreachable: the suite is skipped without a connection string')
    }
    const { url, name } = labelledUrl(connectionString, 'pool_core')
    const connection = connectDatabase(url, silentLogger, { max: 2, idleTimeoutSeconds: 1, jobsMax: 10 })

    try {
      const queries = Array.from({ length: 8 }, () => connection.db.execute(sql`select pg_sleep(0.2)`))
      const peak = await peakConnectionsDuring(name, Promise.all(queries))

      expect(peak).toBe(2)

      // postgres.js checks idle connections on a timer, so allow a margin past the 1 s.
      await sleep(2_500)
      expect(await connectionsNamed(name)).toBe(0)
    } finally {
      await connection.close()
    }
  })

  it('opens no more than poolMax connections for the job queue, plus the LISTEN connection', async () => {
    if (connectionString === undefined) {
      throw new Error('unreachable: the suite is skipped without a connection string')
    }
    const { url, name } = labelledUrl(connectionString, 'pool_jobs')
    const runtime = createJobsRuntime({
      connectionString: url,
      logger: silentLogger,
      poolMax: 1,
      pollingIntervalSeconds: 0.5,
      superviseIntervalSeconds: 1,
    })
    for (const index of [1, 2, 3, 4]) {
      runtime.registry.define({
        name: `pool-bounds.queue-${index}`,
        schema: z.object({}).strict(),
        handler: async () => undefined,
      })
    }

    try {
      const peak = await peakConnectionsDuring(
        name,
        (async (): Promise<void> => {
          await runtime.start()
          await runtime.startWorking()
          // Four queues polling every half second, and a supervision pass every second.
          await sleep(2_500)
        })(),
      )

      expect(peak).toBeGreaterThanOrEqual(1)
      expect(peak).toBeLessThanOrEqual(2)
    } finally {
      await runtime.stop()
    }
  })
})
