# Writing a module

Extend a Kelpie install with your own module: routes, tables, MCP tools, events, and UI, all registered through the same runtime core's own features use — which is what keeps the extension points honest. This page is for building against the **published** `@kelpie/*` packages in your own assembly. Working inside the `kelpie-crm` repository itself is covered by the [development guide](../development.md).

## What a module can do

A server module contributes REST routes under `/v1`, MCP tools, database tables with their own migrations, typed domain events, configuration, and an email provider. A UI module contributes navigation items, whole pages, record tabs, and component overrides. Modules follow the same rules as core: routes are public API, tables carry the workspace id, and there are no private endpoints.

## Where a module lives

A module is an npm package (or a local file) added to your assembly's two lists: `kelpie.config.ts` for the server half, `kelpie.ui.config.ts` for the UI half. Install it, add it to the array, restart. Boot fails loudly on a duplicate id, an unmet dependency, or invalid module config — every failure names the module — rather than starting without it.

## A minimal server module

```ts
import type { KelpieModule } from '@kelpie/server'
import { z } from 'zod'

export const flags: KelpieModule = {
  id: 'feature-flags',
  requires: ['workspace'],

  async register(context) {
    const config = context.config(z.object({ FLAG_SERVICE_URL: z.string() }))

    context.routes((router) => {
      router.get('/flags/status', (c) => c.json({ host: config.FLAG_SERVICE_URL }))
    })
  },
}
```

- `id` must be unique across the assembly.
- `requires` names other module ids; registration order is resolved from it.
- `context.config(schema)` validates your environment variables at boot. A deployment can also lock any of them in code through the assembly's `env` section ([Configuration](../self-hosting/configuration.md#module-settings)).

## Route paths

Core checks the paths of a module when the server starts. A path that breaks a rule stops the boot. The error names the module and the path.

**The router from `context.routes`.** Core mounts every module router on `/v1`. A path that starts with a pattern matches the routes of other modules, and the switch of your module then applies to them.

- Start each path with a segment of plain text: letters, digits, `.`, `_`, `~` or `-`. `/flags`, `/flags/:id` and `/flags/*` pass. `*`, `/*`, `/:id` and `/:tenant/flags` fail.
- `/` passes on a verb and on `on`. It is the one route at `/v1`.
- Give the path in each call. `router.get('/flags', list).post(create)` fails, because the second call has no path. Write `router.get('/flags', list).post('/flags', create)`.
- These rules apply to `get`, `post`, `put`, `patch`, `delete`, `options`, `query`, `all` and `on`. Each path in a list that you give to `on` must pass.
- `router.use` needs a pattern that starts with a segment of plain text. `/flags/*` passes. A call with no pattern, `*`, `/*` and `/:tenant/*` fail. `/` fails too: it covers `/v1` alone, and no route of your module.
- `router.route` needs a path that starts with a segment of plain text. `/flags` and `/flags/:group` pass. `/` and `/:tenant` fail. The switch of your module applies to each route of the sub-router.
- The router gives you these methods and no others. `mount`, `basePath`, `notFound`, `onError`, `fetch`, `request` and `routes` fail. A verb that a later version of Hono adds fails until core supports it.

Core checks the router of a toggleable module. Keep to the same rules in a structural module.

**`context.appRoute` and `context.appMiddleware`.** These mount on the app, outside `/v1`.

- The path starts with `/` and then a segment of plain text, from the same characters. `/auth/:provider/callback` and `/operator/api/*` pass. `/`, `/*` and `/:name/login` fail.
- The first segment is not `v1`, `mcp` or `healthz`, in any letter case. Those paths are core's.

**`context.rateLimit`.** A route you declare with `appRoute` has no request budget. Give it one with `context.rateLimit('/auth/*', { limit: 30, windowSeconds: 60, key: 'ip' })`. Core counts it with the limiter it uses for its own budgets, so the client address is found behind trusted proxies (`TRUSTED_PROXY_HOP_COUNT`) and an IPv6 client is counted by its `/64`. Do not resolve the address yourself.

