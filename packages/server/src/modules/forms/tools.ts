import { FORM_SUBMISSION_STATUSES } from '@kelpie/schemas'
import { z } from 'zod'

import type { McpToolRegistry } from '../../runtime/module.ts'
import {
  deleteResult,
  idArg,
  listWindowShape,
  pageResult,
  registerCrudTools,
  termArg,
  toListQuery,
} from '../crudTools.ts'
import type { BlockedSendersService } from './blockedSenders.ts'
import type { FormSpamMarker } from './markSpam.ts'
import {
  blockedSenderBody,
  blockedSenderResponse,
  createBody,
  deleteSubmissionsBody,
  duplicateBody,
  formResponse,
  formSubmissionResponse,
  markSpamBody,
  markSpamResponse,
  toCreateInput,
  toUpdateInput,
  updateBody,
} from './routes.ts'
import { FORM_STATUSES } from './schema.ts'
import type { FormsService } from './service.ts'
import type { FormSubmitService } from './submission.ts'

/**
 * `forms_*`, `form_submissions_*` and `form_blocked_senders_*`, mirroring form
 * management.
 *
 * No submit tool and no embed tool. Public submit is HTTP-only for browser
 * embeds, and an agent that wants to record an inbound contact creates the Person
 * with the ordinary CRM tools. The embed snippet is built from the origin the
 * request arrived on, which a tool call does not have.
 */

const listArgs = z.strictObject({
  ...listWindowShape,
  q: termArg,
  status: z.enum(FORM_STATUSES).optional().describe('active or paused.'),
})

const submissionListArgs = z.strictObject({
  ...listWindowShape,
  form_id: idArg.describe('The form whose submissions to read.'),
  status: z
    .enum(FORM_SUBMISSION_STATUSES)
    .default('accepted')
    .describe(
      'accepted: what arrived. spam: what is held: caught by the spam check, sent from ' +
        'a blocked address, or marked as spam by a member. Default accepted.',
    ),
})

/** The services the forms tools call, the same ones the routes call. */
export interface FormsToolServices {
  readonly service: FormsService
  readonly submissions: FormSubmitService
  readonly spamMarker: FormSpamMarker
  readonly blockedSenders: BlockedSendersService
}

