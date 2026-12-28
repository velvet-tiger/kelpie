import { z } from 'zod'

import { MEMBER_ROLES } from './values.ts'
import type { MemberRole } from './values.ts'
import { idSchema, timestampSchema } from './wire.ts'

/**
 * Wire shape for `GET /v1/workspaces/:id/members`.
 *
 * `id` is the membership, not the user. Notes and activities attribute to this
 * id, so it is what a panel keys its name lookup on.
 */

export interface Member {
  readonly id: string
  readonly userId: string
  readonly name: string
  /** Null when the credential that asked holds `member_names:read` and not `members:read`. */
  readonly email: string | null
  readonly role: MemberRole
  readonly joinedAt: Date
}

export const memberSchema: z.ZodType<Member, unknown> = z
  .object({
    id: idSchema,
    user_id: idSchema,
    name: z.string(),
    email: z.string().nullable(),
    role: z.enum(MEMBER_ROLES),
    joined_at: timestampSchema,
  })
  .transform(
    (wire): Member => ({
      id: wire.id,
      userId: wire.user_id,
      name: wire.name,
      email: wire.email,
      role: wire.role,
      joinedAt: wire.joined_at,
    }),
  )

export interface UpdateMemberRoleInput {
  /**
   * `owner` transfers ownership: the workspace holds exactly one, so the caller
   * giving it away becomes an admin in the same write.
   */
  readonly role: MemberRole
}

export function updateMemberRoleBody(input: UpdateMemberRoleInput): Record<string, unknown> {
  return { role: input.role }
}
