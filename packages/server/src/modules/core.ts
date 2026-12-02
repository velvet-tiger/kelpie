import { fileURLToPath } from 'node:url'

import type { KelpieModule } from '../runtime/module.ts'
import { createActivitiesModule } from './activities/index.ts'
import { createAgentTasksModule } from './agent-tasks/index.ts'
import { createApiKeysModule } from './api-keys/index.ts'
import { createAuthModule } from './auth/index.ts'
import { createBulkActionsModule } from './bulk-actions/index.ts'
import { createCompaniesModule } from './companies/index.ts'
import { createConsentPurposesModule } from './consent-purposes/index.ts'
import { createCustomFieldsModule } from './custom-fields/index.ts'
import { createDashboardModule } from './dashboard/index.ts'
import { createDealsModule } from './deals/index.ts'
import { createDecisionsModule } from './decisions/index.ts'
import { createEmailDomainLinkerModule } from './email-domain-linker/index.ts'
import { createEnquiriesModule } from './enquiries/index.ts'
import { createEventsModule } from './events/index.ts'
import { createFormsModule } from './forms/index.ts'
import { createHandbookModule } from './handbook/index.ts'
import { createHiringModule } from './hiring/index.ts'
import { createImportExportModule } from './import-export/index.ts'
import { createListsModule } from './lists/index.ts'
import { createNotesModule } from './notes/index.ts'
import { createOAuthModule } from './oauth/index.ts'
import { createOpportunitiesModule } from './opportunities/index.ts'
import { createPartnershipsModule } from './partnerships/index.ts'
import { createPeopleModule } from './people/index.ts'
import { createPipelinesModule } from './pipelines/index.ts'
import { createPlansModule } from './plans/index.ts'
import { createPositionsModule } from './positions/index.ts'
import { createRaisesModule } from './raises/index.ts'
import { createSampleDataModule } from './sample-data/index.ts'
import { createSearchModule } from './search/index.ts'
import { createSmtpEmailModule } from './smtp-email/index.ts'
import { createTagsModule } from './tags/index.ts'
import { createWebhooksModule } from './webhooks/index.ts'
import { createWorkspaceModule } from './workspace/index.ts'

/**
 * The core feature modules, in a fixed order. Core registers
 * through the same runtime modules do; if core could not be built on these
 * extension points, neither could anything else.
 *
 * Order matters for `requires` resolution and route registration. Nothing else
 * about runtime behaviour may depend on it.
 *
 * Core shares one migrations directory. Drizzle Kit generates one ordered
 * pipeline from the barrel in `src/schema`, so splitting it per module would mean
 * one config per module for no gain. A module outside core brings its own.
 */
export const coreMigrationsDirectory = fileURLToPath(new URL('../../migrations', import.meta.url))

export const coreModules: readonly KelpieModule[] = [
  createAuthModule(coreMigrationsDirectory),
  createWorkspaceModule(coreMigrationsDirectory),
  createApiKeysModule(coreMigrationsDirectory),
  createOAuthModule(coreMigrationsDirectory),
  // Structural. Registers before People, Forms, Lists, and Import-Export so
  // its table is defined when their fks and per-person consent join reach it.
  createConsentPurposesModule(coreMigrationsDirectory),
  // Structural. Registers before the six object modules so the validator
  // factory it exports is present when they inject it into their services.
  createCustomFieldsModule(coreMigrationsDirectory),
  createPeopleModule(coreMigrationsDirectory),
  createCompaniesModule(coreMigrationsDirectory),
  createPositionsModule(coreMigrationsDirectory),
  createActivitiesModule(coreMigrationsDirectory),
  createNotesModule(coreMigrationsDirectory),
  createPipelinesModule(coreMigrationsDirectory),
  createDealsModule(coreMigrationsDirectory),
  createEnquiriesModule(coreMigrationsDirectory),
  createOpportunitiesModule(coreMigrationsDirectory),
  createPartnershipsModule(coreMigrationsDirectory),
  createRaisesModule(coreMigrationsDirectory),
  createHiringModule(coreMigrationsDirectory),
  createEventsModule(coreMigrationsDirectory),
  createPlansModule(coreMigrationsDirectory),
  createDecisionsModule(coreMigrationsDirectory),
  createListsModule(coreMigrationsDirectory),
  // Structural. After the record modules and Lists: its actions reach their
  // services, and the list actions need Lists.
  createBulkActionsModule(coreMigrationsDirectory),
  createHandbookModule(coreMigrationsDirectory),
  // Neither of these takes a migrations directory: they own no tables and read
  // other modules'.
  createSearchModule(),
  createDashboardModule(),
  createFormsModule(coreMigrationsDirectory),
  // Owns no tables. Reads the `tags` arrays the record modules and Forms own.
  createTagsModule(),
  createImportExportModule(coreMigrationsDirectory),
  createAgentTasksModule(coreMigrationsDirectory),
  createWebhooksModule(coreMigrationsDirectory),
  // Owns no tables. One-shot fixture install for a new workspace, called from
  // the setup wizard's checkbox and the admin data page.
  createSampleDataModule(),
  // Owns no tables. Admin action that reruns the email-domain sweep across
  // every workspace Company — backfills links for data that predates the
  // auto-linker, or after a bulk import.
  createEmailDomainLinkerModule(),
  // Owns no tables. Registers a `'smtp'` provider with core's email runtime;
  // the factory only runs if the assembly's `email.provider` picks it.
  createSmtpEmailModule(),
]
