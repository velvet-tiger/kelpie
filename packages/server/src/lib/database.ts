import { DrizzleQueryError } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/postgres-js'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'

import * as schema from '../schema/index.ts'
import { DEFAULT_DATABASE_POOL } from './databasePool.ts'
import type { DatabasePoolConfig } from './databasePool.ts'
import { AppError, describeThrown } from './errors.ts'
import type { Logger } from './logger.ts'

export type Database = PostgresJsDatabase<typeof schema>

/**
 * SQLSTATE raised by an explicit `ON DELETE RESTRICT`. Postgres uses this rather
 * than 23503 when the constraint itself is what refused.
 */
export const RESTRICT_VIOLATION = '23001'

/** SQLSTATE raised when a reference is violated without an explicit RESTRICT rule. */
export const FOREIGN_KEY_VIOLATION = '23503'

/** SQLSTATE for a unique violation, e.g. two people with one email in a workspace. */
export const UNIQUE_VIOLATION = '23505'

/**
 * SQLSTATE raised for text the database encoding cannot hold. With UTF-8 that
 * is a NUL, which JavaScript strings may carry and Postgres text may not.
 */
export const CHARACTER_NOT_IN_REPERTOIRE = '22021'

/** SQLSTATE raised when Postgres aborts one transaction to break a lock cycle. */
export const DEADLOCK_DETECTED = '40P01'

/** SQLSTATE raised when a transaction cannot be ordered against a concurrent one. */
export const SERIALIZATION_FAILURE = '40001'

/**
 * Reads a field off a driver error. Drizzle wraps driver errors in its own
 * `Failed query` error, so the useful fields live on the cause rather than the
 * top level.
 */
function driverErrorField(error: unknown, field: string): string | undefined {
  const candidates: readonly unknown[] = [error, error instanceof Error ? error.cause : undefined]

  for (const candidate of candidates) {
    if (candidate instanceof Error && field in candidate) {
      const value: unknown = (candidate as unknown as Record<string, unknown>)[field]

      if (typeof value === 'string') {
        return value
      }
    }
  }

  return undefined
}

/**
 * Digs the SQLSTATE out of a thrown value.
 *
 * @returns The five-character SQLSTATE, or undefined if this was not a database error.
 */
export function postgresErrorCode(error: unknown): string | undefined {
  return driverErrorField(error, 'code')
}

/**
 * The constraint a refused write broke, when the database names one.
 *
 * Safe to show a caller: it is a name from the schema, not a value.
 */
export function violatedConstraint(error: unknown): string | undefined {
  return driverErrorField(error, 'constraint_name')
}

/**
 * A failed write as one line that is safe to put in the server log.
 *
 * The message of a query error holds the SQL and its parameters, and the
 * parameters are what a person typed. So this gives the name of the error and
 * only what the database says about the refusal: the SQLSTATE, and the
 * constraint, table and column when it names them. Never the message.
 */
export function describeWriteFailure(error: unknown): string {
  const name = error instanceof Error ? error.name : 'unknown error'
  const facts = [
    ['code', postgresErrorCode(error)],
    ['constraint', driverErrorField(error, 'constraint_name')],
    ['table', driverErrorField(error, 'table_name')],
    ['column', driverErrorField(error, 'column_name')],
  ].flatMap(([label, value]) => (value === undefined ? [] : [`${String(label)}=${value}`]))

  return [name, ...facts].join(' ')
}

/**
 * The frames of a stack, without the message it starts with.
 *
 * Cut at the end of the message rather than kept by the shape of a line: the
 * message runs over several lines, and a cell in it could look like a frame.
 * A stack that does not hold the message gives nothing.
 */
function stackFrames(error: Error): string | undefined {
  const stack = error.stack ?? ''
  const at = stack.indexOf(error.message)
  const frames = at === -1 ? '' : stack.slice(at + error.message.length).trim()

  return frames.length > 0 ? frames : undefined
}

/**
 * A thrown value as log fields that are safe to keep.
 *
 * The message of a query error holds the SQL and its parameters, which are
 * what a person typed, and the first line of its stack repeats that message.
 * So a query error gives what the database says about the refusal and the
 * frames of its stack. Any other error is a defect in the code, and keeps its
 * message and its whole stack, which are the clues to it.
 */
