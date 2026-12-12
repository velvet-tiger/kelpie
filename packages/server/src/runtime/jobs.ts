import { sql } from 'drizzle-orm'
import { PgBoss, fromDrizzle } from 'pg-boss'
import type { GroupOptions, JobWithMetadata } from 'pg-boss'

import { DEFAULT_DATABASE_POOL } from '../lib/databasePool.ts'
import { describeThrown } from '../lib/errors.ts'
import type { Logger } from '../lib/logger.ts'
import type {
  DeadLetterContext,
  EnqueueOptions,
  JobContext,
  JobDefinition,
  JobDefaults,
  JobGroup,
  JobHandle,
  JobRegistry,
} from '../lib/jobs.ts'
import { deadLetterQueueName } from '../lib/jobs.ts'
import type { Transaction } from './transaction.ts'

/**
 * The pg-boss provider that binds the job port defined in `lib/jobs.ts` to a
 * real Postgres-backed queue.
 *
 * Two phases:
 *
 * 1. Registration, at boot. Modules call `context.jobs.define(...)` during
 *    `register`. The registry records the definition (fails boot on a
 *    duplicate name) and returns the handle. Nothing touches the database
 *    yet.
 * 2. `start()`, from the entry point. Opens the pg-boss instance, primes the
 *    queue cache, and calls `createQueue` for every registered handle plus
 *    its dead-letter queue, then `updateQueue` with the definition's
 *    settings. `create_queue` does nothing for a queue that exists, so
 *    without the update a queue would keep the retry and expiry settings of
 *    the release that first made it. Safe to run on every boot.
 *
 * The API and the worker both call `start()`: the API needs a boss instance
 * to insert jobs on request-scoped transactions; the worker adds a
 * `startWorking()` step that runs `work()` per handle and starts
 * supervision.
 *
 * Supervision is pg-boss's `supervise()` pass. It fails an `active` job that
 * is past its `expireInSeconds`, which puts the job back to `retry` (or to
 * the dead-letter queue when no retry remains), and it deletes old finished
 * jobs. A live worker fails its own slow handler, so the pass matters for
 * the job a worker held when it died (out of memory, SIGKILL, a lost
 * machine): nothing else ever releases that row.
 *
 * It runs in the process that works jobs, not in every process that opens a
 * boss instance, so an API started with `--no-worker` adds no maintenance
 * load and the open-source container (worker inline) still gets it. pg-boss
 * only starts its own supervisor from a constructor option, and the instance
 * is built in `start()` before the runtime knows if it will work jobs.
 * Thus the instance keeps `supervise: false` and `startWorking()` calls the
 * public `supervise()` on a timer, which pg-boss supports for that case.
 *
 * More than one worker can run it. Each pass claims a queue with one
 * `UPDATE pgboss.queue SET monitor_claim_on = now() WHERE ... > interval`
 * (`maintain_on` for deletion), so only one process per interval gets the
 * queue, and the expiry statement takes `pg_advisory_xact_lock` and moves
 * rows with one `DELETE ... RETURNING`, so two passes cannot retry the same
 * job twice.
 *
 * A job with no retry left goes to its dead-letter queue, from a handler
 * that threw and from the supervision pass alike. For a definition with
 * `onDeadLetter`, `startWorking()` also works that dead-letter queue and
 * gives each job in it to the function. The supervision pass runs no handler,
 * so this is the only code that sees a job whose worker died on the last run.
 * A dead-letter queue is made with no NOTIFY, so the poll finds its jobs.
 */

/**
 * The pg-boss schema name. Fixed here rather than configurable per assembly:
 * self-hosters run one Postgres per Kelpie install and would gain nothing
 * from renaming the schema.
 */
const PGBOSS_SCHEMA = 'pgboss'

const DEFAULT_LOCAL_CONCURRENCY = 5

/** pg-boss's own default for `superviseIntervalSeconds` and `monitorIntervalSeconds`. */
const DEFAULT_SUPERVISE_INTERVAL_SECONDS = 60

