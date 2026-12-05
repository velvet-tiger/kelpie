import type { Context, Hono } from 'hono'
import { z } from 'zod'
import {
  DEFAULT_AUTO_REPLY_BODY,
  DEFAULT_AUTO_REPLY_SUBJECT,
  DEFAULT_NOTIFY_BODY,
  DEFAULT_NOTIFY_SUBJECT,
  FORM_ATTACH_TARGET_TYPES,
  FORM_EMAIL_BODY_MAX_LENGTH,
  FORM_EMAIL_MAX_RECIPIENTS,
  FORM_EMAIL_SUBJECT_MAX_LENGTH,
  FORM_SLUG_PATTERN,
  FORM_SUBMISSION_DELETE_MAX_IDS,
  FORM_SUBMISSION_LINK_TARGETS,
  FORM_SUBMISSION_STATUSES,
} from '@kelpie/schemas'
import type {
  FormAttachTarget,
  FormEmailRecipient,
  FormSubmissionLinkTarget,
  FormSubmissionStatus,
} from '@kelpie/schemas'

import { AppError } from '../../lib/errors.ts'
import {
  PUBLIC_ROUTE_PREFIX,
  pageBody,
  readJsonBody,
  readListParameters,
  readOptionalJsonBody,
  requestOrigin,
} from '../../lib/http.ts'
import type { Actor } from '../auth/actor.ts'
import { requireWorkspaceId } from '../auth/actor.ts'
import { resolveActorFrom } from '../auth/credentials.ts'
import type { CredentialDependencies } from '../auth/credentials.ts'
import { toBlockedSenderView } from './blockedSenders.ts'
import type { BlockedSenderView, BlockedSendersService } from './blockedSenders.ts'
import { embedSnippets } from './embed.ts'
import type { FieldDraft } from './fields.ts'
import {
  FORM_FIELD_TYPES,
  FORM_OPTION_VALUE_TYPES,
  FORM_STATUSES,
} from './schema.ts'
import type { FormStatus } from './schema.ts'
import type {
  CreateFormInput,
  FormSubmissionView,
  FormView,
  FormsService,
  UpdateFormInput,
} from './service.ts'
import type { FormSpamMarker, MarkSpamOutcome } from './markSpam.ts'
import type { FormSubmitService } from './submission.ts'
import {
  MAX_ID_LENGTH,
  MAX_LIST_ITEMS,
  MAX_LONG_TEXT_LENGTH,
  MAX_SHORT_TEXT_LENGTH,
  MAX_TAGS,
  MAX_TAG_LENGTH,
} from '../../lib/fieldLimits.ts'

/**
 * Wire shapes for `/v1/forms`. Bodies are strict; an unknown field is a 422.
 *
 * Fields are nested rather than their own resource, and a write carries the
 * whole list. A client that wants to change one field sends the list back with
 * that field changed, which is also exactly what a drag-reorder sends. On an
 * update each field may carry its `id`, and a field that does keeps it. A
 * create takes no ids: there is no stored field for one to name.
 */

const optionBody = z.strictObject({
  key: z.string().min(1).max(MAX_SHORT_TEXT_LENGTH),
  value: z.string().min(1).max(MAX_SHORT_TEXT_LENGTH),
  value_type: z.enum(FORM_OPTION_VALUE_TYPES).default('string'),
})

const fieldBody = z.strictObject({
  // May be empty: a field needs no visible heading, such as one checkbox whose
  // own text says everything.
  label: z.string().max(MAX_SHORT_TEXT_LENGTH),
  type: z.enum(FORM_FIELD_TYPES),
  required: z.boolean().default(false),
  map_to: z.string().min(1).max(MAX_SHORT_TEXT_LENGTH),
  options: z.array(optionBody).max(MAX_LIST_ITEMS).default([]),
  placeholder: z.string().max(MAX_SHORT_TEXT_LENGTH).nullable().default(null),
  statement: z.string().max(MAX_LONG_TEXT_LENGTH).nullable().default(null),
  consent_purpose_ids: z.array(z.string().min(1).max(MAX_ID_LENGTH)).max(MAX_LIST_ITEMS).default([]),
  consent_purpose_labels: z
    .record(z.string().min(1).max(MAX_ID_LENGTH), z.string().max(MAX_SHORT_TEXT_LENGTH))
    .default({}),
  list_ids: z.array(z.string().min(1).max(MAX_ID_LENGTH)).max(MAX_LIST_ITEMS).default([]),
  list_labels: z
    .record(z.string().min(1).max(MAX_ID_LENGTH), z.string().max(MAX_SHORT_TEXT_LENGTH))
    .default({}),
})

/** A field on an update, which may name the stored field it is. */
const updateFieldBody = fieldBody.extend({ id: z.string().min(1).max(MAX_ID_LENGTH).optional() })

