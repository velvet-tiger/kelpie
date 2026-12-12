# Production

Running Kelpie for real: one Node process, a reverse proxy in front of it, Postgres behind it, and a handful of procedures worth doing properly — migrations, backups, upgrades, and key rotation.

## The shape of a deployment

In development, Vite serves the pages and proxies API calls. Vite is a development tool and has no part in a deployment. In production you build the pages once and the API process serves them itself, so one process answers everything on `PORT`.

## Build and serve

```bash
npm run build
WEB_BUNDLE_DIR=./dist npm start
```

Boot fails if `WEB_BUNDLE_DIR` holds no `index.html`, so a deployment whose build did not run stops with a clear error rather than answering every browser with a blank page. Deep links (`/people/per_…`) get the app shell; unknown `/v1` paths still get the API's JSON 404.

Set `NODE_ENV=production`. A scaffolded project's `.env` says `development`, which is correct on your own machine only: in that mode the session cookie has no `Secure` flag, so a browser sends it over plain http. The service logs a warning at boot when `NODE_ENV` is `development` and `APP_BASE_URL` is not an address on the same machine.

Set `APP_BASE_URL` to the real public origin (`https://crm.example.com`). Every emailed link is built from it; leave it on a localhost value and your invitations point at your laptop.

Set `EMAIL_PROVIDER` to a provider that sends, such as `smtp`. A scaffolded project's `.env` says `log`, which sends nothing. In production the `log` provider writes no message body, so the log holds no sign-in links, and the service logs a warning at boot. With `EMAIL_PROVIDER=smtp` and `SMTP_SECURE=false`, the mail server must offer STARTTLS. Details: [Configuration](configuration.md#email).

The `docker-compose.yml` that the scaffolder writes is for local use. Its default Postgres password is public, so it publishes the port on `127.0.0.1` only. For a deployment, point `DATABASE_URL` at a database with its own password.

## Migrations

Migrations apply at boot, forward-only, and are safe to re-run. With one instance, that is the whole story.

Running more than one instance makes boot-time migration a race. Split it: run the migration once in a release step, then start the instances told not to migrate.

```bash
npm run migrate
npm start -- --no-migrate
```

## A reverse proxy with TLS

Terminate TLS in front of the service and proxy to `PORT`. Two worked examples — adapt the names, they are patterns rather than shipped files.

Caddy:

```
crm.example.com {
    reverse_proxy localhost:3000
}
```

nginx:

```nginx
server {
    listen 443 ssl;
    server_name crm.example.com;
    # ssl_certificate / ssl_certificate_key ...

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Two settings must agree with the proxy:

- `TRUSTED_PROXY_HOP_COUNT=1` (or your real hop count). Without it the rate limiter reads your proxy's address as the client, and one busy proxy looks like one abusive caller.
- `APP_BASE_URL=https://crm.example.com`, as above.

The proxy must pass the `Host` header through unchanged, as both examples do. Kelpie compares the `Origin` of a browser request with that host, and refuses a write with `403` when they are different. A proxy that replaces `Host` with the upstream address thus stops every save in the app. `X-Forwarded-Proto` tells Kelpie that the page is on `https`; Caddy sends it by default.

## Keeping it running

Any supervisor works; the service is one process with no children. A minimal systemd unit as a pattern:

