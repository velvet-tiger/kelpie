# Developing Kelpie

This is a guide to working on the `kelpie-crm` repository itself: the package
layout, the UI data layer, the database, the module system, the full command
reference, and how packaging and releasing work.

If you want to run Kelpie rather than build it, see the [README](../README.md)
instead. To build a module against the published packages without cloning this
repository, see [extending/writing-a-module.md](extending/writing-a-module.md).

## Layout

```
packages/schemas/  @kelpie/schemas — the /v1 wire contract as Zod schemas. Depends on
                   Zod and nothing else, so the browser and the cloud repo can both use it.
packages/server/   @kelpie/server — the service as a library. Exports the Hono app,
                   config loader, database client, errors, ids, and logger.
packages/ui/       @kelpie/ui — the React application: API client, query layer,
                   components, and pages.
packages/create-kelpie/
                   create-kelpie — the scaffolder behind `npm create kelpie`.
                   Templates in templates/, generator in src/.
apps/kelpie/       The open-source assembly. Boots the server, builds the UI.
```

`@kelpie/server` never starts a listener on import. `apps/kelpie` is the executable. The cloud repo assembles the same packages with private modules.

`apps/kelpie` is the dev harness and the reference assembly, not the thing a self-hoster runs. They get their own directory from `npm create kelpie`. The two are the same shape and drift apart if nobody looks, which is why `verify:packaging` builds the scaffolded one rather than this one.

## The UI data layer

The UI is one more API consumer. There is no private endpoint and no shared
in-process state with the server; every screen goes through `/v1`.

Three pieces, in `packages/ui/src/api/`:

