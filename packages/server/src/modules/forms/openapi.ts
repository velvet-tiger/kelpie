import {
  FORM_STATUSES,
  FORM_SUBMISSION_LINK_TARGETS,
  FORM_SUBMISSION_STATUSES,
  formBlockedSenderSchema,
  formSchema,
  formSubmissionMarkedSpamSchema,
  formSubmissionSchema,
  formSubmissionsDeletedSchema,
  formSubmitResultSchema,
} from '@kelpie/schemas'
import { z } from 'zod'

import { NO_CONTENT, crudRoutes, enumQuery, idQuery, pageQuery, termQuery } from '../../lib/routeDescriptions.ts'
import type { NamedSchema, RouteDescription } from '../../lib/routeDescriptions.ts'
import { BLOCKED_SENDER_SORTS, DEFAULT_BLOCKED_SENDER_SORT } from './blockedSenderRepository.ts'
import { submitBody } from './publicRoutes.ts'
import {
  DEFAULT_FORM_SORT,
  DEFAULT_FORM_SUBMISSION_SORT,
  FORM_SORTS,
  FORM_SUBMISSION_SORTS,
} from './repository.ts'
import {
  blockedSenderBody,
  createBody,
  deleteSubmissionsBody,
  duplicateBody,
  markSpamBody,
  updateBody,
} from './routes.ts'

const form: NamedSchema = { name: 'Form', schema: formSchema }
const submission: NamedSchema = { name: 'FormSubmission', schema: formSubmissionSchema }
const blockedSender: NamedSchema = { name: 'FormBlockedSender', schema: formBlockedSenderSchema }

const submissionPage = pageQuery(FORM_SUBMISSION_SORTS, DEFAULT_FORM_SUBMISSION_SORT)

/** What `GET /v1/forms/:id/embed` answers with. No wire schema exists for it: the UI reads it by hand. */
const formEmbedSchema = z.object({
  url: z.string(),
  embed_url: z.string(),
  iframe_snippet: z.string(),
  script_snippet: z.string(),
  submit_url: z.string(),
  token_url: z.string(),
})

/** The forms themselves. */
const formRoutes: readonly RouteDescription[] = [
  ...crudRoutes({
    path: '/forms',
    operations: 'forms',
    tag: 'Forms',
    one: 'a form',
    many: 'forms',
    record: form,
    create: createBody,
    update: updateBody,
    createErrors: [404],
    sorts: FORM_SORTS,
    defaultSort: DEFAULT_FORM_SORT,
    filters: [termQuery(), enumQuery('status', 'Keeps the forms in this state.', FORM_STATUSES)],
    notes: { update: '`fields` replaces the whole list.' },
  }),
  {
    method: 'POST',
    path: '/forms/:id/regenerate-slug',
    operationId: 'forms_regenerate_slug',
    tag: 'Forms',
    summary: 'Give a form a new slug',
    description: 'Moves the submit URL. The embed and hosted page URLs stay.',
    responses: [{ status: 200, description: 'The form.', json: form }],
  },
  {
    method: 'POST',
    path: '/forms/:id/duplicate',
    operationId: 'forms_duplicate',
    tag: 'Forms',
    summary: 'Copy a form',
    description: 'The copy is paused and has no submissions.',
    body: { name: 'FormDuplicate', schema: duplicateBody, optional: true },
    responses: [{ status: 201, description: 'The copy.', json: form }],
  },
  {
    method: 'GET',
    path: '/forms/:id/embed',
    operationId: 'forms_embed_get',
    tag: 'Forms',
    summary: 'Get what to paste into a website',
    responses: [
      { status: 200, description: 'The URLs and snippets.', json: { name: 'FormEmbed', schema: formEmbedSchema } },
    ],
  },
]

