import type {
  FormSpamReason,
  FormSubmissionActionEntry,
  FormSubmissionStatus,
  PipelineKind,
} from '@kelpie/schemas'

import { toEventActor } from '../../lib/actor.ts'
import { UNIQUE_VIOLATION, describeWriteFailure, postgresErrorCode } from '../../lib/database.ts'
import type { Database } from '../../lib/database.ts'
import { AppError } from '../../lib/errors.ts'
import type { IdFactory } from '../../lib/ids.ts'
import type { JobHandle } from '../../lib/jobs.ts'
import type { Logger } from '../../lib/logger.ts'
import { requireCapability } from '../../runtime/entitlements.ts'
import type { EntitlementRegistry } from '../../runtime/entitlements.ts'
import { moduleCapabilityName } from '../../runtime/moduleConfig.ts'
import type {
  BufferedEvents,
  Transaction,
  TransactionOptions,
  TransactionScope,
} from '../../runtime/transaction.ts'
import type { ActivityRecorder, SystemActor } from '../activities/recorder.ts'
import { describeCreationVia, describeFormSubmission } from '../activities/wording.ts'
import type { Actor } from '../auth/actor.ts'
import { requireWorkspaceId } from '../auth/actor.ts'
import '../companies/events.ts'
import * as companyRepository from '../companies/repository.ts'
import type { CompanyRecord } from '../companies/repository.ts'
import * as dealRepository from '../deals/repository.ts'
import '../deals/events.ts'
import * as enquiryRepository from '../enquiries/repository.ts'
import '../enquiries/events.ts'
import '../events/catalog.ts'
import * as eventRepository from '../events/repository.ts'
import '../lists/events.ts'
import * as listsRepository from '../lists/repository.ts'
import * as opportunityRepository from '../opportunities/repository.ts'
import '../opportunities/events.ts'
import * as partnershipRepository from '../partnerships/repository.ts'
import '../partnerships/events.ts'
import * as consentPurposesRepository from '../consent-purposes/repository.ts'
import * as customFieldsRepository from '../custom-fields/repository.ts'
import { CUSTOM_FIELD_OBJECT_TYPES } from '../custom-fields/schema.ts'
import '../people/events.ts'
import { grantPersonConsentIfAbsent } from '../people/personConsentWrites.ts'
import * as peopleRepository from '../people/repository.ts'
import type { PersonRecord } from '../people/repository.ts'
import * as personLinks from '../personLinks.ts'
import * as pipelineRepository from '../pipelines/repository.ts'
import '../positions/events.ts'
import * as positionRepository from '../positions/repository.ts'
import { targetExists } from '../recordTargets.ts'
import * as raiseRepository from '../raises/repository.ts'
import '../raises/events.ts'
import * as workspaceRepository from '../workspace/repository.ts'
import './events.ts'
import { answersNotHeld } from './answersNotHeld.ts'
import type { SendFormEmailsData } from './emailJob.ts'
import {
  DEAL_CLOSE_HORIZON_DAYS,
  companyNameFrom,
  describeAnswers,
  expandNameTemplate,
  expectedCloseFrom,
  fillPhonesBlank,
  findAnswerProblems,
  findUnknownAnswers,
  mapAnswers,
  mergeTags,
  readConsentGrants,
  readIntent,
  readListChoices,
} from './mapping.ts'
import type { Answers, ConsentGrant, MappedAnswers, SubmitIntent } from './mapping.ts'
import * as repository from './repository.ts'
import type { FormFieldRecord, FormRecord, FormSubmissionRecord } from './repository.ts'
import { EXISTING_RECORD_REASON, checkMappedAnswers } from './mappedValueChecks.ts'
import type { RefusedMappedValue } from './mappedValueChecks.ts'
import { SPAM_RETENTION_DAYS } from './spam.ts'
import type { SpamCheck, SpamCheckInput } from './spam.ts'
import type { BlockedSendersService } from './blockedSenders.ts'
import {
  NEW_COMPANY_DEFAULTS,
  NEW_PERSON_DEFAULTS,
  applyCompanyMappedFields,
  applyDealMappedFields,
  applyEnquiryMappedFields,
  applyOpportunityMappedFields,
  applyPartnershipMappedFields,
  applyPersonMappedFields,
} from './applySubmissionFields.ts'

/**
 * The public submit rules, server-side.
 *
 * This is the port of `processFormSubmission` from `mockups/src/data/seed.ts`.
 * The pure half of those rules lives in `mapping.ts`; what is left here is the
 * upserts, in one transaction, so a submission never records a person that was
 * rolled back.
 *
 * A submit takes no `Actor`. It arrives with no credentials, and the workspace
 * id and form slug in the URL are all it names. Every query below is scoped to
 * the workspace of the form those two resolve to.
 *
 * A submit the spam check catches (`spam.ts`), or one from an address on the
 * workspace's block list (`blockedSenders.ts`), is stored as `spam` and stops
 * there. `release` is the one operation here with an `Actor`: a member takes a
 * submission out of quarantine, and the same rules run on its stored answers.
 */

/** What the timeline calls a row a form wrote. */
const FORM_ACTOR: SystemActor = { kind: 'system', label: 'Form' }

/**
 * Used when a form creates deals and nobody wrote a name template.
 *
 * The board has to show something, and the company is what a reader of an
 * inbound deal looks for. The mockup's own default adds " — website"; that
 * belongs to a form somebody configured, not to the fallback.
 */
const DEFAULT_DEAL_NAME_TEMPLATE = '{{company.name}}'

export interface SubmissionDependencies {
  readonly db: Database
  readonly transaction: TransactionScope
  readonly createId: IdFactory
  readonly now: () => Date
  readonly recordActivity: ActivityRecorder
  /** A submit into a workspace that has turned the forms module off is refused. */
  readonly entitlements: EntitlementRegistry
  /** Enqueued inside the submit's transaction when the form sends an email. */
  readonly sendEmailsJob: JobHandle<SendFormEmailsData>
  readonly spamCheck: SpamCheck
  /** A submit from an address a member blocked is held, whatever the form's spam setting. */
  readonly blockedSenders: Pick<BlockedSendersService, 'isBlocked'>
  readonly log: Logger
}

/** What the submit created or matched. Each id is null when the rule did not apply. */
export interface SubmitOutcome {
  readonly submissionId: string
  readonly formId: string
  /** `spam` when the submit was held: every record id below is then null. */
  readonly status: FormSubmissionStatus
  readonly personId: string | null
  readonly companyId: string | null
  readonly positionId: string | null
  readonly dealId: string | null
  readonly opportunityId: string | null
  readonly partnershipId: string | null
  readonly enquiryId: string | null
  readonly submittedAt: Date
  /** Echoed so an embed can render it without a second request. */
  readonly thankYouMessage: string
  /**
   * Per-action outcome from the post-submit runner, in the order attempted.
   * Empty for a form with no post-actions configured. Never crosses the public
   * wire (see `publicRoutes.ts`); the authenticated Submissions read carries
   * it in full.
   */
  readonly actionLog: readonly FormSubmissionActionEntry[]
}

