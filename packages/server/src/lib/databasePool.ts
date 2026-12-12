/**
 * How many database connections one process may hold.
 *
 * A process holds two pools: postgres.js for core's queries, and pg-boss's own
 * `pg` pool for jobs. A small managed database (a 1 GiB plan allows about 22
 * connections) must fit every process of a deploy at once, and during a rolling
 * deploy that is the old processes and the new ones together. So both pools
 * are bounded, and idle connections close.
 */
export interface DatabasePoolConfig {
  /** The most connections the postgres.js pool opens. */
  readonly max: number
  /** Seconds an idle postgres.js connection stays open before it closes. */
  readonly idleTimeoutSeconds: number
  /** The most connections pg-boss's pool opens. Its LISTEN connection is extra. */
  readonly jobsMax: number
}

/**
 * The pool sizes an assembly gets when it sets none. `max` and `jobsMax` are
 * each driver's own default. Idle connections close after 30 seconds, so a
 * burst does not hold its connections after it ends.
 */
export const DEFAULT_DATABASE_POOL: DatabasePoolConfig = {
  max: 10,
  idleTimeoutSeconds: 30,
  jobsMax: 10,
}