```ini
[Unit]
Description=Kelpie CRM
After=network.target postgresql.service

[Service]
WorkingDirectory=/srv/kelpie
EnvironmentFile=/srv/kelpie/.env
Environment=WEB_BUNDLE_DIR=/srv/kelpie/dist
ExecStart=/usr/bin/npm start -- --no-migrate
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

Logs are one JSON line per event on stdout; point your collector at the journal or the process output and set `LOG_LEVEL` accordingly.

## Health checks

`GET /healthz` answers `{"status":"ok","database":"up"}`, and `"degraded"` with a 503 when the database probe fails. Wire it into your load balancer or orchestrator as both liveness and readiness; it takes no credentials.

## Containers

The compose files Kelpie ships run **Postgres only** — there is no application Dockerfile yet. If you containerise the app yourself, the pattern is the same as bare metal: `npm ci` and `npm run build` at image build time, `npm run migrate` as a release step, then the container runs the server with `WEB_BUNDLE_DIR` set and `--no-migrate`. The image needs no build tools at runtime, only Node 24.22.1 or newer.

## Backups and restore

Everything lives in Postgres, so the database dump is the backup:

```bash
pg_dump "$DATABASE_URL" --format=custom --file=kelpie.backup
```

**Back up `SECRET_ENCRYPTION_KEY` with it.** Webhook signing secrets and agent auth headers are stored encrypted under that key; a restored database without the key holds sealed rows nothing can open, and there is no recovery path. Store the key wherever you store other secrets, not in the dump itself.

Restore is standard `pg_restore` into an empty database, then start the service pointed at it with the same key.

## Upgrading

```bash
npm update @kelpie/server @kelpie/ui
```

Read the [changelog](https://github.com/velvet-tiger/kelpie/blob/main/CHANGELOG.md) first: while the major version is `0`, a minor bump may break the API. Take a backup before upgrading — migrations are forward-only, so the way back from a bad upgrade is the backup, not a down migration. The new version's migrations apply on the next `npm run migrate` or boot.

## Rotating the encryption key

Replacing `SECRET_ENCRYPTION_KEY` outright makes every sealed secret unreadable, so rotate instead:

1. Move the current key to `SECRET_ENCRYPTION_KEY_PREVIOUS` and put a new key in `SECRET_ENCRYPTION_KEY`.
2. Deploy. New secrets seal under the new key; existing ones still open with the previous one. Wait until every running instance has the new configuration before you start step 3. An instance that still has the old key as its current key seals new values under the old key. A value that it writes after the reseal has finished stays under the old key, and nothing can open it after you remove that key.
3. Run `npm run reseal`. It rewrites every row still sealed under the old key, and it is safe to run more than once. Continue only when it exits with 0.
4. Remove `SECRET_ENCRYPTION_KEY_PREVIOUS` and deploy again.

The service runs while the reseal runs. A person can rotate a webhook secret, change an agent auth header or replace an AI key during that time. The reseal writes a row only when the row still has the value that the reseal read, so it never puts an old secret back. One command reads every value again after each round that re-sealed or skipped a value. It stops after a round that found every value under the new key.

| Exit code | Meaning | What to do |
| --- | --- | --- |
| `0` | The last round read every value and found each one under the new key. The report says that you can remove `SECRET_ENCRYPTION_KEY_PREVIOUS`. | Do step 4. |
| `1` | A value opened under neither key. The report names each row. | Do not remove the previous key. Set `SECRET_ENCRYPTION_KEY_PREVIOUS` to the key that sealed those rows and run the command again, or create those records again. |
| `2` | After 5 rounds, a round still re-sealed or skipped a value. The report prints one line for each column first. Then the summary, on the error output, starts with `Not finished`. | Do not remove the previous key. Make sure that every instance of the service runs with the new `SECRET_ENCRYPTION_KEY`, then run the command again. |
| `3` | A reseal pass of a module that you added reported totals that do not agree with its own columns. The summary, on the error output, starts with `Not finished` and names the pass. | Do not remove the previous key. Correct the pass, then run the command again. |

Because a failed run is not `0`, a script such as `npm run reseal && <remove the previous key>` stops when the reseal did not finish.

## Deleting an account for someone

A person deletes their own account with `POST /v1/account/delete` and their current password. When they cannot sign in, an operator deletes it by address. The first run prints what it would delete and deletes nothing; the same command with `--yes` deletes:

```bash
npm run delete-account -- person@example.com
npm run delete-account -- person@example.com --yes
```

Both runs print the target first: the database host and name, the account id and address, and each workspace it belongs to with its role. Never the database user or password. Text that came from a person, such as a workspace name, is printed with control characters escaped.

It runs the same rules as the account itself, without the password. An account that owns a workspace is refused until ownership moves to another member or the workspace is deleted. Records the person owned or wrote stay in each workspace, with nobody named. The address gets an email saying the account was deleted, if its current address is verified. Run it where the service runs, with the same environment, after migrations.

| Exit code | Meaning |
| --- | --- |
| `0` | The account is gone. |
| `1` | No address or a bad argument, a configuration that will not boot, or no `--yes`. Nothing changed. |
| `2` | No account has that address, or the account moved off it while the command ran. Nothing changed. |
| `3` | The deletion was refused, for the reason printed on the error output. Nothing changed. |
| `4` | Something failed that is not a refusal: the database, a migration, a module, or every run of the deletion colliding with other work (run it again). One line on the error output says what. Nothing changed. |

Backups still hold the account. The deletion does not reach them.

Three things outlive the delete in the database, for a while:

- **Finished job rows.** pg-boss keeps a job row after it ends, until its retention removes it. The deletion notice and any earlier verification, reset or email-change job carry the address in their payload.
- **`ai_runs.requested_by`.** A person-intake run keeps `user:<id>` to decide who may read it. The id names no one once the account is gone.
- **Idempotency keys of a credential revoked earlier.** Revoking a personal API key or an OAuth connection deletes it, so the deletion has no id left to match its keys by. They expire within a day, as every idempotency key does.

The deletion removes the login counter for the address (`login-account`). The two mail counters keyed on the address, `verify-email-address` and `password-reset-account`, stay until their window ends: they protect the mailbox, and a new account on the same address must not get a fresh budget.

It removes the idempotency keys of the person's own requests: those sent with their session, with each of their personal API keys, and through each of their OAuth connections.

## Database connections

Each Kelpie process holds two connection pools. One runs queries: up to `DATABASE_POOL_MAX`, default 10. The other runs the job queue: up to `JOBS_POOL_MAX`, default 10, and one more `LISTEN` connection in a process that works jobs. Idle query connections close after `DATABASE_IDLE_TIMEOUT_SECONDS`, default 30.

Count the processes that run at the same time, and keep their pools under the database's connection limit. A rolling deploy runs the old processes and the new ones together, and the migration step opens its own connections beside them. A managed database with 1 GiB of memory often allows about 22 connections for applications. For an API and a separate worker on it, start with:

```bash
DATABASE_POOL_MAX=3
JOBS_POOL_MAX=2
```

That is at most 5 connections for the API and 6 for the worker. Pools open connections only when they need them and close idle ones, so real use is lower: on a 22-connection database, this pair held 6 connections at rest and 10 under 40 concurrent requests. When the database runs out, requests fail with `remaining connection slots are reserved`, and so does the next migration. A deploy then cannot start its new processes until the old ones stop.


Kelpie runs background jobs over Postgres, using [pg-boss](https://pgboss.io). It is not optional: every assembly boots a job runtime against the same `DATABASE_URL`, and pg-boss keeps its schema under `pgboss`.

**One container, by default.** `npm start` runs the worker inline in the API process. One Kelpie machine both serves requests and drains queues. Nothing to configure.

**Separate worker, when you scale out.** Set `--no-worker` on the API command and run `npm run worker` as its own process. The API still opens the boss instance (enqueue needs the connection) but skips the work loops. Use this shape when a slow handler might starve request handling, or when you want to scale the two independently.

**Account email is background work.** The verification email, the password reset email, the "sign-in email changed" notice, the workspace invitation and the form emails are all jobs. A request answers before the email is sent, and it answers the same when the mail server is down: the job is retried three times in about four minutes, and then goes to its dead-letter queue. A permanent refusal is not retried: when the mail server answers `5xx` to the sender, a recipient or the message (for example `550`, no such mailbox), the job records the failure and completes. A form email shows the reason on the submission, with the status `refused`; an account or invitation email writes a `warn` line, `email not retried: the failure is permanent`, to the log. An invitation also records that its email was not delivered, for a permanent refusal, for a failure on the last retry, and for a worker that died during the last retry: the Team page shows "Email not delivered" with the reason, until an admin resends the invitation or a later send works. After a resend, only the job of that resend sends an email or records a failure; a job of an earlier request that is still in the queue does nothing. A `4xx` answer, a timeout, and a connection, DNS, TLS or sign-in failure are retried as before. Thus an API started with `--no-worker` and no worker process beside it sends no email at all. The queues are `auth.send-verification-email`, `auth.send-password-reset-email`, `auth.send-email-change-notice`, `workspace.send-invite-email` and `forms.send-emails`.

**Webhook delivery is background work.** An event enqueues one `webhooks.deliver` job for each webhook that takes it. Each job makes one attempt each time it runs. A failed attempt is retried three times, with a wait that grows from about 3 seconds to at most 20 seconds. An attempt that runs longer than 20 seconds is stopped. No retry starts more than 4 minutes after the event: a retry after that is not sent, and the log shows the delivery as failed, with the `warn` line `webhook delivery not retried: the retry window closed`. The delivery log on the Webhooks page records the result. A delivery that fails on its last attempt is in the log and does not go to the dead-letter queue. A delivery goes to `webhooks.deliver.dead` only when its last attempt did not finish: the worker stopped, the attempt ran out of time, or the attempt threw. The log then shows it as failed. A delivery that Kelpie stopped does not change the webhook's status: the dead-letter case, the 4-minute case, and a DNS server that did not answer (`EAI_AGAIN`). The `warn` line `webhook delivery attempt failed` names the fault in `reason`, the address the guard refused in `blockedAddress`, and the whole network error in `cause`; only `reason` reaches the delivery log. A signing secret that does not decrypt with `SECRET_ENCRYPTION_KEY` or `SECRET_ENCRYPTION_KEY_PREVIOUS` writes an `error` line, `webhook delivery dropped: the signing secret could not be decrypted`, and the delivery is not sent or logged. One workspace has at most 3 deliveries in progress at a time, across all workers, and each worker runs at most 10. One workspace cannot take every slot of a worker; four or more busy workspaces can, and the queue then takes the oldest jobs first, so a quiet workspace's delivery waits until a slot frees. Workers that fetch at the same moment can pass the limit of 3 for a moment. Nothing limits how many delivery jobs one workspace may have waiting: an import of 10,000 people into a workspace with 20 webhooks is 200,000 jobs in `pgboss.job`.

**Agent-task dispatch is background work.** Each Run enqueues one `agent-tasks.dispatch` job in the same transaction as the run. The job makes one attempt and has no retry, because an agent that accepted a task and then timed out would do the task twice. A job that runs longer than 60 seconds is stopped. A job whose worker stopped, or that ran out of time, goes to `agent-tasks.dispatch.dead`, and the run is marked failed with the reason "The dispatch did not finish. Run the task again". One workspace has at most 2 dispatches in progress at a time, and each worker runs at most 5. An API started with `--no-worker` and no worker beside it leaves every run at `queued`. An agent that a module manages, such as the `ai` module's, is dispatched in the process that runs the job: when the worker runs as its own process, its module list must include that module.

**Migrations.** `npm run migrate` applies the core schema and `pg-boss`'s schema in one step. Multi-instance deploys already run this in a release step and start instances with `--no-migrate`; no change to that flow.

Retries are pg-boss's: a handler that throws is retried up to the queue's `retryLimit`, then routed to a `<name>.dead` dead-letter queue. Inspect a failed queue in `pgboss.job`:

```sql
select id, data, output, created_on
from pgboss.job
where name = 'webhooks.deliver.dead'
order by created_on desc
limit 20;
```

## Operational caveats

Two subsystems have their own quirks:

- **Webhook deliveries** are jobs, so a restart does not lose them. A worker that stops during an attempt can send it again, so receivers should treat deliveries as at-least-once and poll the API to reconcile anything critical. A workspace with a large backlog of deliveries waits for its own: it gets at most 3 at a time. Several such workspaces can fill a worker, and other deliveries then wait.
- **Imports over 500 rows** run in the background. A restart mid-run strands the job in `validating` or `committing`; the remedy is to upload the file again, which is safe because commits are idempotent.

Neither needs routine attention; both are worth knowing before you read a log at 2 a.m.