export function registerFormsTools(
  mcp: McpToolRegistry,
  { service, submissions, spamMarker, blockedSenders }: FormsToolServices,
): void {
  registerCrudTools(mcp, {
    resource: 'forms',
    subject: 'form',
    scopes: { read: 'forms:read', write: 'forms:write', delete: 'forms:delete' },
    about:
      'An embeddable inbound form. A submission upserts a person, a company and a ' +
      'position, and optionally opens a deal.',
    service,
    render: formResponse,
    listArgs,
    toFilters: (args) => ({ term: args.q, status: args.status }),
    createArgs: createBody,
    toCreateInput,
    updateArgs: updateBody.extend({ id: idArg }),
    toUpdateInput,
  })

  mcp.tool({
    name: 'forms_regenerate_slug',
    description:
      "Replace a form's slug with a new random one. This changes the form's public " +
      'URLs, so every website that embeds the form stops working until it gets the ' +
      'new snippet. Mirrors POST /v1/forms/{id}/regenerate-slug.',
    scope: 'forms:write',
    inputSchema: z.strictObject({ id: idArg.describe('The form whose slug to replace.') }),
    invoke: async (args, actor) => formResponse(await service.regenerateSlug(actor, args.id)),
  })

  mcp.tool({
    name: 'forms_duplicate',
    description:
      'Copy a form with its fields and settings. The copy starts paused, with a new ' +
      'random slug and new field ids, and it has no submissions. ' +
      'Mirrors POST /v1/forms/{id}/duplicate.',
    scope: 'forms:write',
    inputSchema: duplicateBody.extend({ id: idArg.describe('The form to copy.') }),
    invoke: async (args, actor) =>
      formResponse(await service.duplicate(actor, args.id, { name: args.name })),
  })

  mcp.tool({
    name: 'form_submissions_list',
    description:
      'List what people submitted through one form, newest first. Cursor paged. ' +
      'Submissions held as spam are a separate list: pass status "spam". ' +
      'Mirrors GET /v1/forms/{id}/submissions.',
    scope: 'forms:read',
    inputSchema: submissionListArgs,
    invoke: async (args, actor) =>
      pageResult(
        await service.listSubmissions(actor, args.form_id, args.status, toListQuery(args)),
        formSubmissionResponse,
      ),
  })

  mcp.tool({
    name: 'form_submissions_release',
    description:
      'Release a submission held as spam. The submit rules run on its stored ' +
      'answers: it upserts the person, the company and the position, runs the form\'s ' +
      'actions and sends its emails, as if the submission had just arrived. For a ' +
      'submission a member marked as spam this is not an undo: it creates new pipeline ' +
      'records and sends the emails again, and records kept when it was marked stay ' +
      'unlinked. ' +
      'Mirrors POST /v1/forms/{id}/submissions/{submission_id}/release.',
    scope: 'forms:write',
    inputSchema: z.strictObject({
      form_id: idArg.describe('The form the submission belongs to.'),
      submission_id: idArg.describe('The held submission to release.'),
    }),
    invoke: async (args, actor) =>
      formSubmissionResponse(await submissions.release(actor, args.form_id, args.submission_id)),
  })

  mcp.tool({
    name: 'form_submissions_mark_spam',
    description:
      'Mark an accepted submission as spam. It is held again, as if the spam check had ' +
      'caught it, and its links to records are cleared. The records stay unless you name ' +
      'them in delete_record_ids, which takes only ids the submission links; each one ' +
      "needs that record type's delete scope, such as people:delete. Read " +
      'created_record_ids on the submission first: a record the submission matched ' +
      'rather than created was in the CRM before it. block_sender adds the submission\'s ' +
      'email address to the block list, so later submits from it are held. Emails the ' +
      'submission sent cannot be unsent. ' +
      'Mirrors POST /v1/forms/{id}/submissions/{submission_id}/mark-spam.',
    scope: 'forms:write',
    inputSchema: markSpamBody.extend({
      form_id: idArg.describe('The form the submission belongs to.'),
      submission_id: idArg.describe('The accepted submission to mark as spam.'),
    }),
    invoke: async (args, actor) =>
      markSpamResponse(
        await spamMarker.markSpam(actor, args.form_id, args.submission_id, {
          deleteRecordIds: args.delete_record_ids,
          blockSender: args.block_sender,
        }),
      ),
  })

  mcp.tool({
    name: 'form_blocked_senders_list',
    description:
      "List the workspace's blocked senders, newest first. Cursor paged. A submit from " +
      'a blocked address is held as spam on every form. Mirrors GET /v1/form-blocked-senders.',
    scope: 'forms:read',
    inputSchema: z.strictObject({ ...listWindowShape }),
    invoke: async (args, actor) =>
      pageResult(await blockedSenders.list(actor, toListQuery(args)), blockedSenderResponse),
  })

  mcp.tool({
    name: 'form_blocked_senders_create',
    description:
      'Block an email address from every form of the workspace. Later submits from it ' +
      'are held as spam. An address that is already blocked gives the existing entry, ' +
      'with created false. ' +
      'Mirrors POST /v1/form-blocked-senders.',
    scope: 'forms:write',
    inputSchema: blockedSenderBody,
    invoke: async (args, actor) => {
      const added = await blockedSenders.create(actor, args.email)

      // REST says this with 201 or 200. A tool has no status, so it says it here.
      return { ...blockedSenderResponse(added.blockedSender), created: added.created }
    },
  })

  mcp.tool({
    name: 'form_blocked_senders_delete',
    description:
      'Unblock an email address. Submissions already held stay held. ' +
      'Mirrors DELETE /v1/form-blocked-senders/{id}.',
    scope: 'forms:write',
    inputSchema: z.strictObject({ id: idArg.describe('The blocked sender entry to remove.') }),
    invoke: async (args, actor) => {
      await blockedSenders.remove(actor, args.id)

      return deleteResult(args.id)
    },
  })

  mcp.tool({
    name: 'form_submissions_delete',
    description:
      'Delete one or more submissions of one form, accepted or held as spam. The ' +
      'people, companies, deals and other records a submission created or matched ' +
      'are not deleted. An id that is not a submission of the form is skipped; ' +
      'deleted_ids names what went. Needs the forms:delete scope. ' +
      'Mirrors POST /v1/forms/{id}/submissions/delete.',
    scope: 'forms:delete',
    inputSchema: z.strictObject({
      form_id: idArg.describe('The form the submissions belong to.'),
      submission_ids: deleteSubmissionsBody.shape.ids.describe('The submissions to delete.'),
    }),
    invoke: async (args, actor) => ({
      deleted_ids: await service.removeSubmissions(actor, args.form_id, args.submission_ids),
    }),
  })
}