interface RegisteredJob<Data> {
  readonly definition: JobDefinition<Data>
  readonly handle: JobHandle<Data>
}

export interface JobsRuntimeOptions {
  readonly connectionString: string
  readonly logger: Logger
  /**
   * The most connections pg-boss's own pool opens, in this process. The
   * LISTEN connection of a working process is one more. Default 10, pg-boss's
   * own. A small managed database needs it lower (`DatabasePoolConfig`).
   */
  readonly poolMax?: number
  /**
   * Polling floor. LISTEN/NOTIFY wakes a worker immediately when a job is
   * inserted via `send()`, but pg-boss's own retry re-insert (inside
   * `fail()`) never notifies, so a retried job is only ever picked up by
   * this poll — as is a fresh job if the listener never opened. Also used
   * as pg-boss's `notifyPollingIntervalSeconds`, so NOTIFY-active queues
   * poll no slower than this either. Default 2s in production; tests pass
   * a shorter value so a retry runs within the test's own budget.
   */
  readonly pollingIntervalSeconds?: number
  /**
   * How many workers the runtime spins up per handle when a definition does
   * not override `defaults.localConcurrency`. Matches pg-boss's default.
   */
  readonly defaultLocalConcurrency?: number
  /**
   * How often a working process runs a supervision pass, and the shortest
   * time between two expiry checks of one queue across all processes
   * (pg-boss's `monitorIntervalSeconds`). A job on a dead worker is retried
   * at most about two intervals after its `expireInSeconds` ends. Default
   * 60s, pg-boss's own; pg-boss refuses less than 1. Tests pass 1.
   */
  readonly superviseIntervalSeconds?: number
}

export interface JobsRuntime {
  /** The port modules bind to at register time. */
  readonly registry: JobRegistry
  /** True once `register` has been called with this name. Used by tests. */
  hasHandle(name: string): boolean
  /**
   * Applies pg-boss's own schema migration. Idempotent: safe to run on every
   * boot. Uses a throwaway `PgBoss` in `migrate: true, createSchema: true`
   * mode, matching the release-command flow the cloud runs.
   */
  migrate(): Promise<void>
  /**
   * Opens the persistent pg-boss instance and declares every registered
   * queue plus its dead-letter counterpart. Must run before `enqueueOnTx`
   * or `startWorking`. `migrate: false` here: `migrate()` above owns that
   * step, so instances never race the migration.
   */
  start(): Promise<void>
  /**
   * Starts the `work()` loop for every registered handle, and the
   * supervision timer that retries a job left `active` by a dead worker.
   * The worker entry point calls this; the API calls it too unless
   * `--no-worker` is set. Handler errors are logged and rethrown so pg-boss
   * retries or dead-letters the job.
   */
  startWorking(): Promise<void>
  /**
   * Enqueues a job on the caller's transaction via `fromDrizzle(tx, sql)`.
   * The insert commits with the surrounding write; a rollback discards it.
   * Rejects when no `handle` was registered for `name` (this would be a
   * boot-time bug, not a runtime one).
   */
  enqueueOnTx<Data>(
    tx: Transaction,
    handle: JobHandle<Data>,
    data: Data,
    options?: EnqueueOptions,
  ): Promise<string | null>
  /**
   * Drains in-flight work and closes the pg-boss instance. Supervision
   * stops first and a pass in flight is awaited; `offWork({wait: true})`
   * awaits every handler mid-flight; `boss.stop` then tears down the
   * connection pool.
   */
  stop(): Promise<void>
}

/**
 * The queue-level settings of a definition, with pg-boss's own default in
 * every place the definition gives none.
 *
 * Every setting has a value, so the `updateQueue` at boot puts back the
 * default when a release removes a setting a former release set. An absent
 * key would leave the old value: pg-boss's update keeps a column it is not
 * given.
 */
