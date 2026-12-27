-- Invitations have their own scopes now: `invitations:read` reads them and
-- `invitations:write` sends, resends and revokes them. Before this,
-- `members:read` and `members:write` covered them. This keeps what each stored
-- credential can do today.
-- Each stored scope list that holds `members:read` gets `invitations:read`, and
-- each one that holds `members:write` gets `invitations:write`. A list that
-- holds the new scope already is not given it again, so a second run changes
-- nothing. An empty list stays empty: on an API key it means full access, and
-- no OAuth row has one.
-- `member_names:read` is not stored here. `members:read` covers it, and a
-- connection without either gets it when its user approves it again.
-- Presets are not stored as the scopes they expand to, so they need no change.
-- `oauth_requests` is not changed: a pending request holds no power yet.
-- Hand-written: the drizzle-kit snapshot chain is stale.
UPDATE "api_keys" SET "scopes" = array_append("scopes", 'invitations:read') WHERE 'members:read' = ANY("scopes") AND NOT ('invitations:read' = ANY("scopes"));--> statement-breakpoint
UPDATE "api_keys" SET "scopes" = array_append("scopes", 'invitations:write') WHERE 'members:write' = ANY("scopes") AND NOT ('invitations:write' = ANY("scopes"));--> statement-breakpoint
UPDATE "oauth_grants" SET "scopes" = array_append("scopes", 'invitations:read') WHERE 'members:read' = ANY("scopes") AND NOT ('invitations:read' = ANY("scopes"));--> statement-breakpoint
UPDATE "oauth_grants" SET "scopes" = array_append("scopes", 'invitations:write') WHERE 'members:write' = ANY("scopes") AND NOT ('invitations:write' = ANY("scopes"));--> statement-breakpoint
UPDATE "oauth_tokens" SET "scopes" = array_append("scopes", 'invitations:read') WHERE 'members:read' = ANY("scopes") AND NOT ('invitations:read' = ANY("scopes"));--> statement-breakpoint
UPDATE "oauth_tokens" SET "scopes" = array_append("scopes", 'invitations:write') WHERE 'members:write' = ANY("scopes") AND NOT ('invitations:write' = ANY("scopes"));