const attachTargetBody = z.strictObject({
  target_type: z.enum(FORM_ATTACH_TARGET_TYPES),
  target_id: z.string().min(1).max(MAX_ID_LENGTH),
})

/**
 * A form email recipient. An address is trimmed and lowercased here, so the
 * stored value and the one a send compares against are the same string.
 */
const emailRecipientBody = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('member'), member_id: z.string().min(1).max(MAX_ID_LENGTH) }),
  z.strictObject({
    kind: z.literal('address'),
    address: z
      .string()
      .trim()
      .toLowerCase()
      .pipe(z.email('Use a valid email address')),
  }),
])

const formShape = {
  name: z.string().min(1).max(MAX_SHORT_TEXT_LENGTH),
  title: z.string().min(1).max(MAX_SHORT_TEXT_LENGTH),
  slug: z
    .string()
    .regex(FORM_SLUG_PATTERN, 'Use 3 to 64 letters, digits, hyphens or underscores'),
  description: z.string().max(MAX_LONG_TEXT_LENGTH).nullable(),
  status: z.enum(FORM_STATUSES),
  fields: z.array(fieldBody).max(MAX_LIST_ITEMS),
  thank_you_message: z.string().max(MAX_LONG_TEXT_LENGTH),
  create_deal: z.boolean(),
  deal_stage_id: z.string().min(1).max(MAX_ID_LENGTH).nullable(),
  deal_name_template: z.string().max(MAX_SHORT_TEXT_LENGTH).nullable(),
  create_opportunity: z.boolean(),
  opportunity_kind: z.string().max(MAX_SHORT_TEXT_LENGTH).nullable(),
  opportunity_stage_id: z.string().min(1).max(MAX_ID_LENGTH).nullable(),
  opportunity_name_template: z.string().max(MAX_SHORT_TEXT_LENGTH).nullable(),
  opportunity_owner_id: z.string().min(1).max(MAX_ID_LENGTH).nullable(),
  create_partnership: z.boolean(),
  partnership_kind: z.string().max(MAX_SHORT_TEXT_LENGTH).nullable(),
  partnership_stage_id: z.string().min(1).max(MAX_ID_LENGTH).nullable(),
  partnership_name_template: z.string().max(MAX_SHORT_TEXT_LENGTH).nullable(),
  partnership_owner_id: z.string().min(1).max(MAX_ID_LENGTH).nullable(),
  create_enquiry: z.boolean(),
  enquiry_source: z.string().max(MAX_SHORT_TEXT_LENGTH).nullable(),
  enquiry_stage_id: z.string().min(1).max(MAX_ID_LENGTH).nullable(),
  enquiry_name_template: z.string().max(MAX_SHORT_TEXT_LENGTH).nullable(),
  enquiry_owner_id: z.string().min(1).max(MAX_ID_LENGTH).nullable(),
  person_tags: z.array(z.string().min(1).max(MAX_TAG_LENGTH)).max(MAX_TAGS),
  company_tags: z.array(z.string().min(1).max(MAX_TAG_LENGTH)).max(MAX_TAGS),
  list_ids: z.array(z.string().min(1).max(MAX_ID_LENGTH)).max(MAX_LIST_ITEMS),
  attach_targets: z.array(attachTargetBody).max(MAX_LIST_ITEMS),
  notify_email: z.boolean(),
  notify_recipients: z.array(emailRecipientBody).max(FORM_EMAIL_MAX_RECIPIENTS),
  notify_subject: z.string().max(FORM_EMAIL_SUBJECT_MAX_LENGTH),
  notify_body: z.string().max(FORM_EMAIL_BODY_MAX_LENGTH),
  auto_reply: z.boolean(),
  auto_reply_subject: z.string().max(FORM_EMAIL_SUBJECT_MAX_LENGTH),
  auto_reply_body: z.string().max(FORM_EMAIL_BODY_MAX_LENGTH),
  auto_reply_reply_to: emailRecipientBody.nullable(),
  require_spam_check: z.boolean(),
}

/**
 * A name and a field list are the whole requirement.
 *
 * A form is created active, because a form nobody can submit to is not a state
 * anybody asks for on purpose; pausing it is one PATCH away. An absent
 * `deal_stage_id` with `create_deal` on means the pipeline's first open stage,
 * resolved at submit time rather than frozen at create time, so a workspace that
 * reorders its board does not leave old forms pointing at a stage it moved.
 */
