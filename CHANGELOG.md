# Changelog

All notable changes to `@kelpie/schemas`, `@kelpie/server`, `@kelpie/ui`, and `create-kelpie`.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project follows [semantic versioning](https://semver.org/spec/v2.0.0.html).

The packages share one version and release together. An assembly pins core, and a mismatched pair has no meaning. `create-kelpie` writes a project pinning core at its own version, so it moves with them. A release note that names no package applies to all of them.

While the major version is `0`, a minor bump may break the API.

## [0.31.0] - 2027-01-02

### Added

- **An OpenAPI 3.1 document for the REST API.** `GET /v1/openapi.json` answers
  it with no credentials, for the modules the deployment runs. It has every
  core and `ai` endpoint's parameters, request and response schemas, errors and
  scope. The same document for the open-source modules is in
  `docs/openapi.json`.
- **`context.describeRoutes` in the module context.** A module outside core
  adds its own `/v1` routes to the document. `@kelpie/server` exports the
  helpers for it: `crudRoutes`, `pageQuery` and the other query helpers. A
  module that does not call it works as before.

### Changed

- **Default MCP sign-in lists the members, without their emails.** A new scope,
  `member_names:read`, is part of the default. `workspace_members_list` and
  `GET /v1/workspaces/:id/members` answer under it with each member's id, name,
  role and join date, and `email` as `null`. An agent can now find the member id
  that an owner field takes. `members:read` covers the new scope and still shows
  emails. An existing connection gets the new scope when its user approves it
  again.
- **Invitations have their own scopes.** `invitations:read` reads them and
  `invitations:write` sends, resends and revokes them. `members:read` and
  `members:write` now cover members only, so a new key that sends invitations
  needs `invitations:write`. Migration 0072 keeps existing access. Each stored
  API key, grant and token that holds a `members` scope gets the matching
  `invitations` scope.
- **`Member.email` in `@kelpie/schemas` is now `string | null`.** Code that
  reads it must handle `null`.

### Security

- **`@kelpie/server` no longer depends on `mailgen`.** mailgen's latest
  release requires `juice ^8`, which brought in vulnerable `domutils` 2.8.0
  (GHSA-67qx-9g9r-35qr and others), `dom-serializer` 1.4.1, `css-what` 6.2.2
  and `juice` 8.1.0 itself (GHSA-pfw7-6c5v-2837, GHSA-7pph-rc7w-m95m). The
  fixed `juice` 12 is ESM-only and mailgen cannot load it. `renderEmail` and
  `renderTextEmail` now write the HTML part themselves, with every style
  inline, so no template engine or CSS inliner runs at send time. Their
  signatures are unchanged. The layout, colours and class names match the
  old output. Whitespace and some markup details differ.
- **`ws` is now `^8.23.4` via a root `overrides` pin.** GHSA-w7p6-25gg-jppr
  is fixed in 8.23.2 and GHSA-8862-65x6-997w in 8.23.4: crafted WebSocket
  frames could throw an uncaught `TypeError`, or keep inflating after the
  payload limit when `permessage-deflate` is on. Kelpie does not depend on
  `ws` itself. The lockfile resolved 8.23.1 as a transitive of `happy-dom`
  (`@kelpie/ui` tests) and of the optional `openai` peer. No migration.
- **`pg-boss` is now `^12.41.0`.** GHSA-hv8m-hv26-jwwv is fixed in 12.41.0:
  an instance with `migrate: true` ran commands stored in the `bam` table as
  written, with its own database role. `@kelpie/server` depended on
  `^12.31.0` and the lockfile resolved 12.40.1. Kelpie uses one
  `DATABASE_URL` role for migrate and runtime, and the persistent instance
  sets `migrate: false`; only the throwaway migrator sets `migrate: true`.
  The lockfile resolves 12.44.1. Schema version 49 (from 48 in 12.42.0) adds
  one index, which builds in the background, and rewrites no rows.
  `jobs.migrate()` runs it. From 12.40.1 through 12.44.1 there is no
  application API change: `PgBoss`, `fromDrizzle`, `GroupOptions`, and
  `JobWithMetadata` keep the shapes `@kelpie/server` uses. 12.44.0 makes a
  retry with `retryDelay` 0 run at once on a notify queue instead of waiting
  for the poll, which matches the port's documented default; jobs that retry
  in production set `retryDelay: 30` and `retryBackoff`. Run `npm update` in
  an assembly to pick the version up.
- **`hono` is now `^4.13.28`.** GHSA-mw99-gmf7-9h45 is fixed in 4.13.28: a
  HEAD request ran the GET handler and left streaming bodies
  (`streamSSE()`, `stream()`, `ReadableStream`) running. `@kelpie/server`
  depended on `^4.13.16` and the lockfile resolved 4.13.23. Bulk-actions
  routes use `stream` from `hono/streaming`. The create-kelpie template pin
  moves with it so a new assembly does not hoist hono 5. Stays on 4.x. Run
  `npm update` in an assembly to pick the version up. No migration.
- **`nodemailer` is now `^10.6.11`.** GHSA-2rr7-3r8j-j22f is fixed in 10.6.7,
  GHSA-88gx-fmgj-xx9h in 10.6.9, and GHSA-ppgq-hq5v-jvjg in 10.6.11: the
  address parser treated a trailing `@domain` after whitespace, a second
  angle-addr after the mailbox, or an unclosed comment inside an unclosed
  angle-addr, as a display name while sending to the first domain, which
  could bypass a domain allow-list. `@kelpie/server` depended on `^10.6.9`
  and the lockfile resolved 10.6.9. Kelpie does not use nodemailer's parser
  for a domain allow-list; recipients and `EMAIL_FROM` go through
  `isSingleEmailAddress` / `parseSenderAddress`, which refuse whitespace and
  a second `@`. This version also has the fix for GHSA-qmf5-h269-h7pm, from
  10.6.5. Stays on 10.x. Run `npm update` in an assembly to pick the
  version up. No migration.
- **`nodemailer` is now `^11.4.1`.** GHSA-7pv9-32cg-2c45 is fixed in 11.3.1:
  a connection URL could select the sendmail transport and run a command, or
  override TLS settings. CVE-2026-160626 / GHSA-66j7-cqp9-q65m is fixed in
  11.4.1: well-known `service` presets did not require STARTTLS. There is no
  fixed 10.x release. `@kelpie/server` depended on `^10.6.11` and the
  lockfile resolved 10.6.11. Kelpie builds the transport from separate
  `SMTP_*` fields and uses no connection URLs or service presets, so neither
  issue was reachable. Nodemailer 11 tightens address parsing (malformed
  values are refused rather than guessed); recipients and `EMAIL_FROM`
  already go through `isSingleEmailAddress` / `parseSenderAddress`, From is
  passed as `{ name, address }`, and an address nodemailer refuses is already
  a `PermanentEmailError`. The DefinitelyTyped package is removed:
  nodemailer 11 ships its own types. Run `npm update` in an assembly to pick
  the version up. No migration.
- **The publish workflow no longer keeps the GitHub token in `.git/config`.**
  `actions/checkout` runs with `persist-credentials: false`. The job only
  fetches from the public repository.

## [0.30.0] - 2026-12-12

### Security

- **`undici` is now `^8.14.1`.** CVE-2026-133890, CVE-2026-138000,
  CVE-2026-139829, CVE-2026-139849 and CVE-2026-141996 are fixed in 8.14.1
  (and 7.30.4 on 7.x). `@kelpie/server` depended on `^8.12.2` and the
  lockfile resolved 8.14.0. No migration.

### Fixed

- **Import: a duplicate the caller can correct no longer reads as a server
  error.** A row that breaks a unique key at the commit, such as a second row
  with a company domain an earlier row used, now names the field and says what
  it repeats. A row error from a refusal written for the caller keeps the
  fields its details name.
- **Import: a deleted consent purpose is no longer dropped without a word.**
  The commit of a People job whose purpose was deleted after the dry run is
  refused with a `409`. An explicit People `column_map` without the consent
  keys no longer needs a purpose.
- **Import: a job that completed stays completed** when a fault follows the
  last row, such as the completion event failing.
- **Import: the file digest tells half of a surrogate pair apart from
  U+FFFD**, so a commit cannot carry a file that differs from the dry-run file
  in that one character. The digest of well-formed text is unchanged.
- **A NUL in a request is no longer a `500`.** A path with a NUL in it is a
  `404`. A NUL in a search term or in a text field is a `422`. A date with the
  year `0000` is refused with a `422`.
- **The server log keeps the SQL of a query error out.** The handler for an
  unhandled error and the MCP tool handler log what the database said (the
  SQLSTATE and the constraint) and the frames of the stack, never the message.
  An import fault is now logged by those handlers, with the request id.
- **CSV export: the formula rule applies after a `;` or a tab** inside a
  cell, for a spreadsheet that splits on either. A cell with phone numbers
  joined with `|` no longer gets the apostrophe.
- **A module router's gate cannot be skipped** by a sub-router route whose
  method and path joined to the key of another route.
- The `ai` module drops a source URL that is over 2,000 characters once
  encoded, rather than failing the whole reply.
- The MCP `consent_purpose_id` argument has a maximum length.
- Two joins check the workspace on the joined table as well: the upcoming
  events on the dashboard, and the consents in a People export.
- `create-kelpie` writes each file with the `wx` flag, so `.env` is always a
  new file with mode `0600`.
- **`create-kelpie` projects typecheck again with hono 5 on npm.** The
  template now lists `hono` at `^4.13.16`, the range `@kelpie/server` uses.
  `@hono/node-server` accepts hono 4 or 5 as a peer, so since hono 5.0.0 npm
  hoisted hono 5 beside `@kelpie/server`'s own hono 4, and `src/server.ts`
  failed `npm run typecheck` on two clashing `Context` types. An existing
  project can add `"hono": "^4.13.16"` to its `dependencies` and reinstall.

### Added

- **Connection pool settings.** `DATABASE_POOL_MAX` bounds the query pool of
  each process, and `JOBS_POOL_MAX` bounds pg-boss's pool. Both default to 10,
  as before. An assembly declares them as `databasePool.max` and
  `databasePool.jobsMax` in `kelpie.config.ts`; the open-source assembly and
  the scaffold read them from the environment. Set them lower on a small
  managed database, so the old and new processes of a deploy fit under its
  connection limit together. A value that is not a whole number above 0 stops
  boot.
  An assembly with its own entry point passes them on itself:
  `connectDatabase(config.databaseUrl, logger, config.databasePool)` and
  `createJobsRuntime({ …, poolMax: config.databasePool.jobsMax })`. Without
  that, its pools keep the defaults.

### Changed

- **Idle query connections close after 30 seconds.** Before, an idle
  connection stayed open until the process stopped, so a burst of traffic
  kept its connections. `DATABASE_IDLE_TIMEOUT_SECONDS` (`databasePool.idleTimeoutSeconds`)
  sets the time. No migration.

## [0.29.0] - 2026-12-05

### Added

- **Duplicate a form.** `POST /v1/forms/:id/duplicate` copies a form with its
  fields and settings, and answers `201` with the copy. The body is optional
  and may name the copy. The copy starts paused, with a new slug and new field
  ids, and it has no submissions. The MCP tool `forms_duplicate` mirrors the
  route, and the route needs `forms:write`. The form page has a Duplicate
  button.

### Changed

- **The `ai` module uses `@anthropic-ai/sdk` 1.x.** `@kelpie/server` now
  depends on `@anthropic-ai/sdk` `^1.16.0` instead of `^0.128.0`. The module
  turns off the SDK's own retries on the messages call. SDK 1.x sends a request
  again when its response was cut off mid-body, which could bill the same agent
  run twice.

## [0.28.0] - 2026-12-03

### Added

- **Bulk actions.** `@kelpie/server`, `@kelpie/schemas` and `@kelpie/ui`. One
  action over up to 10,000 records of one type, run as a background job. The
  routes are under `/v1/bulk-actions`: the catalog, a preview, create
  (`202`, with `Idempotency-Key`), list, get and cancel. Six MCP tools mirror
  them (`bulk_actions_catalog`, `_preview`, `_run`, `_get`, `_list`, `_cancel`).
  A selection is ids, or a list filter with exceptions. Each record goes
  through its own module's service in a transaction of its own. A job keeps
  its first 500 failures, saves progress every 100 records, resumes after a
  restart without changing a record twice, and checks the caller again before
  each batch. Approving the same OAuth client again stops its jobs at the next
  batch. A worker that shuts down stops a job after its current batch and
  queues it to go on, without spending a retry. One run may last 2 hours
  before the queue retries it. A record that is
  gone is skipped; a `404` about anything else is a failure. A finished job
  created more than 30 days ago is deleted when a later job is created, up to
  100 at each create. One requester may have 5 jobs queued or running in a
  workspace; another create answers `409`. The preview takes a body without
  `action` and `params` to count the selection alone, which needs only the
  type's read scope. Core ships delete, add
  to and remove from a list, add and remove tags, and set owner, plus actions
  for each record type: set a field, move a pipeline stage, close an enquiry,
  mark a raise passed, confirm decisions (a signed-in member only) and update
  plan items. The new scope `bulk_actions:read` guards every route and tool,
  and `read:objects` and `read:all` include it. A job also needs the type's
  read scope and the write or delete scope a single change needs on that type,
  and cancelling a job needs the same scopes as starting it. Modules add targets and
  actions through the new `context.bulkActions` API; its types
  (`BulkActionRegistry`, `BulkActionDefinition`, `BulkRunContext` and others)
  are exported from `@kelpie/server`. `@kelpie/schemas` exports
  `bulkPreviewRequestSchema` and `bulkPreviewBody` for the preview body. Migration `0071_bulk_jobs` adds the
  `bulk_jobs` table. In the UI, the People, Companies, Deals, Enquiries,
  Opportunities, Partnerships, Raises, Events and Decisions lists get row
  selection, select all that match, an Actions menu from the catalog, a
  confirmation with the count, and the job's progress and failed records.
- **Bulk actions, phase 2.** `@kelpie/server`, `@kelpie/schemas` and
  `@kelpie/ui`. New actions: set a custom field (`core.set_custom_field`),
  export a selection to CSV (`core.export`, admin only), invite people to an
  Event (`events.invite`), add people as Candidates for a Role
  (`hiring.add_candidate`), add people to a Company with a title
  (`positions.add_to_company`), add a Plan item to each deal, opportunity,
  partnership or raise (`plans.add_item`), and convert enquiries to Deals
  (`enquiries.convert_to_deal`). A job now has `download_url`: for the
  requester of a finished export, `GET /v1/bulk-actions/:id/download` streams
  the CSV of the job's records, with the columns of the whole export, built
  when it is read; the MCP tool `bulk_actions_download` reads it as text. An
  action can declare a `read` scope and a `download`, and a bulk target can
  offer a `customFields` capability; `BulkActionDownload` and
  `BulkCustomFieldsCapability` are exported from `@kelpie/server`. In the UI, a
  Bulk jobs page under Tools lists jobs with a status filter, and one job shows
  its failed records, Cancel and its file. A destructive action's confirmation
  offers **Export these first** when the reader may export. The Role, Event,
  Planning and List pages get row selection and the Actions menu; a List page
  adds "Remove from this list".
- **A shutdown signal for job handlers.** `@kelpie/server`. `JobContext`
  has an optional `shutdown` signal. It fires when the worker starts to stop,
  before shutdown waits for the handlers in flight. A long handler can stop at
  a safe point instead of holding its job until the job expires.
- **A user-menu slot.** `@kelpie/ui`. `context.userMenuItem(item)` adds a row
  to the avatar menu at the top right, above Sign out. An item is a `render`
  function, so it can render `null` when it has nothing to offer, and it leaves
  no gap. The render gets `close`, which shuts the menu, and `itemClassName`,
  the class core's own rows use. `useUserMenuItems()` reads the slot. With no
  modules the menu looks as it did before.
- **Mark an accepted form submission as spam.** `@kelpie/server`, `@kelpie/schemas`
  and `@kelpie/ui`. `POST /v1/forms/:id/submissions/:submissionId/mark-spam` holds
  the submission again with the new reason `marked_by_member` and clears its links.
  The body can name linked records to delete (`delete_record_ids`), each through its
  own module's delete and each needing its own delete scope, and can block the
  sender (`block_sender`). It all happens in one transaction: a refusal writes
  nothing. A record whose module the workspace switched off is refused with
  `403 entitlement_required`, as its own `DELETE` is. Deleting the person also
  removes the person links the submission's attach actions made, with the write
  scope of each record the person is taken off, recorded as an unlink there. A
  mark that Postgres aborts as a deadlock runs again, twice at most, and then
  answers `409` "The submission or its records changed while it was being marked
  as spam. Try again". A notification
  or auto-reply still queued when the submission is marked is skipped. Releasing
  a marked submission is not an undo: it runs the form again, creates new pipeline
  records and sends the emails again, and records kept at the mark stay unlinked.
  The submission page has a **Mark as spam** button that asks which records to
  delete. A company starts unticked even when the submission created it, because
  deleting it removes every position at it. Blocking the sender starts ticked only
  when the submission created the person. The MCP tool is
  `form_submissions_mark_spam`.
- **`created_record_ids` on a form submission.** The linked ids the submission
  created rather than matched. A submission stored before this release has `null`,
  which means unknown. A held submission has an empty list. Also `held_at`, when
  the submission was last held, and `marked_by`, the user who marked it as spam.
  Held submissions are deleted 30 days after `held_at` (after `submitted_at` for
  one held before this release), so marking an old submission keeps it for the
  full 30 days.
- **A block list for form submits.** `GET` and `POST /v1/form-blocked-senders`,
  `DELETE /v1/form-blocked-senders/:id`, and the MCP tools
  `form_blocked_senders_list`, `form_blocked_senders_create` and
  `form_blocked_senders_delete`. A submit from a blocked address is held as spam
  with the new reason `blocked_sender`, with the usual `201`, whether or not the
  form requires the spam check. The Forms page links to a **Blocked senders** view.
  Migration `0070` adds the table, the three columns and the two reasons.

### Fixed

- **The Events page no longer refetches in a loop.** `@kelpie/ui`. The Upcoming
  and Past scopes filter on the current time, and the page read the clock on every
  render. Each render built a new query, so the list sent `GET /v1/events` about
  once a frame for as long as the page stayed open. The page now reads the clock
  once, and again when you choose a scope. An event that starts while the page is
  open stays under Upcoming until you reload or switch scope.
  ([#1](https://github.com/velvet-tiger/kelpie/issues/1))

## [0.27.0] - 2026-11-28

### Added

- **An email-change guard.** `context.guardEmailChange(guard)`
  adds a guard that runs before core commits an address change. It runs after the
  current-password check, and only when the address really changes. A rejection
  answers `403` with the guard's message and changes nothing. A change that commits
  while the guard decides answers `409`. The types `EmailChangeAttempt`,
  `EmailChangeGuard` and `EmailChangeVerdict` are exported. An assembly with no
  guard behaves as before.

- **`auth.user.email_verified`.** `auth` publishes it when an
  address is verified: by a verification link, by accepting a workspace invitation,
  or by an external sign-in that links an account whose address was never confirmed.
  It fires only when that changes the account. An external sign-in answers `409` and
  changes nothing if the account's address moves while it runs. The account event
  carries `{ userId, email }`. No migration.

- **Account deletion.** `POST /v1/account/delete` deletes the signed-in account. It needs
  a session and the current password; an API key and an OAuth token are refused. It
  ignores `Idempotency-Key`: a stored response would outlive the account.
  An account that owns a workspace is refused with `409`, naming each workspace.
  Records the account owned or wrote stay, with nobody named. After commit the bus
  publishes `workspace.member.removed` for each membership and the account event
  `auth.user.deleted` with `{ userId, email }`. An operator deletes by address with
  `npm run delete-account -- <email> --yes` (`runDeleteAccountCommand` in
  `@kelpie/server`); without `--yes` it prints the target and stops. Scaffolded
  projects get the same script. A deletion that Postgres aborts as a deadlock runs
  again, twice at most, then answers `409`. The login counter for the address goes
  with the account; the mail counters for the address stay until their window ends.
  The idempotency keys of the person's requests go too: through their session, their
  personal API keys and their OAuth connections.
  No migration.

- **An account-deletion hook for modules.** `context.handleAccountDeletion(handler)`
  runs inside the deletion transaction, in registration order. A handler refuses by
  throwing an `AppError`, which rolls everything back. `events.emit` takes an
  optional `{ workspaceId }`, so one transaction can emit for several workspaces;
  a scope with a workspace of its own refuses a call that names another. A handler
  gets the account's `userId` and `email`.
  `AssemblyBoot` now carries the `transaction` scope its modules use.
  `ModuleContext` gains `handleAccountDeletion` and `runAccountDeletionHandlers`, and
  `ModuleContributions` gains `runAccountDeletionHandlers`. Both are required members,
  so a hand-written fake of either in another repository fails typecheck until it
  adds them.

- **A notice when an account is deleted.** A verified address gets a short email
  saying the account was deleted, from both deletion paths. An unverified one gets
  none. It is queued in the deletion
  transaction, so a refused or rolled-back deletion sends nothing.

- **Person intake runs over MCP.** Four tools, `person_intake_identify`,
  `person_intake_research`, `person_intake_run_get` and `person_intake_apply`, take
  the bodies and answer the bodies of `/v1/ai/person-intake/*`. Each needs `ai:write`.
  An OAuth grant that holds `ai:write` may start a run, as an API key may. The tools
  exist when the `ai` module is listed. Each start still counts one AI run.

### Changed

- **A company's `size_band` can be null, and is null by default.** A company
  created with no band used to be given `1-10`, which was usually wrong. The API,
  the MCP tools, CSV import and form submits now leave it empty until somebody
  gives one, and `PATCH` with `size_band: null` clears it. `size_band` on the wire
  is `SizeBand | null`, so a client that assumed a string must handle `null`. A CSV
  export writes an empty cell. Migration `0069` drops `NOT NULL` and clears every
  stored `1-10`, because the old default cannot be told apart from a band somebody
  chose.

### Fixed

- **A form's mapped stage, size, account type and ICP fit reach the company it
  creates.** A submit created the company with defaults first, then wrote only into
  empty fields, so these answers were dropped. Person answers for relationship,
  influence and preferred channel were dropped the same way. On a record the submit
  creates, a mapped answer now replaces the default. A matched record is still
  never changed.

- **A member who wrote a note can be removed.** Removing a member was refused
  while they had written any note, and a note's author cannot be changed, so
  the only way out was to delete the notes. The notes now stay, with
  `author_id` set to `null`, and the UI names their author "Former member". A note
  an agent or a workspace key wrote, with no member behind it, shows no author
  name, only its origin label. The notes panel and the dashboard now name note
  authors by one rule; the dashboard used to say "System" where the panel said
  "API key".

- **`/v1/accounting` and its like are no longer exempt from the workspace access
  check.** The exemption matched any path starting with `/v1/account`; it now
  matches `/v1/account` and the paths under it.

- **Owning an enquiry now blocks removing a member, by name.** The check before
  a removal missed enquiries, so the database refused the delete instead, with
  a `409` that named no record type.

- **Projects in same-named directories no longer share a Postgres volume.** The
  scaffolded `docker-compose.yml` now sets a Compose project name: the package name
  plus a random suffix, written once at scaffold time. Two projects whose directories
  share a name get separate volumes, so a second project no longer boots with the
  first one's credentials. Existing projects keep their current file. To keep an
  existing project's data, give its `docker-compose.yml` a top-level `name:` that
  matches the prefix of its current `*_kelpie_db_data` volume, shown by
  `docker volume ls`. No migration.

- **A later title fills the blank Position a domain match left.** The email-domain
  match links a new Person to a Company with an empty title. `positions_create` and
  `POST /v1/positions` with a title now fill that link. They no longer add a second
  Position for the same job. A create with an empty title returns the link that is
  already there. A form submit fills the blank link too, where it used to keep the
  blank and drop the title. A title the person already holds there still answers
  `409`. No migration.

- **Default MCP sign-in reads stages and the workspace record.** A new sign-in over
  MCP now grants `pipeline_stages:read` and `workspace:read` with
  `read:objects` and `write:objects`. `pipeline_stages_list` and `workspace_get`
  work without a second consent, and the consent page shows both scopes.
  Members and invitations have their own scopes: `members:read` reads them and
  `members:write` changes them. The default does not include either.
  Migration 0068 keeps existing access. Each stored API key, grant and token
  that holds `workspace:read` gets `members:read`, and each that holds
  `workspace:write` gets `members:write`.

## [0.26.0] - 2026-11-25

### Added

- **List stats.** A list's page shows three totals above its members: how
  many members it has, how many joined in the last 30 days, and when the last
  one joined. They come from `GET /v1/lists/:id/stats` and the `lists_stats`
  MCP tool, which need `lists:read`. No migration.

### Security

- **Dependency floors raised past known advisories.** `@kelpie/server` now
  needs `hono` 4.13.16, `@hono/node-server` 2.1.6, `nodemailer` 10.1.4 and
  `zod` 4.6.6. `@kelpie/schemas` needs `zod` 4.6.6, and `@kelpie/ui` needs
  `react-router` 8.5.1. The hono releases fix middleware that a mounted or
  unusual path could skip. The nodemailer release fixes address parsing that
  could add a recipient. Kelpie already refuses those characters in form
  addresses. Run `npm update` in an assembly to pick the versions up.

## [0.25.1] - 2026-11-24

### Fixed

- **0.25.0 shipped without its compiled files.** Every package went to npm
  without `dist`, so `@kelpie/schemas`, `@kelpie/server` and `@kelpie/ui`
  could not be imported and `npm create kelpie` had no command to run. 0.25.0
  is deprecated. 0.25.1 has the same code as 0.25.0, built. Use it in place
  of 0.25.0. No migration.
- **`make publish` builds before it publishes.** It runs each package's
  build, then refuses to publish when the tarball would lack a file the
  package's `bin` or `exports` names. Nothing is published in that case.

## [0.25.0] - 2026-11-23

### Added

- **`@kelpie/server`** — **A module can add a record to a list without a
  signed-in user.** `addListMemberByTarget({ db, transaction, createId },
  { workspaceId, listId, targetType, targetId, actor })` is the mirror of
  `removeListMemberByTarget`. It inserts the member and emits
  `lists.member.added` in one transaction, and returns `true`. A target
  already on the list is a no-op that returns `false` and emits nothing, so a
  sync can run twice. A list missing from the workspace, or a missing target,
  throws `not_found`; a target whose type differs from the list's throws
  `validation_failed` (422, built by `typeMismatch`). Pass the module's own
  system identity as `actor`, never a value from external data. The types `AddListMemberByTargetDependencies` and
  `AddListMemberByTargetInput` are exported. No migration.
- **`@kelpie/server`** — **A module can find or create a person by email.**
  `findOrCreatePersonByEmail({ db, transaction, createId, now, entitlements },
  { workspaceId, email, firstName?, lastName?, actor, source })` returns
  `{ person, created }`. A person who already has the address is returned
  unchanged. Otherwise the person is created as `POST /v1/people` creates
  one: the same 500-character limits on `email`, `first_name` and
  `last_name` apply, the records limit is checked, the name is composed from
  the trimmed first and last name or falls back to the email, a `created`
  activity credited to `source` is recorded, `people.person.created` is
  emitted, and the email-domain auto-linker runs, so a new person whose domain
  matches a company gets a Position at it. The email is normalised as the
  people API normalises it. Pass `context.entitlements`, or the plan's limit
  is skipped. `actor` and `source` must be the module's own system identity,
  never values from external data. A match rests on an email address anyone
  can claim, so treat it as an unverified claim. The types `FindOrCreatePersonByEmailDependencies`,
  `FindOrCreatePersonByEmailInput`, `FindOrCreatePersonByEmailResult` and
  `PersonRecord` are exported. No migration.

### Security

- **The Node engines floor is now `>=24.22.3`.** Node 24.22.3 is the
  November 2026 security release. It fixes HIGH CVEs, including a TLS heap
  memory leak (CVE-2026-123864) and remote HTTP/2 crashes. The previous
  `>=24.22.1` floor allowed the vulnerable versions. No migration.
- **`vite` is now `^8.3.8`.** Vite 8.3.4 and rolldown 1.2.13 allow remote
  code execution through the dev server (GHSA-p4f5-76q4-ffq7). The workspace
  and the scaffolder template now resolve vite 8.3.8 and rolldown 1.2.19. A
  project scaffolded by an earlier `create-kelpie` should raise its own
  `vite` range. No migration.

## [0.24.0] - 2026-11-01

### Added

- **`@kelpie/server`** — **A module can give its app-level routes a rate
  limit.** `context.rateLimit(pattern, { limit, windowSeconds, key: 'ip' })`
  declares a budget for a path pattern outside `/v1`, beside `appRoute`
  and `appMiddleware`. Core counts it in `rate_limit_buckets` with its own
  limiter and finds the client address the way its own budgets do, behind
  `TRUSTED_PROXY_HOP_COUNT`. A request over the budget answers `429` with
  `Retry-After`, before any declared middleware runs. A bad limit, a window
  over a day, a bad key, a bad pattern or one over 200 characters, or one
  pattern declared twice by one module, fails boot.
  The types `AppRateLimitOptions` and `AppRateLimitContribution` are
  exported, and `ModuleContributions` has `appRateLimits`. An assembly
  whose modules declare no budget behaves as before. No migration.
- **`@kelpie/server`** — **A module can refuse a new account.**
  `context.guardSignUp(guard)` adds a sign-up guard. Core runs every guard
  before it creates an account, on a password sign-up and on an external
  sign-in that provisions one, after its own checks and outside the
  transaction. Guards run in registration order and the first rejection
  wins. A rejection answers `403` with the guard's message, or throws
  `ExternalSignInError` with the new reason `signup_refused`. The types
  `SignUpGuard`, `SignUpAttempt` and `SignUpVerdict` are exported. An
  assembly with no guard behaves as before.
- **`@kelpie/server`** — **Account events.** `auth` publishes
  `auth.user.created` when a sign-up commits a new account and
  `auth.user.email_changed` when the sign-in address changes. Each says
  whether the address is verified (`emailVerified`). They are
  account events: the envelope carries `workspaceId: null`, and webhooks
  never deliver them. A module declares its own by listing the name in the
  new `KelpieAccountEvents` interface and emitting it with
  `events.emitAccountEvent(...)`. No migration.

### Changed

- **`@kelpie/schemas`, `@kelpie/server`** — **`workspaceId` on an event
  envelope can be `null`.** `eventEnvelopeSchema` allows it, and
  `KelpieEvent` takes a third type parameter for it, defaulting to
  `string`. A subscriber to a workspace event still sees a `string`. A
  `subscribePrefix` handler now receives `AnyEventEnvelope`, whose
  `workspaceId` is `string | null`, because it can see an account event.
  `BufferedEvents.emit` accepts only workspace event names
  (`WorkspaceEventName`). Code that passed an `EventName` to it narrows to
  `WorkspaceEventName`.
- **`@kelpie/server`** — **A password change, an email change and a
  verification link answer with a new session cookie.**
  `PATCH /v1/auth/password` gives the caller's session a new token and
  sets it as the cookie. So does a `PATCH /v1/account` that sends `email`.
  The old cookie stops working, so a copy of it that leaked before the
  change does not keep the session. The session keeps its id and its
  expiry, and the new cookie's `Max-Age` is what is left of that expiry.
  `POST /v1/auth/verify-email/confirm` also rotates the session when the
  request carries a live session of the account the link verifies. The
  browser that verifies then holds a token nobody saw before, and a cookie
  copied from it before then stops working. It does not end other
  sessions, and it does not protect an account that somebody else
  registered with the address. Any other cookie, or none, changes nothing,
  and the answer is still `204`. No migration.

### Fixed

- **`@kelpie/server`** — **Two first external sign-ins for one address at
  once no longer fail.** The loser's insert hit a unique violation that
  aborted its transaction, so the read meant to link it to the winner's
  account failed and the request answered `500`. The insert now runs in a
  savepoint, and the loser is signed in to the account the winner created.
- **`@kelpie/server`** — **An email change reads the account under a row
  lock.** Two changes at once now run one after the other, so the notice
  email and `auth.user.email_changed` name the address each change really
  replaced. A change whose password stopped being the account's between the
  check and the write is refused.
- **`@kelpie/server`** — **Pruning keeps a module budget's live buckets.**
  The limiter deletes old buckets with a cutoff of its longest window. That
  cutoff now includes the windows modules declare, so a module budget
  longer than every core budget is not reset partway through its window.
- **`@kelpie/server`** — **`last_active_at` on a session moves.** A request
  on a session writes it when the stored time is more than a minute old.
  Expiry stays thirty days from sign-in. No migration.
- **`@kelpie/server`** — **Expired sessions are not listed, and sign-in
  deletes them.** `GET /v1/auth/sessions` lists live sessions only. After
  every sign-up, login and external sign-in commits, up to 1000 expired
  sessions of any account are deleted. A failed delete is logged and does
  not fail the sign-in. Migration `0067_sessions_expires_index` adds an
  index on `sessions.expires_at` for that delete.

### Security

- **`undici` is now `^8.12.2`.** CVE-2026-109829 is cache poisoning and
  cross-user disclosure through cross-origin redirects when an originless
  Agent composes `redirect()` then `cache()` on a shared store. The bug is
  fixed in 8.12.2 (and 7.30.1 on 7.x). `@kelpie/server` depended on
  `^8.11.2` and the lockfile resolved 8.11.2. No migration.
- **The Node engines floor is now `>=24.22.1`.** CVE-2026-111497 is an
  out-of-bounds write in Node's bundled Brotli decoder, fixed in 24.22.1
  (and 22.23.4 / 26.12.1). The previous `>=24` / `>=24.0.0` engines
  allowed unpatched 24.x. Prefer 24.22.2 or newer: 24.22.2 fixes a
  regression in 24.22.1. No migration.

## [0.23.0] - 2026-10-16

### Added

- **`@kelpie/server`** — **The job port has groups, a group limit and the
  run number.** `EnqueueOptions.group` (`{ id, tier? }`, the type
  `JobGroup`) puts a job in a group. `JobDefaults.groupConcurrency` limits
  how many jobs of one group run at the same time, counted across every
  worker process. `JobContext.attempt` is 1 on the first run of a job and
  one more on each retry. No migration.
- **`@kelpie/server`** — **The `smtp-email` module warns at boot about a
  remote relay with no credentials.** When `SMTP_HOST` is not this machine
  and `SMTP_USER` and `SMTP_PASSWORD` are unset or empty, the relay must
  accept mail without SMTP AUTH. Most relays do not, and then every send
  fails. The service still boots. No migration.
- **`@kelpie/server`** — **A module declares the scopes of its routes.**
  `context.routeScopes([{ methods, path, scope }])` names the scope a
  scoped API key needs for a module's `/v1` routes. The type
  `RouteScopeDeclaration` is a new export. A route with no declaration
  needs a full-access key or a session. No migration.
- **A prompt injection evaluation for the `ai` module.**
  `npm run eval:injection` sends the production prompts, with hostile text
  in a fixture record, to a real model. It reports what the model tried and
  what survived the code filter, for 20 cases. It is a tool for a person to
  run: it needs a provider key in `EVAL_INJECTION_API_KEY`, it costs one
  model request for each case, and no test or CI job runs it. `--dry-run`
  prints the prompts and sends nothing. It exits non-zero when a Decision or
  a pin survives on a task that does not grant it. See
  `docs/development.md`. Not part of any published package, except the
  scoring function `injectionScore.ts` in `@kelpie/server`, which is not
  exported from the package index. No migration.
- **`@kelpie/server`** — **The email renderer is public.** `renderEmail` and
  `renderTextEmail` are now exports of the package, with the types
  `EmailContent`, `EmailAction`, `EmailHeaderLink` and `RenderedEmail`. An
  assembly or a module can build the plaintext and HTML parts of its own
  email with them, so the email looks like the ones core sends.
  `renderTextEmail` escapes every string for the HTML part; use it when a
  string holds text that a user typed. No migration.
- **A Note and a Decision say what wrote them.** Each has a new field,
  `origin`: `member` for a signed-in person, `agent` for a caller with an
  API key or an OAuth token, `ai` for text a model wrote, and `unknown` for
  a row from before the field. The server sets it from the caller. A request
  cannot send it: a create or an update with `origin` answers `422`. The
  notes panel, the decisions panel, the Decisions page and the dashboard
  show "Written by an agent" or "Written by AI". A row with `member` or
  `unknown` shows no label.
  - **An edit can lower the origin and never raises it.** When a caller
    that is not a signed-in member changes the `body` of a Note, or the
    `body` or `rationale` of a Decision, the origin becomes `agent`, unless
    it is `ai`. On a Decision the same edit sets `confirmed_by_id` to null.
    An edit by a member changes neither. A change to `pinned`, `due_at`,
    `decided_at` or `owner_id` alone changes neither.
  - **`@kelpie/server`** — migration `0063` adds `notes.origin` and
    `decisions.origin`, not null, with a check constraint. Every row from
    before becomes `unknown`: an author or an owner does not show that a
    person wrote the row, because a personal API key and an OAuth grant
    carry a member too. The column default is `unknown`, so the migration
    runs no `UPDATE`, and code from before the migration can write a row
    while a deploy is in progress.
  - **`@kelpie/server`** — `GET /v1/notes`, `GET /v1/decisions`, their
    single-record routes, the `notes_*` and `decisions_*` MCP tools, the
    `recent_notes` and `recent_decisions` rows of `GET /v1/dashboard`, and
    a Decision result of `GET /v1/search` and `search_query` carry
    `origin`.
  - **`@kelpie/schemas`** — new: `WRITE_ORIGINS` and `WriteOrigin`. `Note`,
    `Decision`, `DashboardNote` and `DashboardDecision` gain `origin`, and
    their schemas need it. `SearchResult` gains `decision`, which is null
    for every result that is not a Decision. **Breaking for a client of an
    older server:** the Note and Decision schemas refuse a row with no
    `origin`.
  - **`@kelpie/server`** — **for a module that inserts into `notes` or
    `decisions` directly:** the insert must give `origin`. A module that
    writes through the service or the MCP tools needs no change.
  - **`@kelpie/server`** — **for a module that subscribes to events:**
    `decisions.decision.added` now carries `origin` and `confirmed`. It
    fires for a proposal too, with `confirmed: false`. New:
    `decisions.decision.confirmed`, when a member confirms a proposal.
    Neither is a webhook event.
### Changed

- **Breaking, `@kelpie/server`, `@kelpie/schemas`, `@kelpie/ui`** — **Person
  intake runs on the job queue, and a reload finds the run again.**
  `POST /v1/ai/person-intake/identify` and `/research` now answer `202` with
  `{ run_id }` instead of `200` with the result. They check the body and
  admit the run as before, save it `queued`, and queue `ai.drain` in the same
  transaction. `research` still reads the existing Person first, so a wrong
  id is a `404` and costs no run. A client reads the new
  `GET /v1/ai/person-intake/runs/:id` until `status` is `succeeded` or
  `failed`. It answers `{ run_id, kind, status, result, failure_reason,
  expires_at }`, and `result` is the body the step answered before. Only
  the caller who started the run can read it: the same user for a session,
  a personal key or an OAuth grant, and the same key for a workspace key.
  Anyone else gets `404`, and so does the same person on a credential
  narrower than the one that started the run: a key must hold every scope
  the starting key held, and a run a session or a full-access key started
  is read only by a session or a full-access key. The route needs
  `ai:write`. `apply` does not change.
  - **The run acts as its caller.** It stores the caller's identity while it
    waits. At job start it checks that the caller is still a member and takes
    the member's current role; a key keeps its scopes. A caller who has left,
    a session that has ended, or a deleted key or revoked grant, fails the run
    with that reason and no model call. Kelpie AI's own actor is never used for intake.
  - **The result is kept for one hour,** then deleted when the run is read,
    by the sweep on the next intake, or by the next `ai.drain` job. Intake
    runs share `AI_MAX_CONCURRENT_RUNS` with agent-task runs and are never
    retried. An intake run still `queued` past `AI_RUN_TIMEOUT_MINUTES` is
    failed by the stale sweep, which clears its notes.
  - **Migration:** `ai` module migrations `0010_intake_run_results` and
    `0011_intake_run_scopes` add `ai_runs.requested_by`, `ai_runs.result`,
    `ai_runs.result_expires_at` and `ai_runs.requested_scopes`.
  - **`@kelpie/schemas`:** new `personIntakeRunWireSchema`,
    `personIntakeRunSchema`, `personIntakeRunStartedSchema`,
    `personIntakeSavedRunSchema`, `personIntakeCandidateSchema` and their
    types. `@kelpie/ui`:
    `AiDrawerTask` gains `onEnd`, and `useAiDrawer()` gains `restore`. The
    wizard's request hooks are internal to the package and changed with it.
  - **UI:** the wizard polls the run every 2 seconds and keeps the run and
    the step in `sessionStorage`, one entry per workspace and user. Sign-out
    clears every entry, and another user signing in to the tab clears the
    previous user's. After a reload the task comes back in the header with
    the drawer closed. A failed run keeps the step and the notes. While a run
    cannot be read, the wizard keeps waiting on it, offers **Check again**,
    and starts no other. A run whose result
    has gone shows "This result is no longer available. Start again." with
    the notes still filled in.
  - **Upgrade:** a client of `identify` or `research` must read the run
    instead of the response body. An intake run left `running` by an older
    version is failed by the stale sweep.

- **`@kelpie/server`** — **Agent-task runs are dispatched through the job
  queue.** A Run writes the run and one `agent-tasks.dispatch` job in one
  transaction, so a restart no longer strands a run at `queued`. The job
  holds the workspace and run ids and the target type the run was allowed
  for. It reads the run, the agent and the record again and builds the
  prompt when it runs. A run whose task or record has gone, or whose record
  was converted to another type, fails with a reason that says so. Deleting
  an agent deletes its runs, queued ones included. The job has no retry. A
  dispatch that runs longer than 60 seconds is stopped, and a run whose job
  did not finish is failed by the dead-letter handler. A run moves from
  `queued` to `running` in one conditional write, so a run is never posted
  twice. One workspace has at most 2 dispatches in progress at a time. The
  reason for a network failure names its code, such as `ECONNREFUSED`, and
  never the address. `AgentDispatcher` and `AgentDispatchOutcome` do not
  change. No migration.
  - **Upgrade:** a run left `queued` by an older version has no job, and
    stays `queued`. Run such a task again from its record page. To find
    them: `GET /v1/agent-runs?status=queued`.
  - **Upgrade:** an in-process `AgentDispatcher`, such as the `ai` module's,
    now runs in the process that works jobs. An assembly that runs its
    worker as its own process (`npm run worker`) must list the module that
    provides the dispatcher in the worker's module list too. Otherwise its
    runs fail with "This agent is run by the … module, which this deployment
    does not include".
- **`@kelpie/server`** — **Webhooks are delivered through the job queue.**
  An event enqueues one `webhooks.deliver` job for each webhook that takes
  it, so a restart or a deploy no longer loses a delivery. Each attempt reads
  the webhook again: a webhook paused, deleted or no longer subscribed gets
  nothing, and a new URL or secret applies to the next attempt. One
  workspace has at most 3 deliveries in progress at a time, and each worker
  runs at most 10. One workspace cannot take every slot of a worker; several
  busy workspaces can. Nothing limits how many deliveries a workspace may
  have waiting. An attempt is stopped after 20 seconds, its DNS check
  included. A delivery whose last attempt did not finish goes to
  `webhooks.deliver.dead` and is logged as failed. A signing secret that
  does not decrypt is logged at `error` and the delivery is dropped. The
  reason for a network failure names its code, such as `ECONNREFUSED`, and
  never the address; the `warn` log line has the whole error in `cause`.
  No migration.
  - **Changed behaviour:** a retry has the same `id` and a new `created_at`
    and signature. The waits between attempts are about 3 to 6, 6 to 12 and
    12 to 20 seconds. No retry starts more than 4 minutes after the event; a
    retry after that is not sent, and the delivery is logged as failed. A
    receiver that dedupes on the `id` for 5 minutes needs no change.
  - **Changed behaviour:** a delivery that Kelpie stopped no longer marks
    the webhook `failing`: its own DNS did not answer (`EAI_AGAIN`), the
    4 minutes passed, or the worker stopped. The status is still the last
    delivery's to settle, so a slow failure can mark a webhook `failing`
    after a later success.
  - **Changed behaviour:** the `warn` log line `webhook delivery failed` is
    now `webhook delivery attempt failed`, once for each failed attempt,
    with `attempt` in place of `attempts`.
- **`@kelpie/server`** — **An `SMTP_USER` or `SMTP_PASSWORD` of only
  spaces fails boot.** Before, the module sent it to the relay, which
  refused it at sign-in on each send. The boot error names the key and not
  the value. Spaces around a real value are kept. No migration.
- **The OAuth consent page shows sensitive permissions apart, and clear.**
  A scope is sensitive when it gives a delete, a handbook write or
  `decisions:commit`, by its own name or through a preset: `people:delete`,
  `delete:objects` and `write:all` are all sensitive. The page shows each
  requested sensitive scope in an "Extra permissions" section with one
  sentence on what it lets the app do. It always offers `decisions:commit`,
  `handbook:write` and `delete:objects` there too, also when the client did
  not ask for them. Each one starts clear.
  - **A requested preset that holds a sensitive scope is shown whole, and
    clear.** `write:all` is one tick box in that section, not a ticked part
    and a clear part. A client that asks for `read:all write:all` gets
    `read:all` from a person who only clicks Allow.
  - **A scope starts ticked only when the app has it already.** The page
    marks it "already allowed". The server reads this from the stored grant
    of this person and this client, for each workspace. It is ticked only
    when each selected workspace has it.
  - **The page opens on the workspaces the app is connected to.** When this
    person has a grant to this client, those workspaces are ticked at the
    start, and not the workspace of the session. An authorize request
    carries no token, so the server cannot tell which connection asked; it
    marks every workspace that the client has. An app that is new to the
    person still opens on the workspace of the session. One approval joins
    this app's connections for the ticked workspaces into one connection,
    and the tokens of the others end.
  - **Some of the ticked workspaces have a permission and some do not.**
    The row then starts clear, and it says where the permission is allowed
    now and that leaving it clear removes it there.
  - **Changed behaviour for an existing integration:** an app on the
    person's computer gets nothing ticked from an earlier approval. Such an
    app is a local client: its redirect is not HTTPS. It is a loopback
    address such as `http://127.0.0.1:…`, or a private-use scheme such as
    `cursor://…`. Most desktop MCP clients are local clients. Another
    program on the same computer can open a request in the name of one,
    with a loopback port of its own or the same scheme, so the redirect
    does not prove which program asked. Every reconnect and every request
    for more access from a local client opens on the workspace of the
    session, with every sensitive permission clear. The person ticks the
    workspaces and the permissions again. The page says this above the
    workspace list. It marks the workspaces the client is connected to as
    "connected now" and each sensitive permission as "allowed now in" its
    workspaces, as words only: no tick comes from them. An earlier
    connection stays in place, with its tokens, until the person revokes it
    or an approval for the same workspace replaces it.
  - **A wider ticked row locks the narrower ones.** While "Delete objects"
    is ticked, a row such as "People (delete)" shows ticked and cannot be
    changed, with "included in Delete objects". The same is so for "Write
    all" and "Handbook (write)". The approval holds only the rows that the
    person ticked.
  - **Changed behaviour for an existing integration:** an approval sets the
    scopes of the connection to what the person approves that time. This was
    so before, and matters more now: a client that connects again, or asks
    for one more scope, must ask for every scope it wants to keep. The
    `insufficient_scope` answer of `/mcp` now names the scopes the token
    holds and then the missing one, so a client that asks for that list
    keeps what it had. A scope that is not sensitive and that the client
    does not ask for again is gone after the approval. So is a sensitive
    scope that the page does not offer: a connection that holds
    `people:delete` loses it when the client connects again with a request
    that does not name it, because the page then offers only
    `decisions:commit`, `handbook:write` and `delete:objects`.
  - Allow is off only when nothing at all is ticked. A request for sensitive
    scopes only can be approved.
  - Connected apps shows a warning chip for each sensitive power of a
    connection, under any name that gives it: `write:all` shows "Handbook
    (write)".
  - **`@kelpie/server`** — `GET /v1/oauth/requests/:id` carries
    `extra_scopes` and `local_client`, and each of its `workspaces` carries
    `connected` and `held_scopes`, which a page may tick from, and
    `display_connected` and `display_held_scopes`, which it may only show.
    For a local client the first two are false and empty. Each
    row of `GET /v1/oauth/grants` carries `extra_scopes`: the sensitive
    powers of the grant. `POST /v1/oauth/requests/:id/approve` accepts the
    requested scopes and the three scopes that are always offered, and
    answers `422` to any other scope. The token response, the stored grant
    and each token carry what the person approved. A refresh can narrow
    that set and cannot widen it. No migration.
  - **`@kelpie/schemas`** — `OAuthRequest` and `OAuthGrant` gain
    `extraScopes`, and `OAuthWorkspaceChoice` gains `connected` and
    `heldScopes`, `displayConnected` and `displayHeldScopes`, and
    `OAuthRequest` gains `localClient`. **Breaking for a client of an older
    server:** the schemas need `extra_scopes`, `local_client`, `connected`,
    `held_scopes`, `display_connected` and `display_held_scopes`. New: `API_KEY_SENSITIVE_SCOPES`,
    `API_KEY_SENSITIVE_PRESET_SCOPES`, `API_KEY_OPT_IN_SCOPES`,
    `isSensitiveApiKeyScope`, `sensitiveApiKeyScopesHeld`,
    `isApiKeyRiskScope` and `apiKeyScopeRisk`, with the types
    `ApiKeySensitiveScope` and `ApiKeyRiskScope`.

- **One OAuth connection can cover more than one workspace.** The consent
  page for an MCP client had a selector for one workspace. A person who is a
  member of three workspaces had to connect the client three times, and some
  clients do not let you add the same address two times. The page now has a
  checkbox for each workspace, with the workspace of the session ticked at
  the start.
  - **A connection for one workspace does not change.** The same tools, the
    same calls.
  - **A connection for more than one** gets a mandatory `workspace_id`
    argument on each tool, and a `workspaces_list` tool that gives the ids.
    A call that names no workspace gets a tool error. There is no default
    workspace. A removed member, or a workspace without `workspace.access`,
    blocks only the calls that name that workspace.
  - **Connected apps** lists workspaces that were approved together next to
    each other. **Disconnect** removes one workspace. **Disconnect all** ends
    the connection.
  - **The Access list is shorter.** The consent page showed a checkbox for
    each scope the client asked for, and a client that asks for all of them
    got approximately 80. The page now shows each preset, and a per-resource
    scope only when no requested preset includes it. It approves only the
    scopes it shows, so a cleared preset also drops what it included.

  What an assembly or a module must know:
  - **`@kelpie/server`** — migration `0062` adds `oauth_connections`, adds
    `oauth_grants.connection_id`, and replaces `oauth_tokens.grant_id` with
    `connection_id`. Each grant from before gets its own connection, and its
    tokens stay valid. While a deploy is in progress, code from before the
    migration cannot issue a token, so a client that signs in at that time
    must try again.
  - **`@kelpie/server`** — **breaking:** `POST /v1/oauth/requests/:id/approve`
    takes `workspace_ids` (a list) and no longer takes `workspace_id`. New:
    `DELETE /v1/oauth/connections/:id`. `GET /v1/oauth/grants` items gain
    `connection_id`.
  - **`@kelpie/server`** — **breaking for a module that reads the actor
    kind:** `Actor` has a fourth kind, `oauth_connection`, for a connection
    that covers several workspaces before a tool call names one. Its
    `workspaceId` is `null`, and no tool body receives it. `OAuthActor` gains
    `connectionId`. New exports: `isOAuthActor`, `OAuthConnectionActor`,
    `OAuthWorkspaceAccess`, `AnyOAuthActor`. Use `isOAuthActor`, not
    `actor.kind === 'oauth'`, for a rule about OAuth callers.
  - **`@kelpie/server`** — the `api` rate limit for an OAuth caller is now for
    the connection, not the grant. The tool names `workspaces_list` and the
    argument name `workspace_id` are reserved: a module tool that uses one of
    them fails at boot.
  - **`@kelpie/schemas`** — **breaking:** `ApproveOAuthRequestInput` has
    `workspaceIds` and not `workspaceId`. `OAuthGrant` gains `connectionId`.
  - **`@kelpie/ui`** — the consent page and Connected apps as above. New hook
    `useRevokeOAuthConnection`.

- **`@kelpie/ui`** — **MCP is on a new AI page that every member can open.**
  The sidebar has an **AI** link below **Admin**, to `/ai`. The page shows
  the MCP endpoint, OAuth sign-in, the client config and the tool list. It
  was the MCP tab on Admin → AI, which a member could not open, although a
  member can use MCP. The config text now points to personal API keys; an
  admin also sees the link to workspace keys. Registered agents and Recent
  runs stay in Admin and are now the **Agents** tab on Admin → AI.
  `/admin/mcp` and `/admin/ai?tab=mcp` redirect to `/ai`.

- **`@kelpie/server`** — **The invitation email names the workspace and the
  inviter.** The subject was "You have been invited to a Kelpie workspace".
  It is now "Ada Lovelace invited you to Acme on Kelpie". The body gives the
  inviter's name and address, the workspace, the role, and how long the link
  works, and says that the reader can ignore an invitation that was not
  expected. The header of the HTML part shows the workspace name. A resend
  names the member who made the invitation, not the member who resent it.
  An inviter with no name is shown by address. When the inviter is no longer
  a member, the subject is "You are invited to Acme on Kelpie". A name has
  its line breaks and control characters replaced with spaces and is cut at
  60 characters, and the HTML part escapes it. The accept link is on a line
  of its own in the plaintext part, as before. A test or a tool that finds
  the email by its old subject must change. No migration.
- **`@kelpie/server`** — **Form emails show the workspace.** The notification
  and the auto-reply have the From name `<workspace name> via Kelpie`, and
  the header of the HTML part shows the workspace name in place of "Kelpie".
  The From address stays the deployment's `EMAIL_FROM`. `EmailMessage` gets
  an optional `fromName`; the `smtp-email` module sets the From display name
  from it, and a provider module that does not read it sends under the
  deployment's own name. `renderEmail` and `renderTextEmail` take an optional
  header name. No migration.
- **`@kelpie/server`** — **`EMAIL_FROM` is checked at start-up.** The value
  must be one address, `kelpie@example.com`, or a name and one address,
  `Kelpie <kelpie@example.com>`; the name can be in quotation marks. Any
  other text stops boot with a configuration error that names `EMAIL_FROM`.
  Before, any text passed, and a wrong sender showed only when the first
  email failed. `resolveKelpieConfig` does the check for every assembly, so
  an assembly whose `kelpie.config.ts` reads `EMAIL_FROM` with
  `z.string().min(1)` needs no change; `loadConfig` and the `smtp-email`
  module do it too. The `smtp-email` module now gives the name in
  `EMAIL_FROM` to nodemailer apart from the address. A deployment with a
  value that is not one of the two forms must correct it before it upgrades.
  No migration.
- **`@kelpie/server`** — **Kelpie's emails say that they are automatic.**
  `EmailMessage` gets an optional `headers`, a record of header name to
  value. The form auto-reply has `Auto-Submitted: auto-replied`. The form
  notification, the verification email, the password reset email, the
  "sign-in email changed" notice and the workspace invitation have
  `Auto-Submitted: auto-generated`. All of them have
  `X-Auto-Response-Suppress: OOF, AutoReply`, which Microsoft Exchange reads.
  Before, an out-of-office system could answer a form auto-reply, and the
  answer went to the Reply-To member. The runtime refuses a message whose
  header name or value has a line break or a control character, or that
  names a header the port writes (`From`, `To`, `Reply-To`, `Subject` and
  the like), before a provider gets it. The `smtp-email` module passes the
  headers to nodemailer, and `SmtpTransport.sendMail` gets an optional
  `headers`. A provider module that does not read `headers` sends the
  message without them. No migration.
- **`@kelpie/server`** — **The `log` email provider shows more of the
  message.** The log line now has `fromName`, `replyTo` and `headers` when
  the message sets them, and `htmlLength`, the length of the HTML part, when
  there is one. The HTML itself is not printed. `from`, `to`, `subject` and
  the full plaintext `body` are as before. No migration.

### Fixed

- **`@kelpie/server`** — **A job queue takes the settings of the running
  release.** The job runtime made each queue with pg-boss's `createQueue`,
  which does nothing when the queue exists. A queue thus kept the retry and
  expiry settings of the release that first made it. The runtime now calls
  `updateQueue` after it on every start, with pg-boss's default for each
  setting a definition leaves out. No migration.
- **`create-kelpie`** — **The bundled Postgres matches `--database-url`.**
  `docker-compose.yml` always made the user `kelpie`, the password `kelpie`
  and the database `kelpie`, so a project with another name in
  `--database-url` failed at boot. The compose file now takes the user and
  database name from the URL. The password goes into `.env` as
  `POSTGRES_PASSWORD`, which Docker Compose reads, and not into the compose
  file. With `docker-compose.yml`, the scaffolder now refuses a URL that the
  bundled Postgres cannot serve: a host that is not `localhost` or
  `127.0.0.1`, a port that is not `--database-port`, or a user, database name
  or password with characters that would need quoting. A prompted URL is
  checked at once and asked again. It writes no files then. A project
  scaffolded before this change keeps its own files.
- **`create-kelpie`** — **A `--database-url` with a space, a tab, a line
  break or another control character is refused.** The scaffolder wrote it
  into `.env` as typed, so a line break added a line of its own to the
  file. The scaffolder also renders every file before it writes the first
  one, so a refusal leaves no files.
- **`@kelpie/server`** — **The `smtp-email` module boots with empty
  `SMTP_USER` and `SMTP_PASSWORD`.** A project from `npm create kelpie`
  has the lines `SMTP_USER=` and `SMTP_PASSWORD=` with no value. The module
  refused these empty values, so a local catch-all such as maildev or
  MailHog did not boot without made-up credentials. An empty value now
  counts as unset. One value set and the other empty still fails boot. No
  migration.
- **`@kelpie/server`** — **A bad mapped number or date does not fail a
  form submit.** A public submit answered `500`. Mapped writes now run
  under a savepoint, and a failure is logged as `map_fields:<record type>`
  on the submission. The server log names the database error and holds no
  value that the visitor typed.
- **`@kelpie/server`** — **A failed form action does not put a database
  error message in the action log.** The message held the SQL statement
  and the values the visitor typed, and members and webhook consumers read
  that log. The entry now says "The action could not be completed", and
  the server log names the database error.
- **`@kelpie/server`** — **A registered OAuth client is not deleted
  during consent.** The cleanup of unused clients older than 30 days
  checked grants only. It now keeps a client that a pending request or a
  connection refers to.
- **`@kelpie/server`** — **Malformed `Authorization: Basic` credentials
  answer `401`.** `/oauth/token` and `/oauth/revoke` answered `500` for a
  bad percent escape. They now answer `401 invalid_client` with a
  `WWW-Authenticate` header for every malformed form.
- **`@kelpie/server`** — **A login with an over-long `email` answers
  `422`.** It answered `500`.
- **`@kelpie/server`** — **A permanent email failure is not retried.** A
  mail server that refused a message for good, for example `550` for a
  mailbox that does not exist, got the same message three more times. The
  email port has a new error class, `PermanentEmailError`, and a guard,
  `isPermanentEmailError`; both are exported from `@kelpie/server`. A
  provider throws the class from `send` when the same message can never be
  delivered. The `smtp-email` module throws it for a `5xx` answer to the
  sender, a recipient or the message, and for an address nodemailer refuses
  before it sends a command. A `4xx` answer, a timeout, and a connection,
  DNS, TLS or sign-in failure stay plain errors and are retried as before.
  The form email job records a permanent failure with a status of its own,
  `refused`: on the `form_email_sends` row, whose `detail` is the reason, and
  on the submission's `action_log` entry (`email_notification` or
  `email_auto_reply`) when no message of that email waits for a retry. An
  entry stays `error` while a retry is still to come. The job sends the
  other email as usual, and does not send the refused message again when it
  is retried for a different message: it reads the status of the row, not
  the text of the detail. `FORM_EMAIL_SEND_STATUSES` and
  `FORM_ACTION_STATUSES` in `@kelpie/schemas` each have the new value, so a
  client that reads `action_log` must accept `refused`. The Submissions tab
  shows a refused email apart from an error: its own count in the list, and
  a solid red label with "The mail server refused this email. Kelpie does
  not send it again." on the submission. The verification, password reset
  and "sign-in email changed" jobs write a `warn` line to the log and
  complete. The invitation job does that too, and records the failure on the
  invitation (see the next entry). A provider module that does not throw the
  new class is retried as before. Migration
  `0059_email_refused_and_invite_email_failure` adds `refused` to
  `form_email_sends_status_check`; it runs on start.
- **`@kelpie/server`**, **`@kelpie/schemas`**, **`@kelpie/ui`** — **An
  invitation shows that its email was not delivered.** When the invitation
  email failed for good, only a log line said so, and the admin saw a
  pending invitation like any other. An invitation now has two new fields,
  `email_failed_at` and `email_failure`, on `POST` and
  `GET /v1/workspaces/:id/invites`, on `.../resend`, and on the
  `workspace_invites_*` MCP tools. Both are `null` while the email is on its
  way or was sent. The job sets them when the mail system refuses the email
  permanently, and when a different failure occurs on the last run of the
  job, after which the queue has no retry left. A failure on an earlier run
  sets nothing. `email_failure` is the sender's error text on one line, cut
  to 300 characters, the same text a form email stores. A send that works
  and a resend set both fields back to `null`. When the worker dies during
  the last run, no handler can set them; the job goes to its dead-letter
  queue, and the fields are then set with a general reason. A reason that
  the last run recorded is not replaced. The fields describe the newest
  email request only. A resend starts a new request, and a job of an earlier
  request that is still in the queue does nothing: it sends no email, does
  not change the link, and records no failure. Thus an old job that fails
  late does not mark an invitation whose new email arrived, and one
  request sends one email. If a resend arrives while an old job is in the
  middle of its send, that old email can still arrive; its link does not
  work, and the link in the new email does. The Team page shows "Email
  not delivered" with the reason in the row of the invitation, beside
  Resend and Revoke. A job handler can now read `lastAttempt` from its
  `JobContext`: true on the run after which the queue does not retry. The
  field is optional in the type, so a test that calls a handler with its own
  context still compiles. A `JobDefinition` can have `onDeadLetter`, an
  optional function that a worker runs for each job that arrives in the
  dead-letter queue of that definition, with the parsed payload; the
  dead-letter job completes when the function returns. A definition without
  it is not changed: its dead-letter jobs stay untouched. The types are
  `DeadLetterContext` and `DeadLetterHandler`. `runJobs` and
  `TestApp.runQueuedJobs` in `@kelpie/server/testing` take
  `{ lastAttempt }`. `Invite` in `@kelpie/schemas` has `emailFailedAt` and
  `emailFailure`. Migration `0059_email_refused_and_invite_email_failure`
  adds the two columns to `invites`, with the check
  `invites_email_failure_check`, and the column `email_request`, the number
  of the newest email request; it runs on start.
- **`@kelpie/server`** — **The form auto-reply has no link to the
  deployment.** The workspace name in the header of the HTML part was a
  link to the Kelpie deployment, which gave the person who submitted the
  form a sign-in page. In the auto-reply the name is now text. The
  notification to the people the form names keeps the link, as do the
  account and invitation emails. `renderEmail` and `renderTextEmail` take an
  optional fourth argument, `'deployment'` (the default) or `'none'`. The
  plaintext part had no such link and is unchanged. No migration.
- **`@kelpie/server`** — **Account and invitation emails are background
  jobs.** The verification email, the password reset email, the "sign-in
  email changed" notice and the workspace invitation are now sent by the job
  worker, as the form emails are. Before, they were sent inside the request
  after the write was saved, so a mail server that failed gave the caller a
  `500` for a sign-up, an address change or an invitation that did exist, and
  a failed notice to the old address stopped the verification email to the
  new one. Now the request adds the job in the same transaction as the write
  and answers without waiting; each email is its own job and is retried three
  times in about four minutes. No job payload holds a token: the job makes
  the token when it runs, so a resent invitation's old link stops at the
  request and the new link starts when the job runs. An API started with
  `--no-worker` needs a worker process beside it, or these emails are not
  sent. The four queues are `auth.send-verification-email`,
  `auth.send-password-reset-email`, `auth.send-email-change-notice` and
  `workspace.send-invite-email`. In `@kelpie/server/testing`,
  `createTestServices` now takes jobs into an in-memory queue when it gets no
  `enqueueOnTx`, and `TestApp.runQueuedJobs()` runs them; a test that reads
  an email after a sign-up or an invitation must call it first. No migration.
- **`@kelpie/server`** — **The SMTP sender has time limits.** The
  `smtp-email` module now stops a send after 10 seconds with no connection,
  10 seconds with no greeting, 10 seconds with no DNS answer, or 30 seconds
  with no data on the socket. Before, it used nodemailer's defaults of 2
  minutes to connect and 10 minutes for an idle socket, so a slow mail server
  could hold a sign-up request open for minutes. The limits are constants,
  not environment variables. No migration.
- **`@kelpie/server`** — **No "sign-in email changed" notice for the same
  address.** `PATCH /v1/account` with the address already on file sent the
  owner a notice that the address changed from itself to itself. It now
  sends none. No migration.

### Security

- **A caller's `X-Request-Id` has a limit, a forged cursor answers `422`,
  and person intake drops a link that names another scheme.**
  `@kelpie/server`. No migration.
  - The service put the `X-Request-Id` of a request, as given, in each log
    line of the request and in the response header. It now uses the value
    only when it is 1 to 128 characters of letters, digits, `.`, `_` and
    `-`. For any other value it makes an id, as for a request with no
    header. The request is not refused. **Changed behaviour:** a caller
    that sends an id with another character, such as `:` or `/`, gets a
    different id back.
  - **A cursor that this API did not issue answers `422` on every list**,
    for a `GET` and for a `*_list` MCP tool. A caller can write a cursor,
    and some positions went to Postgres, which refused them with a `500`.
    A cursor is now refused when:
    - its position for a `sort_order` sort is not a whole number, or is
      outside -2,147,483,648 to 2,147,483,647. `GET /v1/custom_fields` and
      `GET /v1/consent_purposes` answered `500` to text such as `abc`
      there, and `GET /v1/pipeline_stages` did not;
    - its position for a timestamp sort, such as `created_at`, is outside
      the years 1 to 9999;
    - its position for the `date` sort of `GET /v1/plan_items` is not a
      `YYYY-MM-DD` date that exists;
    - its `id`, or its position for a text sort such as `name`, holds a NUL
      character (U+0000).

    A cursor that the API issued is read as before.
  - Person intake dropped a `javascript:` or `data:` link from the reply of
    the model before. A link such as `file:///etc/passwd` or
    `ftp://example.com/a` became an `https` link whose host was the name of
    the scheme. That link is now dropped too, and the run goes on with the
    other links.
- **`safeNext` refuses a backslash and a control character, the scaffolder
  writes `.env` for its owner only, and a person-intake link must be `http`
  or `https`.** No migration.
  - **`@kelpie/ui`** — `safeNext('/\evil.example')` returned its argument.
    A browser reads `\` as `/`, and removes a tab or a line break from a
    URL, so that value names another site. `safeNext` now returns
    `/dashboard` for a value that holds a backslash or a control character
    (U+0000 to U+001F, U+007F to U+009F). A path with a query and a hash
    passes as before. This matters to a module that gives the result to
    `window.location`.
  - **`create-kelpie`** — the scaffolder wrote `.env` with the default
    mode, which on most machines lets each user of the machine read it. The
    file holds `SECRET_ENCRYPTION_KEY` and the database URL. It is now
    written with mode `0600`. Windows ignores the mode. **A project from an
    earlier release keeps the mode it has.** Run `chmod 600 .env` in it.
  - **`@kelpie/schemas`** — `personIntakeSourceWireSchema`, `profile_urls`
    of `personIntakeCandidateWireSchema` and `social_profiles[].url` of
    `personIntakePersonFieldsWireSchema` accepted a URL with any scheme,
    such as `javascript:`, `data:` or `file:`. A model that read web pages
    writes these values, and the intake wizard shows them as links. They
    now accept `http` and `https` only. **Changed behaviour:**
    `POST /v1/ai/person-intake/research` and
    `POST /v1/ai/person-intake/apply` answer `422` to a body with another
    scheme.
- **A module path that skips the module gate, or that matches core's
  paths, now stops the boot.** `@kelpie/server`. No core module used such a
  path. **A module of your own that used one now fails at boot.** The error
  names the module and the path. No migration.
  - On the router from `context.routes`, each verb call must give its path.
    `router.get('/things', list).post(create)` put the `post` handler ahead
    of the `module.<id>` gate, so the route answered for a workspace that
    had the module off. Write `.post('/things', create)`. A path for
    `router.on` must be a string, or a list of strings.
  - On that router, a path for `get`, `post`, `put`, `patch`, `delete`,
    `options`, `all` or `on` must start with a segment of letters, digits,
    `.`, `_`, `~` or `-`. A path such as `*`, `/*` or `/:name` matched the
    routes of other modules, and the gate of the module ran for them. `/`
    is still allowed. It is the one route at `/v1`.
  - A path for `context.appRoute` or `context.appMiddleware` must start
    with `/` and then a segment of the same characters. The check compared
    the text of the path with `/v1`, `/mcp` and `/healthz`, so a pattern
    such as `/*`, `/:name/x` or `/v1*` passed it. `/*` answered for
    `/healthz`, and for each path under `/v1` and `/mcp` that no core route
    answers. `/` alone is now refused. The compare with the three reserved
    names now ignores letter case, so `/V1/x` is refused. A later segment
    can still be a pattern (`/auth/:provider/callback`).
  - `router.query` (the HTTP `QUERY` method) now has the `module.<id>`
    gate and the two path rules above. A `query` route had no gate, so it
    answered for a workspace that had the module off.
  - A pattern for `router.use` must start with a segment of the same
    characters. `/:name/*` passed, and the gate and the middleware of the
    module then ran for the routes of other modules. A call with no
    pattern, `*` and `/*` fail as before. `/` fails as before, with a new
    message, and the empty pattern now fails with it: such a middleware
    runs for `/v1` alone.
  - A path for `router.route` must start with a segment of the same
    characters. `/`, the empty path and `/:name` passed, and the gate of
    the module then ran for the routes of other modules.
  - The gate of a sub-router is now on each of its routes. It was one
    middleware on `<path>/*`. With a mount path that ends with an optional
    parameter (`/things/:group?`), the route of the sub-router at `/things`
    had no gate, so it answered for a workspace that had the module off.
    **One answer changes.** For a module that is off, a path below the
    mount path that matches no route now answers `404`, as below every
    other module path. It answered `403`.
  - The router from `context.routes` now has `get`, `post`, `put`, `patch`,
    `delete`, `options`, `query`, `all`, `on`, `use` and `route` only. Each
    other member that is a function or an object stops the boot: `mount`,
    `basePath`, `fetch`, `request`, `fire`, `routes` and `router`. `mount`
    and `basePath` stopped the boot before, with a `TypeError`. A verb
    that a later version of Hono adds stops the boot until core gates it.
  - See `docs/extending/writing-a-module.md`.
- **An import no longer returns the text of a database error, checks the
  consent purpose of a job, and refuses a `__proto__` header.**
  `@kelpie/server`. No migration.
  - A row that threw during a commit put the text of the error in the
    `errors` of the row and of the job. For a database error that text held
    the SQL statement and the cells of the row. Such a row now says "This
    row could not be saved because of a server error". The server log names
    the database error, the job and the row number, and holds no cell of the
    file. `import_jobs.failure_reason` follows the same rule with "The
    import failed because of a server error". The API does not return that
    column.
  - **One row message changes.** A row that fails with a reason for the
    caller keeps the reason, without the `AppError: validation_failed: `
    that came before it.
  - `POST /v1/import/jobs` and the `import_preview` MCP tool answer `422`
    on `consent_purpose_id` when the id names no consent purpose in the
    workspace. An id that did not exist answered `500`. An id from another
    workspace went on the job, and the commit then granted no consent and
    said nothing. The two cases get the same answer.
  - A file with a column headed `__proto__` answers `422` on `file`. With a
    `column_map` that named the header, the dry run answered `500` and left
    a job in `pending`. **One import result changes:** a file with that
    header and no map entry for it imported before, and is now refused.
    Rename the column. A job from an earlier release with such a file
    answers `422` at the commit and stays `ready`.
  - A header such as `constructor` or `toString` is a column like any
    other. One case was wrong: a file with a column headed `constructor`,
    for a custom field with the key `constructor`, lost that column when
    the request sent no `column_map`. The derived map now has it.
  - A fault in the server during a dry run or a commit inside the request
    no longer puts cells of the file in the server log, and no longer
    leaves the job in `pending` or `committing`. The request answered `500`
    through the general handler, which logs the message of the error. For a
    query error that message holds the SQL and its parameters. The import
    service now logs the cause itself, without the message of a query
    error, and ends the job as `failed`. **The body of that `500`
    changes:** the message is "The import failed because of a server
    error". A `failed` job can be deleted. Before, a commit that stopped
    this way left a job that answered `409` to a delete and to a second
    commit. The `import_preview` and `import_commit` MCP tools follow the
    same rule.
  - **A cell with a NUL character is a row error, and the rest of the file
    imports.** Postgres cannot store a NUL, so such a row could never
    import. It made the dry run or the commit of the whole file fail with
    the fault above. The row now fails with "This cell holds a character
    that cannot be stored, such as a NUL" on the column that reads the
    cell, and the dry run forecasts it. The preview and the stored row have
    U+FFFD in place of the character. A NUL in a column that the import
    does not read does not fail the row. A file with a NUL in a header
    answers `422` on `file`, and a file name with one answers `422` on
    `file_name`. Half of a surrogate pair, which a tool call can send, is
    handled in the same way. A `consent_purpose_id` with a NUL answers the
    same `422` as an unknown id.
- **A CSV export no longer writes a cell that a spreadsheet runs as a
  formula.** A record value such as `=HYPERLINK(...)` went into the file as
  it was, and a spreadsheet that opened the file ran it. A stranger can put
  such a value in a record through a public form. No migration.
  - An export and a template now write one apostrophe (`'`) in front of a
    cell that starts with `=`, `+`, `-`, `@`, a tab or a carriage return.
    Apostrophes before that character count as part of the start, so a
    value that starts `'=` gets one more.
  - A cell that starts with `+` or `-` and then has only digits, spaces,
    `.`, `(`, `)` and `-` stays as it is. A phone number
    (`+61 400 000 000`) and a negative number (`-12.5`) do not change. A
    cell with two phone numbers has the `|` separator, so it gets the
    apostrophe.
  - An import removes one apostrophe from a data cell that starts with one
    or more apostrophes and then one of those characters, so an export
    reads back as the stored values. It reads the cell as the file holds
    it, and trims the cell afterwards as before. **One import result
    changes:** a cell of your own file that is `'=1+1` now imports as
    `=1+1`. Write `''=1+1` to keep one apostrophe. A cell such as `'tis` or
    `O'Brien` does not change. Header cells do not change.
  - The `export_csv` and `export_template_csv` MCP tools return the same
    text. A program that parses an export must remove the apostrophe by
    the same rule. See `docs/guides/import-and-export.md`.
- **A rotation of `SECRET_ENCRYPTION_KEY` no longer leaves or returns a
  secret under the previous key.** The reseal read every sealed value, and
  then wrote each one again. A webhook secret rotated, an agent auth header
  changed, or an AI key replaced between the read and the write was
  overwritten with the old secret. Two writes of the service could also put
  a value back under the previous key after the reseal: a webhook secret
  rotation with an overlap, and a save of the AI settings that kept the key.
  No migration.
  - Each write of the reseal now applies only when the column still has
    the value that the reseal read. A value that changed is left as the
    service wrote it, and the line of its column ends with
    `N changed during the run`.
  - One `npm run reseal` now repeats its passes until a round re-seals
    nothing and skips nothing, and prints one report for the run. Exit
    code `0` means that the last round found every value under the current
    key, and only then does the report say that you can remove
    `SECRET_ENCRYPTION_KEY_PREVIOUS`. Exit code `2` is new: after 5 rounds a
    round still re-sealed or skipped a value. The report prints its column
    lines first. Then the summary, on the error output, starts with
    `Not finished`, and the previous key must stay. Exit code `1` is still
    a row that no key opens. The procedure in
    `docs/self-hosting/production.md` is still one command. It now says to
    wait until every instance runs with the new key before the reseal.
  - `POST /v1/webhooks/{id}/rotate_secret` with `overlap` moves the outgoing
    secret in the same `UPDATE` statement. It does not write a copy that
    it read earlier. Two rotations at the same time now behave as one
    after the other: the second keeps the secret of the first for the
    overlap.
  - `POST /v1/ai/settings` writes the key only when the request sends a
    key, clears the key, or changes the provider. A save that keeps the
    key no longer writes over a key that another admin replaced at the
    same time. A save now reads the settings, decides and writes under one
    lock for the workspace, and `DELETE /v1/ai/settings` takes the same
    lock. Two saves at the same time behave as one after the other, so the
    provider, the model and the key of a workspace always come from one
    save.
  - In the `ai` pass, each of the two sealed columns of a row has its own
    write, so a change to one does not stop or overwrite the other.
  - **`@kelpie/server`** — `ResealColumnOutcome` and `ResealOutcome` have a
    new optional field, `changed`. A `ResealPass` of your own compiles
    without it. `runReseal` now calls each pass one time for each round,
    up to 5 times, so a pass must report `resealed: 0` when it has nothing
    left to do. Make each write of your pass apply only to the value it
    read, and count the others in `changed`. The totals of a pass must
    agree with the sum of its columns for `resealed`, `unreadable` and
    `changed`. The run stops at a pass where they do not, with the new exit
    code `3`.
- **The webhook guide says how a receiver refuses a delivery that was sent
  again.** The signature covers the body only, and the guide named the
  `Kelpie-Delivery` header as the dedupe key. A person with one signed
  delivery could send it again with another header. Documentation only:
  nothing on the wire changes. `docs/agents/api-and-webhooks.md` now tells
  a receiver to compare signatures in constant time, to verify before it
  parses, to refuse a body whose `created_at` is more than 5 minutes old
  or more than 1 minute in the future, and to dedupe on the `id` in the
  body. The receiver keeps each `id` until `created_at` plus 5 minutes. A
  retry sends the same body within about one minute, so the age check does
  not refuse it.
- **A workspace can register at most 20 webhooks.** A workspace had no
  limit on its webhooks, and each event starts one delivery for each
  subscribed webhook in the process that serves every workspace. The new
  setting `WEBHOOK_MAX_PER_WORKSPACE`, default 20, is checked at boot.
  `POST /v1/webhooks` answers `409` `conflict` for a workspace at the
  limit, and the `webhooks_create` MCP tool gives the same refusal. A
  workspace that already has more keeps them, and cannot add one until it
  is under the limit. Two requests that arrive together cannot both take
  the last place. No migration.
- **No webhook delivery result changes `paused`.** A delivery retries for
  about one minute. A delivery that was sent before an admin paused the
  webhook, and ended after the pause, moved the webhook to `active` or
  `failing`. The rule is now in the `UPDATE` statement, so a pause stays.
  A delivery for a webhook that was deleted during its retries wrote the
  `error` line `webhook delivery could not be attempted`. It now writes
  nothing to the delivery log, and one `debug` line. No migration.
- **`GET /v1/ai/settings` gives `key_hint` to an admin or the owner only.**
  Every member got the last four characters of the workspace's provider
  key. A member now gets `key_hint: null`. The rest of the response is the
  same for each role. The rule reads the role of the caller, so a personal
  API key of a member gets `null` too.
- **A failed agent run does not show the address that its endpoint
  resolves to.** With `BLOCK_PRIVATE_EGRESS=true`, the failure reason of a
  refused dispatch held the private address, and every member reads a run.
  The reason now names the host only. The server log has the address: the
  `agent dispatch failed` line has it in `blockedAddress`, and the reason
  on the `oauth client metadata document refused` line ends with it. The
  `webhook delivery failed` line has it in `blockedAddress` too, and its
  reason names the host only.
- **SMTP must upgrade with STARTTLS when `SMTP_SECURE=false`.** The
  connection upgraded only when the relay offered STARTTLS. A party on the
  network could remove the offer, and the SMTP password and each message
  then went in plain text. A relay that does not offer STARTTLS now fails
  the send. A relay on the same machine (`localhost`, a `.localhost` name,
  a loopback address) is exempt.
  - **Action can be necessary:** if your relay has no STARTTLS and is on a
    private network that you trust, set the new `SMTP_REQUIRE_TLS=false`.
    The service then warns at boot. Without it, no mail goes out.
- **In production, the `log` email provider does not write the message
  body.** With `EMAIL_PROVIDER=log`, password-reset and invitation links
  were in the log. The log now has `bodyLength` and no body, and the
  service warns at boot that no email is sent. Development and test are
  unchanged.
  - **Action can be necessary:** set the new `EMAIL_LOG_BODY=true` to write
    the body again, or configure a provider that sends.
  - **For an assembly that calls the runtime directly:** `registerModules`
    takes `email.runtimeMode`. Without it, the `log` provider uses the
    production rule. `createLogEmailSender` writes the body only with
    `{ writeBody: true }`.
- **An anonymous form submit never changes a record that already
  existed.** A submit filled blank fields, merged tags and could set
  `do_not_contact` on a person it matched by email, and could set the
  domain of a company it matched by name. A person who knew a customer's
  address could thus write to that customer's record. A submit now writes
  an answer only on a record that it creates.
  - **Changed behaviour for an existing form:** a person matched by email,
    a company matched by domain or name, and an attached raise get no
    mapped answer. A Position that the person already holds keeps its
    title. Each answer that is not written, and that differs from what
    the record holds, is in the submission's action log as
    `map_field:<target>`, status `skipped`, with "The record already
    existed". The stored submission keeps every answer.
  - A ticked consent field writes a grant only where the person has none
    for the purpose. It never changes a consent row that exists.
  - Unchanged on an existing record: `last_contacted_at`, the "submitted
    form" Activity, the form's own fixed tags and list actions, and new
    records that link to it.
- **A mapped answer gets the checks of the record's API.** A mapped value
  was written with no check of type, length or range. A value that the
  record's API refuses is now skipped and logged as `map_field:<target>`.
  The submit still succeeds. Tag lists must meet the tag limits.
- **A form with the auto-reply on must have the spam check on.** A create
  or an update that leaves `auto_reply` on and `require_spam_check` off
  answers `422`. The form builder turns the spam check on with the
  auto-reply.
  - **Changed behaviour for an existing form:** a stored form with the
    auto-reply on and the spam check off keeps sending. Its next save is
    refused until the spam check is on. This query lists such forms:
    `SELECT id, workspace_id, name FROM forms WHERE auto_reply = true AND require_spam_check = false;`
- **The public embed page posts to a path on its own origin.** It held a
  URL built from the `Host` and `X-Forwarded-Proto` headers, and shared
  caches store the page.
- **A failed refresh request does not spend the refresh token.** A request
  with a wrong `scope` used up the token, and the next correct request
  ended the connection. The token is now spent in the transaction that
  issues the new pair. A refresh token that is used twice still ends the
  connection.
- **`/oauth/authorize` does not redirect on an error before consent.**
  Anybody can register a client, so a link to a deployment could send a
  browser on to a site of the sender's choice with no click. A bad
  `response_type`, `scope`, `resource` or PKCE parameter now shows an
  error page of the deployment with `400`. A redirect with
  `error=access_denied` after the person presses Deny is unchanged.
  - **Changed behaviour for an OAuth client:** a client that sends a bad
    parameter gets no `error=...` at its callback.
- **Redirect URIs use an allowlist.** The rule was a list of refused
  schemes. A redirect URI must now be `https:`, `http:` on `localhost`,
  `127.0.0.1` or `[::1]`, a reverse-domain scheme with a dot such as
  `com.example.app:`, or one of `cursor:`, `vscode:`, `vscode-insiders:`
  and `windsurf:`. The rule applies at registration, to a metadata
  document, and again before each redirect.
  - **Changed behaviour for an OAuth client:** another scheme, such as
    `myapp:`, is refused. A client that registered one gets the error page
    until it registers again. No row is changed. The query that finds such
    clients is in `docs/self-hosting/security.md`.
- **A failed token request does not spend the authorization code.** A
  request with a wrong `code_verifier`, `redirect_uri` or `resource` used
  up the code, so a party that saw a code could stop the real client. The
  code is now spent in the transaction that issues the tokens.
- **A Client ID Metadata Document failure gives one fixed message.** The
  message showed what the host answered, to a caller with no credential.
  The reason now goes to the server log as a `warn` line.
- **Unused metadata-document clients are deleted.** A cached client that
  no request, connection or grant refers to is deleted one hour after its
  last authorize request. The rows grew without limit.
- **Scope enforcement fails closed.** A scoped API key passed with no check
  on a `/v1` route that had no scope rule. It now gets `403`. Every core
  route has a rule, and a test fails when a new one has none. Full-access
  keys and sessions are not affected.
  - **Changed behaviour:** a scoped key gets `403`, not `404`, on a path
    that does not exist. A `HEAD` request from a scoped key needs the scope
    of the matching `GET`; it needed none.
  - **Module authors:** a module route is refused to a scoped key until the
    module declares its scope with the new `context.routeScopes(...)`. See
    `docs/extending/writing-a-module.md`.
- **A conversion needs the write scope of the target type.** A key with
  `enquiries:write` alone could create a Deal through
  `POST /v1/enquiries/:id/convert`. A scoped key now needs the write scope
  of the source and of the target, on REST and on the convert tools.
  `write:objects` has both.
- **`agent_tasks:write` alone no longer resolves or runs a task.** Resolve
  returned the name of the target, and a run made the agent write records,
  with no other scope. Resolve now needs the read scope of the target type
  (`dashboard:read` for a workspace task). Run needs that and the write
  scopes of what the run can write.
  - **Changed behaviour:** a key with `write:admin` and no object scopes
    can no longer run a task. Add `read:objects` and `write:objects`.
- **A workspace cannot end with two owners or none.** A transfer of
  ownership at the same time as another role change or a removal could
  leave a workspace with two owners or with none. Role changes and
  removals now take a lock for the workspace. Migration `0066` adds a
  unique index that permits one owner in a workspace. It changes no row.
  - **Before you upgrade:** the migration fails if a workspace has two
    owners now. This query must return no rows:
    `SELECT "workspace_id", count(*) FROM "workspace_members" WHERE "role" = 'owner' GROUP BY "workspace_id" HAVING count(*) > 1;`
- **The `workspace.access` gate checks the workspace a request acts on.**
  It checked the active workspace of the session only. It now checks the
  workspace in the path for `/v1/workspaces/:id/...` and for the public
  form routes. Self-hosted, the gate grants everything, so nothing changes.
  - **Changed behaviour for a hosting operator:** the public embed, token
    and submit routes of a suspended workspace answer `403`. A session
    whose active workspace is suspended can work on its other workspaces
    through `/v1/workspaces/:id/...`.
- **An invitation verifies only the address it was sent to.** An account
  that changed its address while it accepted an invitation got the new
  address marked as verified. An invitation that was revoked or sent again
  while it was accepted still worked. It now answers `401`.
- **More rate limits on account routes.** `RATE_LIMIT_LOGIN_ACCOUNT_*`
  (10 in 15 minutes by default) now also sets three new counts. The login
  count itself is unchanged. Over a count, the request answers `429`.
  - A signed-in session can try the current password 10 times for each
    account, on `PATCH /v1/auth/password` and on `PATCH /v1/account` when it
    sends `current_password`. There was no limit.
  - Password reset requests are counted for each typed address, from all
    client addresses. The `429` does not depend on whether an account
    exists.
  - `POST /v1/auth/verify-email` is counted for each account and for each
    address that gets the mail. There was no limit.
- **The rate limiter counts an IPv6 client by its `/64` prefix.** A client
  could use a new address in its prefix for each request. An IPv4-mapped
  IPv6 address is counted as its IPv4 address.
- **The form token route has a rate limit.**
  `GET /v1/public/workspaces/:workspaceId/forms/:formId/token` uses the
  `RATE_LIMIT_FORMS_*` numbers for each client address, on a count of its
  own.
- **A password reset ends everything a thief could still hold.** A reset
  ended every session. It now also ends every other open reset link, every
  personal API key of the account, and every connected app (OAuth
  connection) of the account. A password change now also ends every open
  reset link; it keeps personal API keys and connected apps. Workspace API
  keys are not affected.
  - **Changed behaviour:** after a password reset, a person must create
    their personal API keys again and connect their MCP clients again.
- **A reset link and a verification link work once.** Two requests sent at
  the same time with one link could both succeed. The second now gets
  `401`. No migration.
- **A Decision from an agent is a proposal until a member confirms it.** An
  API key or an OAuth token could write a Decision, and it was a commitment
  at once. Later agents treat a commitment as a fact, so text in a record
  that an agent obeyed could become one. A credential now needs the new scope
  `decisions:commit` to write a commitment.
  - **Changed behaviour for an existing integration:** a Decision that a
    scoped API key or an OAuth connection creates now has `confirmed_at`
    null. `write:objects`, `write:all`, `admin` and `decisions:write` do not
    include `decisions:commit`. Add `decisions:commit` to the key, or have a
    member confirm the Decision in the app. An API key with no scopes (full
    access) has every scope, so its Decisions are confirmed as before. A
    signed-in member's are too.
  - **Changed behaviour for an existing integration:** a credential without
    `decisions:commit` cannot change the `body` or the `rationale` of a
    confirmed Decision. `PATCH /v1/decisions/:id` and `decisions_update`
    answer `403`, and nothing is written, also when the request changes
    other fields too. The message says to create a new Decision, which is a
    proposal. Before, the edit was written and the Decision stayed
    confirmed. Not changed: such a credential can change the text of a
    Decision that is still a proposal, can change `due_at`, `decided_at`
    and `owner_id` of a confirmed one, and gets no error for the same text
    again. With the scope the edit is written and the Decision stays
    confirmed, with `confirmed_by_id` null, as before. A signed-in member is
    not affected.
  - An update reads the Decision once, under a row lock, in the same
    transaction as the write, for every caller. What the request changes is
    judged against that row, and only the fields that differ from it are
    written. A confirm or a member's edit that lands between an agent's
    read and its write cannot leave rewritten text confirmed, and a value
    that the request sends back unchanged is not written over a newer one.
    Text is compared exactly: a difference in white space alone is a
    change.
  - Deleting is not part of this rule. A delete of a Decision, confirmed or
    not, needs `decisions:delete`, which a default key and a default OAuth
    connection do not have.
  - The hosted AI is not given the scope by its empty scope list. Its
    Decisions are proposals, and it cannot change the text of a confirmed
    Decision.
  - `POST /v1/decisions/:id/confirm` is as before: a signed-in member only,
    whatever scopes a key has.
  - **`@kelpie/schemas`** — new: the scope `decisions:commit`,
    `API_KEY_EXTRA_SCOPES` and `ApiKeyExtraScope`.
    `API_KEY_GRANULAR_SCOPES` and `API_KEY_SCOPES` include the new scope. No
    preset expands to it.
  - **`@kelpie/server`** — **for a module that subscribes to events:**
    `decisions.decision.added` has `confirmed: false` for these proposals.
    Nothing takes a confirmation off, so `decisions.decision.confirmed`
    fires at most once for a Decision. Neither is a webhook event.
  - **`@kelpie/ui`** — a proposal from an agent shows "Proposed by an agent —
    not confirmed" with the Confirm button. The API key form has an "Extra
    permissions" section with `decisions:commit`, and the key list names it.
  - The MCP instructions, the `decisions_*` tool descriptions and the
    `kelpie` skill tell an agent that its Decision is a proposal and that it
    must say so to the user. No migration.
- **A new API key does not have full access unless the request asks for
  it.** `POST /v1/api-keys` with no `scopes` created a key that could do
  everything, so a caller that left the field out got the most dangerous
  key there is.
  - **Changed behaviour for an existing integration:** a create with
    `scopes` omitted or empty now gives `read:objects` and `write:objects`:
    the key reads and writes CRM records, and cannot delete, write the
    handbook, or reach workspace administration. The response shows the
    scopes it got.
  - **Full access is `full_access: true`.** The key is stored with an empty
    scope list, which still means every scope. `full_access: true` together
    with a non-empty `scopes` answers `422`.
  - **Not changed.** Keys from before keep what they have: a stored key
    with no scopes is a full-access key. A scoped key still cannot create a
    full-access key, and cannot give a scope it does not hold; with no
    `scopes` in the request it must hold the two default scopes. No
    migration.
  - **`@kelpie/schemas`** — new: `API_KEY_DEFAULT_SCOPES`.
    `CreateApiKeyInput` gains `fullAccess`, and `createApiKeyBody` sends
    `full_access: true` for it.
  - **`@kelpie/ui`** — the key form opens with "Read objects" and "Write
    objects" ticked. "Full access" is a separate tick box with a warning,
    and the form sends the scopes it shows. A key with no scopes shows as
    "Full access" in the list, as before.
- **Deleting a record and writing the handbook need their own scopes.** A
  scoped API key or an OAuth connection that could write records could also
  delete them, and could rewrite the handbook, which agents read as the
  company's own guidance. An agent that obeyed text in a record could do
  both. These powers are now apart from write.
  - **New scopes.** `<resource>:delete` for each object-data resource
    (`people:delete`, `handbook:delete`, `forms:delete` and the others), and
    the preset `delete:objects`, which is all of them. Write does not imply
    delete. Delete implies neither write nor read. No other preset includes
    a delete scope: not `write:all`, not `admin`. There is no `delete:all`,
    because workspace admin and object config resources have no delete
    scope.
  - **Changed behaviour for an existing integration:** `DELETE` on an
    object-data route, and each `*_delete` MCP tool for those resources, now
    needs the delete scope and answers `403` without it. This includes
    `DELETE /v1/forms/:id/submissions/:submission_id`,
    `POST /v1/forms/:id/submissions/delete` and `form_submissions_delete`,
    which need `forms:delete`.
  - **Changed behaviour for an existing integration:** `write:objects` no
    longer includes `handbook:write`. Creating or changing a handbook page,
    and `POST /v1/workspaces/:id/handbook/seed`, need `handbook:write` or
    `write:all`. Deleting a page needs `handbook:delete`.
  - **Not changed.** Taking a record off a list
    (`DELETE /v1/lists/:id/members/:member_id`, `list_members_remove`) needs
    `lists:write`: it ends a membership and deletes no record. A convert
    needs the write scope of the source: it leaves the source in place. The
    deletes of webhooks, API keys, custom fields, pipeline stages, consent
    purposes, members, invitations, agent registrations, import jobs and AI
    settings need the write scope of that resource, as before. An API key
    with no scopes has every scope. A signed-in member is not scoped.
  - **Credentials from before keep what they could do.** Migration `0065`
    adds scopes to each stored list in `api_keys`, `oauth_grants` and
    `oauth_tokens` (authorization codes, access tokens and refresh tokens):
    `write:objects` gets `handbook:write` and `delete:objects`, `write:all`
    gets `delete:objects`, and `<resource>:write` on an object-data resource
    gets `<resource>:delete`. An empty list stays empty. A second run
    changes nothing. A consent request that nobody has answered
    (`oauth_requests`) is not changed. Run the migration before the new
    code serves requests, or these credentials get `403` on a delete until
    it has run.
  - **A new credential does not get them by default.** An OAuth client that
    names no scope gets `read:objects write:objects`, which now has no
    delete and no handbook write. The consent page offers `handbook:write`
    and `delete:objects` as extra permissions. A tool call without the scope
    answers `403` with `insufficient_scope`, the scopes the token holds and
    the missing scope.
  - **Changed behaviour for an existing integration:** `write:objects`
    alone no longer gives `handbook:read`. Before, it held
    `handbook:write`, and write implies read. `read:objects` gives
    `handbook:read`, and the default of a new key and of an OAuth client
    has both, so only a key with `write:objects` and no read scope loses
    the handbook read. Migration `0065` gives such a key `handbook:write`,
    so a key from before keeps it.
  - **`POST /v1/workspaces/:id/handbook/seed` with `replace: true` needs
    `handbook:delete` too.** It deletes every page before it writes the new
    ones. Without `replace` it needs `handbook:write` only.
  - **`@kelpie/schemas`** — new scopes as above in `API_KEY_SCOPES`,
    `API_KEY_GRANULAR_SCOPES`, `API_KEY_PRESET_SCOPES` and the "Object data"
    group of `API_KEY_SCOPE_GROUPS`. `expandApiKeyScopes(['write:objects'])`
    no longer holds `handbook:write`. **Breaking for a client of a newer
    server:** an older `apiKeySchema` or `oauthGrantSchema` refuses a list
    that holds a new scope.
  - **`@kelpie/ui`** — the API key form offers "Handbook (write)" and
    "Delete objects" under "Extra permissions", beside "Decisions (commit
    without confirmation)", each with what it risks. These are the same
    three as on the consent page. The custom grid has a delete tick box for
    each object-data resource, and stays open while it holds a tick, so the
    form never sends a scope that is not on the page. The key list names
    each sensitive power of a
    key as a warning chip and does not count it into "Custom (N scopes)". A
    full-access key shows as a "Full access" warning chip.
  - The MCP instructions tell an agent to say that the connection does not
    allow a delete or a handbook write, and not to look for another way.
- **`@kelpie/server`** — **A hosted AI run cannot make a commitment or a
  pin that its task did not ask for.** A run's reply becomes writes with no
  approval, and later agents treat a Decision and a pinned note as facts.
  The only control was text in the prompt, and a model can obey text in a
  record instead. The control is now in code.
  - **Each task says what it grants.** A task definition has
    `may_create_decision` and `may_pin`, both false unless the task's
    instructions ask for that write. 14 tasks grant a Decision and 8 grant a
    pin. `workspace.add_person` does not: its research note is saved
    unpinned, as person intake saves it, and a member pins it after they
    read it. On any other task, `create_decision` and `pin_note` are dropped, and
    a note with `pinned: true` is saved unpinned. The run log reports each
    drop. A run whose task is no longer in the catalog gets neither. The
    prompt and the JSON schema offer the model only what the task grants,
    and the prompt rule that names these writes is given only to a task
    that grants one. `partnership.sharpen_goals` told the model to use
    "Notes/Decisions" for commitments and grants no Decision; it now says
    to use a Note.
  - **A pin is limited to the run's record.** `pin_note` took any note id
    in the workspace. A run now pins only a note on its own target, and the
    run log reports any other as skipped.
  - **A Decision from a run is a proposal.** `decisions` has `confirmed_at`
    and `confirmed_by_id`. A Decision with `origin` `ai` starts with both
    null. `POST /v1/decisions/:id/confirm` confirms it, for a signed-in
    member only: an API key gets `403`, an OAuth token gets `401` as on all
    of `/v1`, and there is no MCP tool. The body may carry the `updated_at`
    the member read; the confirm answers `409` when the proposal was edited
    after it, so an agent cannot change the text between the read and the
    click. A second confirm changes nothing. No update confirms a Decision,
    and a request cannot send either field. `GET /v1/decisions` and
    `decisions_list` take `confirmed` to list commitments only or proposals
    only.
  - **Readers are told.** The MCP instructions say that a Decision with
    `confirmed_at` null is not a commitment, and what each `origin` means.
    The resolved task prompt lists only confirmed Decisions under "Open
    Decisions", and names the others as proposals; `context` has a new
    `proposed_decision_ids` beside `open_decision_ids`, which now holds
    confirmed Decisions only. The context pack of a later run puts every
    Decision that is not confirmed under its own heading, also one from the
    dashboard snapshot of a workspace task. A Decision result of
    `GET /v1/search` and `search_query` carries `confirmed_at`, and the
    search page marks a proposal "Proposed". The decisions panel, the
    Decisions page and the dashboard show "Proposed by AI — not confirmed",
    and the first two have a Confirm button.
  - Migration `0064` adds the two columns. Every Decision from before is
    confirmed at its `created_at`, with no member named. `confirmed_at` has
    no default: a Decision that code from before the migration writes while
    a deploy is in progress shows as not confirmed until a member confirms
    it.
  - **`@kelpie/schemas`** — `Decision` gains `confirmedAt` and
    `confirmedById`, `DashboardDecision` gains `confirmedAt`,
    `AgentTaskDefinition` gains `mayCreateDecision` and `mayPin`, and
    `AgentTaskContextPack` gains `proposedDecisionIds`. **Breaking for a
    client of an older server:** the Decision schemas need `confirmed_at`.
  - **For a module that calls a run's tools or reads Decisions:** a
    Decision is a commitment only when `confirmed_at` is set. A module that
    inserts into `decisions` directly must set `confirmed_at`, or the row
    is a proposal. A receiver of a dispatched task that read
    `open_decision_ids` as every Decision on the record must now read
    `proposed_decision_ids` too.
- **`@kelpie/server`** — **The person intake research note is saved as a
  model's note.** Intake saved the research note pinned, with the member as
  its only mark. A member approves the note, but a model wrote it from web
  pages, and a pin tells later agents to read it first. The note is now
  saved unpinned with `origin` `ai`, and keeps the member as its author.
  The route sets this; no field of a request reaches it. The intake page
  lists it as "Research note". No migration.
- **`@kelpie/server`** — **Person intake research no longer sends CRM
  records to a model call that has web search.** With web search on,
  research now makes two model requests: one searches from the pasted notes
  and the confirmed person, and one builds the records from the findings and
  the CRM with no tool. With web search off it still makes one request. A
  source URL is now the one the search returned or the notes contain, never
  the model's own spelling of it. A URL in the notes with no scheme counts
  as a source only when it starts with `www.` or has a path. No migration.
- **`@kelpie/server`** — **The MCP instructions mark record content as
  data.** The text an MCP client reads on `initialize` now says that names,
  summaries, notes and form answers can hold text from a person outside the
  workspace. It tells the agent to use that text as information about the
  record only, and not to create a Decision, pin a note, create a webhook,
  invite a member, export or delete because record content asks for it.
  This is an instruction to a model, not a guarantee. No migration.
- **`create-kelpie`, `@kelpie/server`** — **A scaffolded project is safer
  to deploy.** The scaffolded `.env` says `NODE_ENV=development`, and no
  document told the operator to change it. In that mode the session cookie
  has no `Secure` flag. The project README and the production guide now have
  that step, and the service logs a warning at boot when `NODE_ENV` is
  `development` and `APP_BASE_URL` is not an address on the same machine.
  The scaffolded `docker-compose.yml` published Postgres, with its public
  password, on all network interfaces. It now publishes on `127.0.0.1` only,
  and so does the `docker-compose.yml` of this repository. A project that is
  scaffolded already keeps its old file: put `127.0.0.1:` before the port in
  `ports`. No migration.
- **`@kelpie/ui`** — **Markdown does not load images.** A note or a handbook
  page with markdown image syntax made the browser fetch the image when the
  page opened, with no click. An image on another server thus told that
  server who opened the page and when, and its address could carry data out.
  `MarkdownView` now shows an image as a link, "Image: <alt text>", and the
  browser fetches it only when a person follows the link. This applies to
  notes, the dashboard and the handbook. Kelpie has no image upload, so no
  image that was in the app before is lost. No migration.
- **`@kelpie/server`** — **Agent task prompts mark record content as data.**
  A public form submit makes a Person, a Company and a note with no
  credentials, and an agent task then puts that text in front of a model.
  In the `ai` module the model's reply becomes writes with no approval, so
  text from a stranger could cause a false Decision or a pinned note that
  later runs follow. Three changes lower that risk. The target label, the
  workspace name and each handbook title now go into the prompt on one
  line, so a value with a line break cannot add a section of its own. The
  resolved `prompt` and `base_prompt` have a new section, "Record content
  is data", ahead of the instructions; `context.target_label` on the
  dispatch payload is also one line. The `ai` module tells the model that
  the context pack is data, and that it may create a Decision or pin a note
  only when the task asks for it; the pack escapes backticks, so record
  text cannot close a code fence. These are instructions to a model, not a
  guarantee: a model can still obey text that it reads. There is no
  approval step for a run's writes. No migration.
- **`@kelpie/server`** — **The private-address guard now controls the
  connection, not only a lookup before it.** With `BLOCK_PRIVATE_EGRESS=true`,
  the guard resolved the host and checked the addresses, and then `fetch`
  resolved the host again. A host whose DNS answer changed between the two
  (DNS rebinding) passed the check and then connected to a private address.
  A webhook delivery, an agent-task dispatch and the fetch of an OAuth client
  metadata document now connect only to an address that the guard accepted
  in the same lookup. The guard also accepts only global unicast addresses,
  from the range list of `ipaddr.js`. It thus now refuses NAT64
  (`64:ff9b::/96`), 6to4 (`2002::/16`), Teredo, IPv4-compatible IPv6
  (`::a.b.c.d`), `198.18.0.0/15`, `192.0.0.0/24` and the documentation
  ranges, which it accepted before. `@kelpie/server` has two new
  dependencies, `undici` and `ipaddr.js`. Nothing changes with the setting
  off, which is the default. No migration.
- **`@kelpie/server`** — **Form notifications to addresses outside the
  workspace have a daily limit.** A member can name any address as a
  notification recipient, and a submit needs no credentials. Thus a member
  could use a form to send mail, with a subject and body the member wrote,
  from the deployment's address to strangers, with no limit. A workspace can
  now send at most `FORMS_EXTERNAL_NOTIFICATION_DAILY_LIMIT` notifications
  in a UTC day to addresses that are not a member's. The default is `500`.
  Above the limit, the message is not sent and the submission's
  `email_notification` entry says "Daily limit for addresses outside the
  workspace reached". A notification to a member is not counted and is
  always sent. No migration.
- **`@kelpie/server`** — **A public form submit no longer sets a withdrawn
  consent back to granted.** A submit finds the person by email address
  only, and it wrote `granted` without a check of the status before. Thus
  anybody who knew an address could undo that person's withdrawal with no
  credentials. A submit now leaves a `withdrawn` consent as it is and adds
  an activity to the person: "kept Newsletter consent withdrawn after a
  submit of Website contact". The submit itself succeeds as before. A person
  in the workspace can grant the consent again on the person record. No
  migration.
- **`@kelpie/server`** — **The time a login takes no longer shows which
  addresses have an account.** A login for an unknown address, or for an
  account with no password, made a new argon2 hash and then verified against
  it. A login for a known address only verified. The first case thus took
  about two times as long, and a caller could measure that. All cases now do
  one verify: against the hash of the account, or against one placeholder
  hash of a random value that the process makes when it starts. No migration.
- **`@kelpie/server`** — **A page on another origin cannot make a browser
  change data.** The `SameSite=Lax` cookie was the only defence. It does not
  stop a page on a sibling subdomain, and it does nothing for a forged login,
  which needs no session. A request under `/v1` that is not `GET` or `HEAD`
  and has no bearer credential must now pass two checks. Its `Origin` must be
  the origin of the deployment, or the request gets `403`. Its body must be
  `application/json`, or the request gets `415` with the new error code
  `unsupported_media_type`; the two import routes that take the file accept
  `multipart/form-data`. A request with an API key, `/v1/public`, and a
  client that sends no `Origin` are not changed. **A reverse proxy must keep
  the `Host` header.** It should also send `X-Forwarded-Proto`. A script
  that uses a session cookie must send JSON bodies as `application/json`. A
  module can put the same check on its own routes with
  `createCrossSiteGuardMiddleware`. No migration.
- **`@kelpie/server`** — **A password reset request no longer shows which
  addresses have accounts.** `POST /v1/auth/password-reset` answered at once
  for an unknown address and waited for the mail server for a registered
  one, and a mail server that failed gave `500` for a registered address and
  `202` for an unknown one. The request now adds one job for every address
  and does not read the accounts table; the job looks the account up. Both
  cases do the same work and get `202`. No migration.
- **`@kelpie/server`** — **An address that gets mail must be one address.**
  The public form submit, sign-up, a change of sign-in email and a workspace
  invitation refuse, with a `422`, an address that is not exactly one
  mailbox: a list with commas or semicolons, the `Name <address>` form,
  markup, a line break, or a domain with no dot. Before, the server only
  looked for an `@` on a form answer and for any text on the others, so one
  auto-reply, verification email or invitation could go to several
  addresses and count as one. The form email job applies the same check to
  a stored submission, and sends no auto-reply and sets no Reply-To when it
  fails. Login is unchanged, so an account with an older address still
  signs in. The "sign-in email changed" message now escapes both addresses
  in its HTML part. No migration.
- **`@kelpie/server`** — **A verification link verifies only the address it
  was sent to, and a reset link works only while the account has that
  address.** An account could keep the verification link from its first
  address, change to an address it did not own, and confirm with the old
  link. A reset link in the old mailbox also stayed good after a change of
  address. The two token tables now store the address, and confirm refuses a
  token when the account has a different one. Migration `0060` adds the
  nullable column `email` to `email_verification_tokens` and
  `password_reset_tokens`. A link sent before the migration is refused; ask
  for a new one.
- **Admin is for owners and admins only.** A member could open every Admin
  page and call some of the API behind them.
  - **`@kelpie/server`** — Import, export and the template download need the
    admin role. A member could create, read, commit and delete an import
    job, and thus overwrite records in bulk and make custom field
    definitions. `/v1/import/jobs`, `/v1/export`, and the MCP tools
    `import_preview`, `import_commit`, `import_job_get`, `export_csv` and
    `export_template_csv` now answer `403` to a member.
  - **`@kelpie/server`** — The AI run log needs the admin role.
    `GET /v1/ai/runs` and `GET /v1/ai/runs/:id` answer `403` to a member.
    `GET /v1/ai/settings` is unchanged, because the record pages read it.
  - **`@kelpie/ui`** — The sidebar shows no Admin link to a member, and an
    address under `/admin/` sends a member to the dashboard. This includes
    an admin page that a module adds. The "Add them at Admin → Fields" link
    on a record shows only to an admin.

  A member still reads the member list, the custom field definitions, the
  consent purposes, the module list and the registered agents, because the
  record pages need them. No migration.

- **`@kelpie/server`** — **A scoped API key cannot create a key that reaches
  more than it does.** `POST /v1/api-keys` checked that a key had
  `api_keys:write` but not which scopes it gave, and a key with no scopes has
  full access, so a key with `api_keys:write` alone could create a full-access
  key. A scoped key now gets `403` when the new key has no scopes or has a
  scope the caller does not have. Write implies read, as it does elsewhere. A
  session and an unscoped key can give any scopes, as before. No migration.

- **`@kelpie/server`** — **Convert checks that `company_id` is in the
  workspace.** `POST /v1/{enquiries,deals,opportunities,raises,partnerships}/:id/convert`
  and the convert MCP tools stored a `company_id` from the request without a
  workspace check, so a member who knew a company id from another workspace
  could attach a new record to it, and the CSV export then gave that
  company's domain. Convert now answers `404` for a company that is not in
  the workspace and writes nothing. As a second layer, the import and export
  queries join `companies` on the workspace too. No migration.

- **`@kelpie/server`** — **A new agent endpoint does not get the old auth
  header.** `PATCH /v1/agents/:id` with only `endpoint` kept the stored
  header, and the next run sent it as `Authorization` to the new address. An
  admin who did not set the header could thus read a credential that the API
  never returns. A change of `endpoint` now clears the header unless the same
  request gives `auth_header`. **An integration that changes an endpoint must
  send the header again.** No migration.

- **`@kelpie/server`** — **Every request body has a size limit.** No route
  had one, so a small number of large requests could use all the memory of
  the process, and some of those routes need no credentials. A body over the
  limit now gets `413` with the new error code `payload_too_large`, before a
  handler runs. The limit is 1 MB; 256 KB under `/v1/public`; 11 MB for
  `POST /v1/import/jobs` and `POST /v1/import/jobs/:id/commit`; 15 MB for
  `/mcp`, where the import tools take the
  file as a JSON string. One answer on a public form submit can have at most
  20,000 characters. **A module in an assembly that takes a body larger than
  1 MB on its own route is now refused.** No migration.

- **`@kelpie/server`** — **An MCP batch has a maximum length, and each
  message counts against the rate limit.** A `2025-03-26` client can send
  many messages in one `POST /mcp`. The batch had no maximum, and the whole
  request spent one unit of the API budget, so one key could run any number
  of tool calls for the price of one. A batch can now hold at most 20
  messages; a longer one gets `400`. Each message spends one unit, and a
  batch the budget does not cover gets `429` before a message runs. A request
  with one message is not changed. No migration.

- **`@kelpie/server`** — **The CSV parser applies its limits while it reads
  the file.** The row limit ran after the whole file was parsed, the header
  row had no column limit, and the check for a repeated header compared each
  header with all the others. One file of 10 MB could thus block or stop the
  API process. The parser now stops at 10,000 data rows and refuses a header
  row with more than 500 columns (`MAX_IMPORT_COLUMNS` in `@kelpie/schemas`),
  each with a `422`. The message for too many rows no longer gives the number
  of rows in the file. Blank rows are not counted, as before. No migration.

- **`@kelpie/server`** — **Request fields have maximum lengths.** The body
  limit let one field be the full megabyte, which was then stored, indexed
  and sent to webhooks. A field over its maximum now gets `422` with the
  field named. One-line text (names, titles, labels, kinds, an email
  address): 500 characters. Paragraphs (summaries, descriptions, a decision,
  a rationale): 50,000. A note or a handbook page: 500,000. An id: 200. A
  tag: 120 characters, 100 tags on a record. Other lists on one record
  (linked people, the fields of a form, consents, phones): 200 items. A
  password: 1,024. A URL: 2,048. The maximums apply to requests on `/v1` and
  to the MCP tools. A value that is already stored is not checked, and a
  response has no maximum. An import and a form submission do not go through
  these schemas. No migration.

- **`@kelpie/server`** — **A stored `Idempotency-Key` response belongs to
  the caller that sent it, and a response with a secret is not stored.** The
  row was keyed on the workspace and the header value, and the replay answers
  before a handler checks a role. A member who sent the same key and body as
  an admin thus got the admin's stored response, which could hold a new API
  key. The table also held each new API key and webhook signing secret in
  clear text for 24 hours. Two changes:
  - The row key now includes the actor: the user for a session, the key or
    the grant for a bearer credential (migration `0061`, new column
    `idempotency_keys.actor_key`). Two callers can use the same key value
    and do not see each other's responses.
  - `POST /v1/api-keys`, `POST /v1/webhooks`,
    `POST /v1/webhooks/:id/rotate_secret` and
    `POST /v1/oauth/requests/:id/approve` send `Cache-Control: no-store`, and
    no copy of the response is kept. **A retry of one of these with the same
    key gets `409`, not the first response.** The request is not run again.
    A module marks its own route with `withholdFromReplay`, which
    `@kelpie/server` now exports.

  A row from before the migration is not replayed, so a retry in the first 24
  hours after the upgrade can run a request a second time.

## [0.22.0] - 2026-10-04

### Added

- **`@kelpie/server`** — **Agent run event.** The `agent-tasks` module
  publishes `agent_tasks.run.settled` once when an agent run ends,
  `succeeded` or `failed`. A run ends when its dispatch does, so `succeeded`
  means the agent accepted the task, not that the work is done. The event
  carries the run, task and agent ids, the agent's `managedBy` module (null
  for an agent an admin registered) and the status, never the prompt or the
  failure reason. Its target is the run (`agent_run`). Webhooks do not deliver
  it. A run that a crash leaves `running` never reports. New type
  `AgentRunSettledData`. No migration.
- **`@kelpie/server`** — `ai.run.settled` adds `agentRunId`: the core agent
  run that dispatched the AI run, which is the `runId` of
  `agent_tasks.run.settled`. It is null for person intake, which no agent run
  starts. The event's own `runId` stays the `ai_runs` id. For one piece of
  work the two events can arrive in either order.
- **`@kelpie/server`**, **`@kelpie/schemas`** — **Tags endpoint.**
  `GET /v1/tags` lists the tags in use, with how many records carry each,
  most used first. `?target_type=` narrows it to one or more taggable types,
  `?q=` filters by a case-insensitive substring, and `?limit=` caps it (default
  20). Tags that a Form sets count for `person` and `company` at zero. New
  structural `tags` module, MCP tool `tags_list`, API key scope `tags:read`,
  and schemas exports `TAG_TARGET_TYPES`, `TagTargetType`,
  `tagSuggestionsSchema`, `TagSuggestion` and `TagSuggestions`. No migration.
- **`@kelpie/ui`** — `TagInput`: a search box that finds the tags in use or
  creates a new one, with the chosen tags as chips below it, each with an ×
  to remove it. The list opens in the page flow, so it does not cover the
  chips, and shows the chosen tags first, ticked; a click removes one.
  `Chip` takes an optional `onRemove`.
- **`@kelpie/server`**, **`@kelpie/schemas`**, **`@kelpie/ui`** — **Delete
  form submissions.** `DELETE /v1/forms/:id/submissions/:submissionId`
  deletes one. `POST /v1/forms/:id/submissions/delete` with `{ ids }` (up to
  200) deletes several in one transaction and answers `{ deleted_ids }`; an id
  that is not the form's is skipped. Both need `forms:write`. The records a
  submission created or matched stay. New MCP tool `form_submissions_delete`,
  event `forms.submission.deleted` (type `FormSubmissionDeletedData`, no
  webhook), and schemas exports `FORM_SUBMISSION_DELETE_MAX_IDS`,
  `formSubmissionsDeletedSchema` and `FormSubmissionsDeleted`. The Submissions
  tab has row checkboxes and a bulk Delete; the submission page has a Delete.
  New UI hook `useDeleteFormSubmissions`. No migration.
- **`@kelpie/server`** — `AI_WORKER_CONCURRENCY`, default `4`: how many AI
  runs one worker process executes at once, across every workspace.
  `AI_MAX_CONCURRENT_RUNS` still limits each workspace.

### Changed

- **`@kelpie/server`, `@kelpie/schemas`, `@kelpie/ui`** — **A form field keeps
  its id across saves.** Until now, a save that changed anything in a form's
  field list deleted every field and inserted new ones, so every field id
  changed. Field ids are the keys of a submission's `answers` and the input
  names of a hand-built form, so one label edit broke such a form, every open
  embed page, and the release of every held submission. Now `PATCH
  /v1/forms/:id` accepts an optional `id` on each field. A field with the id
  of a stored field is updated in place. A field with no id keeps the id of a
  stored field it is identical to; if there is none, it is inserted with a new
  id. A stored field that is not in the list is deleted, and only its id is
  lost. An id that is not a field of the form, or that two fields name, is
  `422` on `fields.<n>.id`. `POST /v1/forms` refuses a field `id`. The
  `forms_update` MCP tool takes the same body. The form builder sends the ids.
  `FormFieldInput` gains an optional `id`. A client that sends no ids keeps
  the ids of the fields it did not change. No migration.

- **`@kelpie/server`** — **Breaking: MCP tools declare their scope.**
  `McpToolDefinition` and `McpTool` have a required `scope`, the API key scope
  a bearer caller needs. The registry checks it on every call, before it
  parses the arguments, so a module that calls tools in-process with the
  caller's actor gets the same check. `registerCrudTools` takes
  `scopes: { read, write }`. `resolveMcpScope`, which guessed the scope from
  the tool name, is gone. A module that registers its own tools must add
  `scope`. No migration.
- **`@kelpie/schemas`** — New `ai` admin resource: `ai:read` and `ai:write`.
  `read:all`, `write:all`, `read:admin`, `write:admin` and `admin` include
  them. `GET /v1/ai/settings` and `/v1/ai/runs` need `ai:read`;
  `POST`/`DELETE /v1/ai/settings` and `/v1/ai/person-intake/*` need
  `ai:write`. A key with granular scopes and no `ai` scope loses these routes.
- **`@kelpie/ui`** — Every tag field uses `TagInput`: the Tags field on
  Person, Company, Enquiry, Deal, Opportunity, Raise, Partnership and Event
  pages, and "Tag the person" and "Tag the company" on a form's Actions tab.
  They were comma-separated text boxes.
- **`@kelpie/server`** — **Form answer errors are written for the visitor.**
  A refused submission's `422` says "Some answers need attention". A
  required consent or list field with nothing ticked says "Tick the box to
  continue" when it offers one box, and "Tick at least one box to continue"
  otherwise. The code stays `validation_failed`, and each problem keeps its
  `answers.<fieldId>` path.
- **`@kelpie/server`** — **An answer for a field the form does not have is
  now `409 conflict`, not `422`.** This is a page loaded before the form's
  field list changed (a save that changes the list gives every field a new
  id). The message is "This form has changed. Reload the page and try
  again.", with one detail per unknown id on `answers.<fieldId>` saying "This
  form no longer has this field". It is checked first and alone, so a stale
  page no longer also gets "is required" errors for fields it does not show.
  Releasing a held submission whose answers name removed fields gets the same
  `409` and details, with the message "This submission has answers for fields
  the form no longer has", because reloading does nothing for the member.
- **`@kelpie/server`** — **The form embed marks fields only for a `422`.**
  The embed shows each `validation_failed` detail under its field. Any other
  refusal (a changed form, a rate limit, a network failure) shows only its
  message under the button. When an edit clears a field's error, the
  "Check the N answers marked above." line counts again, and clears when no
  errors are left.
- **`@kelpie/server`** — **AI runs execute on the job worker.** A dispatched
  run is recorded as `queued` with an `ai.drain` job in the same transaction,
  and the job's handler makes the model calls. Before, the API process ran
  them itself, detached. Nothing changes for a single-container install,
  because `npm start` runs the worker inline. An assembly that starts the API
  with `--no-worker` now needs `npm run worker` running, or dispatched runs
  stay `queued`. The job is never retried, so a run never applies its
  operations twice. Person intake is unchanged: it still runs in the request.

### Fixed

- **`@kelpie/server`** — **Jobs on a dead worker.** A job that a worker held
  when it died (out of memory, SIGKILL, a lost machine) stayed `active` and
  was never retried, because nothing ran pg-boss's supervision. A process
  that works jobs now runs a supervision pass each 60 seconds: it fails an
  `active` job that is past its `expireInSeconds`, so the job is retried or
  goes to its dead-letter queue, and it deletes old finished jobs, which also
  stayed in `pgboss.job`. An API started with `--no-worker` does not run the
  pass. More than one worker can run it. An assembly needs no change. New
  option `superviseIntervalSeconds` on `createJobsRuntime`. No migration.
- **`@kelpie/server`** — **Scope gaps.** A bearer key or OAuth token with any
  scope could call these, because no scope rule matched them:
  `POST /v1/forms/:id/regenerate-slug`,
  `POST /v1/forms/:id/submissions/:submissionId/release`, every `/v1/ai/`
  route, and 14 MCP tools: `workspace_members_set_role`,
  `workspace_members_remove`, `workspace_invites_resend`,
  `workspace_invites_revoke`, the six `*_convert` tools, `list_members_add`,
  `list_members_remove`, `list_memberships_for`, `forms_regenerate_slug`,
  `form_submissions_release`, `export_csv`, `export_template_csv` and
  `import_preview`. Person intake `apply` also wrote People, Companies and
  Positions with no scope check. Eleven other MCP tools needed a scope that no
  key can hold, so a scoped key could never call them, for example
  `workspace_members_list` and `webhook_deliveries_list`. Each one now needs
  the scope of its REST route.
- **`@kelpie/server`** — **Form embed height.** The embed page reported the
  height of the document, which is never smaller than the frame, so the
  snippet's starting `height:720px` became a floor: a short form never shrank
  to fit. The page now measures its body, so the frame grows for long forms
  and errors and shrinks when the content gets smaller, for example after
  submit. The message stays `{ kelpie: 'height', formId, height }`, so pasted
  snippets need no change. The hosted page drops `body { min-height: 100vh }`
  and keeps its full-window background on `html`.
- **`@kelpie/server`** — **Import for every object.** `POST /v1/import/jobs`
  and the `import_preview` MCP tool answered `500` for `opportunities`,
  `enquiries`, `partnerships`, `raises` and `custom_fields`. The request
  validation accepted all nine objects in `IMPORT_OBJECTS`, but the database
  constraint `import_jobs_object_check` still allowed only `companies`,
  `people`, `positions` and `deals`. Migration `0058_import_jobs_all_objects`
  widens the constraint to the nine. A test now imports one file for each
  object in `IMPORT_OBJECTS`, so the two lists cannot go out of step.

## [0.21.0] - 2026-10-03

### Added

- **`@kelpie/server`** — **Record limit.** A new entitlement,
  `records.limit`, caps how many records one workspace holds. A record is a
  person or a company; deals, notes and the rest are not counted. No provider
  answers it in open source, so a self-hosted install stays unlimited and
  nothing changes there. Where a hosting deployment answers it,
  `POST /v1/people`, `POST /v1/companies` and the `people_create` and
  `companies_create` MCP tools answer `403 entitlement_required` at the
  limit. The commit of a People or Companies import answers the same when the
  dry run's `create` count is more than the room left; it writes no rows, the
  message gives both numbers, and the job stays `ready`. A form submission
  and the sample-data install are not checked, so inbound records are never
  refused. Above the limit, reads, edits, merges and deletes still work.
  New export `RECORDS_LIMIT`. No migration.

## [0.20.0] - 2026-10-02

### Added

- **Spam check for forms.** A form can require a spam check on its public
  submit: a hidden honeypot input, a signed token that the embed gets when the
  page loads, a minimum time between that token and the submit, and a CAPTCHA
  when the deployment has a provider. A submit that fails is not refused. It
  gets the same `201` and is stored as `spam` with a reason, and it writes
  nothing to the CRM and sends no email. A member can release it, which runs
  the submit rules on the stored answers. Held submissions older than 30 days
  are deleted. Forms that exist keep the check off. A form made in the builder
  and the starter forms of a new workspace have it on; a form made over the
  API has it off unless the body sets `require_spam_check`.
  - **`@kelpie/schemas`** — `Form` gains `requireSpamCheck`. `FormSubmission`
    gains `status` and `spamReason`, with `FORM_SUBMISSION_STATUSES`,
    `FORM_SPAM_REASONS` and `FORM_SPAM_REASON_LABELS`.
  - **`@kelpie/server`** — `require_spam_check` on `/v1/forms`;
    `GET /v1/public/workspaces/:workspaceId/forms/:formId/token`; `token`,
    `trap` and `captcha_response` on the public submit; `?status=` on
    `GET /v1/forms/:id/submissions`, which now lists accepted submissions
    unless `status=spam`; `POST /v1/forms/:id/submissions/:submissionId/release`
    and the `form_submissions_release` MCP tool; `token_url` on
    `GET /v1/forms/:id/embed`; migration `0057_form_spam_check`;
    `FORMS_SPAM_MIN_SECONDS` (default `2`).
  - **`@kelpie/server`** — a CAPTCHA provider port. A module registers a
    provider with `context.provideCaptcha(name, build)`, and `CAPTCHA_PROVIDER`
    picks one. Core ships no provider. `CaptchaProvider`, `CaptchaWidget` and
    `CaptchaAccess` are exported.
  - **`@kelpie/ui`** — a "Require the spam check" setting, a Spam list on the
    Submissions tab with a Release button, the reason on a held submission,
    and the token steps in the JSON section and AI prompt of the Embed tab.

- **Form emails.** A form can email a notification to workspace members and
  typed addresses after each submit, and send an auto-reply to the submitter.
  Each has a subject and a plain-text message with placeholders. The
  auto-reply cannot include what the visitor typed. A background job sends
  them after the submit commits, retries a failure without sending a message
  twice, and writes the result to the submission's `action_log`.
  - **`@kelpie/schemas`** — `Form` gains `notifyEmail`, `notifyRecipients`,
    `notifySubject`, `notifyBody`, `autoReply`, `autoReplySubject`,
    `autoReplyBody` and `autoReplyReplyTo`, with `FormEmailRecipient`.
    `FORM_EMAIL_PLACEHOLDERS` and the template helpers in
    `formEmailTemplates.ts` are the one list of placeholders the server and
    the builder use.
  - **`@kelpie/server`** — the fields on `/v1/forms` and the `forms_*` MCP
    tools; the `forms.send-emails` job; migration `0056_form_emails`
    (`form_notify_recipients`, `form_email_sends`, and columns on `forms`);
    `FORMS_AUTO_REPLY_DAILY_LIMIT` (default `500`). `EmailMessage` gains an
    optional `replyTo`, which the `smtp-email` module sends as `Reply-To`. A
    provider module that ignores it still delivers the message.
    `renderTextEmail` renders text Kelpie did not write, escaping it for the
    HTML part.
  - **`@kelpie/ui`** — an emails section on the form's Actions tab.
- **`@kelpie/server`** — `createTestApp` gives modules a recording job
  registry when a test passes none, and returns it as `jobs`, so a test can
  run a job handler directly. A suite that boots `coreModules` needs this now
  that the forms module defines a job.

- **`@kelpie/ui`** — **AI prompts on the form Embed tab.** The hosted page,
  the iframe and the iframe with auto-resize each have an AI button. It opens
  a modal with a prompt to paste into an AI coding assistant, and a Copy
  button. The prompt holds the exact URL or snippet and tells the assistant
  not to change the URL or the listener's origin and form checks.
- **`@kelpie/ui`** — **Submit as JSON on the Embed tab.** A fourth option shows
  the public submit endpoint, with Copy and AI buttons. Its AI prompt lists
  the form's fields by id, the select option keys, and the exact text beside
  each consent and list checkbox, with the request body and the responses.
- **`@kelpie/server`** — `GET /v1/forms/:id/embed` also answers `submit_url`,
  the public submit endpoint. It is built from the slug, so it moves when the
  slug does; the other URLs and the snippets do not.

## [0.19.0] - 2026-09-29

### Changed

- **`@kelpie/ui`** — **Add from notes runs in a side drawer.** Person intake
  no longer opens a modal that blocks the window. It opens in the AI drawer
  at the right side of the shell, and the page narrows beside it. The task
  stays open when you close the drawer or go to another page; a header
  button shows it, with a spinner while a request is pending. One task at a
  time. `useAiDrawer()` and the `AiDrawerTask`, `AiDrawerControls` and
  `AiDrawerState` types are exported for modules that open their own tasks.
  `PersonIntakeWizardProps` gains an optional `onPendingChange`.
- **`@kelpie/ui`** — **Pipeline boards stack vertically on phones.** Below
  768px, `KanbanBoard` shows one section per stage in place of columns. A tap
  on a stage header collapses or opens it. Each card has a stage menu in place
  of drag, which calls the same `onMove`. Deals, Opportunities, Enquiries,
  Partnerships and Fundraising all get this; the board from 768px up is
  unchanged.

### Fixed

- **`@kelpie/ui`** — **Phone-width layouts.** Below 768px the shell sidebar
  is a drawer that a header menu button opens; a link tap, a backdrop tap,
  Escape, or its Close button closes it. Wide tables scroll sideways in
  place of being cut off. Page header actions and segmented controls no
  longer run past the right edge. The handbook page tree stacks above the
  editor below 1024px. Record headings on the handbook, Form, List and Role
  pages keep their width, and their buttons move to a new line. The People
  list does not show the Tags column below 768px. On a phone a note uses
  the full card width: its Pinned label and its Edit and Delete buttons sit
  in a row above it, and the buttons show without hover. On a Role page, each
  candidate's buttons and status sit on their own line under the name. On
  Role, Form and List pages the heading controls sit under the title. The
  form builder's "Add field" button stays on one line.

## [0.18.0] - 2026-09-28

### Added

- **`@kelpie/server`, `@kelpie/ui`, `@kelpie/schemas`** — **Add to list
  form field.** A new field type, `list`, mapped to the new `lists` target,
  shows one checkbox for each list it offers. A ticked box adds the
  submitter to a person list, or the resolved company to a company list.
  The heading (`label`), the text above the boxes (`statement`) and the text
  of each box (`list_labels`, which defaults to the list's name) can all
  change. `form_fields` gets `list_ids` and `list_labels` (migration
  `0055`). A deleted list leaves every field that offered it. New
  `FORM_LIST_TARGET` in `@kelpie/schemas`; `FormField` and `FormFieldInput`
  carry `listIds` and `listLabels`.
- **`@kelpie/server`, `@kelpie/ui`, `@kelpie/schemas`** — **A form field
  label may be empty.** The embed then shows no heading or label for the
  field; a text input takes its placeholder as its accessible name. A
  visitor's error message calls the field "This field". The builder and the
  submission views use the new `formFieldDisplayLabel`, which falls back to
  the map target's name.
- **`@kelpie/server`, `@kelpie/ui`, `@kelpie/schemas`** — **Consent
  statements.** A consent purpose has a new optional `statement`: the
  sentence a form shows beside its checkbox, in place of the label.
  `{{workspace}}` in it becomes the workspace name. The Person record still
  shows the label. The checkbox text is the field's own override, then the
  statement, then the label. New workspaces seed statements for Contact and
  Marketing, and migration `0054` gives existing `contact` and `marketing`
  purposes the same statements where theirs is empty. Admin → Privacy edits
  it. `/v1/consent_purposes` and the `consent_purposes_*` MCP tools read and
  write `statement`. New `expandConsentStatement` and `consentCheckboxText`
  in `@kelpie/schemas`.
- **`@kelpie/server`, `@kelpie/ui`, `@kelpie/schemas`** — **AI service
  names.** `createAiModule({ service })` says which AI service an install
  offers: `custom` (the default) or `kelpie_ai`. An open source install
  calls it **Custom provider** everywhere users see it, including the Run
  menu's agent row. Kelpie Cloud passes `kelpie_ai`: it is **Kelpie AI**, and
  Admin → AI shows neither its provider nor its model. `GET /v1/ai/settings`
  adds `service`; new `AI_SERVICES`, `AI_SERVICE_LABELS` and `AiService` in
  `@kelpie/schemas`. An existing Run menu row takes the new name when an
  admin next saves Admin → AI.
- **`@kelpie/ui`** — **MCP moves under Admin → AI.** Core now owns
  `/admin/ai` and its **MCP** tab, so every install has the AI menu item.
  The `ai` module adds **Settings** and **Run log** tabs before it.
  `/admin/mcp` redirects to `/admin/ai?tab=mcp`, and `?tab=` opens a tab by
  id. New UI slot: `context.adminTab('ai', tab)` (`AdminTab`,
  `ExtensibleAdminPage`, `useAdminTabs`).
- **`@kelpie/server`, `@kelpie/ui`, `@kelpie/schemas`** — Each AI run
  names the record it ran on and links to it, and each operation links the records its detail
  cites, as Activity rows do. A `workspace` run no longer shows the
  workspace id. `GET /v1/ai/runs[/:id]` adds `target_name` to a run and
  `references` to each operation.
- **`@kelpie/server`, `@kelpie/ui`, `@kelpie/schemas`** — **Add a person
  from notes.** People has an **Add from notes** button next to **+**. With
  Kelpie AI ready, a wizard identifies the person from pasted notes,
  researches them, and creates the ticked Person, Company, Position, pinned
  research note and, when the notes suggest one, Partnership, Deal or Enquiry.
  New endpoints: `POST /v1/ai/person-intake/identify`, `/research`, `/apply`.
  Without Kelpie AI the button copies a prompt (the new
  `workspace.add_person` agent task) for your own agent.
- **`@kelpie/server`, `@kelpie/schemas`** — `web_search` on
  `/v1/ai/settings` (default on). Person intake may use the provider's web
  search; agent-task runs never do. The `ai` module adds migration
  `0006_intake_web_search`.
- **`@kelpie/ui`** — `personIntake` UI registry slot and
  `usePersonIntakeProvider`.
- **`@kelpie/server`** — **AI usage counts.** Each AI run records how many
  requests the provider answered and how many web searches it ran, in new
  `ai_runs` columns `model_requests` and `web_searches` (migration
  `0009_run_usage_counts`; null on older runs). The `ai` module publishes
  `ai.run.settled` when a run ends, `succeeded` or `failed`, from the
  executor, person intake and the stale sweep. The event carries counts only:
  task, model, tokens, requests, searches and timestamps. Webhooks do not
  deliver it. New type `AiRunSettledData`. `AiTokenUsage` adds optional
  `requests` and `webSearches`; a provider port that leaves them out counts
  as one request and no searches.

### Changed

- **Breaking, `@kelpie/server`, `@kelpie/ui`, `@kelpie/schemas`** — **A
  form's public key is now its slug.** The public URLs name the workspace:
  `POST /v1/public/workspaces/:workspace_id/forms/:slug/submit` and
  `GET /v1/public/workspaces/:workspace_id/forms/:form_id/embed`. The embed
  and hosted page use the form id, so they never change. The embed page
  contains the current submit URL, so a slug change reaches every embed in
  less than a minute (the page cache is 60 seconds) and nobody pastes new
  code. The old `/v1/public/forms/:public_key/…` routes are gone, so **every
  embed made before this release stops working** until its site gets the new
  snippet from the form's **Embed** tab, once. The wire field `public_key` is now `slug` (`Form.slug` in
  `@kelpie/schemas`). A slug is unique in its workspace, not across all of
  them. It uses 3 to 64 letters, digits, `-` and `_` (`FORM_SLUG_PATTERN`).
  `POST` and `PATCH /v1/forms` take `slug`, and a slug another form in the
  workspace uses answers `409`. A form created without one gets a random
  12-character slug. New: `POST /v1/forms/:id/regenerate-slug` and the MCP
  tool `forms_regenerate_slug`. Settings shows the slug with an edit and a
  **Regenerate** button, and both ask before they save. Regenerate stops a
  bot that saved the old submit URL; it does not stop a bot that reads the
  embed page each time. New workspaces seed
  their starter forms with the slugs `contact` and `newsletter`. Migration
  `0053_form_slug` renames the column and keeps every existing value.
- **`@kelpie/server`, `@kelpie/ui`** — `GET /v1/ai/runs` pages with
  `limit` and `cursor`, and the **Admin → AI** run log has page controls.
- **`@kelpie/server`** — Each workspace keeps its newest 100 AI runs.
  `AI_RUN_LOG_LIMIT` changes the default, and the new
  `ai_settings.run_log_limit` column overrides it per workspace (no UI yet).
  Runs from the current month are never deleted, so the monthly run limit
  still counts them.
- **`@kelpie/schemas`** — The OpenAI default model is now `gpt-5.6-luna`.
  OpenAI shuts `gpt-5-mini` down on 2026-12-11. A deployment that set
  `AI_MODEL`, or a workspace that chose a model, is not affected.

### Removed

- **`@kelpie/ui`** — The `AiPage` export. The `ai` module's content is now
  the `AiSettingsTab` and `AiRunLogTab` exports, on core's Admin → AI page.
  The `ai` module no longer adds its own AI nav item or `admin/ai` route.
- **`@kelpie/server`, `@kelpie/schemas`, `@kelpie/ui`** — The AI run log
  no longer stores the model's reply. `ai_runs.output` and the `output`
  field on `AiRun` are gone. The `ai` module adds migration
  `0007_run_log_metadata_only`, which drops the column and deletes the
  stored text.
- **`@kelpie/server`** — A finished AI run no longer keeps its prompt or
  its context. Both hold personal data, for example the notes pasted into
  person intake. They are cleared when the run succeeds, fails or times out.
  Migration `0008_clear_settled_run_text` makes `ai_runs.prompt` nullable
  and clears both on runs that already finished.
- **`@kelpie/server`, `@kelpie/schemas`** — An agent-task run no longer
  stores its prompt. The prompt holds personal data from the target record.
  The dispatch POST still carries `prompt` and `base_prompt`, but
  `GET /v1/agent-runs[/:id]` no longer returns `prompt`, and `AgentRun` has
  no `prompt` field. A receiver that read the prompt back from the run must
  keep the one from the dispatch. Migration `0052_drop_agent_run_prompt`
  drops `agent_runs.prompt` and the stored prompts with it.

### Fixed

- **`@kelpie/server`** — Behind a proxy that ends TLS, such as Fly, the
  request arrives as http. The Embed panel then gave http snippets that an
  https site blocks, and the MCP origin check refused a same-origin browser.
  The request origin now takes its scheme from `X-Forwarded-Proto` (`http` or
  `https` only).
- **`@kelpie/server`, `@kelpie/ui`** — The form auto-resize snippet and the
  Embed panel preview accept height messages only from the embed URL's
  origin, so another frame on the page cannot resize the form.
- **`@kelpie/ui`** — The drag handle of a field in the form builder is
  centred on its field.

## [0.17.0] - 2026-09-27

### Added

- **`@kelpie/server`, `@kelpie/ui`, `@kelpie/schemas`, `create-kelpie`** —
  **Kelpie AI, on your own key.** The optional `ai` module
  (`createAiModule`) runs agent tasks with OpenAI or Anthropic. An admin
  picks a provider, pastes an API key, and may name a model on
  **Admin → AI**; "Kelpie AI" then shows in the Run menu. The key is
  sealed with `SECRET_ENCRYPTION_KEY`, never returned, and deleted on
  disable. `AI_PROVIDER`, `AI_API_KEY` and `AI_MODEL` give every
  workspace a fallback key. There is no run limit unless the assembly
  provides one for `ai.runs.limit`. The module is not in `coreModules`:
  the open-source assembly and new `npm create kelpie` projects list it,
  with `aiUi` in `kelpie.ui.config.ts` and `resealAiSecrets` in
  `src/reseal.ts`. An existing project adds those three lines to get it.
  Its tables have their own migrations, in `module-migrations/ai`.
  Endpoints: `/v1/ai/settings`, `/v1/ai/runs`.
- **`@kelpie/ui`** — **Run runs.** The Agent menu's **Run** button now
  dispatches the task to Kelpie AI at once, with no dialog, and shows
  *Running…*, *Done.* or the failure reason on the task's row. The page
  refetches when the run is done. **Run** is disabled, with the reason as
  its tooltip, until AI is enabled and has a provider key. **Preview** →
  **Run…** still dispatches to any registered agent. A UI module provides
  the runner with the new `context.agentRunner()` registry slot (one per
  assembly); `aiUi` registers it.
- **`@kelpie/server`** — **`context.mcp.list()`.** A module can read every
  MCP tool in the assembly at run time, to act through other modules'
  tools in-process.
- **`@kelpie/server`** — **In-process dispatch for module-managed agents.**
  A module calls `context.agentDispatch.provide(dispatcher)`, and the Run
  dispatch for its agent rows (`managed_by` = its id) calls that dispatcher
  in the same process, with the payload it would have POSTed. Other agents
  still get an HTTP POST. A managed row whose module is not in the
  assembly now fails its run with a reason that names the module.
- **`@kelpie/ui`** — **Create another workspace.** The workspace menu in
  the header has a "New workspace" item. It opens the onboarding create
  form (`/onboarding/workspace?new=1`) for an account that already has a
  workspace. The new workspace then goes through all the onboarding steps,
  including the starter handbook. Cancel returns to the dashboard.
- **Kelpie skill.** A new agent skill at `skills/kelpie/` teaches an
  agent that is connected over MCP how to use Kelpie: the checks to do
  before it writes, the domain-model rules, the tool conventions, and
  recipes for common requests. Install it with
  `npx skills add velvet-tiger/kelpie --skill kelpie`, or copy the
  directory. It is not part of any npm package.

### Changed

- **`@kelpie/schemas`, `@kelpie/server`, `@kelpie/ui`** — **Record ids in
  notes and activity are links.** When a note body or an activity detail
  holds a record id (`prt_01M1…`), the response now names it in a new
  `references` array: `{ target_type, target_id, name }`. Only records in
  the same workspace are named. Notes, `GET /v1/activities` and the
  dashboard's activity and note rows carry it, and so do the MCP tools
  over them. Activities also carry `target_name`. The UI shows each cited
  id as the record's name, linked to its page, on the timeline, the
  dashboard and in note bodies. A rolled-up timeline row ("on
  Partnership") now names and links its record. In `MarkdownView`, a link
  to a path inside the app (`/…`) now stays in the same tab.

- **`@kelpie/schemas`, `@kelpie/server`, `@kelpie/ui`** — **Notes and
  handbook pages link records by name.** Type `[[` in the note or handbook
  editor and pick a search result to insert a `[[type:id|Label]]` link
  token. The text shows the record's current name from `references`, so a
  rename shows at once; a token for a record that is gone shows its label
  as plain text. Roles, handbook pages, Lists, Forms, Notes, Decisions and
  Plan items can now be cited, by token or by plain id. A Note, Decision or
  Plan item reference carries `parent_type` and `parent_id`, and its link
  opens that record's page, scrolled to the item and highlighted. Handbook
  pages now carry `references`. `@kelpie/schemas` exports
  `splitRecordLinkTokens`, `formatRecordLinkToken` and
  `RECORD_REFERENCE_TYPES`.

- **`@kelpie/schemas`, `@kelpie/server`, `@kelpie/ui`** — **Activity rows
  link what they are about.** Activities, and the dashboard's recent
  activity rows, carry `subject`: the note added, the other end of a link,
  the other record of a conversion, or the form behind a submission, named
  with its current name. The timeline links the row's action ("added a
  note") to it. Migration `0051` adds `subject_type` and `subject_id` to
  `activities`, and matches older "added a note" rows to their notes where
  the match is certain.

- **`@kelpie/server`, `@kelpie/schemas`** — **Search finds Notes, Plan
  items, Lists and Forms.** `GET /v1/search` and `search_query` have four
  more collections: `note`, `plan_item`, `list` and `form`. A Decision,
  Note or Plan item result carries `target_type` and `target_id`.
  Migration `0050` adds a generated `search_vector` column and index to
  `notes`, `lists` and `forms`.

- **`@kelpie/schemas`, `@kelpie/server`, `@kelpie/ui`** — **Deleting a
  workspace now takes its name, not its slug.** `DELETE
  /v1/workspaces/:id` reads `?name=` where it read `?slug=`. The
  Danger zone asks the owner to type the workspace name. The
  `workspace.workspace.created` and `workspace.workspace.deleted` events
  carry `{ name }` where they carried `{ slug }`.

### Removed

- **`@kelpie/schemas`, `@kelpie/server`, `@kelpie/ui`** — **The workspace
  slug.** Nothing looked a workspace up by it and it appeared in no URL.
  `slug` is gone from `POST` and `PATCH /v1/workspaces`, from the
  workspace and account-workspace responses, from the onboarding form,
  and from Admin → Workspace. Migration `0049_drop_workspace_slug` drops
  the column, so workspace names need not be unique.

### Fixed

- **`@kelpie/ui`** — The link to a record made by converting into a Raise
  went to `/raises/:id`, which has no page. It now goes to
  `/fundraising/:id`.

- **`@kelpie/ui`** — Creating a workspace now clears the query cache, as a
  workspace switch does. Before, records from the previous workspace could
  stay on screen after the session moved to the new one.

## [0.16.0] - 2026-09-25

### Added

- **`@kelpie/ui`** — **MCP config with a new API key.** After you create
  an API key, the one-time secret box also shows the MCP endpoint and a
  client config with the new key in the `Authorization` header, ready to
  paste into Claude, Cursor, or another MCP client.
- **`@kelpie/server`**, **`@kelpie/schemas`**, **`@kelpie/ui`** —
  **Module-managed agents.** `agent_registrations` has two new nullable
  columns: `managed_by` (the id of the module that owns the row) and
  `settings_path` (the UI route that configures it). A module sets them
  when it writes its own registration. `PATCH` and `DELETE
  /v1/agents/:id` answer 409 for a managed row, and the MCP page shows
  "Manage in settings" (a link to `settings_path`) in place of Remove.
  The agent response carries `managed_by` and `settings_path`. A module
  owns at most one row per workspace: a partial unique index on
  `(workspace_id, managed_by)` lets it upsert. Migration `0047`.
- **`@kelpie/server`**, **`@kelpie/schemas`**, **`@kelpie/ui`** — **OAuth
  sign-in for MCP clients.** A new structural core module, `oauth`, makes
  Kelpie an OAuth 2.1 authorization server for its own `/mcp`, so a client
  that connects only through OAuth (a Claude.ai connector, say) needs only
  the endpoint URL. It serves protected resource metadata (RFC 9728) and
  authorization server metadata (RFC 8414), accepts Client ID Metadata
  Documents and Dynamic Client Registration, requires PKCE (S256), binds
  every token to `<APP_BASE_URL origin>/mcp`, puts `iss` on every
  authorization response, and rotates refresh tokens, revoking the grant
  when one is reused. The `401` from `/mcp` now carries `resource_metadata`
  and `scope`, and a tool call an OAuth token's scopes do not cover answers
  `403` with `error="insufficient_scope"`. A grant acts as its user in one
  workspace, narrowed by the API key scopes it was given; it ends when the
  membership does. Access tokens (`kp_oat_`) work at `/mcp` only, and `/v1`
  answers `401` to one. New UI: the consent page at `/consent/:request_id`,
  and Account → Connected apps. New session-only endpoints under
  `/v1/oauth`. `/oauth/*` has its own per-IP rate limit budget,
  `RATE_LIMIT_OAUTH_LIMIT` / `RATE_LIMIT_OAUTH_WINDOW_SECONDS` (default
  60 / 60 s), also settable as `rateLimit.oauth` in `kelpie.config.ts`;
  it is separate from the auth budget because a hosted client makes every
  user's token requests from a few shared addresses. The page fallback leaves
  `/oauth` to the API, and the dev proxies forward `/oauth/` and
  `/.well-known/`. Migration `0048`.

### Changed

- **Breaking, `@kelpie/server`** — `Actor` has a third kind, `OAuthActor`
  (`kind: 'oauth'`). A check written as `actor.kind === 'api_key'` does
  not see it, so a module that scopes bearer credentials that way lets an
  OAuth grant through unchecked. Use the new `isBearerActor(actor)`, and
  `bearerCredentialId(actor)` where you need the key or grant id. Core's
  own checks (scopes, the rate limiter, workspace membership, API key
  management) now use it. Only `/mcp` resolves an OAuth token, so this
  reaches a module through its MCP tools.
- **`@kelpie/server`** — `ModuleContext` has `provideMcpAuthorization`,
  which core's `oauth` module calls, and `ModuleContributions` has
  `mcpAuthorization`. `resolveActor` takes an optional third argument,
  `{ acceptOAuth }`; `resolveActorFrom` sets it from the request path.
- **`@kelpie/server`** — The `api` rate limiter no longer answers `401`
  itself for a credential it cannot resolve. It lets the request through
  to the handler, which answers the `401`, so the `/mcp` challenge header
  is not lost.

### Fixed

- **`@kelpie/server`** — **`/.well-known/` is no longer the app shell.**
  `serveWebBundle` answered `GET /.well-known/oauth-protected-resource`
  with `index.html` and a 200, so an MCP client that looks for OAuth read
  a web page as metadata. Paths under `/.well-known` now fall through to
  the JSON 404 unless a module serves them.

## [0.15.0] - 2026-09-20

### Added

- **`@kelpie/ui`** — **Dashboard search.** A search box sits below the
  dashboard title, slightly larger than the header search, and submits
  to `/search?q=`.

- **`@kelpie/ui`** — **Raised wells around dashboard lists.** The four
  dashboard sections sit in raised panels that separate them at a
  glance. Needs attention uses a sunken well with a danger edge so
  overdue work stands apart.

- **`create-kelpie`** — **Optional worker process for pg-boss jobs.** A
  scaffolded project ships `src/worker.ts` and an `npm run worker`
  script, so it can run the pg-boss consumer as its own process the
  same way `apps/kelpie` does. `src/server.ts` gains a `--no-worker`
  branch, and `src/migrate.ts` applies pg-boss's schema. The default
  remains inline: one process both serves and works until the
  self-hoster splits them.

### Fixed

- **`@kelpie/ui`** — **Plain message when the API is unreachable.** A
  downed API used to surface as "Could not reach the service. Unexpected
  end of JSON input", because `readJson` parsed the body before
  checking `response.ok` and a Vite proxy 504 with an empty body threw
  a raw `SyntaxError`. A true fetch rejection leaked "Failed to fetch"
  the same way. The client now parses the error body defensively, maps
  502/503/504 and fetch rejections onto a `service_unreachable`
  `ApiError`, and lets `QueryState.describe` render its own sentence.

## [0.14.0] - 2026-09-13

### Added

- **`@kelpie/server`** — **Background job port over pg-boss.** Modules
  declare a handle at register time with `context.jobs.define(name, schema,
  handler, defaults)` and enqueue against it from a service with
  `tx.jobs.enqueue(handle, data, options)`. The insert lives in the same
  Drizzle transaction as the surrounding write, so a rollback discards both.
  Handlers run out of process — on the standalone worker
  (`apps/kelpie/src/worker.ts`, `npm run worker`), or inline in the API
  unless `--no-worker` is set. Each defined job gets a `<name>.dead`
  dead-letter queue. pg-boss owns its own schema (`pgboss`); `npm run
  migrate` and the boot migration step migrate it alongside the core
  schema. See [`docs/modules.md`](../docs/modules.md#background-jobs).

### Fixed

- **`@kelpie/server`** — **Retries no longer wait up to 30 seconds.**
  pg-boss's LISTEN/NOTIFY wakes a worker immediately on a fresh `send()`,
  but its own retry re-insert never notifies, so a retried job was only
  ever picked up by the fallback poll — hardcoded to 30 seconds regardless
  of `retryDelay`. That poll now shares the runtime's own
  `pollingIntervalSeconds` (2s by default), so a retry runs on the next
  regular poll instead of the notify backstop.

## [0.13.0] - 2026-09-08

### Added

- **`@kelpie/server`, `@kelpie/schemas`, `@kelpie/ui`** — **Workspace
  switcher in the app header.** `GET /v1/auth/workspaces` lists the
  account's memberships. `POST /v1/auth/workspace` moves the session into
  one. Both are session-only and sit under `/v1/auth`, so a member of a
  suspended workspace can still see the others and leave. The header shows
  the current workspace between the theme control and the account menu.

- **`@kelpie/ui`** — **Brand icons on person social profiles.** Icon links sit
  beside the name on the person page. The Social tab editor, the network
  picker, and the People list Socials column also show a Simple Icons mark.

- **`@kelpie/server`, `@kelpie/schemas`, `@kelpie/ui`** — **Labelled postal
  addresses on Person and Company.** Stored as jsonb arrays (one entry per
  kind: Person `home` / `work` / `mailing` / `other`; Company `hq` /
  `billing` / `shipping` / `other`), with ISO 3166-1 alpha-2 countries.
  Forms compose one address with fill-blank parts. Import and export use
  flattened columns per kind. HubSpot, Salesforce, and Attio presets map
  street / city / region / postal code / country instead of a single city
  cell. Person and Company detail pages keep the list on an Addresses tab
  and show only the primary address in the sidebar, as a link to that tab.
  Person social profiles live on a Social tab; icon links beside the name
  open each profile. Person positions live
  on a Positions tab; the heading lists each title (opens the tab) and
  company (opens the company) under the name, with email below.

- **`@kelpie/ui`** — **A modules step in the setup wizard.** After workspace
  create, the reader turns Deals, Opportunities, Fundraising, Partnerships,
  Events, and Forms on or off, each with a short explanation. Defaults and
  copy follow the organisation type from the previous step (a startup
  starts with all six on). Continue writes the six
  choices through `PATCH /v1/workspaces/:id/modules/:module_id`. Sample
  data moved onto this step so the installer runs after the choices.

- **`@kelpie/server`** — **Sample data skips fixture rows for a disabled
  module.** `POST /v1/workspaces/:id/sample-data` checks each of deals,
  opportunities, raises, partnerships, and events against that workspace's
  module setting and omits those objects (and plan items or notes that
  pointed at them). Counts in the response stay honest.

- **`@kelpie/server`, `@kelpie/schemas`, `@kelpie/ui`** — **Events.** A
  first-class dated CRM object (webinar, meetup, dinner) with Attendances
  from the people list, Event-only associations to other records, custom
  fields, search, dashboard upcoming, and form-triggered registration.
  Spec: `docs/events.md`.

- **`@kelpie/server`, `@kelpie/schemas`, `@kelpie/ui`** — **An optional
  region list for multi-region sign-in.** `kelpie.config.ts` gains a
  `regions` field (`{ id, label, origin }[]`, default `[]`). Empty (the
  self-hosted case) leaves signed-out pages unchanged. Two or more origins
  draw a Region control on those pages; picking one navigates to that
  origin and keeps the current path and query. `GET /v1/public/config`
  reports the list. Duplicate ids or origins, or an origin that is not an
  absolute `http:` / `https:` host, fail boot. The user already knows
  which region their account lives in; the control does not look accounts
  up.

- **`@kelpie/server`, `@kelpie/schemas`, `@kelpie/ui`** — **A `SIGNUPS`
  config flag to close new-account creation.** `kelpie.config.ts` gains a
  `signups` field (`'open' | 'closed'`, default `'open'`), overridable with
  `SIGNUPS`. When closed, `POST /v1/auth/signup` and external-sign-in
  provisioning both answer `403`; joining an existing workspace by invite,
  and workspace creation by an already-verified account, are unaffected. The
  new `signups_enabled` field on `GET /v1/public/config` drives the sign-up
  page: it shows a closed message instead of the form, and the sign-in
  page's "Sign up" link disappears. Self-hosted assemblies that never set
  `SIGNUPS` see no change in behaviour.

### Changed

- **`@kelpie/server`, `@kelpie/schemas`, `@kelpie/ui`** — **Company `website`
  is gone.** Domain is the one homepage field: unique per workspace, used
  for email-domain matching, and shown under the company name. Hover shows
  Visit (opens `https://` plus the domain) and Edit. A migration fills a
  blank domain from the old website URL, then drops the column. Forms that
  mapped `company.website` now map `company.domain`. HubSpot's Website URL
  column is no longer a separate import field.

- **`@kelpie/server`, `@kelpie/ui`** — sample data install no longer
  refuses a workspace that already has companies or people. Admin → Data
  warns and asks for confirmation, then adds the fixture next to existing
  records. A second install of the same set is still `409` when a sample
  email or domain is already present.

- **`@kelpie/ui`** — timezone fields on a Person, an Event, workspace
  settings, and account preferences now share one searchable IANA list
  instead of a free-text "Add…" control or a six-zone select.

- **`@kelpie/ui`** — the non-production environment strip now uses a
  different colour per known site name (`dev` amber, `demo` teal,
  `staging` violet, `test` slate, `cloud` blue) so installs open side by
  side are distinct before you read the label. An unknown name hashes
  onto that same five-colour set.

- **`@kelpie/server`** — the built-in `smtp-email` module accepts a config
  with no `SMTP_USER` / `SMTP_PASSWORD` and connects to the relay without
  SMTP AUTH in that case. Local catch-alls (maildev, MailHog, smtp4dev) that
  do not require authentication become a supported setup instead of the "put
  a placeholder in and hope the catch-all accepts it" workaround. Setting
  both keeps working; setting exactly one still fails at boot with an error
  naming both keys.

### Removed

- **`@kelpie/server`, `@kelpie/schemas`, `@kelpie/ui`** — **Person `location`
  and Company `hq`.** Breaking on `/v1`: those free-text fields are gone.
  Existing values migrated into `addresses` (the whole string in `city`,
  kind `home` on a Person and `hq` on a Company). Event `location` (venue)
  is unchanged.

- **`@kelpie/ui`** — the assembled Daily brief on the dashboard. Attention,
  activity, notes, and decisions stay. Workspace agent tasks, including
  `workspace.daily_brief`, remain on the page header.

## [0.12.0] - 2026-09-03

### Added

- **`@kelpie/server`** — **A sign-in extension point for identity modules.**
  `ModuleContext` gains `provideExternalSignIn(handler)` and
  `completeExternalSignIn(context, identity)`, shaped like the email port
  beside them: the `auth` module installs the one implementation, a second
  installer fails boot, and every module reaches it through a proxy. A module
  verifies an identity its own way and hands back
  `{ email, emailVerified, name, verifiedBy, provision }`; core finds or
  provisions the account, issues a session through the same code a password
  sign-in uses, and writes the same cookie. Core never learns the protocol.
  New exports: `ExternalSignInError`, and the types `VerifiedIdentity`,
  `CompletedSignIn`, `CompletedSignInAccount`, `ExternalSignInHandler`,
  `ExternalSignInRefusal`.
- **`@kelpie/server`, `@kelpie/schemas`, `@kelpie/ui`** — **`signed_in_via` on
  a session.** Names the module that completed the sign-in, `null` for a
  password one. On the wire in `GET /v1/auth/sessions`, and shown on the
  account Security page, so a person can tell one kind of session from the
  other.
- **`@kelpie/ui`** — **The `auth.methods` slot**, rendered by the sign-in and
  sign-up pages beside their form and handed `{ intent, next }`. Core draws
  nothing around a contribution, because whether a module has a button to show
  is decided at run time; `AuthDivider` and `AuthLinkButton` are exported for a
  module to draw its own. `safeNext` is exported too, so a module and the page
  agree on which redirects are in-app.

### Changed

- **`@kelpie/server`** — **`users.password_hash` is nullable** (migration
  `0043`). An account provisioned by an identity module has no password, and an
  unusable random hash would be a lie in a security-critical column. Password
  sign-in is refused outright while the hash is null: `logIn` checks for null
  explicitly rather than relying on the placeholder hash it compares against
  for timing. Such an account sets a first password through the reset flow;
  change-password and change-email need a current password and stay refused
  until it has one.
- **`@kelpie/server`** — Signing in through a module to an address whose
  account was never verified now **clears that account's password and every
  session it opened**. That case is a stranger having registered the address
  and never proved they own it, and the provider has just proved the opposite.
  The real owner recovers with a password reset.

## [0.11.0] - 2026-09-01

### Added

- **`@kelpie/schemas`, `@kelpie/server`, `@kelpie/ui`** — **Bidirectional pipeline
  conversion** across all five record types (Enquiry, Deal, Opportunity,
  Partnership, Raise). `POST /v1/{kind}/:id/convert` takes
  `{ target_type, stage_id?, company_id?, kind?, name? }`, creates the target
  record, repoints notes / activities / decisions / plan items / form attach
  targets / agent runs, copies person links (the source keeps its own),
  intersects custom fields by definition key, drops list memberships when the
  type changes, and sets `converted_to: { target_type, target_id }` on the
  source while moving it to the first closed stage. A second convert is **409**.
  Enquiries still accept an empty body and default to deal; `converted_deal_id`
  remains when the target is a deal. UI convert actions, MCP tools, migration
  0038, and tests included.
- **`@kelpie/schemas`, `@kelpie/server`, `@kelpie/ui`** — **API key scope
  bundles**. Keys may carry preset bundles (`read:all`, `write:objects`,
  `admin:objects`, …) or fine-grained per-resource scopes; an empty list means
  full access. REST and MCP enforce scopes on every route and tool. The create
  dialog previews included granular scopes when a preset is selected.
- **`@kelpie/schemas`, `@kelpie/server`, `@kelpie/ui`** — **Import / export
  expansion**. CSV import and export now cover Opportunities, Enquiries,
  Partnerships, Raises, and custom field definitions, with custom field values
  on record round-trips.
- **`@kelpie/schemas`, `@kelpie/server`, `@kelpie/ui`** — **Open form map
  targets**. The fixed `map_to` enum is replaced by a searchable catalog of every
  writable standard field plus workspace custom fields. Save validates against
  the catalog; submit applies mapped values generically. Migration 0039. New
  target `person.phones` so contact submits can fill an empty Person phone
  list.
- **`@kelpie/server`** — **Starter forms on workspace create**. Contact and
  Newsletter forms and a Newsletter person list are seeded in the workspace
  create transaction.
- **`@kelpie/ui`** — **Sidebar reorganisation**. People and Companies sit in an
  unheaded directory group; pipeline objects stay under CRM. Lists and Forms move
  into a Tools section below pipeline objects. On `/admin/*` routes the sidebar
  swaps to admin items with a Back link instead of a flat admin list.
- **`@kelpie/ui`** — **Latest activity** on overview tabs now shows the last
  five events (was one). `useActivities` accepts optional query params.

### Changed

- **`@kelpie/schemas`, `@kelpie/server`, `@kelpie/ui`** — **Lists are membership
  only**. Consent is captured through form fields, imports, and manual person
  consent — not by joining a list. Migration 0037 drops
  `lists.consent_purpose_id`; list detail UI drops ListConsentPurpose; form
  submit no longer auto-grants consent when adding someone to a list.
- **`@kelpie/schemas`, `@kelpie/server`, `@kelpie/ui`** — **Workspace settings
  slimmed**. Drop agent identity columns (`tagline`, `one_liner`) from
  workspaces, the public API, settings UI, and MCP tools. Settings are name,
  slug, and timezone only.

### Fixed

- **`@kelpie/ui`** — Privacy page accent buttons use `text-accent-fg`,
  `font-semibold`, and transition instead of `text-white` / `font-medium`.
- **`@kelpie/ui`** — Team invite helper text shortened; the seven-day expiry is
  enough context on that screen.
- **`@kelpie/ui`** — Decisions page drops the incomplete directory pagination
  footnote and unused `isComplete` flag.

## [0.10.0] - 2026-08-31

### Added

- **`@kelpie/server`** — `removeListMemberByTarget(deps, input)` on the
  public export. Lets a module outside `@kelpie/server` drop a list
  member addressed by target (workspace + list + target type + target
  id) rather than by member row id, without constructing a synthetic
  `Actor`. Runs inside the caller's `TransactionScope`, emits
  `lists.member.removed` on a hit, and returns `false` on a miss so an
  at-least-once redelivery is safe. Written for the Resend audience
  sync module in `kelpie-cloud`, whose unsubscribe webhook removes a
  person from every mapped list, but the shape is general — a
  compliance sweep or another external signal fits the same seam.

## [0.9.0] - 2026-08-31

### Added

- **`@kelpie/schemas`, `@kelpie/server`, `@kelpie/ui`** — **Enquiry**, a
  new top-of-funnel pipeline object. Inbound requests (from a website form,
  an email, a referral) that may become a Deal once qualified. Fields:
  name, free-text `source` (like Opportunity's `kind`), optional company,
  optional owner, `converted_deal_id`, summary, tags, custom fields.
  Starter stages `new → in_progress → closed`; migration 0030 seeds them
  for every existing workspace as well as new ones. Full Opportunity
  parity: `/v1/enquiries` CRUD, MCP tools, kanban page + detail page +
  stage settings, notes / activities / decisions / plans / lists
  attachment, custom fields (seventh object type), search collection,
  dashboard pipeline counts, webhook `record.*` events, sample-data
  fixture. **Convert to Deal**: `POST /v1/enquiries/:id/convert` mints a
  Deal, copies name / company / owner / linked people to it, records
  `converted_deal_id`, and moves the enquiry to its first closed stage.
  409 on a second convert (existing deal id in `details`); 422 when the
  enquiry has no company (deals' `company_id` is `NOT NULL`); deleting the
  deal nulls the pointer and re-opens conversion. Also available as MCP
  tool `enquiries_convert_to_deal`. **Forms trigger**: a fourth create
  trigger — `create_enquiry`, optional `enquiry_source` (written to the
  enquiry's `source`; no kind requirement), `enquiry_stage_id`,
  `enquiry_name_template`, `enquiry_owner_id`. Company optional; a submit
  without a company creates the enquiry with `company_id` null. New
  `form_submissions.enquiry_id` (set-null) and `form.submitted` webhook
  payload gains `enquiry_id`. Six new agent-task catalog entries
  (`enquiry.triage`, `.propose_plan`, `.refresh_summary`, `.draft_reply`
  as primary; `.capture_decision`, `.log_transcript` as overflow). New id
  prefix `enq_`. Nav sits between Companies and Deals.
- **`@kelpie/schemas`, `@kelpie/server`, `@kelpie/ui`** — custom fields
  (Phase 1). A workspace defines its own fields on the six taggable record
  types (Person, Company, Deal, Opportunity, Partnership, Raise) at
  Admin → Custom fields, and every record on those types carries a
  `custom_fields` object over the same REST and MCP surface the UI uses.
  Nine field types (`text`, `long_text`, `number`, `currency`, `date`,
  `checkbox`, `select`, `multi_select`, `url`), immutable `key` and `type`
  after create, hard delete strips values from every record in one
  transaction, no per-record webhook flood for the strip. `PATCH` on a
  record's `custom_fields` is a partial merge: sent keys change, `null`
  clears a key, an unknown key is `422` with
  `details[].field = custom_fields.<key>`, absent keys are left alone. Five
  new MCP tools (`custom_fields_list/get/create/update/delete`) and every
  existing record tool accepts `custom_fields` automatically. New id
  prefix `fld_`, new entitlement `custom_fields.limit` (unlimited in open
  source), admin-only writes, member-visible reads. Spec:
  [`docs/custom-fields.md`](../docs/custom-fields.md).
- **`@kelpie/schemas`, `@kelpie/server`, `@kelpie/ui`** — structured name
  parts on Person: `salutation`, `first_name`, `last_name`, and `suffix`,
  all nullable, beside the existing required `name`. `name` stays the
  canonical display string that every list, picker, timeline and search hit
  shows; the parts are optional detail. Composition runs one way and only on
  the way in — `POST /v1/people` (and `people_create`) may send the parts
  and no `name`, and composes one from `first_name`, `last_name` and
  `suffix`; a body with neither a name nor a part is `422` naming `name`.
  Nothing ever splits a `name` into parts, and patching a part does not
  rename the record. `first_name` and `last_name` join `name` at weight `A`
  in the people `search_vector` and in the `?q=` filter, so a person is
  found by a surname they are not displayed under. Forms gain
  `person.first_name` and `person.last_name` map targets, each merging under
  the existing fill-a-blank rule. The People CSV gains all four columns and
  round-trips them; `name` is no longer a required column, replaced by a row
  rule accepting `name` or `first_name`/`last_name`, and the HubSpot and
  Salesforce packs map `First Name` and `Last Name`. Adds migration `0028`.
- **`@kelpie/schemas`, `@kelpie/server`, `@kelpie/ui`** — one polymorphic
  `person_links` table folds `deal_people`, `partnership_people`, and
  `raise_people` into a single join; Opportunity gains `person_ids` on the
  wire and a Contacts section on its detail page. The person side keeps a
  real foreign key with restrict, so the database still blocks deleting a
  person who is on a deal, opportunity, raise, or partnership. Person delete
  responses name each pipeline the person is on, in `PIPELINE_KINDS` order.
  The person activity roll-up now covers all four kinds in one query. Adds
  migrations `0024` (create + backfill) and `0025` (drop the three joins).
- **`@kelpie/schemas`, `@kelpie/server`, `@kelpie/ui`** — forms post-submit
  actions. A form's new **Actions** tab hosts three side-by-side create
  triggers (Deal, Opportunity, Partnership; the Deal trigger moved off
  Settings for parity), person and company tag merges, list memberships, and
  attach-to-existing-record links via `person_links`. The public submit is
  now core capture plus per-action savepoints: an action that fails logs
  `{action, status, detail}` to the new `form_submissions.action_log` and
  the runner continues, so a broken action never loses the lead or the
  visitor's `201`. `form.submitted` webhooks carry `opportunity_id`,
  `partnership_id`, and one status per action. Adds migration `0026`.

### Changed

- **`@kelpie/schemas`** — `Form`, `FormInput`, and `CreateFormInput` gain
  the twelve new form settings (opportunity trigger, partnership trigger,
  person/company tags, list ids, attach targets); `FormSubmission` gains
  `opportunityId`, `partnershipId`, and `actionLog`; `Opportunity` gains
  `personIds`. All additions are backwards-compatible: a newer schema
  against an older server would reject a response missing the new fields,
  so publish the packages together.
- **`@kelpie/schemas`** — `FORM_FIELD_MAP_TARGETS` gains `opportunity.name`
  and `partnership.name`. The `form_fields.map_to` check constraint moves
  with them.

## [0.8.0] - 2026-08-28

### Added

- **`@kelpie/schemas`, `@kelpie/server`, `@kelpie/ui`** — typed record lists.
  A list holds records of one type, chosen at creation and fixed for its
  lifetime; the type is enforced in the database through a composite foreign
  key from `list_members(list_id, target_type)` to `lists(id, target_type)`,
  so a person cannot end up on a company list even through direct SQL. A
  Lists tab appears on Person, Company, Deal, Opportunity, Partnership, and
  Raise detail pages, backed by `GET /v1/list-memberships`. The picker
  filters lists to the record's own `target_type`. MCP mirrors the REST
  surface. Adds migration `0021`.
- **`@kelpie/schemas`, `@kelpie/server`, `@kelpie/ui`** — a `sample-data`
  core module. A one-shot installer seeds a fresh workspace with a small
  CRM fixture: companies, people, positions, deals, opportunities,
  fundraising, partnerships, hiring roles, candidates, plan items and notes.
  A checkbox on the setup wizard's workspace step and a button on the admin
  Data page both call it, and the new `sample_data_install` MCP tool exposes
  the same operation. Idempotent by refusal: a workspace that already
  carries any companies or people answers 409.
- **`@kelpie/schemas`, `@kelpie/server`, `@kelpie/ui`** — a Columns picker on
  every list page. Every field in the resource catalog is available; every
  visible column is click-to-sort. Server-side sort fires when the
  resource's `_SORTS` map accepts the field; anything else reorders the
  loaded rows in place with a "sorted on this page" hint. Column choices
  persist on `user_preferences.list_views`, so they follow the person
  between browsers. Adds migration `0022`.
- **`@kelpie/schemas`, `@kelpie/server`, `@kelpie/ui`** — pipeline pages
  persist mode, scope, grouping, and sort per user. `ListViewPreference`
  gains four optional fields alongside `columns`; the server accepts them
  through the same `list_views` endpoint. Deals, Opportunities, Fundraising,
  and Partnerships default to the board on a first visit.
- **`@kelpie/server`, `@kelpie/ui`** — email-domain auto-linking. When a
  Person or Company arrives with a matching non-consumer email domain, a
  titleless Position joins the pair inline in the same transaction. The
  response already reflects the link. Add-only.
- **`@kelpie/schemas`, `@kelpie/server`, `@kelpie/ui`** — an `is_own` flag on
  companies for marking the workspace's own organisation, with a matching
  `?is_own=true|false` filter and a section on Admin → Workspace for picking
  existing companies to mark or creating one inline. Zero or many rows may
  carry the flag — parent + subsidiary is a supported case. Adds migration
  `0023`.
- **`@kelpie/schemas`, `@kelpie/server`, `@kelpie/ui`** — `POST
  /v1/workspaces/:id/relink-email-domains` sweeps every Company that
  carries a domain and stubs Positions where none exists yet, so records
  that predate the auto-linker (or arrive through a bulk import) get their
  links backfilled. Add-only, consumer-host-skipping, idempotent, one
  transaction per Company. Wired to a "Rebuild links" button on Admin →
  Import & export.
- **`@kelpie/ui`** — an "Add plan item" form on the Planning page. The
  workspace-wide plan is the same resource each record's Plan panel edits,
  so create belongs here too. Picks target type, target record, date,
  title, owner, and status; owner defaults to unassigned. Refactors the
  target-name lookup out of `useTargetNames` into `usePipelineTargets` so
  one set of fetches drives both the form's target dropdown and the list's
  name resolution.
- **`@kelpie/ui`** — every list surface now shows one server page at a time
  with Prev / Next / a `Page N` label / a per-page selector (25 / 50 /
  100 / 200), mirrored above the rows. `RecordListResult` swaps
  `hasMore` / `loadMore` for `pageIndex` / `pageSize` / `hasPrev` /
  `hasNext` / `prevPage` / `nextPage` / `setPageSize`; a shared
  `usePagedList` drives the state and keeps every visited page in the
  `useInfiniteQuery` cache, so Prev is instant and Next fires one fetch
  only for pages not yet seen. A new `Paginator` component takes a
  `placement` prop for the top or bottom copy. Non-paginated directory
  helpers switched from `hasMore` to `hasNext` with the same meaning.
- **`@kelpie/ui`** — `EntitySearch` remembers the last-picked option so the
  badge stays visible even when clearing the query drops the pick from the
  current results. `CompanyDetail` moves People from the sidebar into a tab,
  styled to match Notes and Decisions.
- **`@kelpie/server`** — transactional mail now carries an HTML part. A new
  `renderEmail` in `lib/emailContent.ts` renders each message with
  [mailgen](https://github.com/eladnava/mailgen): a table-based responsive
  layout with the action as a button and the raw link kept as a fallback.
  The plaintext part is unchanged, built from the same fields, and remains
  the `body` every provider already receives. `EmailMessage` gains an
  optional `html` field and the `smtp-email` module passes it through to
  nodemailer; provider modules written against the older port keep working.
- **`@kelpie/ui`** — the CSV import wizard has a new `Done` step. After a
  commit reaches `completed` (or `failed`), the wizard moves off the dry-run
  view and shows an outcome summary: the number of rows written, the final
  counts, and the row errors and warnings the commit reported. An `Import
  another` button resets the wizard.
- **`create-kelpie`** — user documentation. Sixteen pages under `docs/`: an
  index, eight product guides, four self-hosting pages (installation,
  configuration, production, security), three agent and API pages, and a
  module-authoring guide. Linked from the root README and the scaffolder's
  template README. The template's configuration table gains the missing
  `TRUSTED_PROXY_HOP_COUNT` row.

### Changed

- **`@kelpie/server`** — `POST` and `PATCH /v1/positions` accept an empty
  title, for a link where the role is not yet known. Both add forms drop
  `required`.
- **`@kelpie/ui`** — `CompaniesPage` defaults visible columns to Name,
  Domain, HQ, Type, Updated.
- **`@kelpie/schemas`** — `domain` is no longer a required column for a
  Companies import. The database column is nullable, and rows without a
  domain now import when the match key is `name`. When `domain` is the match
  key, blank-domain rows still fail as `Missing required field`, because a
  match key must be non-empty.

### Fixed

- **`@kelpie/ui`** — inactive nav and secondary copy were hard to read on
  light surfaces. Darken the light-theme muted tokens for contrast.
- **`@kelpie/ui`** — the CSV drop zone on `/admin/data` now accepts a file
  dropped onto it. The label was styled as a drop zone but only its hidden
  file input handled the file, so a drop fell through to the browser
  default. Drop and click-to-browse now share one processing path.

## [0.7.0] - 2026-08-23

### Added

- **`@kelpie/server`, `create-kelpie`** — a standalone `migrate` command. Until
  now migrations ran only as a boot side effect, and `--no-migrate` turned that
  off with nothing to take its place, so a multi-instance deploy had no way to
  apply them. `npm run migrate` (root `db:migrate` in the monorepo) now registers
  the modules and applies every pending migration once, then exits. It is
  forward-only and safe to re-run. A new `bootAssembly` export owns the shared
  prelude, so the server entry point and the command register the same modules
  and cannot drift. Scaffolded projects get the command and its entry point.
- **`@kelpie/schemas`, `@kelpie/server`** — an `attio` import source. The import
  wizard offers an "Attio CSV pack" that maps an Attio Companies or People CSV
  export onto Kelpie's native columns with no hand mapping. An Attio People row
  links its company by name, and the export carries a job title for almost no
  rows, so a Position forms only where a title is present. Attio Deals and
  Positions still use `custom`.
- **`@kelpie/schemas`, `@kelpie/server`, `@kelpie/ui`** — a People CSV import
  can now drive a Position. A row carrying `company_domain` or `company_name`
  and a `title` upserts the person and a Position on them, matching the company
  by domain first and by name second. An update-mode re-import renames the
  Position in place rather than adding a second one. A new `on_missing_company`
  job option chooses between `skip` (import the person, log a warning) and
  `create` (invent the company). Warnings are a new job field, shown row by
  row in the admin wizard alongside errors. HubSpot and Salesforce contact
  export column names auto-map. Adds migration `0019` for the new columns.
- **`@kelpie/server`, `@kelpie/ui`** — a non-production install now paints a
  thin strip above the shell naming itself, so three installs open side by
  side in one browser (dev, demo, cloud) no longer look identical. A new
  `KelpieConfig.siteName` reads `KELPIE_SITE_NAME`, and `GET /v1/public/config`
  reports the runtime mode and site name. The UI reads it once at boot. The
  strip hides in `production`, and the mode name is the label when `siteName`
  is unset.

### Fixed

- **`@kelpie/server`** — event subscribers in a consumer assembly now get a
  typed `event.data`. Each module augments `KelpieEventMap` through a relative
  `declare module`, which merged inside the monorepo but not for a project that
  installs the package and typechecks against `dist`: `index.d.ts` referenced
  none of the per-module `events.d.ts` files, so the augmentations never loaded
  and every `event.data` fell back to `unknown`. The entry point now references
  each catalog, so `context.events.subscribe('workspace.member.removed', ...)`
  and every other handler read their payload without a cast. No runtime change.

## [0.6.0] - 2026-08-23

### Added

- **`@kelpie/server`** — a named-provider registry for transactional mail.
  Modules call `context.provideEmailSender(name, sender)` to register; the
  assembly's `email.provider` picks one at boot. `'log'` is a built-in the
  runtime always registers, so a bare install boots. Multiple provider
  modules coexist safely; two modules registering the same name fails boot,
  and a config name nothing registered fails boot with the list of available
  names. `context.email` is unchanged for consumer modules — it is a proxy
  the runtime points at whichever provider `email.provider` picked. Provider
  transport is arbitrary: SMTP, a REST API (Resend, Postmark, SES), a log,
  all fit.
- **`@kelpie/server`** — a built-in `smtp-email` core module, part of
  `coreModules`. Registers a `'smtp'` provider that reads `EMAIL_FROM` and
  the `SMTP_*` variables through the module runtime, builds a nodemailer
  transport, and sends transactional mail (invites, password resets,
  verifications) over SMTP. Selected by setting `EMAIL_PROVIDER=smtp`. Ships
  the helpers `createSmtpEmailModule`, `createSmtpEmailSender`, and
  `SMTP_EMAIL_PROVIDER` for assemblies and tests that build their own
  transport.
- **`@kelpie/schemas`, `@kelpie/server`** — a per-module event bus. Every
  module publishes typed events (`people.person.created`,
  `deals.deal.stage_changed`, `workspace.member.joined`, and so on) on a
  shared `KelpieEvent<Name, Data>` envelope. A module declares its
  Zod-validated catalog through `KelpieModule.events`; `registerModules`
  merges every catalog before any module registers and fails boot on a
  duplicate event name. `runtime/events.ts` exposes `subscribe`,
  `subscribePrefix`, `publish`, and `registerCatalog`, and guards against an
  event handler that re-triggers its own event: a depth cap
  (`KELPIE_EVENT_MAX_DEPTH`) plus a repeat check stop the loop rather than
  letting it run until the stack overflows. The webhooks engine now
  subscribes to the whole bus and translates deliverable events into the
  same `record.created` / `record.updated` / `record.deleted` /
  `form.submitted` wire payloads as before; nothing on that wire contract
  changed.
- **`@kelpie/server`** — `runReseal(options)`, `ResealPass`, and
  `RunResealOptions` are now exported. `runReseal` was duplicated between
  `apps/kelpie/src/reseal.ts` and the `create-kelpie` template; both now call
  the shared implementation, which takes an `extraPasses` list so any
  assembly, including the cloud one, can plug in a reseal pass over its own
  sealed columns.
- **`@kelpie/server`** — `defineKelpieConfig()` and `fromEnv()`, the shape a
  `kelpie.config.ts` file now uses to declare the full core config. Every
  leaf is either a literal committed to git or a
  `fromEnv('KEY', schema, default)` marker the deployment fills in;
  `resolveKelpieConfig(config, process.env)` resolves the markers and
  returns the typed `KelpieConfig`. `KelpieConfigInput` also gains an
  optional `env` section, letting `kelpie.config.ts` lock or pass through
  arbitrary module environment keys, and optional `appBaseUrl` /
  `secretEncryption` fields so `APP_BASE_URL` and `SECRET_ENCRYPTION_KEY` can
  live in the config file instead of only in `process.env`. `loadConfig(env)`
  and a module's own `context.config(schema)` read both keep working, so an
  assembly that has not adopted the new file still boots.
- **`@kelpie/schemas`, `@kelpie/server`** — the agent-task resolve response
  and every dispatch payload now carry `base_prompt` alongside the existing
  `prompt`. `prompt` is unchanged: the external-agent-framed text the Copy
  button and existing agent registrations already expect. `base_prompt` is
  the same request without that framing, for a receiver that returns
  structured data for a caller to apply instead of running its own tool
  loop. `ResolvedAgentTask.basePrompt` falls back to `prompt` when parsing an
  older server's response, so a new client still works against a server that
  has not upgraded yet.

### Changed

- **Breaking, `@kelpie/server`** — `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`,
  `SMTP_USER`, and `SMTP_PASSWORD` no longer live in core's environment
  schema and `KelpieConfigInput.email.smtp` is removed. `EMAIL_PROVIDER` stays
  but is now a free-string that names an entry in the runtime's provider
  registry, not a fixed `'log' | 'smtp'` union. `EMAIL_PROVIDER=smtp` still
  works with no extra install because the built-in `smtp-email` core module
  registers it. `createEmailSender` is removed; assemblies no longer build a
  sender themselves — pass `email: { provider, from }` to `registerModules`
  and it resolves.
- **Breaking, `@kelpie/server`** — `ModuleServices.email` is removed. The
  runtime owns the email sender and exposes it as `context.email` on every
  `ModuleContext`. Assemblies drop the `email` field from their `services:`
  object.
- **Breaking, `@kelpie/server`** — `KelpieConfig` replaces the top-level
  `logLevel` field with a `logging: { level, destinations }` sub-tree. The
  logger delegates level filtering and transport fan-out to Winston; the
  JSON line it writes (`time`, `level`, `message` last) is unchanged. Stdout
  stays the only destination today, declared as `{ kind: 'stdout' }`. A
  self-hosted deployment that wants a second destination extends the
  `LoggingDestination` union in `@kelpie/server` and adds a matching entry to
  `logging.destinations` in its `kelpie.config.ts`.
- **Breaking, `@kelpie/server`** — `DOMAIN_EVENT_NAMES`, `DomainEventName`,
  `DomainEvents`, and `StagedObjectType` are removed, along with the legacy
  `subscribe(name, payload)` / `publish(name, payload)` overloads and the
  `envelope:` internal channel prefix. They are replaced by the event bus
  described above; a module or assembly that imported these types moves to
  `subscribe`, `subscribePrefix`, `publish`, `EventBus`, `EventCatalog`, and
  `KelpieEventMap`. Nothing on the public webhook wire payloads changed.

### Notes

- `.env.example` now names, for every variable, either the `kelpie.config.ts`
  field that reads it or the module and schema that does. It also documents
  `WEB_BUNDLE_DIR`, which was previously missing.

## [0.5.2] - 2026-08-17

### Fixed

- **`@kelpie/server`** — the `workspace.access` gate (0.5.1) now exempts
  `DELETE /v1/workspaces/:id`. Without this, a suspended workspace's owner
  got a `403` trying to delete their own workspace, with no way out of it
  until an operator reactivated it first. Every other verb and every
  sub-resource under `/v1/workspaces/:id` stays gated.

## [0.5.1] - 2026-08-17

### Added

- **`@kelpie/server`** — a new `workspace.access` flag capability, checked
  once per request by a blanket `/v1` and `/mcp` middleware. `/v1/auth/*`
  and the workspace-switch endpoint are exempt, so a member can still see
  why they are locked out or switch to a different workspace. No grant
  provider answers this capability in a self-hosted assembly, so
  `EntitlementRegistry`'s open-source default applies and nothing changes
  for anyone without a module that supplies one. Built for the cloud
  assembly's operator module, which can now enforce a real workspace
  suspension instead of only recording one in its own tables.

## [0.5.0] - 2026-08-15

### Changed

- **Breaking, `@kelpie/server` and `@kelpie/schemas`** — the server builds
  every emailed link (verification, password reset, invitation) itself from a
  new required `APP_BASE_URL` variable. The `verify_url_template`,
  `reset_url_template`, and `invite_url_template` request fields are removed
  from the wire schemas, the routes, and the MCP invite tool; sending one now
  answers `422`. Taking the link target from the request let an
  unauthenticated caller point a genuine Kelpie email at their own host,
  which is an account-takeover path. Every deployment must set
  `APP_BASE_URL` before upgrading; boot refuses to start without it.
- **Breaking, `@kelpie/server`** — a public form submit no longer returns the
  upserted person and company ids. A Kelpie id is a ULID whose timestamp let
  an anonymous caller tell a pre-existing contact from a new one. The public
  response carries the submission id and the thank-you copy; the stored
  submission, read over the authenticated API, still holds the record ids.

### Added

- **`@kelpie/server`** — modules can declare routes and middleware on the app
  itself, outside `/v1`: `ModuleContext.appRoute(method, path, handler)` and
  `ModuleContext.appMiddleware(pattern, handler)`. Declarations carry their
  real, full paths; `createApp` applies every declared middleware, then every
  declared route, so a pattern covers matching routes from every module. No
  actor resolution, workspace scoping, or `module.<id>` gate applies: a
  surface declared this way owns its own access rules. Paths at or under
  `/v1`, `/mcp`, or `/healthz` are refused at boot. Built for the cloud
  assembly's operator surface, which lives entirely in its own module.
- **`@kelpie/server`** — `serveWebBundle` takes `apiPrefixes`, extra prefixes
  the SPA fallback must leave to the API, for assemblies whose modules answer
  outside `/v1`.

### Security

- Login attempts are now also budgeted per account, keyed on the normalised
  email, so credential stuffing spread across many IPs is capped for the
  targeted address. A new optional `TRUSTED_PROXY_HOP_COUNT` reads the real
  client IP from `X-Forwarded-For` up to the deployment's trusted hops;
  without it, every caller behind a proxy shared one rate-limit bucket. The
  verify-email confirm and public form embed endpoints are now metered.
- An optional egress guard (`BLOCK_PRIVATE_EGRESS=true`) refuses webhook and
  agent-task deliveries to private, loopback, link-local, and reserved
  addresses, closing the SSRF path from customer-supplied endpoints to
  cloud metadata services and internal hosts. Off by default: a self-hosted
  Kelpie legitimately posts to internal automation. A blocked target records
  a failed delivery rather than crashing, and redirects stay closed.
- The public form routes now honour the `module.forms` entitlement, so a
  workspace that switched the module off no longer accepts submissions or
  serves the embed.
- Cross-module CRM queries carry explicit workspace predicates as defence in
  depth; they previously relied on record-id uniqueness alone.
- The session cookie's `Secure` flag is set outside development, not only in
  production.

### Fixed

- The idempotency middleware no longer resolves an actor on unauthenticated
  auth endpoints: `POST /v1/auth/login` or `/signup` with an
  `Idempotency-Key` header answered `401` before the handler ran.

### Notes

- Between 0.4.1 and this release, main briefly carried an operator-specific
  surface in core (`SUPERUSER_EMAILS`, a superuser guard, a fixed
  `/operator/api` mount). It was reworked into the generic declarations above
  before any release; no published package ever contained it. The cloud
  assembly's `operator` module now owns all of it.

## [0.4.1] - 2026-08-12

### Added

- **`@kelpie/server`** — `EMAIL_PROVIDER=smtp`, backed by `nodemailer`, behind
  the existing `EmailSender` port. `log` was the only option core shipped, so
  a self-hosted install had no way to actually deliver an invite or a
  password reset. `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, and
  `SMTP_PASSWORD` are required only when `EMAIL_PROVIDER=smtp`, matching the
  config layer's no-defaults rule.
- **`create-kelpie`** — the scaffolded `.env` and README document the new
  provider and its variables, and no longer state that Kelpie cannot send
  email at all.

### Notes

- A vendor-managed provider (Resend, Postmark, Mailtrap, SendGrid) needs an
  account core does not manage, so it belongs in a module rather than this
  switch.

## [0.4.0] - 2026-08-12

### Removed

- **`@kelpie/server`, `@kelpie/ui`** — the integration framework is now cloud,
  not core. Integrations need vendor accounts the cloud manages, and a
  self-hosted CRM is not broken without a catalog page listing providers it
  cannot connect to, so core no longer carries the half it had.

  Gone from `@kelpie/server`: the `integration_connections` table, its
  `integrations` module, and the `integrationConnection` id prefix. Gone from
  `@kelpie/ui`: `IntegrationProvider`, `IntegrationCategory`,
  `INTEGRATION_CATEGORIES`, `useIntegrationProviders`, the
  `integrationProvider()` contribution method, and `integrationProviders()` on
  `UiExtensions`.

  Migration `0017` drops the table. Nothing ever wrote to it, in core or
  anywhere else, so no data is lost. A module contributing a provider catalog
  now owns the descriptor type as well, which is where it belonged.

### Fixed

- **`@kelpie/ui`** — the `nav.account` slot rendered nowhere. `Shell.tsx` reads
  `primary` and `admin` and never read `account`, so a module contributing an
  account tab got a page with nothing anywhere pointing at it. `AccountLayout`
  now merges the slot into its tab strip, and core numbers its own three tabs in
  hundreds so a module can land between them. Present since the registry landed.
- **`@kelpie/ui`** — a module route under `account/` now renders inside
  `AccountLayout` rather than as a sibling of it, so it keeps the account tab
  strip instead of losing it the moment its own tab is clicked. Routes outside
  that prefix mount under the shell exactly as before.
- **`@kelpie/ui`** — the shell's sidebar and the account tab strip now share one
  rule for hiding the nav items of a disabled module, `useVisibleNavItems`. The
  filter previously lived in `Shell.tsx` alone, so the new account tabs would
  have kept showing a module the workspace had switched off, leading to a page
  that answers `403`.

## [0.3.1] - 2026-08-11

### Changed

- **`@kelpie/server`, `@kelpie/ui`** — optional properties that accept
  `undefined` now say so, as `prop?: T | undefined`. This affects
  `ModuleRuntimeOptions`, `UpdateWorkspaceInput`, the UI's list filter types, and
  the shared component props. Passing `undefined` where the value was previously
  only allowed to be absent now compiles, which is what an assembly building
  options from `readModuleConfigFile` was already doing. Nothing narrows, so no
  existing call breaks.

### Fixed

- **`create-kelpie`** — a scaffolded project failed its own `npm run typecheck`.
  The generated `tsconfig.server.json` sets `exactOptionalPropertyTypes`, under
  which passing `moduleConfig: undefined` is not the same as omitting the key.
  Present since `0.2.0`.
- **`create-kelpie`** — a scaffolded `vite build` demanded `API_PORT`, which only
  the dev server's proxy uses. Any build without a `.env` beside it failed, which
  is every container build, since the image leaves `.env` out. Present since
  `0.2.0`.

## [0.3.0] - 2026-08-11

### Added

- **`@kelpie/server`** — `serveWebBundle(app, { directory })`, which serves a
  built web bundle from the same origin as the API. Nothing did this before:
  `createApp` answers `/v1`, `/v1/public`, `/mcp` and `/healthz` and serves no
  pages, so a deployed assembly answered API calls and showed a blank page to
  every browser. The Vite dev server was hiding it, because it builds the pages
  and proxies the API in one tool, and only the first of those two jobs is
  development-only.
- **`@kelpie/server`** — `WEB_BUNDLE_DIR`, optional. Set it to the built bundle
  and one process serves the pages and the API. Leave it unset in development.
  Boot fails when it names a directory holding no `index.html`, so a deployment
  whose build did not run stops rather than serving invisible pages.
- **`create-kelpie`** — the generated entry point calls `serveWebBundle`, and
  the generated README has a Deploying section covering the production build and
  `--no-migrate` for more than one instance.

### Notes

- Upgrading is `npm update`. Nothing changes for an assembly that does not set
  `WEB_BUNDLE_DIR`, which includes every development setup.
- A deep link such as `/people/per_01J…` answers with `index.html`, because the
  app decides what to draw from the address. Unknown paths under `/v1`, `/mcp`
  and `/healthz` are left to the API, so a misspelled endpoint is still a JSON
  error rather than a web page with a 200.
- `@hono/node-server` is now a dependency of `@kelpie/server` rather than only
  of the assemblies. It supplies the static file middleware.
- `npm run verify:packaging` gained a fifth check: it restarts the scaffolded
  service with no dev server in front of it and asserts the API serves what it
  built. The four checks before it all passed while this was broken.

## [0.2.0] - 2026-08-10

### Added

- **`create-kelpie`** — `npm create kelpie@latest` scaffolds a self-hosted
  install: two module lists, two entry points, a Vite config, and a `.env` with
  an encryption key generated for that project. `@kelpie/server` and
  `@kelpie/ui` arrive as ordinary dependencies, so there is nothing to clone and
  upgrading is `npm update`. Prompts for what it cannot infer, and takes flags
  for every answer so it runs unattended.

### Notes

- Upgrading from `0.1.0` is `npm update`. There are no API changes in the three
  core packages; this release exists to publish the scaffolder alongside them.
- `0.1.1` was tagged in the repository and never published, so npm goes from
  `0.1.0` straight to `0.2.0`.

## [0.1.1] - 2026-08-10

Tagged, never published. No code differences from `0.1.0`. It was cut on a
mistaken reading of a `403 You cannot publish over the previously published
versions: 0.1.0`, which means the version was already published rather than that
it needed replacing.

## [0.1.0] - 2026-08-10

First public release.

### Added

- **`@kelpie/schemas`** — the wire contract for `/v1` as Zod schemas. One definition of what the API sends and accepts, shared by the service, the UI, and any agent decoding a response. Depends on Zod and nothing else.
- **`@kelpie/server`** — the service as a library. Module runtime, typed event bus, entitlements, and the core CRM modules: people, companies, positions, notes, activities, deals, opportunities, partnerships, raises, hiring, plans, decisions, handbook, search, dashboard, forms, import and export, agent tasks, webhooks, integrations, auth, API keys, and workspace administration. Ships its own migrations and applies them per module at boot.
- **`@kelpie/server/testing`** — the harness the core suite uses: app factory, database helpers, workspace fixtures, and a typed request client, so a module's tests can use the same tools.
- **`@kelpie/ui`** — React 19 components, pages, typed API client, and the extension registry an assembly composes modules through. Talks to the same public API agents use.
- MCP over Streamable HTTP on the same service, exposing the REST surface as tools.
- A packaging check, `npm run verify:packaging`, that installs the built tarballs outside the workspace and exercises them. In-workspace resolution always succeeds, so nothing else catches a broken package.

### Notes

- Requires Node 24 or newer and Postgres.
- `react` and `react-dom` are peer dependencies of `@kelpie/ui`.
- The packages export their TypeScript source under a `kelpie-source` condition and their compiled JavaScript under the default one. Consumers get JavaScript; the condition exists so the repository can develop without a build step. It is not part of the public contract.

[0.6.0]: https://github.com/velvet-tiger/kelpie/releases/tag/v0.6.0
[0.4.1]: https://github.com/velvet-tiger/kelpie/releases/tag/v0.4.1
[0.4.0]: https://github.com/velvet-tiger/kelpie/releases/tag/v0.4.0
[0.3.1]: https://github.com/velvet-tiger/kelpie/releases/tag/v0.3.1
[0.3.0]: https://github.com/velvet-tiger/kelpie/releases/tag/v0.3.0
[0.2.0]: https://github.com/velvet-tiger/kelpie/releases/tag/v0.2.0
[0.1.1]: https://github.com/velvet-tiger/kelpie/releases/tag/v0.1.1
[0.1.0]: https://github.com/velvet-tiger/kelpie/releases/tag/v0.1.0
