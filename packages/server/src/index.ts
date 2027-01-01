// Carries each module's `KelpieEventMap` augmentation into the emitted
// `index.d.ts` so consumers installed from npm get a typed `event.data`. See
// `modules/eventCatalogs.ts` for why the entry point has to reference them.
import './modules/eventCatalogs.ts'

export { createApp } from './app.ts'
export type { AppDependencies, AppBindings } from './app.ts'

export { bootAssembly } from './boot.ts'
export type { AssemblyBoot } from './boot.ts'

export { startWorker } from './worker.ts'

export { createJobsRuntime } from './runtime/jobs.ts'
export type { JobsRuntime, JobsRuntimeOptions } from './runtime/jobs.ts'
export { deadLetterQueueName } from './lib/jobs.ts'
export type {
  DeadLetterContext,
  DeadLetterHandler,
  EnqueueOptions,
  JobContext,
  JobDefaults,
  JobDefinition,
  JobGroup,
  JobHandle,
  JobHandler,
  JobRegistry,
  TransactionJobs,
} from './lib/jobs.ts'

export { WebBundleError, serveWebBundle } from './webBundle.ts'
export type { WebBundleOptions } from './webBundle.ts'

export { ConfigurationError, loadConfig } from './lib/config.ts'
export type { Environment, KelpieConfig, LogLevel, RuntimeMode } from './lib/config.ts'

export { fromEnv, isFromEnvMarker, resolveMarker, resolveMarkers } from './lib/fromEnv.ts'
export type { ConfigValue, FromEnvMarker, FromEnvProblem, ResolveResult } from './lib/fromEnv.ts'

export { defineKelpieConfig, resolveKelpieConfig } from './lib/kelpieConfigFile.ts'
export type {
  DatabasePoolInput,
  EmailInput,
  KelpieConfigInput,
  RateLimitBudgetInput,
  RateLimitInput,
  SecretEncryptionInput,
} from './lib/kelpieConfigFile.ts'

export { appUrlConfigSchema } from './lib/appUrl.ts'
export type { AppUrlConfig } from './lib/appUrl.ts'

export { resolveClientIpFrom } from './lib/clientIp.ts'

export { ModuleConfigFileError, readModuleConfigFile } from './lib/moduleConfig.ts'

export {
  FOREIGN_KEY_VIOLATION,
  RESTRICT_VIOLATION,
  UNIQUE_VIOLATION,
  connectDatabase,
  isReferenceViolation,
  postgresErrorCode,
} from './lib/database.ts'
export type { Database, DatabaseConnection, DatabaseProbe } from './lib/database.ts'
export { DEFAULT_DATABASE_POOL } from './lib/databasePool.ts'
export type { DatabasePoolConfig } from './lib/databasePool.ts'

export * as schema from './schema/index.ts'

export { PermanentEmailError, createLogEmailSender, emailConfigSchema, isPermanentEmailError } from './lib/email.ts'
export type { EmailConfig, EmailMessage, EmailSender } from './lib/email.ts'
export { renderEmail, renderTextEmail } from './lib/emailContent.ts'
export type { EmailAction, EmailContent, EmailHeaderLink, RenderedEmail } from './lib/emailContent.ts'
export { CAPTCHA_PROVIDER_VARIABLE } from './lib/captcha.ts'
export type { CaptchaAccess, CaptchaProvider, CaptchaWidget } from './lib/captcha.ts'

export { SMTP_EMAIL_PROVIDER, createSmtpEmailModule, createSmtpEmailSender } from './modules/smtp-email/index.ts'
export type { SmtpEmailConfig, SmtpEmailModuleOptions, SmtpTransport } from './modules/smtp-email/index.ts'

export { MINIMUM_PASSWORD_LENGTH, hashPassword, isPasswordStrongEnough, verifyPassword } from './lib/passwords.ts'
export { generateToken, hashToken, tokenHashesMatch } from './lib/tokens.ts'

export {
  SecretDecryptionError,
  createSecretCipher,
  secretEncryptionConfigSchema,
} from './lib/secrets.ts'
export type { SecretCipher, SecretEncryptionConfig } from './lib/secrets.ts'