export const createBody = z.strictObject({
  ...formShape,
  // Absent → copy of `name` in `toCreateInput`, so a create that only names the
  // form still gets a public heading without a second field on every caller.
  title: formShape.title.optional(),
  // Absent → a random slug in the service. A caller that wants a readable URL names one.
  slug: formShape.slug.optional(),
  description: formShape.description.default(null),
  status: formShape.status.default('active'),
  thank_you_message: formShape.thank_you_message.default('Thanks. We will be in touch.'),
  create_deal: formShape.create_deal.default(false),
  deal_stage_id: formShape.deal_stage_id.default(null),
  deal_name_template: formShape.deal_name_template.default(null),
  create_opportunity: formShape.create_opportunity.default(false),
  opportunity_kind: formShape.opportunity_kind.default(null),
  opportunity_stage_id: formShape.opportunity_stage_id.default(null),
  opportunity_name_template: formShape.opportunity_name_template.default(null),
  opportunity_owner_id: formShape.opportunity_owner_id.default(null),
  create_partnership: formShape.create_partnership.default(false),
  partnership_kind: formShape.partnership_kind.default(null),
  partnership_stage_id: formShape.partnership_stage_id.default(null),
  partnership_name_template: formShape.partnership_name_template.default(null),
  partnership_owner_id: formShape.partnership_owner_id.default(null),
  create_enquiry: formShape.create_enquiry.default(false),
  enquiry_source: formShape.enquiry_source.default(null),
  enquiry_stage_id: formShape.enquiry_stage_id.default(null),
  enquiry_name_template: formShape.enquiry_name_template.default(null),
  enquiry_owner_id: formShape.enquiry_owner_id.default(null),
  person_tags: formShape.person_tags.default([]),
  company_tags: formShape.company_tags.default([]),
  list_ids: formShape.list_ids.default([]),
  attach_targets: formShape.attach_targets.default([]),
  notify_email: formShape.notify_email.default(false),
  notify_recipients: formShape.notify_recipients.default([]),
  notify_subject: formShape.notify_subject.default(DEFAULT_NOTIFY_SUBJECT),
  notify_body: formShape.notify_body.default(DEFAULT_NOTIFY_BODY),
  auto_reply: formShape.auto_reply.default(false),
  auto_reply_subject: formShape.auto_reply_subject.default(DEFAULT_AUTO_REPLY_SUBJECT),
  auto_reply_body: formShape.auto_reply_body.default(DEFAULT_AUTO_REPLY_BODY),
  auto_reply_reply_to: formShape.auto_reply_reply_to.default(null),
  // Off unless asked for. A form made over the API is often one a site posts
  // JSON to from its own markup, and that site has no token until it is taught
  // to get one; on by default would hold every one of its leads as spam.
  require_spam_check: formShape.require_spam_check.default(false),
})

export const updateBody = z
  .strictObject({ ...formShape, fields: z.array(updateFieldBody).max(MAX_LIST_ITEMS) })
  .partial()

/**
 * `POST /v1/forms/:id/duplicate`. Both the body and its `name` are optional. The
 * default name depends on the source, so the service decides it, not the schema.
 */
export const duplicateBody = z.strictObject({ name: formShape.name.optional() })

/** `POST /v1/forms/:id/submissions/delete`. Duplicate ids are allowed and count once. */
export const deleteSubmissionsBody = z.strictObject({
  ids: z.array(z.string().min(1)).min(1).max(FORM_SUBMISSION_DELETE_MAX_IDS),
})

/**
 * `POST /v1/forms/:id/submissions/:submissionId/mark-spam`. A submission links
 * at most one record of each of the seven kinds, so seven ids is every one.
 */
export const markSpamBody = z.strictObject({
  delete_record_ids: z
    .array(z.string().min(1).max(MAX_ID_LENGTH))
    .max(FORM_SUBMISSION_LINK_TARGETS.length)
    .default([]),
  block_sender: z.boolean().default(false),
})

/** `POST /v1/form-blocked-senders`. The address is normalised by the service. */
export const blockedSenderBody = z.strictObject({
  email: z.string().min(1).max(MAX_SHORT_TEXT_LENGTH),
})

const statusFilter = z.enum(FORM_STATUSES)

export interface FormsRoutesDependencies extends CredentialDependencies {
  readonly service: FormsService
  /** For the release of a held submission. */
  readonly submissions: FormSubmitService
  /** For marking an accepted submission as spam. */
  readonly spamMarker: FormSpamMarker
  readonly blockedSenders: BlockedSendersService
}

/**
 * `?status=` on a submissions list. Absent means `accepted`, so a reader that
 * never heard of the spam check keeps reading what arrived and nothing else.
 */
function readSubmissionStatus(context: Context): FormSubmissionStatus {
  const raw = context.req.query('status')

  if (raw === undefined) {
    return 'accepted'
  }

  const parsed = z.enum(FORM_SUBMISSION_STATUSES).safeParse(raw)

  if (!parsed.success) {
    throw AppError.validationFailed('That submission status does not exist', [
      { field: 'status', message: `Use one of: ${FORM_SUBMISSION_STATUSES.join(', ')}` },
    ])
  }

  return parsed.data
}