- The pattern follows the rules above and has at most 200 characters. Every method on every path it matches counts against one budget per client. That includes a CORS preflight `OPTIONS` and a path that no route answers.
- A request over the budget answers `429` with `Retry-After`. Core checks budgets before any `appMiddleware`, so your guard does no work for that request. Your CORS middleware does not run either, so a browser on another origin cannot read the `429`.
- `limit` is a positive integer. `windowSeconds` is a positive integer of at most 86400, one day. `key` is `'ip'`, the only key.
- One module declaring the same pattern twice fails boot. Budgets never share a counter: when two declarations match a request, from your module or another, both apply.
- To let a deployment change the numbers, read them through `context.config` and pass them in.

## Scopes for your routes

An API key can be limited to scopes. A scoped key reaches a `/v1` route only when a scope is declared for that route. Declare one for each route a scoped key may call:

```ts
context.routeScopes([
  { methods: ['GET'], path: '/flags/status', scope: 'workspace:read' },
  { methods: ['POST', 'PATCH'], path: '/flags/:id', scope: 'workspace:write' },
])
```

- `path` is the path you gave the router, so it is under `/v1`. A `:name` segment matches one path segment. A last segment of `*` matches the path before it and everything below (`/flags/*`). Any other pattern fails boot.
- `scope` is one of core's scopes. Use the scope of the data the route reads or changes (`'people:read'`), or an admin scope such as `'workspace:write'` for a route that manages your module. A module cannot add a scope name.
- A `GET` declaration covers `HEAD`.
- A route with no declaration answers `403` to every scoped key. A full-access key and a session still reach it. This is the default, so a route you forget is closed and not open.
- Core's rules are read first. A declaration for a core route changes nothing.

Routes from `publicRoutes` take no credentials and need no declaration. MCP tools declare their scope on the tool, as the next section shows.

## Describing your routes

`GET /v1/openapi.json` lists the routes that modules describe. Describe yours with the Zod schemas the routes already use:

```ts
import { pageQuery } from '@kelpie/server'

context.describeRoutes([
  {
    method: 'GET',
    path: '/flags',
    operationId: 'flags_list',
    tag: 'Flags',
    summary: 'List flags',
    query: pageQuery(FLAG_SORTS, '-created_at'),
    responses: [{ status: 200, description: 'A page of flags.', page: { name: 'Flag', schema: flagSchema } }],
  },
])
```

- `path` is the path you gave the router. A route from `publicRoutes` starts with `/public`, and sets `access: 'anyone'`.
- `operationId` is unique across the assembly. So is each schema `name`, unless it names the same schema object. A clash makes the document answer `500`, so request it once in a test.
- The scope comes from `routeScopes`. Do not repeat it.
- A schema is read from its input side. That is the wire shape of a schema that parses `snake_case` and transforms it.
- `crudRoutes` describes the five routes of an ordinary resource in one call.
- A route you do not describe works as before and is not in the document. Anybody can read the document, so leave out a route whose existence should not be public.

## Tables and migrations

`context.schema(tables, migrationsDirectory)` registers your Drizzle tables and a migrations directory of your own. Each directory gets its own migrations tracking table, and your migrations run in the same pipeline as core's, in module registration order. Follow core's conventions: a `workspace_id` column on every table, indexes leading with it.

## MCP tools

`context.mcp.tool({ name, description, scope, inputSchema, invoke })` registers a tool. `scope` is the API key scope a bearer caller needs, the same one the matching REST route needs (`'people:read'`, `'forms:write'`). The runtime checks it on every call, over MCP and in-process, before it parses the arguments. Share the Zod schema between the tool and its REST route so the two cannot drift; `invoke` receives the parsed arguments and the authorized caller, and a validation failure answers exactly like the REST surface. A resource with the standard list/get/create/update/delete shape can register all five verbs at once with `registerCrudTools` from `@kelpie/server`; give it `scopes: { read, write, delete }`. An object-data resource names its own delete scope (`'people:delete'`); a resource with none names its write scope again.

`context.mcp.list()` returns every tool in the assembly, from every module. Call it at run time, not inside `register`: the list is complete only after boot. A module that acts through other modules' tools in-process, as the `ai` module does, reads it there.

## Agents a module runs