export {
  AppError,
  ExternalSignInError,
  describeThrown,
  describeValidationIssue,
  internalErrorBody,
  toErrorBody,
  toErrorDetails,
} from './lib/errors.ts'
// For a module's own cookie-authenticated routes outside `/v1`.
export { createCrossSiteGuardMiddleware } from './lib/crossSiteGuard.ts'
// For a module's own `POST` whose response carries a secret shown once.
export { withholdFromReplay } from './lib/http.ts'
export type {
  ErrorBody,
  ErrorCode,
  ErrorDetail,
  ErrorStatus,
  ExternalSignInRefusal,
  ValidationIssue,
} from './lib/errors.ts'

export { createIdFactory, idPrefixes } from './lib/ids.ts'
export type { IdFactory, ObjectKind } from './lib/ids.ts'

export {
  createCaptureTransport,
  createLogger,
  createStdoutTransport,
  createTransportForDestination,
} from './lib/logger.ts'
export type { CreateLoggerOptions, LogFields, Logger, LoggingDestination } from './lib/logger.ts'

export type {
  AccountDeletion,
  AccountDeletionHandler,
  AgentDispatchOutcome,
  AgentDispatchRegistry,
  AgentDispatcher,
  AppRateLimitOptions,
  CompletedSignIn,
  CompletedSignInAccount,
  ExternalSignInHandler,
  KelpieModule,
  McpAuthorization,
  McpTool,
  McpToolDefinition,
  McpToolRegistry,
  ModuleCatalogEntry,
  EmailChangeAttempt,
  EmailChangeGuard,
  EmailChangeVerdict,
  ModuleContext,
  RouteScopeDeclaration,
  SchemaContribution,
  SignUpAttempt,
  SignUpGuard,
  SignUpVerdict,
  VerifiedIdentity,
} from './runtime/module.ts'

export {
  NO_CONTENT,
  booleanQuery,
  capQuery,
  crudRoutes,
  enumQuery,
  idQuery,
  pageQuery,
  termQuery,
} from './lib/routeDescriptions.ts'
export type {
  CrudResource,
  NamedSchema,
  QueryParameterDescription,
  RequestBodyDescription,
  ResponseDescription,
  RouteDescription,
} from './lib/routeDescriptions.ts'
export { buildOpenApiDocument } from './lib/openapi.ts'
export type { OpenApiDocument } from './lib/openapi.ts'

export { ModuleBootError, orderModules } from './runtime/order.ts'

export { createEntitlementRegistry, limitFor, requireCapability } from './runtime/entitlements.ts'
export type {
  Capability,
  Entitlement,
  EntitlementRegistry,
  FlagCapability,
  GrantProvider,
  LimitCapability,
} from './runtime/entitlements.ts'

export { bulkActionScopesFor } from './runtime/bulkActions.ts'
export type {
  BulkAction,
  BulkActionDefinition,
  BulkActionDownload,
  BulkActionRegistry,
  BulkActionResource,
  BulkActionScope,
  BulkActionTarget,
  BulkActionTargetDefinition,
  BulkCustomFieldsCapability,
  BulkOwnerCapability,
  BulkRecordOutcome,
  BulkRunContext,
  BulkTagsCapability,
  BulkTargetCapabilities,
} from './runtime/bulkActions.ts'

export { RECORDS_LIMIT, SEATS_LIMIT } from './modules/workspace/capabilities.ts'

export {
  RECORD_OBJECT_TYPES,
  checkEventCycle,
  createEventBus,
  currentEventChain,
} from './runtime/events.ts'
export type {
  AccountEventName,
  AnyEventEnvelope,
  AnyEventHandler,
  CycleGuardOutcome,
  EventBus,
  EventBusOptions,
  EventCatalog,
  EventChainEntry,
  EventEnvelope,
  EventHandler,
  EventName,
  EventWorkspace,
  KelpieAccountEvents,
  KelpieEventMap,
  RecordObjectType,
  SubscribeOptions,
  WorkspaceEventName,
} from './runtime/events.ts'
export type { ModuleEventCatalog } from './runtime/module.ts'