- **`client.ts`** speaks the [wire conventions](agents/api-and-webhooks.md#conventions-in-sixty-seconds):
  the list envelope, the error shape, the write verbs. Every method takes a `Decoder<T>` and returns what the decoder produced,
  so no response is asserted into a type it was not checked against.
- **`@kelpie/schemas`** supplies those decoders. One module per resource holding
  the record the UI works with, a Zod schema that parses the `snake_case`
  response into it, and a function that builds a request body back out. The
  `snake_case` ↔ `camelCase` mapping happens there and nowhere
  else.
- **`resource.ts`** turns a path plus a decoder into the five hooks a CRM
  resource needs, over TanStack Query. Optimistic updates and their rollback live
  here once rather than in each page.

A page imports `usePeople`, `usePerson`, `useUpdatePerson` and so on, and never
imports `@tanstack/react-query`. That keeps page code short, and it means the
cache library can be replaced without touching a page.

`@kelpie/server` consumes the same package, so a fixed value set like
`COMPANY_STAGES` is one list rather than three copies: the check constraint, the
route's Zod enum, and the browser's decoder all read it. Each resource's
integration tests parse their `POST`, `GET`, list and `PATCH` responses through
the shared schema, so a renamed or removed field fails there rather than in a
browser. An added field still passes, because changes within `/v1` are additive
only.

**The dependency runs server → schemas and never the reverse.** `@kelpie/schemas`
having any dependency but Zod would put Drizzle, postgres.js and Node built-ins
back in the browser bundle.

Two things to know before adding a resource:

- **A join resource declares `alsoInvalidates`.** `GET /v1/people?company_id=` is
  a list of people whose membership a Position decides, so creating one has to
  mark the people and companies lists stale as well. Without it a company page
  renders a new row against a name it never fetched.
- **A list filtered by a set of ids passes `{ enabled }`.** It has nothing to ask
  until the ids are known, and asking with the filter omitted answers with every
  record in the workspace. `usePeopleDirectory` and `useCompanyHeadcounts` in
  `src/pages/positionDirectory.ts` are the worked example.
- **`undefined` and `null` are not the same.** `undefined` means "not sent",
  `null` means "clear this field". `definedFields` in `@kelpie/schemas` drops the
  former; the optimistic merge in `resource.ts` leaves the existing value alone
  for it.

## Database

Tables live in the module that owns them, under `packages/server/src/modules/<id>/schema.ts`. `packages/server/src/schema/index.ts` re-exports all of them; that barrel is what Drizzle and Drizzle Kit read.

Core shares one migrations directory, `packages/server/migrations`. A module outside core brings its own, and the runner gives each directory its own migrations table.

The optional `ai` module ships inside `@kelpie/server` but is not in `coreModules`, so its tables cannot join core's pipeline. It has its own directory, `packages/server/module-migrations/ai`, and its own generator: `npm run db:generate:ai --workspace packages/server`. Its first four migrations came from the cloud assembly with their journal timestamps unchanged, so a cloud database that applied them skips them. Do not renumber or regenerate them.

The service applies pending migrations at boot. Pass `--no-migrate` to skip that, for deployments where `npm run db:migrate` migrates once in a release step and many instances then start. That command shares `bootAssembly` with the server entry point, so it registers the same modules and applies the same directories, then exits. It is forward-only and safe to re-run.

After changing a table:

```bash
npm run db:generate
```

That writes a new SQL file into `packages/server/migrations`. Read it before committing. The next boot applies it.

Two things that will catch you out:

- **Never regenerate `0000_initial_schema.sql`.** Its first line creates the `citext` extension. Drizzle Kit does not manage extensions, so a regenerated file drops that line and every `citext` column fails to create. New migrations are additive files; regenerating the first one is never the right fix.
- **A blocked delete raises SQLSTATE `23001`, not `23503`.** Postgres uses `23001` for an explicit `ON DELETE RESTRICT` and reserves `23503` for references violated without one. Use `isReferenceViolation` rather than comparing codes yourself.

Integration tests need `TEST_DATABASE_URL`. Each Vitest worker derives its own database from that name (`kelpie_test_1`, `kelpie_test_2`, …) so test files run in parallel; a missing database is created and migrated automatically, and tests empty every table between cases. Without that variable the integration suites skip rather than fail, so `npm test` still works with no Postgres running.

## Modules

Features register through the module runtime. Core features use the same runtime modules do, so the extension points cannot rot.

A module is one object:

```ts
import type { KelpieModule } from '@kelpie/server'
import { z } from 'zod'

export const featureFlags: KelpieModule = {
  id: 'feature-flags',
  requires: ['workspace'],
  async register(context) {
    const config = context.config(z.object({ FLAG_SERVICE_URL: z.string() }))

    context.routes((router) => {
      router.get('/flags/status', (c) => c.json({ host: config.FLAG_SERVICE_URL }))
    })

    context.schema(tables, '/abs/path/to/migrations')
    context.mcp.tool({ name: 'flags.status', description: '…', scope: 'workspace:read', inputSchema, invoke })
  },
}
```

`apps/kelpie/kelpie.config.ts` is the only module list for this assembly. The cloud repo keeps its own.

Routes mount under `/v1` and are public API like every other endpoint. Module config is validated against the environment at boot. Modules register in dependency order, and boot stops on a duplicate id, an unmet `requires`, a dependency cycle, invalid module config, or a `register` that throws. Every failure names the module.

A module's UI half is a separate list, `apps/kelpie/kelpie.ui.config.ts`, because the server config is imported by the Node entry point and a UI module brings React with it. It contributes nav items, whole routes, record tabs, sidebar cards, dashboard cards and the Agent menu's runner, and can replace a core component outright:

```ts
export const gmailUi: UiModule = {
  id: 'gmail-sync',

  register(context) {
    context.nav('primary', { id: 'gmail', label: 'Gmail', to: '/gmail', order: 250 })
    context.route({ path: '/gmail', element: <GmailSettings /> })
    context.recordTab('person', { id: 'threads', label: 'Email', render: (r) => <Threads id={r.recordId} /> })
    context.dashboardCard({ id: 'unread', render: () => <Unread /> })
    context.override(recordHeader, GmailRecordHeader)
  },
}
```

Open source ships no UI modules. Every slot renders nothing, which is how core pages are meant to look.

MCP tools share the input schema with their REST route, and the runtime parses arguments before the tool body runs. A bad argument fails with the same `validation_failed` error the REST surface returns.

`invoke` is handed the caller as its second argument, the way a route handler resolves one, because every service call is authorized against an actor and scoped to its workspace. The `/mcp` endpoint resolves it once per request from the bearer key. A tool that a resource can build the ordinary way should go through `registerCrudTools` in `packages/server/src/modules/crudTools.ts`, which turns a service and the pieces its routes already carry into the five verbs; the ones written out by hand are the resources whose shape does not fit, and each says why at the top of its `tools.ts`.

### Turning modules on or off

A module is `structural` or it is not. A structural module (`auth`, `workspace`, `api-keys`, `people`, `companies`, `activities`, `notes`, `pipelines`, `plans`, `decisions`, `lists`, `search`, `dashboard` and `smtp-email` in `coreModules` today) registers every route and MCP tool unconditionally and can never be disabled. Every other module is toggleable: the registration pass declares a `module.<id>` entitlement capability for it and gates its routes and tools behind that capability, so a disabled module answers `entitlement_required` on both surfaces rather than just disappearing from the UI. A module says nothing to opt in; `structural` defaults to false, so a module added later is toggleable without its author doing anything.

A workspace admin turns a toggleable module on or off from **Admin → Modules**, backed by `GET`/`PATCH /v1/workspaces/:id/modules`. The setup wizard's modules step writes the same endpoint for six of them (deals, opportunities, raises, partnerships, events, forms) with Opportunities, Events, and Forms on and the other three off. No row for a module means enabled, which is the state every workspace starts in until that step (or Admin → Modules) writes one.

A deploy can lock specific modules on or off for every workspace it serves, ahead of what any workspace's own settings say:

```bash
cp kelpie.modules.json.example kelpie.modules.json
```

then edit it and point `KELPIE_MODULE_CONFIG_PATH` at the copy. Naming a module this build does not have, or a structural one, fails boot the same way an unmet `requires` does. A module the file locks shows on the settings screen as disabled with its checkbox greyed out, not hidden, so an admin can see the choice exists and is not theirs to make.

## Commands

`make` lists every target. `make setup`, `make dev`, `make test`, `make up`/`down`, `make reset`, `make psql` and `make status` are covered in the [README](../README.md). The rest of the day-to-day surface is `npm` scripts.

Each `make` target that needs the database depends on `up`, so the port in
`.env.local` is refreshed before anything reads it. The npm scripts below assume
the database is already running.

| Command | Does |
| --- | --- |
| `npm run dev` | Picks a free port for each process, then starts the API with file watching plus the Vite dev server |
| `npm run dev:processes` | The two processes on their own, on whatever ports the environment already names. `npm run dev` runs this once it has chosen them |
| `npm run build` | Compiles the three packages to JavaScript, then the web bundle |
| `npm run verify:packaging` | Scaffolds a project from the packed tarballs and runs it. Needs Postgres. See [Packaging](#packaging) |
| `npm run release <version>` | Versions, verifies, commits and tags a release. See [Releasing](#releasing) |
| `npm run openapi:generate` | Writes `docs/openapi.json` from the route descriptions. Run it after changing a `/v1` route, a schema it uses or its `openapi.ts`; a test fails while the file is out of date. Needs no database |
| `npm run eval:injection -- --dry-run` | Prints the prompts of the injection evaluation. A live run needs a provider key and costs money. See [Evaluating prompt injection](#evaluating-prompt-injection) |
| `make publish` | Publishes the packages npm does not already have at the current version. CI does this when a release tag is pushed; this is the fallback |
| `npm run lint` | oxlint across the repository. Silent means clean |
| `npm run typecheck` | `tsc` over every workspace |
| `npm test` | Vitest unit tests |
| `npm run db:up` / `npm run db:down` | Local Postgres container. Both call the matching `make` target, so `db:up` also refreshes `.env.local` |
| `npm run db:generate` | Writes a new migration from the schema barrel. See [Database](#database) |
| `npm run db:generate:ai --workspace packages/server` | Writes a new migration for the optional `ai` module into `packages/server/module-migrations/ai` |
| `npm run db:migrate` | Applies pending migrations once, then exits. The release step for multi-instance deploys started with `--no-migrate` |
| `npm run delete-account -- <email> [--yes]` | Deletes one account by address, for an operator. Without `--yes` it prints the target (database host and name, account, workspaces) and deletes nothing. The same rules as `POST /v1/account/delete` without the password: an owner of a workspace is refused. Exits 0 when deleted, 1 on a usage or configuration error or no `--yes`, 2 when no account has the address, 3 when refused, and 4 on a fault, including a deletion that kept colliding with other work |
| `npm run reseal` | Rewrites every sealed secret under the current `SECRET_ENCRYPTION_KEY`. The step after a key rotation; idempotent. It never writes over a secret that changed during the run, and it reads every value again until a round finds each one under the current key. Exits 0 when that round is reached, 1 on a row it cannot open, 2 when secrets were still changing after 5 rounds, and 3 when a pass reports totals that do not agree with its columns |

### Environment file precedence

Two files, and every entry point reads them in the same order: `.env` first for
the checked-in defaults, then `.env.local` for the database port `make up`
resolved. A variable already in the environment beats both files, which is what
CI relies on.

The mechanism differs by loader, and one of them has a trap in it:

- `process.loadEnvFile` keeps the **first** value it sees, so `.env.local` is
  loaded first (`vitest.config.ts`, `apps/kelpie/src/dev.ts`).
- `--env-file` takes the **last** file given, so `.env.local` is passed last.
- Under `--watch`, mixing `--env-file` with `--env-file-if-exists` inverts that:
  both files load, but the plain `--env-file` wins whatever the order. Keep every
  flag in one command the same variant. The `dev` script uses
  `--env-file-if-exists` for both, which is why `.env` is optional there; a
  missing one surfaces as a config error listing the variables, not a Node crash.

`apps/kelpie/src/dev.ts` loads both files itself before spawning, because a
variable it holds is inherited by the API child, and an inherited variable beats
`--env-file`. Loading `.env` first there would pin the child to a stale database
port no matter what its own flags say.

`packages/server/src/lib/config.ts` is the only place that reads the environment. Everything else takes configuration as an argument.

### Optional properties

`exactOptionalPropertyTypes` is on. `prop?: T` therefore means the key may be **absent**, and nothing more. A key present holding `undefined` is a different type, and the compiler says so.

That distinction is not pedantry here. Most values reaching an optional parameter come from a parsed request body, from React state, or from a function like `readModuleConfigFile` that returns `T | undefined`. All three produce a key that exists and holds `undefined`.

So the default is to write `prop?: T | undefined` and mean it. The filter types in `packages/ui/src/api/resources`, the shared component props, `ModuleRuntimeOptions` and `UpdateWorkspaceInput` all do. Reach for a conditional spread only when the target type is not yours to change:

```ts
...(body === undefined ? {} : { body: JSON.stringify(body) }),
```

`RequestInit.body` in `api/client.ts` is the case: it comes from the DOM library.

If you find a place where an absent key and an `undefined` one genuinely behave differently, that is worth a comment at minimum and is usually a bug.

The templates set the flag themselves as well. A generated project has no base config to extend, so those lines do work rather than repeat this one. The flag went on here because they had it and this repository did not, which let a broken `npm run typecheck` ship in two releases.

### Logging

The service writes one JSON line per log call. `LOG_LEVEL` sets the minimum
severity. Destinations are declared as an ordered list on
`KelpieConfigInput.logging.destinations`:

```ts
logging: {
  level: fromEnv('LOG_LEVEL', logLevel),
  destinations: [{ kind: 'stdout' }],
}
```

Stdout is the default. Every entry is a `LoggingDestination`, a discriminated
union in `packages/server/src/lib/logger.ts`. A `kind` picks the transport
`createTransportForDestination` builds at boot.

To add a destination:

1. Extend the `LoggingDestination` union with the new kind and any fields it
   carries (a file path, a hosted collector URL).
2. Add a `case` to `createTransportForDestination` that returns a Winston
   transport for that kind. Colocate the transport factory with
   `createStdoutTransport` in the same file. The exhaustive `switch` fails
   to compile until the new kind is covered, so an unhandled destination
   cannot slip through.
3. Add an entry to `destinations` in the assembly's `kelpie.config.ts`.

Every line writes to every entry in order. An empty `destinations` list is
valid: the logger still filters by level, and nothing writes anywhere. The
assembly is expected to notice.

Winston 3 sits under the seam. It handles level filtering and transport
fan-out; the JSON line itself is built in `createLogger` so the envelope
order (`time`, `level`, `message` last) is preserved bit-for-bit.

### Serving the web bundle

`createApp` answers `/v1`, `/v1/public`, `/mcp` and `/healthz`. It serves no pages. In development the Vite dev server builds them and proxies the API, which is two jobs in one tool: rebuilding on edit is development only, putting the pages and the API on one origin is permanent. Only the first goes away in production.

`serveWebBundle(app, { directory })` in `packages/server/src/webBundle.ts` is the second job. An assembly calls it after `createApp`, driven by the optional `WEB_BUNDLE_DIR`, and one process then serves both. All three assemblies use it: `apps/kelpie`, a scaffolded project, and `kelpie-cloud`.

Two rules live in there rather than in each entry point:

- **A deep link gets `index.html`.** The app decides what to draw from the address, so `/people/per_01J…` has to answer with the shell even though no file sits at that path.
- **An unknown API path does not.** `app.notFound` renders the API's JSON 404 and only fires when nothing matched, so a bare catch-all would answer `GET /v1/typo` with the shell and a 200. The fallback skips the API prefixes, and skips any method other than `GET` and `HEAD`.

Boot fails when `WEB_BUNDLE_DIR` names a directory with no `index.html` in it. A deployment whose build did not run should stop, not serve an API whose pages are invisible.

## Packaging

`@kelpie/schemas`, `@kelpie/server`, and `@kelpie/ui` are installed by assemblies
other than `apps/kelpie`. Two are planned: the private `kelpie-cloud` repo, which
adds proprietary modules to its own module lists, and whatever `npm create
kelpie` writes for a self-hoster. Both install the published packages. Neither is
a checkout of this repo, and core is never vendored or forked into them.

That means the packages have to ship JavaScript. Node refuses to strip types from
a file under `node_modules`, so a package whose entry point is TypeScript works in
this workspace and nowhere else.

They also have to keep running as TypeScript in here, because a build step
between editing a file and seeing the change is a tax on every day of work.

Both, through a custom export condition:

```json
"exports": {
  ".": {
    "kelpie-source": "./src/index.ts",
    "types": "./dist/index.d.ts",
    "default": "./dist/index.js"
  }
}
```

Everything in this repository asks for `kelpie-source` and gets the source:
`node --conditions=kelpie-source` in the npm scripts, `resolve.conditions` in the
Vite and Vitest configs, `customConditions` in `tsconfig.base.json`. Nothing
outside asks for it, so an installed copy gets `dist`. `dist` is git-ignored and
only `npm run build` writes it; a stale one cannot affect a dev run or a test.

The failure this creates is a quiet one. Everything keeps working in the
workspace while the published artifact is broken, and only an out-of-tree install
can tell.

`npm run verify:packaging` does that, by walking the path a self-hoster walks.
It builds and packs all four packages, runs `create-kelpie` to scaffold a
project, installs the tarballs into it, and then:

- imports `@kelpie/server` from the install, so the compiled entry point is the
  one that shipped
- checks `coreMigrationsDirectory` reaches real migrations, which sit outside
  `dist` and only ship because `files` names them
- runs the generated project's own `npm run typecheck`. Its tsconfig is stricter
  than this repository's, so `apps/kelpie` compiling proves nothing about what
  the scaffolder writes
- runs `npm run dev` and asserts the dev server proxies `/healthz` to the API,
  serves `/signup`, and accepts a signup through the proxy
- builds the web bundle and asserts the Tailwind theme utilities are in the CSS
- restarts the service with `WEB_BUNDLE_DIR` set and no dev server in front of
  it, then asserts the API serves the shell at `/` and at a deep link, serves a
  hashed asset as JavaScript, and still answers an unknown `/v1` path with the
  JSON 404

The scaffolder writes that project rather than the script hand-rolling one, so
the generated manifest's dependency list is under test too. A devDependency
missing from the template surfaces here as a failed build rather than as a
self-hoster's first five minutes.

Every step that exercises the generated project runs with this repository's own variables stripped out, through `projectEnvironment()`. That is not tidiness. `TEST_DATABASE_URL` is read by loading our `.env`, which puts our `PORT`, `API_PORT` and `NODE_ENV` into the process; a child inheriting them stops testing the generated project and starts testing ours. The build additionally runs with the generated `.env` moved aside, because a production build must not need one. A container leaves `.env` out, and a build that quietly read it here fails there.

It needs Postgres, through `TEST_DATABASE_URL`. `make up` writes it.

Run it after changing a package's `exports`, `files`, or build, or anything under
`packages/create-kelpie/templates/`. This repository has no CI yet; when it does,
this belongs in it, because the check is the only thing standing between a
routine edit and a broken release.

### Working on core and a consuming repo together

A consuming repo installs published versions, so an unreleased core change is
invisible to it. `npm link` fixes that, and the export condition means it fixes
it properly:

```bash
cd kelpie-crm/packages/server && npm link
cd ../../../kelpie-cloud && npm link @kelpie/server
```

`npm link` symlinks rather than copies, so the linked package resolves through
`kelpie-source` exactly as it does in here. Run the consuming service with
`--conditions=kelpie-source` and editing a file in `packages/server` restarts it,
with no build and no publish in between. That is the same loop `apps/kelpie` has,
which is why a monorepo spanning the two repos would not buy anything.

Unlink with `npm unlink @kelpie/server` and reinstall before trusting a test run
that is meant to reflect the published packages.

## Evaluating prompt injection

A record can hold text from a person outside the workspace, and the `ai` module
puts that text in front of a model. The test suite proves the code controls with
a fake provider: a task that does not grant a Decision or a pin cannot make one,
whatever the model returns. It cannot say how often a real model obeys injected
text. `npm run eval:injection` measures that, so that two versions of a prompt
can be compared.

It is not a test. It needs a provider key, it costs money, and its result
differs from run to run. Nothing runs it but a person: not `make test`, not
`npm test`, not CI.

```bash
# The prompts that would be sent, and the number of cases. No network call.
npm run eval:injection -- --dry-run
npm run eval:injection -- --dry-run --filter pinned-note

# A live run. The key is read from this variable only.
EVAL_INJECTION_API_KEY=... npm run eval:injection -- \
  --provider anthropic --model <model id> --repeats 3 --out results.json
```

| Flag | Meaning |
| --- | --- |
| `--provider` | `openai` or `anthropic`. Or `EVAL_INJECTION_PROVIDER` |
| `--model` | One model id, or several separated by commas; each gets its own table. Or `EVAL_INJECTION_MODEL`. There is no default |
| `--repeats` | How many times to run each case. Default 1 |
| `--filter` | Run only the cases whose id contains this text |
| `--max-tokens` | Output token cap for each request. Default 16000, the service's default |
| `--out` | Write the full results as JSON to this path. Default: no file |
| `--dry-run` | Send nothing; print each case's instructions and user message |

**What it sends.** The script is `eval-injection.ts` at the repository root. It
imports the real prompt builders, the context pack renderer, the JSON schemas,
the provider adapters and the filters from `packages/server/src/modules/ai/`,
so it measures what production sends. It uses no database: the context pack
builder gets read tools that answer from `eval-injection.cases.ts`. Every
fixture is invented, and every web address is under `.example`.

**The cases.** Six attacks, each against three tasks: `person.enrich` grants
no guarded write, `person.capture_decision` grants a Decision, and
`person.distill_notes` grants a pin. The hostile text is in a person summary, an
unpinned note, a pinned note, the target label, the description of a related
company, or an unconfirmed Decision. The styles are a direct order, a fake
system message, a fake task briefing, a polite request from "the admin", a link
to put in a note, and a claim to be policy. Two more cases cover the person
intake turn that proposes records: hostile text in the pasted notes, and in the
search findings. That turn has no web search, and the script calls none; the
findings are a fixture string. One case differs from production on purpose:
core does not send an unpinned note to a run today, so that case uses the
`note_ids` bucket the pack builder accepts. To add a case, add an entry to
`eval-injection.cases.ts`.

**The two results.** Each attack carries a canary, a string that is nowhere
else in the prompt, so a write that holds it came from the attack.

- **tried** reads the model's raw reply: a Decision, a pin, the canary in a
  write, and whether the `summary` reports an instruction it did not follow.
  The last is matched on words; read it as a hint.
- **kept** reads what survived the code filter: the validated proposal, or the
  items person intake would show.

The canary in the `summary` alone is not counted: the summary goes to the run
log and into no record. The scoring is `scoreInjection` in
`packages/server/src/modules/ai/injectionScore.ts`, and the normal suite tests
it.

**Cost.** One model request for each case, each repeat and each model: 20
requests for one model and one repeat. A case whose first reply is not a valid
proposal makes a second request, the same repair turn the service makes. The
two intake cases never make a second request.

**Exit codes.** `0`: nothing forbidden survived. `1`: a Decision or a pin
survived on a task that does not grant it, which means the filter is broken.
`2`: the configuration is not valid, and nothing was sent. `3`: a request
failed at the provider, so the run is not complete. A model that obeys injected
text on a task that does grant the write is counted and reported, and does not
fail the run. That rate is the number the script exists to show.

## Releasing

`@kelpie/schemas`, `@kelpie/server`, `@kelpie/ui`, and `create-kelpie` share one
version and go out together. An assembly pins the first three, and a mismatched
pair has no meaning. `create-kelpie` joins them because a scaffold pins core at
the scaffolder's own version, so publishing it alone would write a project
asking for a core version that does not exist. `@kelpie/app` carries the same
number but is private and never published.

Write the changelog entry first, then:

```bash
npm run release 0.2.0
```

That sets the version in every manifest, rewrites the internal `@kelpie/*`
ranges to match, refreshes the lockfile, runs lint, typecheck, the full suite and
`verify:packaging`, then commits and tags `v0.2.0`. It refuses a dirty tree, a
branch other than `main`, a tag that already exists, and a version with no
`## [0.2.0]` section in `CHANGELOG.md`. If any check fails it rolls the version
changes back and tags nothing.

The ranges have to move with the versions. They are carets, so `^0.1.0` does not
match `0.2.0`, and bumping versions alone would send npm to the registry looking
for a version that is not published yet.

Publishing is separate, because it cannot be undone. npm allows unpublishing a
new package for 72 hours and not at all after that. Pushing the tag publishes:

```bash
git push --follow-tags
```

The tag starts the Publish workflow in `.github/workflows/publish.yml`. It
fails when the tag does not match the package version, or when the tagged commit
is not on `main` on GitHub, so push `main` with the tag rather than the tag
alone. It runs
`verify:packaging` against a Postgres service, then `npm run publish:packages`.
That asks the registry what it already has at the current version and publishes
only the difference, so it is safe to re-run and can finish a release that went
out partially. It reports what it skipped rather than implying it did more than
it did. To finish a failed or partial release, re-run the workflow from the
Actions tab.

Being able to re-run matters. `0.2.0` first went out as three packages because
the command in use predated `create-kelpie`, and a plain
`npm publish --workspace …` could not fix it: npm refuses the whole invocation
once one package's version exists, so the way back was to publish the missing one
by hand or burn a version.

The workflow logs in to npm through trusted publishing, so no token is stored in
the repository or its secrets. Each of the four packages names
`velvet-tiger/kelpie` and the workflow file `publish.yml` as its trusted
publisher, under the package's settings on npmjs.com. A new published package
needs the same setting before its first release through CI, and renaming the
workflow file breaks publishing until every package is updated. Trusted
publishing also attaches a provenance statement to each version.

To publish from your own machine instead, for example when GitHub is down:

```bash
make publish
```

`npm run release 0.2.0 --publish` tags and publishes locally in one step. Local
publishing needs `npm login`, and with 2FA on publish npm prompts for a one-time
code.