A module can register its own agent for the Run menu. Write a row to `agent_registrations` with `managed_by` set to the module's id, and call `context.agentDispatch.provide(dispatcher)` in `register`. Core then hands each run for that row to your dispatcher in-process, with the same payload it would POST to an HTTP agent, and records the outcome you return (`{ delivered, status, reason }`) on the run. Queue the work and return quickly, as an HTTP receiver would. Core refuses `PATCH` and `DELETE` on a managed row, and the MCP tab on Admin → AI links to its `settings_path`. The `ai` module is the example.

## Bulk actions

`context.bulkActions` lets a module act on many records at once. Core runs the job, the selection, the limits, the scopes and the progress. Your module says which records it owns and what an action does to one record. Every action shows up in the catalog, on the list pages and in the `bulk_actions_*` tools with no more work.

**A target** is a record type your module owns. Each type has one target in the assembly, and a second one fails boot. Core's modules register every core type, so a module outside core registers actions, not targets.

```ts
context.bulkActions.target({
  targetType: 'person',
  resource: 'people',
  filter: z.strictObject({ q: z.string().optional() }),
  // Your own list, paged until `limit` ids that are not in `except`.
  listIds: (actor, filter, limit, except) => listIdsMatching(actor, filter, limit, except),
  // The ids that are records in the actor's workspace.
  existingIds: (actor, ids) => findExistingIds(actor, ids),
  // Optional: a name per id, for the failure list.
  recordNames: (actor, ids) => findNames(actor, ids),
  capabilities: { remove: (actor, id) => service.remove(actor, id) },
})
```

- `resource` names the scopes that guard the type: `people:read` for every action, then `people:write` or `people:delete`.
- `filter` takes the same keys as the type's list `GET`. Make it strict, so an unknown key is a `422`.
- `listIds` reads through your own list, so a filter selects what the list page shows. Leave out the ids in `except` while you page, so they take no room under `limit`, and stop as soon as you have `limit` ids.
- `capabilities` offers `remove`, `tags`, `owner` and `customFields`. Core's `core.delete`, tag, owner and `core.set_custom_field` actions apply to a type that offers them.

**An action** has a key named `<module>.<action>`, in lowercase. A second action with one key fails boot.

```ts
context.bulkActions.action({
  key: 'crm-sync.push',
  label: 'Push to the ERP',
  targetTypes: ['company'],
  params: z.strictObject({ ledger: z.enum(['sales', 'purchases']) }),
  scope: 'write',
  destructive: false,
  check: async (actor, targetType, params) => {
    // Once, before the job is accepted. Throw an AppError for a bad param.
  },
  run: async (actor, targetType, recordId, params, context) => {
    if (await erp.has(recordId, params.ledger)) return { result: 'skipped', reason: 'already_pushed' }

    await erp.push(recordId, params.ledger)
    return { result: 'succeeded' }
  },
})
```

- `params` is a Zod schema. The catalog shows it as JSON Schema, and the UI draws its form from it. Reuse the enums from `@kelpie/schemas` and the fields of your own update body.
- `scope` is `'read'`, `'write'` or `'delete'` on the target's resource. `'read'` is for an action that changes no record of the type, such as `core.export`. `extraScopes` adds more, as `lists:write` for the list actions. `role` sets the lowest workspace role, `member` by default.
- `refuses(actor)` states a rule that role and scopes cannot. It answers why the caller may not run the action, or `null`. Core's `decisions.confirm` uses it to allow a signed-in member only. The catalog hides the action from that caller, and a create or a running job refuses it.
- `appliesTo(target)` narrows `targetTypes` by what a target offers, such as a capability.
- `download` offers a file once the job ends `completed` or `completed_with_errors`: `{ fileName, contentType, stream }`. `stream(actor, targetType, recordIds, params)` yields the file a chunk at a time, built at download time, so nothing is stored. Core sets the job's `download_url` and serves `GET /v1/bulk-actions/:id/download` to the job's requester only, and only while they may still run the action. `core.export` is the example.

**The `run` contract.** `run` changes one record through your service, so the rules, the activity and the event are those of a single change. Do not decide on your own whether the caller may act: the service does. It answers one of two results, or it throws.

