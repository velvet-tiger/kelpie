# __PROJECT_NAME__

A self-hosted [Kelpie](https://github.com/velvet-tiger/kelpie) install.

These files are yours. Kelpie itself arrives as `@kelpie/server` and
`@kelpie/ui` in `node_modules`; what is checked in here is the assembly that
composes them: which modules are on, and how the service starts.

Full documentation, including production deployment and the complete
configuration reference, lives at
<https://github.com/velvet-tiger/kelpie/tree/main/docs>.

## Running it

```bash
npm install
```

Then start Postgres, if you took the `docker-compose.yml`:

```bash
docker compose up --detach --wait
```

Then:

```bash
npm run dev
```

The API listens on the `PORT` in `.env` and the UI on `WEB_PORT`. The UI proxies
API calls, so your browser only talks to one address.

Confirm it is up:

```bash
curl -s http://localhost:__WEB_PORT__/healthz
```

You should see `{"status":"ok","database":"up"}`. A `"status":"degraded"`
response means Postgres is not reachable.

Then open <http://localhost:__WEB_PORT__/signup> and create an account.
Passwords need at least 12 characters. Signup names your workspace, invites your
team, and leaves you on People with a starter handbook in place.

This install picks its transactional-mail sender through `EMAIL_PROVIDER` in
`.env`. Out of the box it is `log`, which writes invitation and password-reset
messages to the API's log instead of sending them; copy the link from there
to follow either flow locally. That is for development: with
`NODE_ENV=production` the `log` provider writes no message body, and the
service warns at boot that no email is sent. Set `EMAIL_PROVIDER=smtp` and fill in the
`SMTP_*` variables below to send them over SMTP through the built-in
`smtp-email` core module (no install needed). Other provider modules
(Resend, Postmark, …) register their own name; install one, add it to
`kelpie.config.ts`'s `modules:`, and set `EMAIL_PROVIDER` to that name to
use it instead.

## Adding a module

`kelpie.config.ts` is the server module list and `kelpie.ui.config.ts` is the UI
one. Install a module, add it to the relevant array, restart. Boot fails loudly
on an unknown id or an unmet dependency rather than starting without it.

## Configuration

Everything below is required unless marked optional or conditional on another
variable's value. A missing or invalid value stops the service at boot and
lists every problem at once. The full reference — including reverse-proxy,
egress, module-locking, and per-account login-limit settings — is
[docs/self-hosting/configuration.md](https://github.com/velvet-tiger/kelpie/blob/main/docs/self-hosting/configuration.md).

| Variable | Values |
| --- | --- |
| `NODE_ENV` | `development`, `test`, or `production` |
| `PORT` | The API's listen port. Bound exactly; the service fails if it is taken |
| `API_PORT` | The same number again, for the dev server's proxy |
| `WEB_PORT` | The Vite dev server's port. Development only |
| `DATABASE_URL` | A `postgres://` or `postgresql://` connection string |
| `DATABASE_POOL_MAX` | Optional, default 10. The most connections one process opens for its queries |
| `DATABASE_IDLE_TIMEOUT_SECONDS` | Optional, default 30. Seconds an idle query connection stays open |
| `JOBS_POOL_MAX` | Optional, default 10. The most connections one process opens for the job queue. Lower both pool sizes on a small managed database, so every process of a deploy fits under its connection limit |
| `POSTGRES_PASSWORD` | Only with `docker-compose.yml`. Docker Compose reads it for the bundled Postgres, and it must match the password in `DATABASE_URL`. Postgres reads it only when it first creates its data volume, so a later change has no effect until you run `docker compose down --volumes`, which deletes the data. A `POSTGRES_PASSWORD` exported in your shell overrides this file |
| `APP_BASE_URL` | The address people reach this Kelpie on. Emailed links (verification, password reset, invitations) are built from it. In development that is the Vite dev server; a deployment sets its real origin |
| `LOG_LEVEL` | `debug`, `info`, `warn`, or `error` |
| `EMAIL_PROVIDER` | Name of the transactional-mail sender to use. `log` (built in) writes to the log instead of sending; `smtp` sends over SMTP through the built-in `smtp-email` core module; other names come from third-party provider modules |
| `EMAIL_FROM` | The sender of transactional mail: an address, or `Name <address>`. Any other text stops boot |
| `EMAIL_LOG_BODY` | Optional. `true` or `false`. Whether the `log` provider writes the message body, which holds the invitation and password-reset links. Unset, it does in development and does not when `NODE_ENV=production`. With `true` in production, everybody who can read the log can use a link to sign in |
| `SMTP_HOST` | Read by the built-in `smtp-email` module when `EMAIL_PROVIDER=smtp`. The mail server to connect to |
| `SMTP_PORT` | Read by the built-in `smtp-email` module when `EMAIL_PROVIDER=smtp`. The mail server's port |
| `SMTP_SECURE` | Read by the built-in `smtp-email` module when `EMAIL_PROVIDER=smtp`. `true` or `false`. Whether to connect over TLS from the start (typically port 465) rather than upgrading with STARTTLS (typically port 587 or 25) |
| `SMTP_REQUIRE_TLS` | Read by the built-in `smtp-email` module when `EMAIL_PROVIDER=smtp` and `SMTP_SECURE=false`. Optional. `true` or `false`. Unset, a server that does not offer STARTTLS fails the send, unless it is on this machine (`localhost`, a `.localhost` name, a loopback address). `false` permits plain text to every host, for a relay on a private network that you trust |
| `SMTP_USER` | Read by the built-in `smtp-email` module when `EMAIL_PROVIDER=smtp`. Optional. The SMTP username. Leave both `SMTP_USER` and `SMTP_PASSWORD` unset or empty to connect without SMTP AUTH — for local catch-alls (maildev, MailHog, smtp4dev) that do not require it. Setting only one of the pair fails at boot |
| `SMTP_PASSWORD` | Read by the built-in `smtp-email` module when `EMAIL_PROVIDER=smtp`. Optional. The SMTP password. Paired with `SMTP_USER`; see the note there |
| `SECRET_ENCRYPTION_KEY` | 32 bytes of base64, generated for this project |
| `SECRET_ENCRYPTION_KEY_PREVIOUS` | Optional. Set only while rotating the key above |
| `WEBHOOK_DELIVERY_RETENTION_DAYS` | Optional, default 30 |
| `WEBHOOK_MAX_PER_WORKSPACE` | Optional, default 20. The most webhooks one workspace can register |
| `WEB_BUNDLE_DIR` | Optional. A built web bundle to serve from the same origin as the API. Unset while developing; see Deploying below |
| `RATE_LIMIT_FORMS_LIMIT` / `RATE_LIMIT_FORMS_WINDOW_SECONDS` | Optional. Requests per window per IP on a public form submit, default 20 / 60 |
| `RATE_LIMIT_AUTH_LIMIT` / `RATE_LIMIT_AUTH_WINDOW_SECONDS` | Optional. Requests per window per IP on signup, login, and password reset, default 10 / 60 |
| `RATE_LIMIT_API_LIMIT` / `RATE_LIMIT_API_WINDOW_SECONDS` | Optional. Requests per window per API key on the rest of `/v1`, default 600 / 60 |
| `RATE_LIMIT_OAUTH_LIMIT` / `RATE_LIMIT_OAUTH_WINDOW_SECONDS` | Optional. Requests per window per IP on the OAuth endpoints MCP clients sign in through, default 60 / 60 |
| `TRUSTED_PROXY_HOP_COUNT` | Optional, default 0. The number of reverse proxies in front of the service. Set the real hop count so rate limits meter the actual client from `X-Forwarded-For`, not your proxy |

### Rotating the encryption key

Replacing `SECRET_ENCRYPTION_KEY` makes every secret sealed under the old one
unreadable, so rotate rather than replace:

1. Move the current key to `SECRET_ENCRYPTION_KEY_PREVIOUS` and put a new one in
   `SECRET_ENCRYPTION_KEY`.
2. Deploy. New secrets seal under the new key; existing ones still read with the
   previous one. Wait until every running instance has the new configuration
   before the next step. An instance that still has the old key as its current
   key seals new values under it, and a value that it writes after the reseal
   has finished cannot be opened after you remove that key.
3. Run `npm run reseal`. It rewrites every row still sealed under the old key.
   Safe to run more than once. Continue only when it exits with 0: exit code 1
   means a row that no key opens, 2 means that secrets were still changing
   when it stopped, and 3 means that a reseal pass of a module that you added
   reported figures that do not agree.
4. Remove `SECRET_ENCRYPTION_KEY_PREVIOUS` and deploy again.

More detail, including backups and what is sealed under the key:
[docs/self-hosting/production.md](https://github.com/velvet-tiger/kelpie/blob/main/docs/self-hosting/production.md).

### Deleting an account for someone

A person deletes their own account with `POST /v1/account/delete` and their current password. When they cannot sign in, an operator deletes it by address. The first run prints what it would delete and deletes nothing; the same command with `--yes` deletes:

```bash
npm run delete-account -- person@example.com
npm run delete-account -- person@example.com --yes
```

Both runs print the target first: the database host and name, the account id and address, and each workspace it belongs to with its role. Never the database user or password. Text that came from a person, such as a workspace name, is printed with control characters escaped.

It runs the same rules as the account itself, without the password. An account that owns a workspace is refused until ownership moves to another member or the workspace is deleted. Records the person owned or wrote stay in each workspace, with nobody named. The address gets an email saying the account was deleted, if its current address is verified. Run it where the service runs, with the same `.env`, after migrations.

| Exit code | Meaning |
| --- | --- |
| `0` | The account is gone. |
| `1` | No address or a bad argument, a configuration that will not boot, or no `--yes`. Nothing changed. |
| `2` | No account has that address, or the account moved off it while the command ran. Nothing changed. |
| `3` | The deletion was refused, for the reason printed on the error output. Nothing changed. |
| `4` | Something failed that is not a refusal: the database, a migration, a module, or every run of the deletion colliding with other work (run it again). One line on the error output says what. Nothing changed. |

## Deploying

`npm run dev` runs two processes. Vite builds the pages as you edit them and
passes API calls through to the service, so your browser talks to one address.
Vite is a development tool and has no part in a deployment.

Before the first deployment, change two values that `.env` sets for your own
machine:

- `NODE_ENV=production`. In `development` mode the session cookie has no
  `Secure` flag, so a browser sends it over plain http.
- `APP_BASE_URL` to the address people use, for example
  `https://crm.example.com`.

The service logs a warning at boot when `NODE_ENV` is `development` and
`APP_BASE_URL` is not an address on the same machine.

Then build the pages once, and point the service at what it wrote:

```bash
npm run build
WEB_BUNDLE_DIR=./dist npm start
```

One process now serves the pages and the API on `PORT`. Boot fails if
`WEB_BUNDLE_DIR` holds no `index.html`, so a deployment whose build did not run
stops rather than answering every browser with a blank page.

Migrations apply at boot. Running more than one instance makes that a race, so
migrate once with `npm run migrate` in a release step, then start the instances
with `--no-migrate`. That command is forward-only and safe to re-run. It also
applies pg-boss's own schema, so the worker has the tables it needs.

Background jobs run on pg-boss. The default deployment runs the work loops
inline from `npm start`, so one process both serves and works. To scale the two
sides on their own — for example when a slow handler must not compete with
request handling — run a second process alongside:

```bash
WEB_BUNDLE_DIR=./dist npm start -- --no-worker   # HTTP only, still enqueues
npm run worker                                    # pg-boss consumer, no HTTP
```

Both processes read the same `.env`, connect to the same database, and load
the same modules. Neither owns state the other needs.

TLS, reverse proxies, systemd, health checks, and backups:
[docs/self-hosting/production.md](https://github.com/velvet-tiger/kelpie/blob/main/docs/self-hosting/production.md).

## Upgrading

```bash
npm update @kelpie/server @kelpie/ui
```

Migrations apply at boot. Read the
[changelog](https://github.com/velvet-tiger/kelpie/blob/main/CHANGELOG.md)
first: while the major version is `0`, a minor bump may break the API.

## License

Kelpie is AGPL-3.0. Running a modified version as a network service obliges you
to offer its source to your users. These assembly files are yours; the
obligation attaches to Kelpie itself.