export interface FormSubmitService {
  /**
   * A submit the spam check catches resolves like any other, with
   * `status: 'spam'`.
   *
   * @throws AppError 404 unknown form, 409 paused, 422 unusable answers.
   */
  submit(
    workspaceId: string,
    slug: string,
    answers: Answers,
    spam?: SpamCheckInput,
  ): Promise<SubmitOutcome>
  /**
   * Takes a `spam` submission out of quarantine and runs the submit rules on
   * its stored answers.
   *
   * @returns The submission, now `accepted`, with its links and action log.
   * @throws AppError 404 unknown form or submission, 409 not held as spam
   *   (released by somebody else first), 409 when the stored answers name a
   *   field the form no longer has, with one detail per unknown id, 422 when
   *   the form's fields changed and the stored answers no longer fit.
   */
  release(actor: Actor, formId: string, submissionId: string): Promise<FormSubmissionRecord>
}

/**
 * One post-submit action's outcome, as its `work` returns it. `skipped`
 * means the action was configured but its precondition was absent (a
 * company-tag merge on a submit that resolved no company); the runner logs
 * it and moves on. `ok` means the action ran; the runner forwards every
 * event the action emitted.
 */
interface ActionResult<T> {
  readonly status: 'ok' | 'skipped'
  readonly detail: string
  readonly value?: T
}

/** One event pending forwarding after a savepoint's `ok` return. */
interface PendingEvent {
  readonly name: Parameters<BufferedEvents['emit']>[0]
  readonly target: Parameters<BufferedEvents['emit']>[1]
  readonly data: unknown
}

/** What a set of answers will write, once the values no record takes are set aside. */
interface ReadAnswers {
  readonly intent: SubmitIntent
  /** Mapped answers the records' own `PATCH` schemas accept. */
  readonly mapped: MappedAnswers
  /** Mapped answers left out of every write. They stay on the submission. */
  readonly refused: readonly RefusedMappedValue[]
}

/** A record, and whether this submit is what put it there. */
interface Upserted<TRecord extends { readonly id: string }> {
  readonly record: TRecord
  readonly created: boolean
  /** Columns this submit filled in on an existing record. Empty on a create. */
  readonly filled: readonly string[]
}

/** The bare shape `emitRecordEvents` needs of a Position. */
interface PositionLink {
  readonly id: string
  readonly title: string
}

/** What a submit touched, for the events published after commit. */
interface TouchedRecords {
  readonly person: Upserted<PersonRecord>
  readonly company: Upserted<CompanyRecord> | undefined
  readonly position: Upserted<PositionLink> | undefined
}

/**
 * One `record.created` per record this submit invented (person, company,
 * position), and one `record.updated` per record it filled a blank on. The
 * pipeline creates (deal, opportunity, partnership) publish their own
 * `*.created` events from inside their action's shim so a rolled-back
 * savepoint drops the event alongside the row.
 *
 * A submit that matched an existing person and changed nothing about them
 * emits neither: a consumer mirroring the CRM has nothing to mirror, and
 * `form.submitted` already says the submission happened.
 */
function emitRecordEvents(
  events: BufferedEvents,
  workspaceId: string,
  touched: TouchedRecords,
): void {
  emitUpsertEvent(events, 'person', touched.person)

  if (touched.company !== undefined) {
    emitUpsertEvent(events, 'company', touched.company)
  }
  if (touched.position !== undefined) {
    emitUpsertEvent(events, 'position', touched.position)
  }

  // workspaceId is used by the transaction scope's envelope stamping; the
  // parameter stays on the signature so future call sites keep the same shape.
  void workspaceId
}

/**
 * Dispatches the created/updated event owned by the record's module for one
 * upsert. Split from the loop above so TypeScript can correlate the object
 * type with its typed event name at each call site.
 */
function emitUpsertEvent(
  events: BufferedEvents,
  objectType: 'person' | 'company' | 'position',
  outcome: { readonly created: boolean; readonly record: { readonly id: string }; readonly filled: readonly string[] },
): void {
  if (outcome.created) {
    switch (objectType) {
      case 'person':
        events.emit('people.person.created', { type: 'person', id: outcome.record.id }, {})
        return
      case 'company':
        events.emit('companies.company.created', { type: 'company', id: outcome.record.id }, {})
        return
      case 'position':
        events.emit(
          'positions.position.created',
          { type: 'position', id: outcome.record.id },
          {},
        )
        return
    }
  }

  if (outcome.filled.length === 0) {
    return
  }

  const changed = outcome.filled

  switch (objectType) {
    case 'person':
      events.emit(
        'people.person.updated',
        { type: 'person', id: outcome.record.id },
        { changed },
      )
      return
    case 'company':
      events.emit(
        'companies.company.updated',
        { type: 'company', id: outcome.record.id },
        { changed },
      )
      return
    case 'position':
      events.emit(
        'positions.position.updated',
        { type: 'position', id: outcome.record.id },
        { changed },
      )
      return
  }
}