function readStatusFilter(context: Context): FormStatus | undefined {
  const raw = context.req.query('status')

  if (raw === undefined) {
    return undefined
  }

  const parsed = statusFilter.safeParse(raw)

  // Silently answering "no forms" would report a typo as an empty workspace.
  if (!parsed.success) {
    throw AppError.validationFailed('That form status does not exist', [
      { field: 'status', message: `Use one of: ${FORM_STATUSES.join(', ')}` },
    ])
  }

  return parsed.data
}

function toFieldDraft(field: z.infer<typeof updateFieldBody>): FieldDraft {
  return {
    ...(field.id === undefined ? {} : { id: field.id }),
    label: field.label,
    type: field.type,
    required: field.required,
    mapTo: field.map_to,
    options: field.options.map((option) => ({
      key: option.key,
      value: option.value,
      valueType: option.value_type,
    })),
    placeholder: field.placeholder,
    statement: field.statement,
    consentPurposeIds: field.consent_purpose_ids,
    consentPurposeLabels: field.consent_purpose_labels,
    listIds: field.list_ids,
    listLabels: field.list_labels,
  }
}

function toAttachTarget(body: z.infer<typeof attachTargetBody>): FormAttachTarget {
  return { targetType: body.target_type, targetId: body.target_id }
}

function toEmailRecipient(body: z.infer<typeof emailRecipientBody>): FormEmailRecipient {
  return body.kind === 'member'
    ? { kind: 'member', memberId: body.member_id }
    : { kind: 'address', address: body.address }
}

function emailRecipientResponse(recipient: FormEmailRecipient): Record<string, unknown> {
  return recipient.kind === 'member'
    ? { kind: 'member', member_id: recipient.memberId }
    : { kind: 'address', address: recipient.address }
}

export function toCreateInput(body: z.infer<typeof createBody>): CreateFormInput {
  return {
    name: body.name,
    title: body.title ?? body.name,
    slug: body.slug ?? null,
    description: body.description,
    status: body.status,
    fields: body.fields.map(toFieldDraft),
    thankYouMessage: body.thank_you_message,
    createDeal: body.create_deal,
    dealStageId: body.deal_stage_id,
    dealNameTemplate: body.deal_name_template,
    createOpportunity: body.create_opportunity,
    opportunityKind: body.opportunity_kind,
    opportunityStageId: body.opportunity_stage_id,
    opportunityNameTemplate: body.opportunity_name_template,
    opportunityOwnerId: body.opportunity_owner_id,
    createPartnership: body.create_partnership,
    partnershipKind: body.partnership_kind,
    partnershipStageId: body.partnership_stage_id,
    partnershipNameTemplate: body.partnership_name_template,
    partnershipOwnerId: body.partnership_owner_id,
    createEnquiry: body.create_enquiry,
    enquirySource: body.enquiry_source,
    enquiryStageId: body.enquiry_stage_id,
    enquiryNameTemplate: body.enquiry_name_template,
    enquiryOwnerId: body.enquiry_owner_id,
    personTags: body.person_tags,
    companyTags: body.company_tags,
    listIds: body.list_ids,
    attachTargets: body.attach_targets.map(toAttachTarget),
    notifyEmail: body.notify_email,
    notifyRecipients: body.notify_recipients.map(toEmailRecipient),
    notifySubject: body.notify_subject,
    notifyBody: body.notify_body,
    autoReply: body.auto_reply,
    autoReplySubject: body.auto_reply_subject,
    autoReplyBody: body.auto_reply_body,
    autoReplyReplyTo:
      body.auto_reply_reply_to === null ? null : toEmailRecipient(body.auto_reply_reply_to),
    requireSpamCheck: body.require_spam_check,
  }
}

