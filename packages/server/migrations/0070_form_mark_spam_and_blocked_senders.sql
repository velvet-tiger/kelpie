-- A member can mark an accepted form submission as spam, and block its sender.
-- Two new spam reasons: `marked_by_member` for a submission a member marked,
-- and `blocked_sender` for a submit whose address is on the block list.
-- `created_record_ids` names the linked records a submission created rather
-- than matched. Rows from before this migration keep it null, which means
-- unknown: nothing recorded it when they arrived.
-- `held_at` is when a row was last held, by the submit or by a member marking
-- it. Retention counts from it, falling back to `submitted_at` for rows held
-- before it existed. `marked_by` is the user who marked a row as spam.
-- `form_blocked_senders` is the block list, one row per normalised address in
-- a workspace.
-- The spam checks still hold. A spam row needs a reason, and no constraint
-- says a spam row has no links or an empty action log.
-- Hand-written: the drizzle-kit snapshot chain is stale.
ALTER TABLE "form_submissions" DROP CONSTRAINT "form_submissions_spam_reason_check";--> statement-breakpoint
ALTER TABLE "form_submissions" ADD CONSTRAINT "form_submissions_spam_reason_check" CHECK ("form_submissions"."spam_reason" is null or "form_submissions"."spam_reason" in ('honeypot', 'token_missing', 'token_invalid', 'token_expired', 'too_fast', 'captcha_missing', 'captcha_failed', 'marked_by_member', 'blocked_sender'));--> statement-breakpoint
ALTER TABLE "form_submissions" ADD COLUMN "created_record_ids" text[];--> statement-breakpoint
ALTER TABLE "form_submissions" ADD COLUMN "held_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "form_submissions" ADD COLUMN "marked_by" text;--> statement-breakpoint
ALTER TABLE "form_submissions" ADD CONSTRAINT "form_submissions_marked_by_users_id_fk" FOREIGN KEY ("marked_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE TABLE "form_blocked_senders" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"email" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text,
	"source_submission_id" text
);
--> statement-breakpoint
ALTER TABLE "form_blocked_senders" ADD CONSTRAINT "form_blocked_senders_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "form_blocked_senders" ADD CONSTRAINT "form_blocked_senders_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "form_blocked_senders" ADD CONSTRAINT "form_blocked_senders_source_submission_id_form_submissions_id_fk" FOREIGN KEY ("source_submission_id") REFERENCES "public"."form_submissions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "form_blocked_senders_workspace_email_idx" ON "form_blocked_senders" USING btree ("workspace_id","email");