- `{ result: 'succeeded' }` when it changed the record.
- `{ result: 'skipped', reason }` when the record already holds what the params ask for.
- Throw an `AppError` when the service refuses. The job counts the record as failed and keeps the code and the message. Any other error is a fault in the job: the batch is not saved, and the queue runs the job again.
- Let a `not_found` from your service through. Core checks whether the record itself still exists. A gone record is skipped. A `not_found` about anything else, such as a stage or an owner deleted since the job was created, is a failure.

`run` must be safe to run twice. The worker saves progress every 100 records. One run may last 2 hours before the queue ends it and retries it. A job that restarts runs the batch it was in again. So check the record first, and answer `skipped` when it already holds the value.

The fifth argument is a `BulkRunContext`. `context.jobCreatedAt` is when the caller chose the records. An action that must not change a record edited since then compares with it. `decisions.confirm` does this, so it never confirms text the member did not see.

## Events

Modules publish and subscribe on a typed, in-process event bus. Your module declares its own event catalog (a Zod schema per event name, names shaped `<module>.<object>.<verb>`), and emits happen after the transaction commits. Handlers run async and must be idempotent — delivery is at-least-once with no durable queue.

Naming an event with a `created`, `updated`, or `deleted` verb and a record target makes it **webhook-deliverable automatically**: the bridge translates it to the matching `record.*` wire event. The four wire kinds (`record.created`, `record.updated`, `record.deleted`, `form.submitted`) are the current ceiling; a module cannot add a fifth wire kind yet.

Most events belong to a workspace, and the envelope carries its `workspaceId`. An account does not: it is global and may belong to several workspaces. Its events carry `workspaceId: null`. Core publishes four:

- `auth.user.created`, with `{ userId, email, emailVerified, method, verifiedBy }`, when a sign-up commits a new account by password or by an external sign-in.
- `auth.user.email_changed`, with `{ userId, previousEmail, email, emailVerified: false }`, when the sign-in address changes.
- `auth.user.email_verified`, with `{ userId, email }`, when the owner confirms the address, accepts a workspace invitation, or an external sign-in confirms an account that was not verified. A repeat confirmation fires nothing. An external sign-in answers `409` and changes nothing if the account's address moves while it runs.
- `auth.user.deleted`, with `{ userId, email }`, when an account is deleted. The actor is the account itself, or `system` when an operator deleted it. The row is gone by then, so this is the last place the address can be read.

`emailVerified` is `false` until somebody proves control of the address. A password sign-up and an email change start unverified. `auth.user.email_verified` reports the later confirmation. Treat an unverified address as provisional until that event arrives.

```ts
context.events.subscribe('auth.user.created', async (event) => {
  // event.workspaceId is null; event.data.email is normalised
})
```

To declare an account event of your own, list its name in `KelpieAccountEvents` as well as `KelpieEventMap`, and emit it with `events.emitAccountEvent(...)`. Webhooks never deliver an account event. A `subscribePrefix` handler sees every event, so its `workspaceId` is `string | null`.

## The UI half

```tsx
export const flagsUi: UiModule = {
  id: 'feature-flags',

  register(context) {
    context.nav('primary', { id: 'flags', label: 'Flags', to: '/flags', order: 250 })
    context.route({ path: '/flags', element: <FlagsPage /> })
    context.recordTab('company', { id: 'flags', label: 'Flags', render: (r) => <Tab id={r.recordId} /> })
  },
}
```

Nav slots are `primary`, `admin`, and `account`; there is also `auth.methods` on the signed-out pages, covered below.

Core numbers its own items in hundreds, so an `order` like 250 lands between core entries. Record tabs render on person, company, deal, opportunity, partnership, and raise detail pages. `context.adminTab('ai', tab)` adds a tab to Admin → AI, beside core's MCP tab; the `ai` module adds its Settings and Run log tabs this way. Its `?tab=` opens a tab by id. Component overrides go through typed tokens (`defineOverridable` / `context.override`), so an override with the wrong props is a compile error. Clashes — two modules claiming one id, or overriding the same component — fail the build rather than a browser.

