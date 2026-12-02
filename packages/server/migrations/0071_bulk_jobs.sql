-- Bulk actions: one job runs one action over a fixed set of records.
-- `record_ids` is the resolved selection. `caller` is the creator's identity,
-- which the worker rebuilds an actor from at job start. `requested_by` says
-- who may read the job and scopes the idempotency key. The idempotency key is
-- unique per workspace and requester while it is set.
-- Hand-written: the drizzle-kit snapshot chain is stale.
CREATE TABLE "bulk_jobs" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"target_type" text NOT NULL,
	"action_key" text NOT NULL,
	"params" jsonb NOT NULL,
	"record_ids" text[] NOT NULL,
	"status" text NOT NULL,
	"total_count" integer NOT NULL,
	"processed_count" integer DEFAULT 0 NOT NULL,
	"succeeded_count" integer DEFAULT 0 NOT NULL,
	"skipped_count" integer DEFAULT 0 NOT NULL,
	"failed_count" integer DEFAULT 0 NOT NULL,
	"failures" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"failure_reason" text,
	"cancel_requested_at" timestamp with time zone,
	"idempotency_key" text,
	"requested_by" text NOT NULL,
	"caller" jsonb NOT NULL,
	"created_by_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	CONSTRAINT "bulk_jobs_status_check" CHECK ("bulk_jobs"."status" in ('queued', 'running', 'completed', 'completed_with_errors', 'failed', 'cancelled')),
	CONSTRAINT "bulk_jobs_target_type_check" CHECK ("bulk_jobs"."target_type" in ('person', 'company', 'deal', 'opportunity', 'partnership', 'raise', 'enquiry', 'candidate', 'event', 'attendance', 'decision', 'plan_item'))
);
--> statement-breakpoint
ALTER TABLE "bulk_jobs" ADD CONSTRAINT "bulk_jobs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bulk_jobs" ADD CONSTRAINT "bulk_jobs_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bulk_jobs_workspace_created_idx" ON "bulk_jobs" USING btree ("workspace_id","created_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "bulk_jobs_idempotency_idx" ON "bulk_jobs" USING btree ("workspace_id","requested_by","idempotency_key") WHERE "bulk_jobs"."idempotency_key" is not null;
