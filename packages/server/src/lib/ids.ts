import { ulid } from 'ulid'

/**
 * Identifiers are `<prefix>_<ulid>`. This table is the single source of the
 * id prefixes; nothing else may hardcode one.
 */
export const idPrefixes = {
  workspace: 'ws',
  user: 'usr',
  session: 'ses',
  passwordResetToken: 'pwr',
  /** Never returned over the wire either, for the same reason as `passwordResetToken`. */
  emailVerificationToken: 'evt',
  teamMember: 'mem',
  invite: 'inv',
  apiKey: 'key',
  /** An MCP client known to the authorization server. Deployment-wide, like a user. */
  oauthClient: 'ocl',
  /**
   * A pending authorize request, between `/oauth/authorize` and the consent
   * page's answer. Appears in the consent page's URL.
   */
  oauthRequest: 'oar',
  /** One approval on the consent page: a client, a user, and one or more grants. */
  oauthConnection: 'ocn',
  /** One user's approval of one client for one workspace. */
  oauthGrant: 'ogr',
  /** Never returned over the wire: a code or token row is found by its hash. */
  oauthToken: 'otk',
  person: 'per',
  company: 'com',
  position: 'pos',
  pipelineStage: 'stage',
  deal: 'deal',
  enquiry: 'enq',
  opportunity: 'opp',
  partnership: 'prt',
  raise: 'rse',
  role: 'role',
  candidate: 'cand',
  planItem: 'plan',
  decision: 'dec',
  note: 'note',
  activity: 'act',
  list: 'list',
  listMember: 'lmem',
  /**
   * Never returns over the wire either: `person_links` has no routes of its
   * own — the link surfaces as a `person_ids` array on each pipeline record —
   * so the prefix is not a public one, matching `idem`
   * and `rl`. It still comes from this factory rather than a bare ULID call,
   * so every id in the database is generated the same, injectable way.
   */
  personLink: 'plink',
  handbookPage: 'hb',
  customFieldDefinition: 'fld',
  consentPurpose: 'cnp',
  form: 'form',
  formField: 'ff',
  formSubmission: 'sub',
  /**
   * One message a form's email job sent or tried to send. Never returned over
   * the wire: the outcome reaches a reader through the submission's
   * `action_log`, so the prefix is not a public one.
   */
  formEmailSend: 'fes',
  /** An address on a workspace's block list for form submits. */
  formBlockedSender: 'fbs',
  webhook: 'wh',
  /** One settled delivery. The prefix arrived with the delivery log. */
  webhookDelivery: 'whd',
  agentRegistration: 'ag',
  agentRun: 'run',
  importJob: 'imp',
  /** One run of one bulk action over a fixed set of records. */
  bulkJob: 'bjob',
  /** Never returns over the wire either: identified by `(workspace_id, module_id)` instead. */
  moduleSetting: 'mset',
  /**
   * `idempotency_keys` has no routes of its own and never returns this id over
   * the wire, so it is not a public prefix. It still comes
   * from this factory rather than a bare `ulid()` call, so every id in the
   * database is generated the same, injectable way.
   */
  idempotencyKey: 'idem',
  /**
   * Not returned over the wire either, for the same reason as `idempotencyKey`:
   * a bucket is bookkeeping the rate limiter owns, not a resource with routes.
   */
  rateLimitBucket: 'rl',
  /**
   * One published domain event. Stamped on the envelope so downstream consumers
   * (webhooks, MCP subscribers, an eventual outbox) have a stable idempotency
   * key. Not persisted by core.
   */
  event: 'ev',
  /**
   * A dated CRM gathering. The public prefix is `event_`; the factory key is
   * `crmEvent` because `event` already stamps domain-event envelopes as `ev_`.
   */
  crmEvent: 'event',
  attendance: 'atnd',
  /**
   * Never returns over the wire: associations nest on the Event and on
   * `GET /v1/event-associations`. Same reason as `personLink`.
   */
  eventAssociation: 'elink',
} as const

export type ObjectKind = keyof typeof idPrefixes

export type IdFactory = (kind: ObjectKind) => string

/**
 * Builds the id factory. The ULID generator is injected so tests can pin ids;
 * production passes nothing and gets time-ordered ULIDs.
 */
export function createIdFactory(generateUlid: () => string = ulid): IdFactory {
  return (kind: ObjectKind): string => `${idPrefixes[kind]}_${generateUlid()}`
}