Two registered slot kinds have **no render site yet**: record sidebar cards and dashboard cards. Contributions to them compile and register but draw nothing until core renders those slots.

## Toggleable or structural

A module is toggleable by default: the runtime declares a `module.<your-id>` capability for it, workspace admins can switch it off at Admin → Modules, and a disabled module answers "entitlement required" on its routes and tools rather than disappearing. You do nothing to opt in. Declare `structural: true` only when switching your module off would make the product incoherent — then it registers unconditionally and never appears as a switch.

## Email provider modules

`context.provideEmailSender(name, sender)` registers a named transactional-mail sender. The deployment picks one with `EMAIL_PROVIDER=<name>`; only the chosen provider's factory runs. Core ships `log` and `smtp`; a Resend or Postmark module follows the same shape under its own name.

A sender gets an `EmailMessage`. `to`, `subject` and `body` (the plaintext part) are always there. `html`, `replyTo`, `fromName` and `headers` are optional; send each one that is set. `headers` is a record of header name to value, for example `Auto-Submitted`. Core checks it before your sender gets the message: no line break or control character in a name or a value, and none of the headers the port owns (`From`, `To`, `Reply-To`, `Subject` and the like). Pass the record to your vendor's custom-headers option as it is. `EMAIL_FROM` is checked at boot: it is one address, or `Name <address>`.

When a send fails, throw. The emails are background jobs, and a job whose sender throws is retried three times in about four minutes. Some failures get the same answer on every try: the mailbox does not exist, the recipient's domain takes no mail, the vendor refuses the message for its content. For those, throw `PermanentEmailError` from `@kelpie/server`:

```ts
import { PermanentEmailError } from '@kelpie/server'

if (response.status === 422) {
  throw new PermanentEmailError(`Vendor refused ${message.to}: ${reason}`, { cause })
}

throw new Error(`Vendor send failed with ${response.status}`)
```

A job does not retry a `PermanentEmailError`. The form email job records the message as `refused`, with your error text, on the submission; the account and invitation jobs write it to the log, and the invitation job also puts your error text on the invitation, where the Team page shows it. Keep the text short and free of secrets: an admin reads it. Throw any other error for a failure a later try can clear: a timeout, a lost connection, a rate limit, a `5xx` from the vendor's API. If you are not sure, throw a plain `Error`: a retry that was not necessary costs little, and a message that is dropped is lost. Core recognises the error by its name, with `isPermanentEmailError`, so it also works when your module resolves its own copy of `@kelpie/server`. The built-in `smtp` provider throws it for a `5xx` SMTP answer to the sender, a recipient or the message, and for an address nodemailer refuses; a `4xx` answer, a timeout, and a connection, DNS, TLS or sign-in failure are plain errors.

## Email content

To send an email that looks like the emails core sends, build its two parts with the renderer that core uses. `renderEmail` and `renderTextEmail` are exports of `@kelpie/server`. Each takes an `EmailContent` (an optional `intro`, an optional `action` that becomes a button, and an optional `outro`) and the base URL of the deployment. Each gives back `text`, the plaintext part, and `html`. Give the two to `context.email.send` as `body` and `html`.

```ts
import { renderTextEmail } from '@kelpie/server'
import type { EmailSender } from '@kelpie/server'

async function sendReport(email: EmailSender, appBaseUrl: string, workspaceName: string, to: string): Promise<void> {
  const { text, html } = renderTextEmail(
    {
      intro: `The weekly report for ${workspaceName} is ready.`,
      action: {
        instructions: 'Read the report in Kelpie:',
        buttonText: 'Open report',
        link: new URL('/reports/weekly', appBaseUrl).toString(),
      },
      outro: 'You get this email because you are an admin of the workspace.',
    },
    appBaseUrl,
  )

  await email.send({ to, subject: `Weekly report for ${workspaceName}`, body: text, html })
}
```

Use `renderTextEmail` when a string holds text that a user typed, such as a workspace name or a person's name: it escapes every string for the HTML part. `renderEmail` puts its strings into the HTML as they are, so use it only for words you wrote. Neither function changes the subject. A subject is one line, so remove line breaks from user text before you put it there.

