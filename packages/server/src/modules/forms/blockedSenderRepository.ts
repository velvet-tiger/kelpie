import { and, eq } from 'drizzle-orm'

import { keysetCondition, orderByWindow, textSort, timestampSort } from '../../lib/pagination.ts'
import type { ListWindow, SortableFields } from '../../lib/pagination.ts'
import type { Queryable } from '../../runtime/transaction.ts'
import { formBlockedSenders } from './schema.ts'

/**
 * Reads and writes of `form_blocked_senders`, the per-workspace block list for
 * public form submits. Every address here is already normalised: callers
 * normalise before they read or write.
 */

export type BlockedSenderRecord = typeof formBlockedSenders.$inferSelect
export type BlockedSenderColumns = typeof formBlockedSenders.$inferInsert

export const BLOCKED_SENDER_SORTS: SortableFields<BlockedSenderRecord> = {
  created_at: timestampSort(formBlockedSenders.createdAt, (row) => row.createdAt),
  email: textSort(formBlockedSenders.email, (row) => row.email),
}

export const DEFAULT_BLOCKED_SENDER_SORT = '-created_at'

/** @returns Up to `window.fetchLimit` rows: one more than the page, so the caller can tell there is a next one. */
export function listBlockedSenders(
  db: Queryable,
  workspaceId: string,
  window: ListWindow<BlockedSenderRecord>,
): Promise<BlockedSenderRecord[]> {
  return db
    .select()
    .from(formBlockedSenders)
    .where(
      and(
        eq(formBlockedSenders.workspaceId, workspaceId),
        keysetCondition(window, formBlockedSenders.id),
      ),
    )
    .orderBy(...orderByWindow(window, formBlockedSenders.id))
    .limit(window.fetchLimit)
}

export async function findBlockedSenderByEmail(
  db: Queryable,
  workspaceId: string,
  email: string,
): Promise<BlockedSenderRecord | undefined> {
  const [found] = await db
    .select()
    .from(formBlockedSenders)
    .where(and(eq(formBlockedSenders.workspaceId, workspaceId), eq(formBlockedSenders.email, email)))
    .limit(1)

  return found
}

/**
 * Adds an address, unless the workspace already blocks it.
 *
 * The unique index on `(workspace_id, email)` decides, so two members blocking
 * the same address at once both end with the one row.
 *
 * @returns The row that blocks the address, and whether this call inserted it.
 */
export async function insertBlockedSenderIfAbsent(
  db: Queryable,
  values: BlockedSenderColumns,
): Promise<{ readonly record: BlockedSenderRecord; readonly created: boolean }> {
  const [created] = await db
    .insert(formBlockedSenders)
    .values(values)
    .onConflictDoNothing({ target: [formBlockedSenders.workspaceId, formBlockedSenders.email] })
    .returning()

  if (created !== undefined) {
    return { record: created, created: true }
  }

  const existing = await findBlockedSenderByEmail(db, values.workspaceId, values.email)

  if (existing === undefined) {
    throw new Error(`Blocked sender for workspace ${values.workspaceId} conflicted and then disappeared`)
  }

  return { record: existing, created: false }
}

/** @returns How many rows went: 0 when the id is not one of this workspace's. */
export async function deleteBlockedSender(
  db: Queryable,
  workspaceId: string,
  id: string,
): Promise<number> {
  const deleted = await db
    .delete(formBlockedSenders)
    .where(and(eq(formBlockedSenders.workspaceId, workspaceId), eq(formBlockedSenders.id, id)))
    .returning({ id: formBlockedSenders.id })

  return deleted.length
}