export function queueSettingsFor(defaults: JobDefaults | undefined): QueueSettings {
  return {
    retryLimit: defaults?.retryLimit ?? PGBOSS_DEFAULT_RETRY_LIMIT,
    retryDelay: defaults?.retryDelay ?? 0,
    retryBackoff: defaults?.retryBackoff ?? false,
    retryDelayMax: defaults?.retryDelayMax ?? null,
    expireInSeconds: defaults?.expireInSeconds ?? PGBOSS_DEFAULT_EXPIRE_SECONDS,
  }
}

/** The settings `ensureQueuesFor` writes to a queue row. `retryDelayMax` null is no cap. */
export interface QueueSettings {
  readonly retryLimit: number
  readonly retryDelay: number
  readonly retryBackoff: boolean
  readonly retryDelayMax: number | null
  readonly expireInSeconds: number
}

/** pg-boss's `QUEUE_DEFAULTS` (`plans.js`), for a definition that sets none. */
const PGBOSS_DEFAULT_RETRY_LIMIT = 2
const PGBOSS_DEFAULT_EXPIRE_SECONDS = 15 * 60

/** The port's group as pg-boss takes it, with no `tier: undefined` key. */
function toGroupOptions(group: JobGroup): GroupOptions {
  return group.tier === undefined ? { id: group.id } : { id: group.id, tier: group.tier }
}