/** What people sent, and who is blocked. */
const submissionRoutes: readonly RouteDescription[] = [
  {
    method: 'GET',
    path: '/forms/:id/submissions',
    operationId: 'form_submissions_list',
    tag: 'Form submissions',
    summary: 'List the submissions of a form',
    query: [
      {
        name: 'status',
        description: 'Which submissions to list.',
        schema: z.enum(FORM_SUBMISSION_STATUSES).default('accepted'),
      },
      ...submissionPage,
    ],
    responses: [{ status: 200, description: 'A page of submissions.', page: submission }],
  },
  {
    method: 'GET',
    path: '/form-submissions',
    operationId: 'form_submissions_linked_list',
    tag: 'Form submissions',
    summary: 'List the submissions linked to one record',
    query: [
      enumQuery('target_type', 'The type of the record.', FORM_SUBMISSION_LINK_TARGETS, { required: true }),
      { ...idQuery('target_id', 'The record.'), repeatable: false, required: true },
      ...submissionPage,
    ],
    responses: [{ status: 200, description: 'A page of submissions.', page: submission }],
  },
  {
    method: 'GET',
    path: '/forms/:id/submissions/:submissionId',
    operationId: 'form_submissions_get',
    tag: 'Form submissions',
    summary: 'Get a submission',
    responses: [{ status: 200, description: 'The submission.', json: submission }],
  },
  {
    method: 'DELETE',
    path: '/forms/:id/submissions/:submissionId',
    operationId: 'form_submissions_delete',
    tag: 'Form submissions',
    summary: 'Delete a submission',
    description: 'The records it created or matched stay.',
    responses: [NO_CONTENT],
  },
  {
    method: 'POST',
    path: '/forms/:id/submissions/delete',
    operationId: 'form_submissions_delete_many',
    tag: 'Form submissions',
    summary: 'Delete several submissions of a form',
    description: 'An id that is not a submission of this form is skipped.',
    body: { name: 'FormSubmissionsDelete', schema: deleteSubmissionsBody },
    responses: [
      {
        status: 200,
        description: 'The ids that were deleted.',
        json: { name: 'FormSubmissionsDeleted', schema: formSubmissionsDeletedSchema },
      },
    ],
  },
  {
    method: 'POST',
    path: '/forms/:id/submissions/:submissionId/release',
    operationId: 'form_submissions_release',
    tag: 'Form submissions',
    summary: 'Accept a submission that was held as spam',
    description: 'Runs the actions of the form on it, as if it had just arrived.',
    responses: [{ status: 200, description: 'The submission with its links.', json: submission }],
  },
  {
    method: 'POST',
    path: '/forms/:id/submissions/:submissionId/mark-spam',
    operationId: 'form_submissions_mark_spam',
    tag: 'Form submissions',
    summary: 'Mark an accepted submission as spam',
    description:
      'A scoped key also needs the delete scope of each record in `delete_record_ids`. Deleting a person also needs the write scope of each kept record that the submission linked the person to. `block_sender` needs an email answer on the submission.',
    body: { name: 'FormSubmissionMarkSpam', schema: markSpamBody },
    responses: [
      {
        status: 200,
        description: 'The submission, and what was deleted and blocked with it.',
        json: { name: 'FormSubmissionMarkedSpam', schema: formSubmissionMarkedSpamSchema },
      },
    ],
  },
  {
    method: 'GET',
    path: '/form-blocked-senders',
    operationId: 'form_blocked_senders_list',
    tag: 'Form submissions',
    summary: 'List blocked senders',
    query: pageQuery(BLOCKED_SENDER_SORTS, DEFAULT_BLOCKED_SENDER_SORT),
    responses: [{ status: 200, description: 'A page of blocked senders.', page: blockedSender }],
  },
  {
    method: 'POST',
    path: '/form-blocked-senders',
    operationId: 'form_blocked_senders_create',
    tag: 'Form submissions',
    summary: 'Block an address from every form',
    body: { name: 'FormBlockedSenderCreate', schema: blockedSenderBody },
    responses: [
      { status: 201, description: 'Blocked.', json: blockedSender },
      { status: 200, description: 'The address was already blocked.', json: blockedSender },
    ],
  },
  {
    method: 'DELETE',
    path: '/form-blocked-senders/:id',
    operationId: 'form_blocked_senders_delete',
    tag: 'Form submissions',
    summary: 'Unblock an address',
    description: 'Submissions that were held stay held.',
    responses: [NO_CONTENT],
  },
]

/** What a website calls, from any origin. */
const publicRoutes: readonly RouteDescription[] = [
  {
    method: 'POST',
    path: '/public/workspaces/:workspaceId/forms/:slug/submit',
    operationId: 'public_forms_submit',
    tag: 'Public forms',
    summary: 'Submit a form',
    description:
      '`answers` is keyed by field id. A form that requires the spam check also needs a `token` from the token route. A submission held as spam gets the same answer as an accepted one.',
    access: 'anyone',
    body: { name: 'FormSubmit', schema: submitBody },
    responses: [
      { status: 201, description: 'Received.', json: { name: 'FormSubmitResult', schema: formSubmitResultSchema } },
    ],
  },
  {
    method: 'GET',
    path: '/public/workspaces/:workspaceId/forms/:formId/token',
    operationId: 'public_forms_token_get',
    tag: 'Public forms',
    summary: 'Get a spam check token for a form',
    access: 'anyone',
    responses: [
      {
        status: 200,
        description: 'The token.',
        json: { name: 'FormToken', schema: z.object({ token: z.string() }) },
      },
    ],
  },
  {
    method: 'GET',
    path: '/public/workspaces/:workspaceId/forms/:formId/embed',
    operationId: 'public_forms_embed_get',
    tag: 'Public forms',
    summary: 'Get the page of a form',
    access: 'anyone',
    query: [
      {
        name: 'view',
        description: '`page` gives the standalone page. Anything else gives the fields alone, for a frame.',
        schema: z.string(),
      },
    ],
    responses: [
      { status: 200, description: 'The page.', contentType: 'text/html' },
      { status: 304, description: 'The page has not changed since the `ETag` in `If-None-Match`.' },
    ],
  },
]

/** The forms module's routes, as the OpenAPI document describes them. */
export const formsRoutes: readonly RouteDescription[] = [...formRoutes, ...submissionRoutes, ...publicRoutes]