export function faultForLog(error: unknown): { readonly error: string; readonly stack?: string } {
  if (error instanceof DrizzleQueryError || postgresErrorCode(error) !== undefined) {
    const stack = error instanceof Error ? stackFrames(error) : undefined

    return stack === undefined ? { error: describeWriteFailure(error) } : { error: describeWriteFailure(error), stack }
  }

  const stack = error instanceof Error ? error.stack : undefined

  return stack === undefined ? { error: describeThrown(error) } : { error: describeThrown(error), stack }
}

/** What a caller reads when the database refused a character in their request. */
const UNSTORABLE_TEXT_MESSAGE = 'The request holds a character that cannot be stored, such as a NUL'

/**
 * The `422` for a request whose text the database refused, or undefined when
 * the error is anything else.
 *
 * A NUL in a search term or in a text field reaches Postgres as a parameter
 * and is refused there. That is the caller's to correct, so it is not a `500`.
 * The database does not say which parameter held it, so there is no `details`.
 */
export function unstorableTextRefusal(error: unknown): AppError | undefined {
  return postgresErrorCode(error) === CHARACTER_NOT_IN_REPERTOIRE
    ? new AppError('validation_failed', UNSTORABLE_TEXT_MESSAGE)
    : undefined
}

/**
 * The table that still references the row a delete tried to remove.
 *
 * Postgres names the *referencing* table, which is what the API wants in the
 * `details` of the 409: the caller needs to know what to detach, not which
 * constraint object refused.
 *
 * @returns undefined when the error carries no table, which every caller must
 *   tolerate: the 409 is still correct without it.
 */
export function referenceViolationTable(error: unknown): string | undefined {
  return driverErrorField(error, 'table_name')
}

/**
 * True when the database refused a write because another row still references the
 * target. The API renders this as `409` with the referencing types in `details`.
 */
export function isReferenceViolation(error: unknown): boolean {
  const code = postgresErrorCode(error)

  return code === RESTRICT_VIOLATION || code === FOREIGN_KEY_VIOLATION
}

/**
 * True when Postgres aborted the transaction for a reason that running it again
 * can cure: a deadlock it broke, or a serialization conflict. The rollback has
 * already undone the writes, so a retry starts from nothing.
 */
export function isTransientTransactionFailure(error: unknown): boolean {
  const code = postgresErrorCode(error)

  return code === DEADLOCK_DETECTED || code === SERIALIZATION_FAILURE
}

/** Outcome of a connectivity check. Carries the reason instead of throwing. */
export type DatabaseProbe = { readonly reachable: true } | { readonly reachable: false; readonly reason: string }

export interface DatabaseConnection {
  readonly db: Database
  /** Round-trips a trivial query. Used by the health endpoint. */
  readonly probe: () => Promise<DatabaseProbe>
  readonly close: () => Promise<void>
}

/**
 * Opens a lazy Postgres connection pool and wraps it in Drizzle.
 *
 * @param connectionString Validated by the config layer, never read from env here.
 * @param logger Receives server notices. Without this the driver prints them to
 *   stdout as loose objects, which breaks the JSON-lines log contract.
 * @param pool The pool bounds. Only `max` and `idleTimeoutSeconds` apply here;
 *   `jobsMax` belongs to the jobs runtime.
 */
export function connectDatabase(
  connectionString: string,
  logger: Logger,
  pool: DatabasePoolConfig = DEFAULT_DATABASE_POOL,
): DatabaseConnection {
  const client = postgres(connectionString, {
    max: pool.max,
    idle_timeout: pool.idleTimeoutSeconds,
    onnotice: (notice) => {
      logger.debug('postgres notice', { code: notice.code, notice: notice.message })
    },
  })
  const db = drizzle(client, { schema })

  async function probe(): Promise<DatabaseProbe> {
    try {
      await client`select 1`
      return { reachable: true }
    } catch (error: unknown) {
      // A probe reports unreachability; propagating would turn a health check
      // into an outage. The reason is returned so the caller can log it.
      return { reachable: false, reason: describeThrown(error) }
    }
  }

  return {
    db,
    probe,
    close: () => client.end(),
  }
}