The optional third argument is the name in the header, "Kelpie" by default. The optional fourth argument is `'deployment'` (the default: the name in the header links to the deployment) or `'none'` (the name is text). Use `'none'` for a reader who cannot sign in. In the plaintext part, the link of the `action` is on a line of its own.

## CAPTCHA provider modules

`context.provideCaptcha(name, build)` registers a named CAPTCHA provider. The deployment picks one with `CAPTCHA_PROVIDER=<name>`; only the chosen provider's factory runs, so read your keys inside `build`. Core ships no provider, and with the variable unset nothing draws a CAPTCHA.

A provider is a `widget` and a `verify` function (`CaptchaProvider` in `@kelpie/server`). The widget names the vendor script, the global it defines, your public site key, and the origins the widget needs in a Content-Security-Policy. The form embed draws it with `window[globalName].render(element, { sitekey, callback })`, which is the shape Turnstile, hCaptcha and reCAPTCHA v2 share. `verify(response)` asks the vendor and answers `true` or `false`; throw when the vendor cannot be reached, and the forms module then lets the submit through.

```ts
context.provideCaptcha('turnstile', () => {
  const config = context.config(turnstileConfigSchema)

  return {
    widget: {
      scriptUrl: 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit',
      globalName: 'turnstile',
      siteKey: config.TURNSTILE_SITE_KEY,
      contentSecurityPolicy: {
        scriptSrc: ['https://challenges.cloudflare.com'],
        frameSrc: ['https://challenges.cloudflare.com'],
        connectSrc: ['https://challenges.cloudflare.com'],
      },
    },
    verify: (response) => verifyWithTurnstile(config.TURNSTILE_SECRET_KEY, response),
  }
})
```

## Sign-in providers

A module can sign a browser in with an identity it verified somewhere else. Core owns the account, the session, and the cookie; the module owns the protocol, and core never learns what OIDC or SAML is.

```ts
const identity = await verifyHowever(request)   // yours: OAuth, SAML, anything

await context.completeExternalSignIn(honoContext, {
  email: identity.email,
  emailVerified: identity.emailVerified,
  name: identity.name,
  verifiedBy: 'sign-in:google',      // recorded on the session
  provision: 'create',               // or 'refuse' for an unknown address
})
```

Core finds the account or provisions one, issues a session through the same code a password sign-in uses, and writes the cookie. It refuses an identity whose `emailVerified` is false, and throws `ExternalSignInError` (an `AppError`, so an uncaught one renders as the standard error body) with a `reason` of `email_unverified`, `unknown_identity`, `signups_closed` or `signup_refused`. Catch it if you would rather redirect somewhere useful than answer JSON.

Mount the redirect and the callback with `context.appRoute`, not `context.routes`: they are reached by a stranger's browser, and `/v1` puts an actor, a rate limit, and a `module.<id>` gate in front of them. Two things follow from owning a surface outside `/v1`. Your assembly must name your prefix in `serveWebBundle`'s `apiPrefixes`, or the SPA fallback answers your callback with the page shell. And its dev proxy needs the same prefix, or the browser never reaches the API at all.

The UI half contributes to `auth.methods`, which the sign-in and sign-up pages render:

```tsx
context.authMethod({
  id: 'sign-in',
  order: 100,
  render: ({ intent, next }) => <SignInButtons intent={intent} next={next} />,
})
```

`next` is the in-app path the reader was heading for, already checked against the open-redirect rule; carry it through your redirect so an invitee still lands on their invitation. Core draws nothing around what you return, so a module with buttons draws its own `AuthDivider`; both it and `AuthLinkButton` are exported from `@kelpie/ui`. Report a failed callback by redirecting to `/login?<your-param>=` and reading it in your own component: core has no vocabulary for your provider's errors.

## Sign-up guards

A module can refuse a new account before core creates it. Add a guard at register time:

```ts
context.guardSignUp(async (attempt) => {
  // attempt: { email, name, method: 'password' | 'external', verifiedBy }
  const recorded = await directory.claim(attempt.email)

  return recorded
    ? { allowed: true }
    : { allowed: false, message: 'We could not create your account. Try again in a minute.' }
})
```