export function toUpdateInput(body: z.infer<typeof updateBody>): UpdateFormInput {
  return {
    ...(body.name === undefined ? {} : { name: body.name }),
    ...(body.title === undefined ? {} : { title: body.title }),
    ...(body.slug === undefined ? {} : { slug: body.slug }),
    ...(body.description === undefined ? {} : { description: body.description }),
    ...(body.status === undefined ? {} : { status: body.status }),
    ...(body.fields === undefined ? {} : { fields: body.fields.map(toFieldDraft) }),
    ...(body.thank_you_message === undefined ? {} : { thankYouMessage: body.thank_you_message }),
    ...(body.create_deal === undefined ? {} : { createDeal: body.create_deal }),
    ...(body.deal_stage_id === undefined ? {} : { dealStageId: body.deal_stage_id }),
    ...(body.deal_name_template === undefined
      ? {}
      : { dealNameTemplate: body.deal_name_template }),
    ...(body.create_opportunity === undefined
      ? {}
      : { createOpportunity: body.create_opportunity }),
    ...(body.opportunity_kind === undefined ? {} : { opportunityKind: body.opportunity_kind }),
    ...(body.opportunity_stage_id === undefined
      ? {}
      : { opportunityStageId: body.opportunity_stage_id }),
    ...(body.opportunity_name_template === undefined
      ? {}
      : { opportunityNameTemplate: body.opportunity_name_template }),
    ...(body.opportunity_owner_id === undefined
      ? {}
      : { opportunityOwnerId: body.opportunity_owner_id }),
    ...(body.create_partnership === undefined
      ? {}
      : { createPartnership: body.create_partnership }),
    ...(body.partnership_kind === undefined ? {} : { partnershipKind: body.partnership_kind }),
    ...(body.partnership_stage_id === undefined
      ? {}
      : { partnershipStageId: body.partnership_stage_id }),
    ...(body.partnership_name_template === undefined
      ? {}
      : { partnershipNameTemplate: body.partnership_name_template }),
    ...(body.partnership_owner_id === undefined
      ? {}
      : { partnershipOwnerId: body.partnership_owner_id }),
    ...(body.create_enquiry === undefined ? {} : { createEnquiry: body.create_enquiry }),
    ...(body.enquiry_source === undefined ? {} : { enquirySource: body.enquiry_source }),
    ...(body.enquiry_stage_id === undefined ? {} : { enquiryStageId: body.enquiry_stage_id }),
    ...(body.enquiry_name_template === undefined
      ? {}
      : { enquiryNameTemplate: body.enquiry_name_template }),
    ...(body.enquiry_owner_id === undefined ? {} : { enquiryOwnerId: body.enquiry_owner_id }),
    ...(body.person_tags === undefined ? {} : { personTags: body.person_tags }),
    ...(body.company_tags === undefined ? {} : { companyTags: body.company_tags }),
    ...(body.list_ids === undefined ? {} : { listIds: body.list_ids }),
    ...(body.attach_targets === undefined
      ? {}
      : { attachTargets: body.attach_targets.map(toAttachTarget) }),
    ...(body.notify_email === undefined ? {} : { notifyEmail: body.notify_email }),
    ...(body.notify_recipients === undefined
      ? {}
      : { notifyRecipients: body.notify_recipients.map(toEmailRecipient) }),
    ...(body.notify_subject === undefined ? {} : { notifySubject: body.notify_subject }),
    ...(body.notify_body === undefined ? {} : { notifyBody: body.notify_body }),
    ...(body.auto_reply === undefined ? {} : { autoReply: body.auto_reply }),
    ...(body.auto_reply_subject === undefined
      ? {}
      : { autoReplySubject: body.auto_reply_subject }),
    ...(body.auto_reply_body === undefined ? {} : { autoReplyBody: body.auto_reply_body }),
    ...(body.auto_reply_reply_to === undefined
      ? {}
      : {
          autoReplyReplyTo:
            body.auto_reply_reply_to === null ? null : toEmailRecipient(body.auto_reply_reply_to),
        }),
    ...(body.require_spam_check === undefined
      ? {}
      : { requireSpamCheck: body.require_spam_check }),
  }
}

export function formResponse(form: FormView): Record<string, unknown> {
  return {
    id: form.id,
    name: form.name,
    title: form.title,
    description: form.description,
    status: form.status,
    fields: form.fields.map((field) => ({
      id: field.id,
      label: field.label,
      type: field.type,
      required: field.required,
      map_to: field.mapTo,
      options: field.options.map((option) => ({
        key: option.key,
        value: option.value,
        value_type: option.valueType,
      })),
      placeholder: field.placeholder,
      statement: field.statement,
      consent_purpose_ids: field.consentPurposeIds,
      consent_purpose_labels: field.consentPurposeLabels,
      list_ids: field.listIds,
      list_labels: field.listLabels,
      sort_order: field.sortOrder,
    })),
    thank_you_message: form.thankYouMessage,
    create_deal: form.createDeal,
    deal_stage_id: form.dealStageId,
    deal_name_template: form.dealNameTemplate,
    create_opportunity: form.createOpportunity,
    opportunity_kind: form.opportunityKind,
    opportunity_stage_id: form.opportunityStageId,
    opportunity_name_template: form.opportunityNameTemplate,
    opportunity_owner_id: form.opportunityOwnerId,
    create_partnership: form.createPartnership,
    partnership_kind: form.partnershipKind,
    partnership_stage_id: form.partnershipStageId,
    partnership_name_template: form.partnershipNameTemplate,
    partnership_owner_id: form.partnershipOwnerId,
    create_enquiry: form.createEnquiry,
    enquiry_source: form.enquirySource,
    enquiry_stage_id: form.enquiryStageId,
    enquiry_name_template: form.enquiryNameTemplate,
    enquiry_owner_id: form.enquiryOwnerId,
    person_tags: form.personTags,
    company_tags: form.companyTags,
    list_ids: form.listIds,
    attach_targets: form.attachTargets.map((target) => ({
      target_type: target.targetType,
      target_id: target.targetId,
    })),
    notify_email: form.notifyEmail,
    notify_recipients: form.notifyRecipients.map(emailRecipientResponse),
    notify_subject: form.notifySubject,
    notify_body: form.notifyBody,
    auto_reply: form.autoReply,
    auto_reply_subject: form.autoReplySubject,
    auto_reply_body: form.autoReplyBody,
    auto_reply_reply_to:
      form.autoReplyReplyTo === null ? null : emailRecipientResponse(form.autoReplyReplyTo),
    require_spam_check: form.requireSpamCheck,
    slug: form.slug,
    created_at: form.createdAt.toISOString(),
    updated_at: form.updatedAt.toISOString(),
  }
}

