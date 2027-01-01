import { z } from 'zod'

import { appUrlConfigSchema } from '../../lib/appUrl.ts'
import type { KelpieModule } from '../../runtime/module.ts'
import {
  defineSendAccountDeletedNoticeJob,
  defineSendEmailChangeNoticeJob,
  defineSendPasswordResetEmailJob,
  defineSendVerificationEmailJob,
} from './emailJobs.ts'
import type { AuthEmailDependencies } from './emailJobs.ts'
import { authEvents } from './events.ts'
import { authRoutes } from './openapi.ts'
import { mountAuthRoutes } from './routes.ts'
import * as schema from './schema.ts'
import { createAuthService } from './service.ts'
import { describeClient, writeSessionCookie } from './session.ts'

/**
 * Accounts, sessions, and password recovery.
 *
 * Registers before `workspace`, because `workspace_members.user_id` references
 * `users`.
 */

const nodeEnvSchema = z.object({
  /** Cookies go out `Secure` everywhere except development. */
  NODE_ENV: z.enum(['development', 'test', 'production']),
})

export function createAuthModule(migrationsDirectory: string): KelpieModule {
  return {
    id: 'auth',
    structural: true,
    events: authEvents,

    register(context) {
      const { NODE_ENV } = context.config(nodeEnvSchema)
      // Prefer the top-level `appBaseUrl` from the assembly's kelpie.config.ts;
      // fall back to the schema read for older assemblies that don't declare it.
      const appBaseUrl = context.appBaseUrl ?? context.config(appUrlConfigSchema).APP_BASE_URL

      // Every auth email is a job, so no request waits on a mail server. The
      // assembly's worker runs them: inline in the API process, or apart.
      const emailDependencies: AuthEmailDependencies = {
        db: context.db,
        email: context.email,
        createId: context.createId,
        now: context.now,
        appBaseUrl,
      }

      // Defined here, enqueued by the deletion itself (`deletion.ts`) through
      // `ACCOUNT_DELETED_NOTICE`, the same name: the operator path never sees
      // this closure.
      context.jobs.define(defineSendAccountDeletedNoticeJob(emailDependencies))

      const service = createAuthService({
        db: context.db,
        transaction: context.transaction,
        createId: context.createId,
        now: context.now,
        log: context.log,
        emailJobs: {
          verification: context.jobs.define(defineSendVerificationEmailJob(emailDependencies)),
          passwordReset: context.jobs.define(defineSendPasswordResetEmailJob(emailDependencies)),
          emailChangeNotice: context.jobs.define(defineSendEmailChangeNoticeJob(emailDependencies)),
        },
        signupsEnabled: context.signupsEnabled ?? true,
        checkSignUp: (attempt) => context.checkSignUp(attempt),
        checkEmailChange: (attempt) => context.checkEmailChange(attempt),
        runAccountDeletionHandlers: (deletion) => context.runAccountDeletionHandlers(deletion),
      })

      // `Secure` everywhere except development. A test host reaches the API
      // over http through a test client, which stores the cookie regardless of
      // the flag, so test is not excluded.
      const cookie = { secure: NODE_ENV !== 'development' }

      context.schema(schema, migrationsDirectory)

      context.routes((router) => {
        mountAuthRoutes(router, {
          db: context.db,
          now: context.now,
          service,
          cookie,
        })
      })

      context.describeRoutes(authRoutes)

      // How a module signs a browser in. It verifies an identity its own way
      // and hands it here; everything from the cookie onwards is what a
      // password sign-in does, through the same helper with the same flags.
      context.provideExternalSignIn(async (honoContext, identity) => {
        const issued = await service.completeExternalSignIn({
          ...identity,
          ...describeClient(honoContext),
        })

        writeSessionCookie(honoContext, issued.sessionToken, cookie)

        return {
          account: issued.account,
          created: issued.created,
          activeWorkspaceId: issued.activeWorkspaceId,
        }
      })

      return Promise.resolve()
    },
  }
}