export { createTransactionScope } from './runtime/transaction.ts'
export type {
  BufferedEvents,
  EmitOptions,
  EnqueueOnTransaction,
  Transaction,
  TransactionContext,
  TransactionOptions,
  TransactionScope,
  TransactionScopeDependencies,
} from './runtime/transaction.ts'

export { planMigrations, runMigrations } from './runtime/migrate.ts'
export type { MigrationPlanStep } from './runtime/migrate.ts'

export { coreMigrationsDirectory, coreModules } from './modules/core.ts'
export type { AgentRunSettledData } from './modules/agent-tasks/events.ts'

// The optional `ai` module. Not in `coreModules`: an assembly lists it, and
// passes `resealAiSecrets` to `runReseal`'s `extraPasses`.
export { aiMigrationsDirectory, createAiModule } from './modules/ai/index.ts'
export type { AiModuleOptions, AiProviderFactory } from './modules/ai/index.ts'
export type { AiRunSettledData } from './modules/ai/events.ts'
export { resealAiSecrets } from './modules/ai/reseal.ts'
export { AI_RUNS_LIMIT } from './modules/ai/rules.ts'
export type {
  AiCompletionRequest,
  AiCompletionResult,
  AiMessage,
  AiProviderPort,
  AiStopReason,
} from './modules/ai/provider.ts'

export { resealStoredSecrets, runReseal } from './modules/reseal.ts'
export type { ResealColumnOutcome, ResealOutcome, ResealPass, RunResealOptions } from './modules/reseal.ts'

export {
  ACCOUNT_DELETION_EXIT_DELETED,
  ACCOUNT_DELETION_EXIT_FAULT,
  ACCOUNT_DELETION_EXIT_REFUSED,
  ACCOUNT_DELETION_EXIT_UNKNOWN,
  ACCOUNT_DELETION_EXIT_USAGE,
  operatorAssemblyFrom,
  runAccountDeletion,
  runDeleteAccountCommand,
} from './modules/auth/operatorDeletion.ts'
export type {
  DeleteAccountCommandOptions,
  OperatorAssembly,
  OperatorOutput,
  RunAccountDeletionOptions,
} from './modules/auth/operatorDeletion.ts'

export { KEY_KINDS, kindOfSecret, mintKey, parseKeyKind, readBearerToken } from './modules/api-keys/keys.ts'
export type { KeyKind, MintedKey } from './modules/api-keys/keys.ts'

export { registerModules } from './runtime/registry.ts'
export type {
  AppMiddlewareContribution,
  AppRateLimitContribution,
  AppRouteContribution,
  ModuleContributions,
  ModuleRouter,
  ModuleRuntimeOptions,
} from './runtime/registry.ts'
export type { ModuleServices } from './runtime/module.ts'

export type {
  Actor,
  AnyOAuthActor,
  ApiKeyActor,
  BearerActor,
  OAuthActor,
  OAuthConnectionActor,
  OAuthWorkspaceAccess,
  SessionActor,
} from './modules/auth/actor.ts'
export {
  actorUserId,
  actorWorkspaceId,
  bearerCredentialId,
  isBearerActor,
  isOAuthActor,
  requireSessionActor,
} from './modules/auth/actor.ts'
export { resolveActor, resolveActorFrom } from './modules/auth/credentials.ts'
export type { CredentialDependencies } from './modules/auth/credentials.ts'
export { MEMBER_ROLES, INVITABLE_ROLES, parseMemberRole, roleAllows } from './modules/workspace/roles.ts'
export type { InvitableRole, MemberRole } from './modules/workspace/roles.ts'

export { addListMemberByTarget, removeListMemberByTarget } from './modules/lists/index.ts'
export type {
  AddListMemberByTargetDependencies,
  AddListMemberByTargetInput,
  RemoveListMemberByTargetDependencies,
  RemoveListMemberByTargetInput,
} from './modules/lists/index.ts'
export { findOrCreatePersonByEmail } from './modules/people/index.ts'
export type {
  FindOrCreatePersonByEmailDependencies,
  FindOrCreatePersonByEmailInput,
  FindOrCreatePersonByEmailResult,
} from './modules/people/index.ts'
export type { PersonRecord } from './modules/people/repository.ts'