export function formSubmissionResponse(submission: FormSubmissionView): Record<string, unknown> {
  return {
    id: submission.id,
    form_id: submission.formId,
    submitted_at: submission.submittedAt.toISOString(),
    status: submission.status,
    spam_reason: submission.spamReason,
    answers: submission.answers,
    person_id: submission.personId,
    company_id: submission.companyId,
    position_id: submission.positionId,
    deal_id: submission.dealId,
    opportunity_id: submission.opportunityId,
    partnership_id: submission.partnershipId,
    enquiry_id: submission.enquiryId,
    created_record_ids: submission.createdRecordIds,
    held_at: submission.heldAt === null ? null : submission.heldAt.toISOString(),
    marked_by: submission.markedBy,
    action_log: submission.actionLog.map((entry) => ({
      action: entry.action,
      status: entry.status,
      detail: entry.detail,
    })),
    created_at: submission.createdAt.toISOString(),
  }
}

export function blockedSenderResponse(blocked: BlockedSenderView): Record<string, unknown> {
  return {
    id: blocked.id,
    email: blocked.email,
    created_by: blocked.createdBy,
    source_submission_id: blocked.sourceSubmissionId,
    created_at: blocked.createdAt.toISOString(),
  }
}

export function markSpamResponse(outcome: MarkSpamOutcome): Record<string, unknown> {
  const { workspaceId: _workspaceId, ...submission } = outcome.submission

  return {
    submission: formSubmissionResponse(submission),
    deleted_record_ids: outcome.deletedRecordIds,
    blocked_sender:
      outcome.blockedSender === null
        ? null
        : blockedSenderResponse(toBlockedSenderView(outcome.blockedSender)),
  }
}

function publicFormsPath(workspaceId: string): string {
  return `${PUBLIC_ROUTE_PREFIX}/workspaces/${workspaceId}/forms`
}

function publicFormsBase(context: Context, workspaceId: string): string {
  return `${requestOrigin(context)}${publicFormsPath(workspaceId)}`
}

/**
 * The path a form submits to, from the root of the origin that serves it.
 *
 * What the embed page posts to. That page is stored by shared caches, so it
 * must carry nothing taken from a request header: an absolute URL built from
 * `Host` would let one forged request point every later visitor's page at
 * another host. The page and the submit are always on one origin, so a path
 * is enough and is right wherever the service is reached from.
 */
export function submitPathFor(workspaceId: string, slug: string): string {
  return `${publicFormsPath(workspaceId)}/${slug}/submit`
}

/** The path the embed page gets its spam-check token from. A path for the reason `submitPathFor` gives. */
export function tokenPathFor(workspaceId: string, formId: string): string {
  return `${publicFormsPath(workspaceId)}/${formId}/token`
}

/**
 * The absolute URL a form submits to, `…/forms/:slug/submit`.
 *
 * The one public URL built from the slug, so regenerating the slug moves only
 * this. The embed page is rendered per request and carries the current path,
 * so every embed follows within its cache window, and a caller that saved the
 * old URL gets a 404. The slug is URL-safe (`FORM_SLUG_PATTERN`) and needs no
 * escaping.
 *
 * Built from the request's origin, so only for a response that goes to the
 * signed-in caller alone and that no shared cache stores. The public embed
 * page uses `submitPathFor`.
 */
export function submitUrlFor(context: Context, workspaceId: string, slug: string): string {
  return `${requestOrigin(context)}${submitPathFor(workspaceId, slug)}`
}

/**
 * The absolute URL a page gets a spam-check token from, `…/forms/:formId/token`.
 * Built from the form id, like the embed, so it never moves.
 */