Core runs every guard on a password sign-up and on an external sign-in that would provision an account. Signing in to an existing account runs none. Guards run in module registration order, and the first rejection wins. A guard never sees the password, and it runs only after core's own checks pass.

A rejection answers `403` with your message on a password sign-up. On an external sign-in it throws `ExternalSignInError` with reason `signup_refused` and your message. The person reads the message, so say what to do next.

A guard runs outside the transaction that creates the account. It can allow a sign-up that then fails, for example because the address is already registered. Make what it records safe to record twice. `auth.user.created` tells you the account was committed, and nothing tells you it was not, so reconcile a record that has no matching event after a while. A guard that throws fails the sign-up with a `500`, and its message is logged, so keep the address out of it. Return a rejection for a failure you expect.

Address changes have their own guards. See [Email-change guards](#email-change-guards).

## Email-change guards

A module can refuse an address change on an existing account. The guard sees the account and both addresses. It never sees the password.

```ts
context.guardEmailChange(async (attempt) => {
  // attempt: { userId, previousEmail, email }. Both addresses are normalised.
  const free = await directory.change(attempt.previousEmail, attempt.email)

  return free
    ? { allowed: true }
    : { allowed: false, message: 'That address is in use. Try another.' }
})
```

Core runs every email-change guard after the caller passes the current-password check, and only when the address really changes. Renaming the account, or saving the address already on file, runs none. Guards run in registration order, and the first rejection wins. Sign-up guards never run for a change, and these never run for a sign-up.

A rejection answers `403` with your message, and nothing changes. A guard that throws fails the change with a `500`, and its message is logged, so keep both addresses out of it.

The guard runs outside the transaction that makes the change, as sign-up guards do. It can allow a change that then fails, for example on an address already registered. Make what it records safe to record twice. A change that commits while the guard is deciding answers `409`, and the caller retries. `auth.user.email_changed` reports a change that committed. Core sends no signal for one that then failed.

## Account deletion

A module that holds rows about an account, or about a member, takes part in deleting one. Add a handler at register time:

```ts
context.handleAccountDeletion(async ({ tx, userId, email }) => {
  if (await subscriptions.hasOpenInvoice(tx, userId)) {
    throw AppError.conflict('Settle the open invoice before deleting the account')
  }

  await subscriptions.forget(tx, userId, email)
})
```

The deletion hands you the account id and its address, read under the row lock.

The handler runs inside the transaction that deletes the account, before the row goes, and its writes commit with the deletion or not at all. Handlers run in module registration order. Throw an `AppError` to refuse: everything rolls back, later handlers do not run, and the caller gets your error with its status and message. Anything else a handler throws fails the deletion with a `500`, and the error is logged with your module id. The one exception is Postgres aborting the transaction to break a deadlock or a serialization conflict: let that error through unchanged. Core runs the whole deletion again, twice at most, and your handler runs again with it, so make it safe to repeat.

The account row is locked while handlers run, so nothing new can attach itself to it. The handler holds the deletion's locks for as long as it runs, so make no network call in it. Queue that work on `jobs`, or subscribe to `auth.user.deleted`, which publishes after commit.

The scope has no workspace. To emit a workspace event, name the workspace on the call: `events.emit(name, target, data, { workspaceId })`. A scope that has a workspace of its own refuses a call that names a different one. Core's workspace handler does that for each membership it removes, so a module that cleans up after `workspace.member.removed` needs no handler of its own for that.

Both ways of deleting run the handlers: the account deleting itself with `POST /v1/account/delete`, and an operator running `runAccountDeletion` (`npm run delete-account -- <email> --yes` in an assembly).

## Developing against unreleased core

`npm link` a `kelpie-crm` checkout and run your assembly with `--conditions=kelpie-source` to get the edit-restart loop without publishing. The mechanics are in the [development guide](../development.md#packaging).

## Versioning

Pin `@kelpie/server` and `@kelpie/ui` at matching versions — they release together and a mismatched pair has no meaning. While the major version is 0, a minor bump may break the module API; read the [changelog](../../CHANGELOG.md) before updating.
