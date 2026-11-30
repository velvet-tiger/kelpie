import { PERSON_EMAIL_TARGET } from '@kelpie/schemas'
import type { FormField, FormSubmission, FormSubmissionLinkTarget } from '@kelpie/schemas'

/**
 * What the "Mark as spam" confirmation offers, worked out from the submission.
 *
 * Pure, so the rules for what starts ticked are tested without rendering.
 */

/** Whether the submission made a record, found one that was there, or nobody recorded which. */
export type RecordOrigin = 'created' | 'matched' | 'unknown'

/** One linked record the confirmation lists, with a checkbox. */
export interface MarkSpamRecordChoice {
  readonly target: FormSubmissionLinkTarget
  readonly id: string
  readonly label: string
  readonly origin: RecordOrigin
  /**
   * Deleting it takes other people's records with it. A company is the case:
   * every position at it goes, whoever holds it.
   */
  readonly widens: boolean
  /** Ticked at first: a record this submission created, unless deleting it widens. */
  readonly ticked: boolean
}

const TARGET_LABELS: Readonly<Record<FormSubmissionLinkTarget, string>> = {
  person: 'Person',
  company: 'Company',
  position: 'Position',
  deal: 'Deal',
  opportunity: 'Opportunity',
  partnership: 'Partnership',
  enquiry: 'Enquiry',
}

/** The order the confirmation lists them in, which is the order the submission page shows. */
const LISTED: readonly FormSubmissionLinkTarget[] = [
  'person',
  'company',
  'position',
  'deal',
  'opportunity',
  'partnership',
  'enquiry',
]

function linkedId(submission: FormSubmission, target: FormSubmissionLinkTarget): string | null {
  switch (target) {
    case 'person':
      return submission.personId
    case 'company':
      return submission.companyId
    case 'position':
      return submission.positionId
    case 'deal':
      return submission.dealId
    case 'opportunity':
      return submission.opportunityId
    case 'partnership':
      return submission.partnershipId
    case 'enquiry':
      return submission.enquiryId
  }
}

/**
 * Every record the submission links, ticked when the submission created it.
 *
 * A record it matched was in the CRM before it arrived, so it starts unticked.
 * So does every record of a submission stored before Kelpie recorded which
 * records it created: nobody knows, and a delete cannot be undone. A company
 * starts unticked even when the submission created it, because others may
 * have joined it since and their positions go with it.
 *
 * @param names A record's display name by id, where one is known.
 */
export function markSpamRecordChoices(
  submission: FormSubmission,
  names: ReadonlyMap<string, string>,
): MarkSpamRecordChoice[] {
  const created = submission.createdRecordIds === null ? null : new Set(submission.createdRecordIds)

  return LISTED.flatMap((target): MarkSpamRecordChoice[] => {
    const id = linkedId(submission, target)

    if (id === null) {
      return []
    }

    const origin: RecordOrigin = created === null ? 'unknown' : created.has(id) ? 'created' : 'matched'
    const name = names.get(id)
    const widens = target === 'company'

    return [
      {
        target,
        id,
        label: name === undefined ? TARGET_LABELS[target] : `${TARGET_LABELS[target]}: ${name}`,
        origin,
        widens,
        ticked: origin === 'created' && !widens,
      },
    ]
  })
}

/**
 * The address the form's email field holds in this submission, trimmed and
 * lowercased as the server stores a blocked address.
 *
 * @returns null when the form's current fields have no email answer in this
 *   submission. The server then refuses to block a sender, so the
 *   confirmation does not offer it.
 */
export function submittedEmail(
  fields: readonly Pick<FormField, 'id' | 'mapTo'>[],
  submission: Pick<FormSubmission, 'answers'>,
): string | null {
  const field = fields.find((candidate) => candidate.mapTo === PERSON_EMAIL_TARGET)
  const answer = field === undefined ? undefined : submission.answers[field.id]?.trim().toLowerCase()

  return answer === undefined || answer.length === 0 ? null : answer
}

/**
 * Whether "Block this sender" starts ticked: only when the submission created
 * the person. When it matched one, the address belongs to somebody already in
 * the CRM, and a stranger may have typed a real contact's address. When nobody
 * recorded which, the same doubt applies.
 */
export function blockSenderStartsTicked(
  submission: Pick<FormSubmission, 'personId' | 'createdRecordIds'>,
): boolean {
  return (
    submission.personId !== null &&
    submission.createdRecordIds !== null &&
    submission.createdRecordIds.includes(submission.personId)
  )
}