export function tokenUrlFor(context: Context, workspaceId: string, formId: string): string {
  return `${requestOrigin(context)}${tokenPathFor(workspaceId, formId)}`
}

/**
 * The absolute URL of a form's bare iframe document (fields only).
 *
 * Built from the form id, not the slug. This is the URL a customer pastes into
 * their site, and Kelpie cannot edit that site, so it must never change.
 */
export function embedUrlFor(context: Context, workspaceId: string, formId: string): string {
  return `${publicFormsBase(context, workspaceId)}/${formId}/embed`
}

/** The absolute URL of a form's standalone hosted page (brand chrome). Stable, like the embed. */
export function hostedUrlFor(context: Context, workspaceId: string, formId: string): string {
  return `${embedUrlFor(context, workspaceId, formId)}?view=page`
}

export function mountFormsRoutes(router: Hono, dependencies: FormsRoutesDependencies): void {
  const requireActor = (context: Context): Promise<Actor> => resolveActorFrom(dependencies, context)

  router.get('/forms', async (context) => {
    const page = await dependencies.service.list(
      await requireActor(context),
      { term: context.req.query('q'), status: readStatusFilter(context) },
      readListParameters(context),
    )

    return context.json(pageBody(page, formResponse))
  })

  router.post('/forms', async (context) => {
    const body = await readJsonBody(context, createBody)
    const form = await dependencies.service.create(await requireActor(context), toCreateInput(body))

    return context.json(formResponse(form), 201)
  })

  router.get('/forms/:id', async (context) => {
    const form = await dependencies.service.get(await requireActor(context), context.req.param('id'))

    return context.json(formResponse(form))
  })

  router.patch('/forms/:id', async (context) => {
    const body = await readJsonBody(context, updateBody)
    const form = await dependencies.service.update(
      await requireActor(context),
      context.req.param('id'),
      toUpdateInput(body),
    )

    return context.json(formResponse(form))
  })

  /**
   * Replaces the slug with a new random one, which moves the form's public URLs.
   * An action rather than a PATCH, so the server makes the random value.
   */
  router.post('/forms/:id/regenerate-slug', async (context) => {
    const form = await dependencies.service.regenerateSlug(
      await requireActor(context),
      context.req.param('id'),
    )

    return context.json(formResponse(form))
  })

  /**
   * Copies the form with its fields and settings, under a new slug. The copy is
   * paused and has no submissions. An empty body copies it under the default
   * name, which `readOptionalJsonBody` reads as `{}`.
   */
  router.post('/forms/:id/duplicate', async (context) => {
    const body = await readOptionalJsonBody(context, duplicateBody)
    const form = await dependencies.service.duplicate(
      await requireActor(context),
      context.req.param('id'),
      { name: body.name },
    )

    return context.json(formResponse(form), 201)
  })

  router.delete('/forms/:id', async (context) => {
    await dependencies.service.remove(await requireActor(context), context.req.param('id'))

    return context.body(null, 204)
  })

  router.get('/forms/:id/submissions', async (context) => {
    const page = await dependencies.service.listSubmissions(
      await requireActor(context),
      context.req.param('id'),
      readSubmissionStatus(context),
      readListParameters(context),
    )

    return context.json(pageBody(page, formSubmissionResponse))
  })

  /**
   * Submissions filtered by the record they touched.
   *
   * `target_type` names one of the seven FK columns a submission carries
   * (person, company, position, deal, opportunity, partnership, enquiry) and
   * `target_id` is the record's id. Both are required — an unfiltered global
   * list of submissions is deliberately not a route here, since a workspace's
   * submissions live under their form, not as a top-level browse.
   */
  router.get('/form-submissions', async (context) => {
    const rawTargetType = context.req.query('target_type')
    const targetId = context.req.query('target_id')

    if (rawTargetType === undefined || targetId === undefined) {
      throw AppError.validationFailed('target_type and target_id are required', [
        { field: 'target_type', message: 'Missing filter' },
        { field: 'target_id', message: 'Missing filter' },
      ])
    }

    if (!(FORM_SUBMISSION_LINK_TARGETS as readonly string[]).includes(rawTargetType)) {
      throw AppError.validationFailed(
        `target_type must be one of ${FORM_SUBMISSION_LINK_TARGETS.join(', ')}`,
        [{ field: 'target_type', message: `Got ${rawTargetType}` }],
      )
    }

    const page = await dependencies.service.listSubmissionsLinkedTo(
      await requireActor(context),
      rawTargetType as FormSubmissionLinkTarget,
      targetId,
      readListParameters(context),
    )

    return context.json(pageBody(page, formSubmissionResponse))
  })

  router.get('/forms/:id/submissions/:submissionId', async (context) => {
    const submission = await dependencies.service.getSubmission(
      await requireActor(context),
      context.req.param('id'),
      context.req.param('submissionId'),
    )

    return context.json(formSubmissionResponse(submission))
  })

  /**
   * Deletes one submission, accepted or held. The records it created or
   * matched stay. A 404 when the form or the submission is not there.
   */
  router.delete('/forms/:id/submissions/:submissionId', async (context) => {
    await dependencies.service.removeSubmission(
      await requireActor(context),
      context.req.param('id'),
      context.req.param('submissionId'),
    )

    return context.body(null, 204)
  })

  /**
   * Deletes several of one form's submissions in one transaction. An action
   * with a body rather than a DELETE, because a DELETE body is not reliably
   * passed on by proxies. An id that is not one of the form's submissions is
   * skipped, so a retry after a partial failure is safe; `deleted_ids` names
   * what went.
   */
  router.post('/forms/:id/submissions/delete', async (context) => {
    const body = await readJsonBody(context, deleteSubmissionsBody)
    const deletedIds = await dependencies.service.removeSubmissions(
      await requireActor(context),
      context.req.param('id'),
      body.ids,
    )

    return context.json({ deleted_ids: deletedIds })
  })

  /**
   * Takes a held submission out of quarantine: one the spam check caught, one
   * from a blocked sender, or one a member marked. The submit rules run on its
   * stored answers, as if it had just arrived, and the answer is the
   * submission with the records it now links. For a marked one that is not an
   * undo: new pipeline records are made and the emails go again. An action, not a PATCH of
   * `status`: the write is everything a submit does, not one column.
   */
  router.post('/forms/:id/submissions/:submissionId/release', async (context) => {
    const submission = await dependencies.submissions.release(
      await requireActor(context),
      context.req.param('id'),
      context.req.param('submissionId'),
    )

    return context.json(formSubmissionResponse(submission))
  })

  /**
   * Marks an accepted submission as spam: the way into quarantine for a
   * submission that was accepted. The
   * submission is held again with the reason `marked_by_member` and its links
   * are cleared. The body may name linked records to delete, each needing its
   * own delete scope, and may block the sender's address.
   */
  router.post('/forms/:id/submissions/:submissionId/mark-spam', async (context) => {
    const body = await readJsonBody(context, markSpamBody)
    const outcome = await dependencies.spamMarker.markSpam(
      await requireActor(context),
      context.req.param('id'),
      context.req.param('submissionId'),
      { deleteRecordIds: body.delete_record_ids, blockSender: body.block_sender },
    )

    return context.json(markSpamResponse(outcome))
  })

  /** The workspace's blocked senders, newest first. Cursor paged. */
  router.get('/form-blocked-senders', async (context) => {
    const page = await dependencies.blockedSenders.list(
      await requireActor(context),
      readListParameters(context),
    )

    return context.json(pageBody(page, blockedSenderResponse))
  })

  /**
   * Blocks an address from every form of the workspace. `201` with the new
   * row, or `200` with the row that already blocks the address.
   */
  router.post('/form-blocked-senders', async (context) => {
    const body = await readJsonBody(context, blockedSenderBody)
    const added = await dependencies.blockedSenders.create(await requireActor(context), body.email)

    return context.json(blockedSenderResponse(added.blockedSender), added.created ? 201 : 200)
  })

  /** Unblocks an address. Submissions already held stay held. */
  router.delete('/form-blocked-senders/:id', async (context) => {
    await dependencies.blockedSenders.remove(await requireActor(context), context.req.param('id'))

    return context.body(null, 204)
  })

  /**
   * What to paste into a website.
   *
   * Its own endpoint rather than a field on the form, so the form's shape is the
   * same on a list and on a read. The snippets are derived from the request's
   * origin, the workspace id and the form id; the origin is not stored. None of
   * them change when the slug does, so a pasted snippet keeps working.
   *
   * `submit_url` is the exception: it is built from the slug, for a site that
   * posts JSON to the form from its own markup, and it moves when the slug does.
   * `token_url` is for the same site, when the form requires the spam check.
   */
  router.get('/forms/:id/embed', async (context) => {
    const actor = await requireActor(context)
    const form = await dependencies.service.get(actor, context.req.param('id'))
    const workspaceId = requireWorkspaceId(actor)
    const snippets = embedSnippets(
      hostedUrlFor(context, workspaceId, form.id),
      embedUrlFor(context, workspaceId, form.id),
      form.id,
    )

    return context.json({
      url: snippets.url,
      embed_url: snippets.embedUrl,
      iframe_snippet: snippets.iframe,
      script_snippet: snippets.script,
      submit_url: submitUrlFor(context, workspaceId, form.slug),
      token_url: tokenUrlFor(context, workspaceId, form.id),
    })
  })
}