export function createJobsRuntime(options: JobsRuntimeOptions): JobsRuntime {
  const registered = new Map<string, RegisteredJob<unknown>>()
  // Tracks which handles have had `createQueue` run and which have had
  // `work()` called, so a runtime that registers a fresh handle after
  // `start()` (a test that adds one mid-suite) still gets its queue built
  // and its worker started without redoing the ones already up.
  const queuesCreated = new Set<string>()
  const workersStarted = new Set<string>()
  let boss: PgBoss | undefined
  const poolMax = options.poolMax ?? DEFAULT_DATABASE_POOL.jobsMax
  const superviseIntervalSeconds =
    options.superviseIntervalSeconds ?? DEFAULT_SUPERVISE_INTERVAL_SECONDS
  let superviseTimer: ReturnType<typeof setInterval> | undefined
  // The pass in flight, if any. `stop()` awaits it so the pool never closes
  // under a running statement, and the timer skips a tick while it is set.
  let supervising: Promise<void> | undefined
  // Fired by `stop()` before it waits for the handlers in flight. Replaced
  // after a stop, so a runtime started again hands out a fresh one.
  let shuttingDown = new AbortController()

  function requireBoss(): PgBoss {
    if (boss === undefined) {
      throw new Error('jobs runtime used before start(): call jobs.start() at boot')
    }
    return boss
  }

  const registry: JobRegistry = {
    define<Data>(definition: JobDefinition<Data>): JobHandle<Data> {
      if (registered.has(definition.name)) {
        throw new Error(`job "${definition.name}" is defined twice`)
      }

      const handle: JobHandle<Data> = { name: definition.name }
      registered.set(definition.name, {
        definition: definition as JobDefinition<unknown>,
        handle: handle as JobHandle<unknown>,
      })

      return handle
    },
  }

  async function migrate(): Promise<void> {
    // A throwaway instance in migrate/createSchema mode. Cheaper than
    // vendoring the SQL: pg-boss owns its schema, and `getConstructionPlans`
    // / `getMigrationPlans` produce statements we would just execute in the
    // same order the library does itself. `supervise: false, schedule: false`
    // keeps the instance from spawning any background work while it lives.
    const migrator = new PgBoss({
      connectionString: options.connectionString,
      max: poolMax,
      schema: PGBOSS_SCHEMA,
      migrate: true,
      createSchema: true,
      supervise: false,
      schedule: false,
    })

    try {
      await migrator.start()
    } finally {
      await migrator.stop({ graceful: false, close: true, timeout: 5_000 })
    }
  }

  async function ensureQueuesFor(instance: PgBoss): Promise<void> {
    for (const { definition } of registered.values()) {
      if (queuesCreated.has(definition.name)) {
        continue
      }

      const deadLetter = deadLetterQueueName(definition.name)
      const settings = queueSettingsFor(definition.defaults)

      // Dead letter queue must exist before the main queue references it.
      await instance.createQueue(deadLetter, {
        policy: 'standard',
        notify: false,
      })

      const { retryDelayMax, ...uncapped } = settings

      await instance.createQueue(definition.name, {
        policy: 'standard',
        deadLetter,
        notify: true,
        ...uncapped,
        ...(retryDelayMax === null ? {} : { retryDelayMax }),
      })

      // `createQueue` leaves an existing queue as it was. This brings its
      // settings to what this release defines, every boot.
      await instance.updateQueue(definition.name, { deadLetter, notify: true, ...settings })

      queuesCreated.add(definition.name)
    }
  }

  async function start(): Promise<void> {
    if (boss === undefined) {
      const instance = new PgBoss({
        connectionString: options.connectionString,
        max: poolMax,
        schema: PGBOSS_SCHEMA,
        migrate: false,
        createSchema: false,
        // Not pg-boss's own supervisor: `startWorking()` runs the pass, so
        // only a process that works jobs supervises. See the note at the top.
        supervise: false,
        schedule: false,
        monitorIntervalSeconds: superviseIntervalSeconds,
        useListenNotify: true,
      })

      instance.on('error', (error: unknown) => {
        options.logger.error('pg-boss error', { error: describeThrown(error) })
      })

      await instance.start()
      boss = instance
    }

    await ensureQueuesFor(boss)
  }

  async function supervise(instance: PgBoss): Promise<void> {
    try {
      await instance.supervise()
    } catch (error: unknown) {
      options.logger.error('job supervision failed', { error: describeThrown(error) })
    }
  }

  function startSupervising(instance: PgBoss): void {
    if (superviseTimer !== undefined) {
      return
    }

    superviseTimer = setInterval(() => {
      if (supervising !== undefined) {
        return
      }

      supervising = supervise(instance).finally(() => {
        supervising = undefined
      })
    }, superviseIntervalSeconds * 1000)
  }

  async function startWorking(): Promise<void> {
    const instance = requireBoss()
    const pollingIntervalSeconds = options.pollingIntervalSeconds ?? 2
    const defaultLocalConcurrency = options.defaultLocalConcurrency ?? DEFAULT_LOCAL_CONCURRENCY

    for (const { definition } of registered.values()) {
      if (workersStarted.has(definition.name)) {
        continue
      }

      const localConcurrency = definition.defaults?.localConcurrency ?? defaultLocalConcurrency
      const groupConcurrency = definition.defaults?.groupConcurrency

      await instance.work(
        definition.name,
        {
          batchSize: 1,
          localConcurrency,
          // pg-boss's global group limit, not `localGroupConcurrency`: see
          // `JobDefaults.groupConcurrency` for why.
          ...(groupConcurrency === undefined ? {} : { groupConcurrency }),
          pollingIntervalSeconds,
          notifyPollingIntervalSeconds: pollingIntervalSeconds,
          // For `retryCount` and `retryLimit`, which say if this run is the
          // last one. See `lastAttempt` below.
          includeMetadata: true,
        },
        async (batch: JobWithMetadata<unknown>[]) => {
          const job = batch[0]
          if (job === undefined) {
            return
          }

          const parsed = definition.schema.safeParse(job.data)

          if (!parsed.success) {
            options.logger.error('job payload rejected by schema', {
              job: definition.name,
              id: job.id,
              issues: parsed.error.issues,
            })
            throw new Error(
              `job "${definition.name}" payload does not match its schema: ${parsed.error.issues
                .map((issue) => issue.message)
                .join('; ')}`,
            )
          }

          const jobLogger = options.logger.child({ job: definition.name, jobId: job.id })
          const context: JobContext<unknown> = {
            id: job.id,
            data: parsed.data,
            log: jobLogger,
            signal: job.signal,
            shutdown: shuttingDown.signal,
            // pg-boss counts a retry when it fetches the job for it: the first
            // run has `retryCount` 0. When the handler fails, pg-boss retries
            // only while `retryCount < retryLimit`.
            lastAttempt: job.retryCount >= job.retryLimit,
            attempt: job.retryCount + 1,
          }

          try {
            await definition.handler(context)
          } catch (error: unknown) {
            jobLogger.error('job handler failed', { error: describeThrown(error) })
            throw error
          }
        },
      )

      workersStarted.add(definition.name)

      const { onDeadLetter } = definition

      if (onDeadLetter === undefined) {
        continue
      }

      const deadLetter = deadLetterQueueName(definition.name)

      await instance.work(
        deadLetter,
        { batchSize: 1, localConcurrency: 1, pollingIntervalSeconds },
        async (batch) => {
          const job = batch[0]
          if (job === undefined) {
            return
          }

          const jobLogger = options.logger.child({ job: deadLetter, jobId: job.id })
          const parsed = definition.schema.safeParse(job.data)

          // The usual reason this job is here. A retry cannot change the
          // payload, so the job completes.
          if (!parsed.success) {
            jobLogger.error('dead-letter job payload rejected by schema', {
              issues: parsed.error.issues,
            })
            return
          }

          const context: DeadLetterContext<unknown> = { id: job.id, data: parsed.data, log: jobLogger }

          try {
            await onDeadLetter(context)
          } catch (error: unknown) {
            jobLogger.error('dead-letter handler failed', { error: describeThrown(error) })
            throw error
          }
        },
      )

      workersStarted.add(deadLetter)
    }

    startSupervising(instance)
  }

  async function enqueueOnTx<Data>(
    tx: Transaction,
    handle: JobHandle<Data>,
    data: Data,
    enqueueOptions: EnqueueOptions = {},
  ): Promise<string | null> {
    const instance = requireBoss()
    const entry = registered.get(handle.name)

    if (entry === undefined) {
      throw new Error(`enqueue for unregistered job "${handle.name}"`)
    }

    return instance.send(
      handle.name,
      data as object,
      {
        db: fromDrizzle(tx, sql),
        ...(enqueueOptions.retryLimit === undefined ? {} : { retryLimit: enqueueOptions.retryLimit }),
        ...(enqueueOptions.retryBackoff === undefined
          ? {}
          : { retryBackoff: enqueueOptions.retryBackoff }),
        ...(enqueueOptions.singletonKey === undefined
          ? {}
          : { singletonKey: enqueueOptions.singletonKey }),
        ...(enqueueOptions.startAfter === undefined ? {} : { startAfter: enqueueOptions.startAfter }),
        ...(enqueueOptions.group === undefined ? {} : { group: toGroupOptions(enqueueOptions.group) }),
      },
    )
  }

  async function stop(): Promise<void> {
    const instance = boss
    if (instance === undefined) {
      return
    }

    if (superviseTimer !== undefined) {
      clearInterval(superviseTimer)
      superviseTimer = undefined
    }

    // Every queue stops fetching before any handler is waited on. pg-boss's
    // `offWork` marks its workers stopping before its first await, so starting
    // every call first means no queue fetches while another drains. Otherwise
    // a queue still fetching picks up the continuation a paused handler just
    // queued, only for it to pause again.
    const draining = [...workersStarted].map(async (name) => {
      try {
        await instance.offWork(name, { wait: true })
      } catch (error: unknown) {
        options.logger.error('offWork failed', {
          job: name,
          error: describeThrown(error),
        })
      }
    })

    // After the workers are told to stop, so a supervise pass in flight does
    // not hold the fetching open while it finishes.
    await supervising

    // Before the wait, so a long handler stops at its next safe point.
    shuttingDown.abort()
    await Promise.all(draining)
    workersStarted.clear()

    await instance.stop({ graceful: true, close: true, timeout: 30_000 })
    boss = undefined
    queuesCreated.clear()
    shuttingDown = new AbortController()
  }

  return {
    registry,
    hasHandle: (name) => registered.has(name),
    migrate,
    start,
    startWorking,
    enqueueOnTx,
    stop,
  }
}