export function createFormSubmitService(dependencies: SubmissionDependencies): FormSubmitService {
  /**
   * Upserts the Person, matched on the normalised address.
   *
   * The answers are written only on a person this submit creates. On a person
   * it matched, the one thing it stamps is `lastContactedAt`: that records
   * when this person was last in touch, and filling the form in is them being
   * in touch. It is not a value the visitor chose, and it is not reported as
   * a change, because a consumer watching for edits does not want a
   * notification every time somebody says hello.
   */
  async function upsertPerson(
    tx: Transaction,
    workspaceId: string,
    intent: SubmitIntent,
  ): Promise<Upserted<PersonRecord>> {
    const now = dependencies.now()
    const existing = await peopleRepository.findPersonByEmail(tx, workspaceId, intent.email)

    if (existing === undefined) {
      const phones = fillPhonesBlank([], intent.personPhone)
      const created = await peopleRepository.insertPerson(tx, {
        id: dependencies.createId('person'),
        workspaceId,
        name: intent.personName,
        firstName: intent.personFirstName ?? null,
        lastName: intent.personLastName ?? null,
        email: intent.email,
        lastContactedAt: now,
        ...(phones === undefined ? {} : { phones: [...phones] }),
        ...NEW_PERSON_DEFAULTS,
      })

      return { record: created, created: true, filled: phones === undefined ? [] : ['phones'] }
    }

    // Nothing the visitor typed is written here. The address matched, and an
    // address is a claim anybody can make, so it gives no right to change the
    // person the team already has.
    const updated = await peopleRepository.updatePerson(tx, workspaceId, existing.id, {
      lastContactedAt: now,
      updatedAt: now,
    })

    if (updated === undefined) {
      throw new Error(`Person ${existing.id} disappeared during a form submit`)
    }

    return { record: updated, created: false, filled: [] }
  }

  /**
   * Upserts the Company, by domain when there is one and by name otherwise
   * (`docs/guides/forms.md`).
   *
   * The name and the domain are written only on a company this submit
   * creates. A company it matched is matched on a claim: names are not unique
   * and anybody can type one, or a domain. The domain is also what the
   * email-domain linker attaches people to a company by, so a stranger who
   * names an existing company must not be able to give it a domain of their
   * own. They are still linked to it, which is what a lead saying where they
   * work is for.
   *
   * @returns undefined when the answers said nothing about a company, which is
   *   the ordinary case for a form collecting only a name and an address.
   */
  async function upsertCompany(
    tx: Transaction,
    workspaceId: string,
    intent: SubmitIntent,
  ): Promise<Upserted<CompanyRecord> | undefined> {
    const name = companyNameFrom(intent)

    if (name === undefined) {
      return undefined
    }

    const byDomain =
      intent.companyDomain === undefined
        ? undefined
        : await companyRepository.findCompanyByDomain(tx, workspaceId, intent.companyDomain)
    const existing =
      byDomain ??
      (intent.companyName === undefined
        ? undefined
        : await companyRepository.findCompanyByName(tx, workspaceId, intent.companyName))

    if (existing === undefined) {
      const created = await companyRepository.insertCompany(tx, {
        id: dependencies.createId('company'),
        workspaceId,
        name,
        domain: intent.companyDomain ?? null,
        ...NEW_COMPANY_DEFAULTS,
      })

      return { record: created, created: true, filled: [] }
    }

    return { record: existing, created: false, filled: [] }
  }

  /**
   * Links the person to the company, if a title arrived.
   *
   * A submit never creates a second Position at a company the person already
   * holds one at. An inbound "VP Sales" from somebody the team recorded as
   * "Sales Director" is the same job described differently, and two rows would
   * put them on the company page twice. The stored title wins, as everywhere
   * else in a submit.
   */
  async function upsertPosition(
    tx: Transaction,
    workspaceId: string,
    personId: string,
    companyId: string,
    title: string,
  ): Promise<Upserted<PositionLink>> {
    const held = await positionRepository.listPositionsAt(tx, workspaceId, personId, companyId)
    const sameTitle = held.find((position) => position.title.toLowerCase() === title.toLowerCase())

    if (sameTitle !== undefined) {
      return { record: sameTitle, created: false, filled: [] }
    }

    // A blank link holds no title to keep, so the submitted title fills it.
    const blank = held.find((position) => position.title === '')

    if (blank !== undefined) {
      const filled = await positionRepository.fillBlankPosition(tx, workspaceId, blank.id, {
        title,
        updatedAt: dependencies.now(),
      })

      if (filled !== undefined) {
        return { record: filled, created: false, filled: ['title'] }
      }
    }

    const first = held[0]

    if (first !== undefined) {
      return { record: first, created: false, filled: [] }
    }

    const created = await positionRepository.insertPosition(tx, {
      id: dependencies.createId('position'),
      workspaceId,
      personId,
      companyId,
      title,
    })

    return { record: created, created: true, filled: [] }
  }

  /**
   * The stage a form's created record opens in: the one the form names, or
   * the pipeline's first open stage. Shared by the three create-triggers.
   */
  async function openingStageId(
    tx: Transaction,
    workspaceId: string,
    kind: PipelineKind,
    configured: string | null,
  ): Promise<string> {
    if (configured !== null) {
      return configured
    }

    const stages = await pipelineRepository.listStagesOfKind(tx, workspaceId, kind)
    const first = stages.find((stage) => stage.open) ?? stages[0]

    if (first === undefined) {
      // Unreachable through the API: a workspace seeds its stages at creation
      // and the last stage of a pipeline cannot be removed.
      throw AppError.conflict(`This workspace has no ${kind} stages`)
    }

    return first.id
  }

  /**
   * Runs `work` under a nested `tx.transaction()` — a SAVEPOINT in
   * postgres-js — and captures every event the action emits into a local
   * buffer. On success (`ok` or `skipped`) the events are forwarded to the
   * real `BufferedEvents`; on throw the savepoint has already rolled back so
   * the events are discarded and a `{status: 'error'}` entry lands on the log.
   * Either way the outer transaction stays alive: the next action runs, and
   * the visitor's 201 survives.
   */
  async function runAction<T>(
    tx: Transaction,
    events: BufferedEvents,
    log: FormSubmissionActionEntry[],
    action: string,
    work: (inner: Transaction, emit: BufferedEvents['emit']) => Promise<ActionResult<T>>,
  ): Promise<T | undefined> {
    const pending: PendingEvent[] = []
    const emit: BufferedEvents['emit'] = (name, target, data) => {
      pending.push({ name, target, data })
    }

    try {
      const result = await tx.transaction(async (inner) => work(inner, emit))
      log.push({ action, status: result.status, detail: result.detail })

      for (const event of pending) {
        // The typed emit rejects an unrelated (name, data) pair; the shim
        // captured them as one call so the pair is already validated.
        events.emit(event.name, event.target, event.data as never)
      }

      return result.value
    } catch (error: unknown) {
      // Members read the action log, and it goes out in the submission's
      // event. An `AppError` is written for a caller to read. Any other
      // error is not: a query error's message holds the SQL and the values
      // the visitor typed. So the log gets a fixed line, and the server log
      // gets the cause without the message.
      if (error instanceof AppError) {
        log.push({ action, status: 'error', detail: error.message })
      } else {
        dependencies.log.warn('form submit could not run an action', {
          action,
          error: describeWriteFailure(error),
        })
        log.push({ action, status: 'error', detail: 'The action could not be completed' })
      }

      return undefined
    }
  }

  /**
   * Writes one record's mapped values under a savepoint.
   *
   * The values have passed the record's own `PATCH` schema by now, so a
   * failure here is one the schema cannot see (a database constraint, a row
   * deleted meanwhile). It must cost that one write and not the lead: the
   * savepoint rolls back, the log says so, and the record stays as it was.
   * Nothing is logged when it works, so the log of a healthy submit is only
   * the actions the form was configured to run.
   *
   * @returns The record after the write, or `record` unchanged when it failed.
   */
  async function writeMappedFields<TRecord>(
    tx: Transaction,
    log: FormSubmissionActionEntry[],
    objectType: string,
    record: TRecord,
    work: (inner: Transaction) => Promise<TRecord>,
  ): Promise<TRecord> {
    try {
      return await tx.transaction(async (inner) => work(inner))
    } catch (error: unknown) {
      // Broad on purpose, as in `runAction`: whatever went wrong, the savepoint
      // is gone and the submit carries on. The cause goes to the server log,
      // and the action log gets a line that is safe to show. The log gets no
      // error message: a query error's message holds the values the visitor
      // typed.
      dependencies.log.warn('form submit could not write mapped fields', {
        objectType,
        error: describeWriteFailure(error),
      })
      log.push({
        action: `map_fields:${objectType}`,
        status: 'error',
        detail: error instanceof AppError ? error.message : 'The mapped values could not be saved',
      })

      return record
    }
  }

  /**
   * Creates the Deal, when the form makes them and a company was resolved.
   *
   * A deal belongs to a company (`deals.company_id` is `NOT NULL`), so a submit
   * that resolved none creates no deal and says so through a null `deal_id` on
   * the submission rather than by inventing one.
   */
  async function createDeal(
    tx: Transaction,
    emit: BufferedEvents['emit'],
    workspaceId: string,
    form: FormRecord,
    intent: SubmitIntent,
    company: CompanyRecord,
    personId: string,
  ): Promise<string> {
    const id = dependencies.createId('deal')
    const owner = await workspaceRepository.findDefaultMember(tx, workspaceId)

    await dealRepository.insertDeal(tx, {
      id,
      workspaceId,
      name:
        intent.dealName ??
        expandNameTemplate(form.dealNameTemplate ?? DEFAULT_DEAL_NAME_TEMPLATE, {
          companyName: company.name,
          personName: intent.personName,
        }),
      companyId: company.id,
      stageId: await openingStageId(tx, workspaceId, 'deal', form.dealStageId),
      valueCents: 0,
      currency: null,
      ownerId: owner?.id ?? null,
      expectedClose: expectedCloseFrom(dependencies.now(), DEAL_CLOSE_HORIZON_DAYS),
    })

    await personLinks.linkPeople(
      tx,
      dependencies.createId,
      workspaceId,
      { targetType: 'deal', targetId: id },
      [personId],
    )

    await dependencies.recordActivity(tx, workspaceId, FORM_ACTOR, {
      targetType: 'deal',
      targetId: id,
      kind: 'created',
      ...describeCreationVia('Deal', form.name),
      subject: { type: 'form', id: form.id },
    })

    emit('deals.deal.created', { type: 'deal', id }, {})

    return id
  }

  /**
   * Creates the Opportunity, when the form makes them.
   *
   * `opportunities.company_id` is nullable, so a submit that resolved no
   * company still creates the opportunity, with the company link null. The
   * kind is required at form-write time (see `service.ts`), so it is always
   * present here.
   */
  async function createOpportunity(
    tx: Transaction,
    emit: BufferedEvents['emit'],
    workspaceId: string,
    form: FormRecord,
    intent: SubmitIntent,
    company: CompanyRecord | undefined,
    personId: string,
  ): Promise<string> {
    const id = dependencies.createId('opportunity')
    const owner =
      form.opportunityOwnerId === null
        ? await workspaceRepository.findDefaultMember(tx, workspaceId)
        : { id: form.opportunityOwnerId }

    await opportunityRepository.insertOpportunity(tx, {
      id,
      workspaceId,
      name:
        intent.opportunityName ??
        expandNameTemplate(form.opportunityNameTemplate ?? DEFAULT_DEAL_NAME_TEMPLATE, {
          companyName: company?.name ?? '',
          personName: intent.personName,
        }),
      // requireKindWhenCreating refuses an empty kind at write; the ?? is a
      // narrowing convenience, not a runtime fallback.
      kind: form.opportunityKind ?? '',
      stageId: await openingStageId(tx, workspaceId, 'opportunity', form.opportunityStageId),
      companyId: company?.id ?? null,
      ownerId: owner?.id ?? null,
      expectedClose: expectedCloseFrom(dependencies.now(), DEAL_CLOSE_HORIZON_DAYS),
    })

    await personLinks.linkPeople(
      tx,
      dependencies.createId,
      workspaceId,
      { targetType: 'opportunity', targetId: id },
      [personId],
    )

    await dependencies.recordActivity(tx, workspaceId, FORM_ACTOR, {
      targetType: 'opportunity',
      targetId: id,
      kind: 'created',
      ...describeCreationVia('Opportunity', form.name),
      subject: { type: 'form', id: form.id },
    })

    emit('opportunities.opportunity.created', { type: 'opportunity', id }, {})

    return id
  }

  /**
   * Creates the Partnership, when the form makes them and a company was
   * resolved. `partnerships.company_id` is `NOT NULL`, matching Deal.
   */
  async function createPartnership(
    tx: Transaction,
    emit: BufferedEvents['emit'],
    workspaceId: string,
    form: FormRecord,
    intent: SubmitIntent,
    company: CompanyRecord,
    personId: string,
  ): Promise<string> {
    const id = dependencies.createId('partnership')
    const owner =
      form.partnershipOwnerId === null
        ? await workspaceRepository.findDefaultMember(tx, workspaceId)
        : { id: form.partnershipOwnerId }
    const nextTouchpoint = expectedCloseFrom(dependencies.now(), DEAL_CLOSE_HORIZON_DAYS)

    await partnershipRepository.insertPartnership(tx, {
      id,
      workspaceId,
      name:
        intent.partnershipName ??
        expandNameTemplate(form.partnershipNameTemplate ?? DEFAULT_DEAL_NAME_TEMPLATE, {
          companyName: company.name,
          personName: intent.personName,
        }),
      companyId: company.id,
      stageId: await openingStageId(tx, workspaceId, 'partnership', form.partnershipStageId),
      kind: form.partnershipKind ?? '',
      nextTouchpoint,
      ownerId: owner?.id ?? null,
      goals: '',
      successLooksLike: '',
    })

    await personLinks.linkPeople(
      tx,
      dependencies.createId,
      workspaceId,
      { targetType: 'partnership', targetId: id },
      [personId],
    )

    await dependencies.recordActivity(tx, workspaceId, FORM_ACTOR, {
      targetType: 'partnership',
      targetId: id,
      kind: 'created',
      ...describeCreationVia('Partnership', form.name),
      subject: { type: 'form', id: form.id },
    })

    emit('partnerships.partnership.created', { type: 'partnership', id }, {})

    return id
  }

  /**
   * Creates the Enquiry, when the form makes them.
   *
   * `enquiries.company_id` is nullable, so a submit that resolved no company
   * still creates the enquiry. Enquiries have no `kind`; the form's optional
   * `enquirySource` is written to the enquiry's `source` column, or empty when
   * unset — an unclassified source reads as unclassified.
   */
  async function createEnquiry(
    tx: Transaction,
    emit: BufferedEvents['emit'],
    workspaceId: string,
    form: FormRecord,
    intent: SubmitIntent,
    company: CompanyRecord | undefined,
    personId: string,
  ): Promise<string> {
    const id = dependencies.createId('enquiry')
    const owner =
      form.enquiryOwnerId === null
        ? await workspaceRepository.findDefaultMember(tx, workspaceId)
        : { id: form.enquiryOwnerId }

    await enquiryRepository.insertEnquiry(tx, {
      id,
      workspaceId,
      name:
        intent.enquiryName ??
        expandNameTemplate(form.enquiryNameTemplate ?? DEFAULT_DEAL_NAME_TEMPLATE, {
          companyName: company?.name ?? '',
          personName: intent.personName,
        }),
      source: form.enquirySource ?? '',
      stageId: await openingStageId(tx, workspaceId, 'enquiry', form.enquiryStageId),
      companyId: company?.id ?? null,
      ownerId: owner?.id ?? null,
      convertedDealId: null,
    })

    await personLinks.linkPeople(
      tx,
      dependencies.createId,
      workspaceId,
      { targetType: 'enquiry', targetId: id },
      [personId],
    )

    await dependencies.recordActivity(tx, workspaceId, FORM_ACTOR, {
      targetType: 'enquiry',
      targetId: id,
      kind: 'created',
      ...describeCreationVia('Enquiry', form.name),
      subject: { type: 'form', id: form.id },
    })

    emit('enquiries.enquiry.created', { type: 'enquiry', id }, {})

    return id
  }

  /**
   * The form a public URL names, ready to accept answers.
   *
   * @throws AppError 404 for an unknown workspace or slug, 409 for a paused form.
   */
  async function requireOpenForm(workspaceId: string, slug: string): Promise<FormRecord> {
    const form = await repository.findFormBySlug(dependencies.db, workspaceId, slug)

    // An unknown workspace, an unknown slug and a deleted form all answer the
    // same 404, so a caller with no credentials cannot tell them apart.
    if (form === undefined) {
      throw AppError.notFound('Form not found')
    }

    // The public surface is ungated by the runtime (`runtime/registry.ts` gates
    // only credentialled routes), so a workspace that has turned the forms
    // module off is refused here, the same 403 the REST surface gives.
    await requireCapability(dependencies.entitlements, form.workspaceId, moduleCapabilityName('forms'))

    if (form.status === 'paused') {
      throw AppError.conflict('This form is not accepting submissions')
    }

    return form
  }

  /**
   * @throws AppError 409 when an answer names a field the form does not have
   *   (the page is stale), with one detail per unknown id; else 422 listing
   *   everything wrong with the answers at once.
   */
  function readAnswers(fields: readonly FormFieldRecord[], answers: Answers): ReadAnswers {
    // A stale page is checked first and alone. Its answers are for the old
    // fields, so checking them against the new ones would only add "is
    // required" errors for fields the visitor's page does not show.
    const unknown = findUnknownAnswers(fields, answers)

    if (unknown.length > 0) {
      throw AppError.conflict('This form has changed. Reload the page and try again.', unknown)
    }

    const problems = findAnswerProblems(fields, answers)

    if (problems.length > 0) {
      throw AppError.validationFailed('Some answers need attention', problems)
    }

    // A mapped value the record's own `PATCH` would refuse is treated as not
    // given, for the intent and for every write below alike.
    const { accepted, refused } = checkMappedAnswers(mapAnswers(fields, answers))
    const intent = readIntent(accepted)

    if (intent === undefined) {
      throw AppError.validationFailed('This form needs an email address', [
        { field: 'answers', message: 'No usable person.email answer' },
      ])
    }

    return { intent, mapped: accepted, refused }
  }

  /**
   * The purposes any grants name, keyed by id, so the submit transaction
   * knows the slug and label without a per-grant round trip.
   */
  async function loadPurposesForGrants(
    db: Database,
    workspaceId: string,
    grants: readonly ConsentGrant[],
  ): Promise<ReadonlyMap<string, { readonly slug: string; readonly label: string }>> {
    if (grants.length === 0) return new Map()
    const ids = Array.from(new Set(grants.map((grant) => grant.purposeId)))
    const rows = await consentPurposesRepository.listPurposesByIds(db, workspaceId, ids)
    return new Map(rows.map((row) => [row.id, { slug: row.slug, label: row.label }]))
  }

  /**
   * Writes each ticked grant as a `person_consents` row and appends an
   * Activity to the person carrying the verbatim statement. A consent the
   * person withdrew is not changed, and the Activity says so. A grant whose
   * purpose has since been removed is silently skipped — the form's own
   * consent field would have been left dangling anyway, and the submit
   * cannot know that from the answer alone.
   */
  async function applyFormConsentGrants(
    tx: Transaction,
    workspaceId: string,
    formId: string,
    formName: string,
    personId: string,
    grants: readonly ConsentGrant[],
    purposes: ReadonlyMap<string, { readonly slug: string; readonly label: string }>,
    deps: SubmissionDependencies,
  ): Promise<void> {
    if (grants.length === 0) return
    const now = deps.now()
    const source = `form:${formId}`
    for (const grant of grants) {
      const purpose = purposes.get(grant.purposeId)
      if (purpose === undefined) continue
      const { applied, status } = await grantPersonConsentIfAbsent(
        tx,
        workspaceId,
        personId,
        grant.purposeId,
        source,
        now,
      )
      // The exact text the visitor ticked — the field's per-purpose override
      // when set, else the workspace purpose's label. Recorded as the
      // Activity detail so the timeline shows what they actually saw.
      const ticked = grant.customLabel.length > 0 ? grant.customLabel : purpose.label
      const detail = grant.statement.length > 0 ? `${grant.statement} — ${ticked}` : ticked
      await deps.recordActivity(tx, workspaceId, FORM_ACTOR, {
        targetType: 'person',
        targetId: personId,
        kind: 'updated',
        // A consent the person already has a row for stays as it is, granted
        // or withdrawn: the submit proves nothing about who sent it. The
        // timeline keeps the attempt, so a person in the workspace can decide
        // what to do about it.
        action: applied
          ? `granted ${purpose.label} consent via ${formName}`
          : `kept ${purpose.label} consent ${status} after a submit of ${formName}`,
        detail,
      })
    }
  }

  /**
   * Runs the submit rules on one set of answers: core capture, then the
   * post-submit actions, then the submission row, its Activity, its emails and
   * its events, in one transaction.
   *
   * `held` is a `spam` submission a person is releasing. Its row is claimed
   * first and filled in at the end, where an ordinary submit inserts a new one.
   *
   * @throws AppError 409 when an answer names a field the form does not have,
   *   422 when the answers are not ones the form accepts, 409 when `held` was
   *   released by somebody else first.
   */
  async function capture(
    form: FormRecord,
    fields: readonly FormFieldRecord[],
    answers: Answers,
    held: FormSubmissionRecord | undefined,
    options: TransactionOptions,
  ): Promise<SubmitOutcome> {
    const { workspaceId } = form
    const { intent, mapped, refused } = readAnswers(fields, answers)
    const consentGrants = readConsentGrants(fields, answers)
    const listChoices = readListChoices(fields, answers)
    const customFieldDefinitions = (
      await Promise.all(
        CUSTOM_FIELD_OBJECT_TYPES.map((objectType) =>
          customFieldsRepository.definitionsForObject(dependencies.db, workspaceId, objectType),
        ),
      )
    ).flat()
    const [actionListRows, chosenListRows, attachTargets, consentPurposesForGrants] =
      await Promise.all([
        repository.listFormLists(dependencies.db, form.id),
        listsRepository.listListsById(dependencies.db, workspaceId, listChoices),
        repository.listAttachTargets(dependencies.db, form.id),
        loadPurposesForGrants(dependencies.db, workspaceId, consentGrants),
      ])
    // The form's own lists, then the ones the visitor ticked in an "Add to
    // list" field. A list in both is added once. A ticked id that no longer
    // names a list (deleted since the page loaded) is not here, so it is
    // skipped rather than failing the submit.
    const actionListIds = new Set(actionListRows.map((row) => row.listId))
    const formListRows = [
      ...actionListRows,
      ...chosenListRows.flatMap((row) =>
        !actionListIds.has(row.id) && (row.targetType === 'person' || row.targetType === 'company')
          ? [{ listId: row.id, targetType: row.targetType }]
          : [],
      ),
    ]

    return dependencies.transaction(async ({ tx, events, jobs }) => {
      const now = dependencies.now()

      // First, so a second release of the same submission stops here and
      // nothing below runs twice.
      if (
        held !== undefined &&
        (await repository.claimSpamSubmission(tx, workspaceId, form.id, held.id)) === undefined
      ) {
        throw AppError.conflict('This submission is not held as spam')
      }
      // Core capture: atomic. A failure here fails the submit; every
      // post-action below runs under its own savepoint and logs.
      const actionLog: FormSubmissionActionEntry[] = refused.map((value) => ({
        action: `map_field:${value.target}`,
        status: 'skipped',
        detail: value.reason,
      }))

      /**
       * Says on the log which answers a record that already existed does not
       * hold. Nothing is written on that record. An answer equal to what it
       * holds is left off the log: there is nothing in it for staff to copy.
       */
      const logNotWritten = (
        objectType: Parameters<typeof answersNotHeld>[0],
        record: Parameters<typeof answersNotHeld>[1],
      ): void => {
        for (const target of answersNotHeld(objectType, record, mapped, customFieldDefinitions)) {
          // Several raises can be attached, and one entry per answer is enough.
          if (actionLog.some((entry) => entry.action === `map_field:${target}`)) {
            continue
          }

          actionLog.push({
            action: `map_field:${target}`,
            status: 'skipped',
            detail: EXISTING_RECORD_REASON,
          })
        }
      }

      const personUpserted = await upsertPerson(tx, workspaceId, intent)
      let personRecord = personUpserted.record

      if (personUpserted.created) {
        personRecord = await writeMappedFields(tx, actionLog, 'person', personRecord, (inner) =>
          applyPersonMappedFields(
            inner,
            workspaceId,
            personUpserted.record,
            mapped,
            customFieldDefinitions,
            now,
          ),
        )
      } else {
        logNotWritten('person', personUpserted.record)
      }

      const person = { ...personUpserted, record: personRecord }

      const companyUpserted = await upsertCompany(tx, workspaceId, intent)
      let companyRecord = companyUpserted?.record

      if (companyUpserted?.created === true) {
        companyRecord = await writeMappedFields(
          tx,
          actionLog,
          'company',
          companyUpserted.record,
          (inner) =>
            applyCompanyMappedFields(
              inner,
              workspaceId,
              companyUpserted.record,
              mapped,
              customFieldDefinitions,
              now,
            ),
        )
      } else if (companyUpserted !== undefined) {
        logNotWritten('company', companyUpserted.record)
      }

      const company =
        companyUpserted === undefined || companyRecord === undefined
          ? undefined
          : { ...companyUpserted, record: companyRecord }
      const position =
        company === undefined || intent.positionTitle === undefined
          ? undefined
          : await upsertPosition(
              tx,
              workspaceId,
              person.record.id,
              company.record.id,
              intent.positionTitle,
            )

      // A position the person already holds keeps its title. A blank one this
      // submit filled was not held, so there is nothing to report.
      if (position !== undefined && !position.created && position.filled.length === 0) {
        logNotWritten('position', { title: position.record.title })
      }

      // Consent grants (from ticked `consent` fields) are core capture, not
      // post-actions: they commit with the person, and an Activity records
      // the exact statement text as it was shown to the visitor.
      await applyFormConsentGrants(
        tx,
        workspaceId,
        form.id,
        form.name,
        person.record.id,
        consentGrants,
        consentPurposesForGrants,
        dependencies,
      )

      // --- Create triggers ---

      const dealId = form.createDeal
        ? ((await runAction<string>(tx, events, actionLog, 'create_deal', async (inner, emit) => {
            if (company === undefined) {
              return { status: 'skipped', detail: 'no company resolved' }
            }
            const id = await createDeal(
              inner,
              emit,
              workspaceId,
              form,
              intent,
              company.record,
              person.record.id,
            )

            return { status: 'ok', detail: id, value: id }
          })) ?? null)
        : null

      const opportunityId = form.createOpportunity
        ? ((await runAction<string>(
            tx,
            events,
            actionLog,
            'create_opportunity',
            async (inner, emit) => {
              const id = await createOpportunity(
                inner,
                emit,
                workspaceId,
                form,
                intent,
                company?.record,
                person.record.id,
              )

              return { status: 'ok', detail: id, value: id }
            },
          )) ?? null)
        : null

      const partnershipId = form.createPartnership
        ? ((await runAction<string>(
            tx,
            events,
            actionLog,
            'create_partnership',
            async (inner, emit) => {
              if (company === undefined) {
                return { status: 'skipped', detail: 'no company resolved' }
              }
              const id = await createPartnership(
                inner,
                emit,
                workspaceId,
                form,
                intent,
                company.record,
                person.record.id,
              )

              return { status: 'ok', detail: id, value: id }
            },
          )) ?? null)
        : null

      const enquiryId = form.createEnquiry
        ? ((await runAction<string>(
            tx,
            events,
            actionLog,
            'create_enquiry',
            async (inner, emit) => {
              const id = await createEnquiry(
                inner,
                emit,
                workspaceId,
                form,
                intent,
                company?.record,
                person.record.id,
              )

              return { status: 'ok', detail: id, value: id }
            },
          )) ?? null)
        : null

      if (dealId !== null) {
        const deal = await dealRepository.findDeal(tx, workspaceId, dealId)

        if (deal !== undefined) {
          await writeMappedFields(tx, actionLog, 'deal', deal, (inner) =>
            applyDealMappedFields(inner, workspaceId, deal, mapped, customFieldDefinitions, now),
          )
        }
      }

      if (opportunityId !== null) {
        const opportunity = await opportunityRepository.findOpportunity(tx, workspaceId, opportunityId)

        if (opportunity !== undefined) {
          await writeMappedFields(tx, actionLog, 'opportunity', opportunity, (inner) =>
            applyOpportunityMappedFields(inner, workspaceId, opportunity, mapped, customFieldDefinitions, now),
          )
        }
      }

      if (partnershipId !== null) {
        const partnership = await partnershipRepository.findPartnership(tx, workspaceId, partnershipId)

        if (partnership !== undefined) {
          await writeMappedFields(tx, actionLog, 'partnership', partnership, (inner) =>
            applyPartnershipMappedFields(inner, workspaceId, partnership, mapped, customFieldDefinitions, now),
          )
        }
      }

      if (enquiryId !== null) {
        const enquiry = await enquiryRepository.findEnquiry(tx, workspaceId, enquiryId)

        if (enquiry !== undefined) {
          await writeMappedFields(tx, actionLog, 'enquiry', enquiry, (inner) =>
            applyEnquiryMappedFields(inner, workspaceId, enquiry, mapped, customFieldDefinitions, now),
          )
        }
      }

      // --- Tag merges ---

      if (form.personTags.length > 0) {
        await runAction<void>(tx, events, actionLog, 'tag_person', async (inner, emit) => {
          const merged = mergeTags(person.record.tags, form.personTags)

          if (!merged.changed) {
            return { status: 'ok', detail: 'no new tags' }
          }

          const now = dependencies.now()
          await peopleRepository.updatePerson(inner, workspaceId, person.record.id, {
            tags: [...merged.next],
            updatedAt: now,
          })
          emit(
            'people.person.updated',
            { type: 'person', id: person.record.id },
            { changed: ['tags'] },
          )

          return { status: 'ok', detail: `merged ${String(merged.next.length - person.record.tags.length)}` }
        })
      }

      if (form.companyTags.length > 0) {
        await runAction<void>(tx, events, actionLog, 'tag_company', async (inner, emit) => {
          if (company === undefined) {
            return { status: 'skipped', detail: 'no company resolved' }
          }

          const merged = mergeTags(company.record.tags, form.companyTags)

          if (!merged.changed) {
            return { status: 'ok', detail: 'no new tags' }
          }

          const now = dependencies.now()
          await companyRepository.updateCompany(inner, workspaceId, company.record.id, {
            tags: [...merged.next],
            updatedAt: now,
          })
          emit(
            'companies.company.updated',
            { type: 'company', id: company.record.id },
            { changed: ['tags'] },
          )

          return { status: 'ok', detail: `merged ${String(merged.next.length - company.record.tags.length)}` }
        })
      }

      // --- List memberships ---

      for (const row of formListRows) {
        await runAction<boolean>(
          tx,
          events,
          actionLog,
          `add_list:${row.listId}`,
          async (inner, emit) => {
            const targetId =
              row.targetType === 'person'
                ? person.record.id
                : row.targetType === 'company' && company !== undefined
                  ? company.record.id
                  : undefined

            if (targetId === undefined) {
              return { status: 'skipped', detail: 'no company resolved', value: false }
            }

            try {
              await listsRepository.insertListMember(inner, {
                id: dependencies.createId('listMember'),
                workspaceId,
                listId: row.listId,
                targetType: row.targetType,
                targetId,
                addedAt: dependencies.now(),
              })
            } catch (error: unknown) {
              if (postgresErrorCode(error) === UNIQUE_VIOLATION) {
                return { status: 'ok', detail: 'already a member', value: false }
              }

              throw error
            }

            emit(
              'lists.member.added',
              { type: row.targetType, id: targetId },
              { listId: row.listId },
            )

            return { status: 'ok', detail: targetId, value: true }
          },
        )
      }

      // --- Attach the submitter to pre-existing pipeline records ---

      for (const target of attachTargets) {
        await runAction<void>(
          tx,
          events,
          actionLog,
          `attach:${target.targetType}:${target.targetId}`,
          async (inner, emit) => {
            const targetType = target.targetType
            const targetId = target.targetId

            // Racing a target delete would fail the FK-less insert with the
            // same effect as an existence check: log an error, continue.
            if (!(await targetExists(inner, workspaceId, targetType, targetId))) {
              throw AppError.notFound(`${targetType} ${targetId} not found`)
            }

            if (targetType === 'event') {
              const { record, inserted } = await eventRepository.insertAttendanceIfAbsent(
                inner,
                {
                  id: dependencies.createId('attendance'),
                  workspaceId,
                  eventId: targetId,
                  personId: person.record.id,
                  status: 'registered',
                  source: 'form',
                  createdAt: now,
                  updatedAt: now,
                },
              )

              if (inserted) {
                emit('events.attendance.created', { type: 'attendance', id: record.id }, {})
              }

              return {
                status: 'ok',
                detail: inserted ? 'registered' : 'already registered',
              }
            }

            const inserted = await personLinks.linkPersonIfAbsent(
              inner,
              dependencies.createId,
              workspaceId,
              { targetType, targetId },
              person.record.id,
            )

            return {
              status: 'ok',
              detail: inserted ? 'linked' : 'already linked',
            }
          },
        )
      }

      // A raise is always one the form attaches to, never one this submit
      // made, so nothing mapped to a raise is written.
      for (const target of attachTargets) {
        const raise =
          target.targetType === 'raise'
            ? await raiseRepository.findRaise(tx, workspaceId, target.targetId)
            : undefined

        if (raise !== undefined) {
          logNotWritten('raise', raise)
        }
      }

      // --- Persist submission + core activity + record events ---

      // What a later mark as spam offers to delete by default. A record this
      // submit matched was there before it, so it is not on the list.
      const createdRecordIds = [
        ...(person.created ? [person.record.id] : []),
        ...(company?.created === true ? [company.record.id] : []),
        ...(position?.created === true ? [position.record.id] : []),
        ...[dealId, opportunityId, partnershipId, enquiryId].filter(
          (id): id is string => id !== null,
        ),
      ]
      const outcome = {
        personId: person.record.id,
        companyId: company?.record.id ?? null,
        positionId: position?.record.id ?? null,
        dealId,
        opportunityId,
        partnershipId,
        enquiryId,
        createdRecordIds,
        actionLog,
      }
      // A released submission keeps its row, and so its id and the time it
      // arrived. Only what the rules produced is new.
      const submission =
        held === undefined
          ? await repository.insertSubmission(tx, {
              id: dependencies.createId('formSubmission'),
              workspaceId,
              formId: form.id,
              answers,
              submittedAt: dependencies.now(),
              ...outcome,
            })
          : await repository.updateSubmission(tx, workspaceId, held.id, { ...outcome, heldAt: null })

      await dependencies.recordActivity(tx, workspaceId, FORM_ACTOR, {
        targetType: 'person',
        targetId: person.record.id,
        kind: 'created',
        ...describeFormSubmission(form.name, describeAnswers(fields, answers)),
        subject: { type: 'form', id: form.id },
      })

      // In this transaction, so a submit that rolls back sends nothing. The
      // job reads the form again when it runs; this only says which emails
      // this submission asked for.
      const emailKinds = [
        ...(form.notifyEmail ? (['notification'] as const) : []),
        ...(form.autoReply ? (['auto_reply'] as const) : []),
      ]

      if (emailKinds.length > 0) {
        await jobs.enqueue(dependencies.sendEmailsJob, {
          workspaceId,
          submissionId: submission.id,
          kinds: emailKinds,
        })
      }

      emitRecordEvents(events, workspaceId, { person, company, position })
      events.emit(
        'forms.submission.submitted',
        { type: 'submission', id: submission.id },
        {
          formId: form.id,
          submissionId: submission.id,
          opportunityId,
          partnershipId,
          enquiryId,
          actions: actionLog.map((entry) => ({ action: entry.action, status: entry.status })),
        },
      )

      return {
        submissionId: submission.id,
        formId: form.id,
        status: 'accepted',
        personId: person.record.id,
        companyId: company?.record.id ?? null,
        positionId: position?.record.id ?? null,
        dealId,
        opportunityId,
        partnershipId,
        enquiryId,
        submittedAt: submission.submittedAt,
        thankYouMessage: form.thankYouMessage,
        actionLog,
      }
    }, options)
  }

  /**
   * Stores a submit the spam check caught, or one from a blocked address, and
   * nothing else: no person, no email, no event. The outcome has the shape of
   * an accepted one, so the public response tells a bot nothing.
   */
  async function quarantine(
    form: FormRecord,
    answers: Answers,
    reason: FormSpamReason,
  ): Promise<SubmitOutcome> {
    const now = dependencies.now()
    const submission = await repository.insertSubmission(dependencies.db, {
      id: dependencies.createId('formSubmission'),
      workspaceId: form.workspaceId,
      formId: form.id,
      answers,
      status: 'spam',
      spamReason: reason,
      submittedAt: now,
      heldAt: now,
      createdRecordIds: [],
      actionLog: [],
    })

    // A form under attack gets a row for each attempt. This keeps the table to
    // what somebody could still want to release.
    await repository.deleteSpamSubmissionsBefore(
      dependencies.db,
      form.id,
      new Date(now.getTime() - SPAM_RETENTION_DAYS * 24 * 60 * 60 * 1000),
    )

    dependencies.log.info('form submission held as spam', {
      formId: form.id,
      submissionId: submission.id,
      reason,
    })

    return {
      submissionId: submission.id,
      formId: form.id,
      status: 'spam',
      personId: null,
      companyId: null,
      positionId: null,
      dealId: null,
      opportunityId: null,
      partnershipId: null,
      enquiryId: null,
      submittedAt: submission.submittedAt,
      thankYouMessage: form.thankYouMessage,
      actionLog: [],
    }
  }

  return {
    async submit(urlWorkspaceId, slug, answers, spam = {}) {
      const form = await requireOpenForm(urlWorkspaceId, slug)
      const fields = await repository.listFields(dependencies.db, form.id)

      // Before the spam check, so unusable answers are a 409 (a stale page) or
      // a 422 whatever the check would say, and the response never depends on
      // it.
      const { intent } = readAnswers(fields, answers)

      // Before the spam check and whatever the form's setting: a member chose
      // to block this address, and asking a CAPTCHA vendor about it is wasted.
      if (await dependencies.blockedSenders.isBlocked(form.workspaceId, intent.email)) {
        return quarantine(form, answers, 'blocked_sender')
      }

      const spamReason = await dependencies.spamCheck.check(form, spam)

      if (spamReason !== null) {
        return quarantine(form, answers, spamReason)
      }

      return capture(form, fields, answers, undefined, { workspaceId: form.workspaceId })
    },

    async release(actor, formId, submissionId) {
      const workspaceId = requireWorkspaceId(actor)
      const form = await repository.findForm(dependencies.db, workspaceId, formId)

      if (form === undefined) {
        throw AppError.notFound('Form not found')
      }

      const held = await repository.findSubmission(dependencies.db, workspaceId, formId, submissionId)

      if (held === undefined) {
        throw AppError.notFound('Submission not found')
      }

      if (held.status !== 'spam') {
        throw AppError.conflict('This submission is not held as spam')
      }

      // A paused form does not stop a release: pausing closes the form to
      // visitors, and this is a member acting on what already arrived.
      const fields = await repository.listFields(dependencies.db, form.id)

      // Before capture, which would refuse the same answers with the visitor's
      // "reload the page". A member cannot fix this by reloading: the answers
      // were stored for fields the form has since lost.
      const unknown = findUnknownAnswers(fields, held.answers)

      if (unknown.length > 0) {
        throw AppError.conflict(
          'This submission has answers for fields the form no longer has',
          unknown,
        )
      }

      await capture(form, fields, held.answers, held, {
        workspaceId,
        actor: toEventActor(actor),
      })

      const released = await repository.findSubmission(dependencies.db, workspaceId, formId, submissionId)

      if (released === undefined) {
        throw new Error(`Form submission ${submissionId} disappeared during a release`)
      }

      return released
    },
  }
}
