-- ============================================================================
-- Claude connector: who has connected Claude to their CRM account.
-- Plan: WHATSAPP_INBOX_PLAN.md (Slice 3).
-- Run as crm_user on the VPS after migrate_whatsapp_inbox.sql. Back up first:
--   docker exec crm-postgres pg_dump -U crm_user -d finno_crm > ~/finno_backup_$(date +%F_%H%M).sql
--
-- Adds one table; no existing rows change. Safe to re-run.
-- ============================================================================

BEGIN;

-- One row per connection. Codes and tokens are stored only as SHA-256 hashes.
CREATE TABLE IF NOT EXISTS claude_connections (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id         uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  -- Set when the user taps Allow, cleared when Claude swaps the code for tokens.
  code_hash          text UNIQUE,
  code_expires_at    timestamptz,
  code_challenge     text NOT NULL,
  redirect_uri       text NOT NULL,
  access_hash        text UNIQUE,
  access_expires_at  timestamptz,
  refresh_hash       text UNIQUE,
  refresh_expires_at timestamptz,
  -- The token before the last swap: accepted for a minute in case the reply got lost.
  prev_refresh_hash  text,
  refreshed_at       timestamptz,
  last_used_at       timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_claude_connections_profile ON claude_connections(profile_id);
CREATE INDEX IF NOT EXISTS idx_claude_connections_prev_refresh ON claude_connections(prev_refresh_hash);

-- Sign-in runs on the privileged connection: there is no signed-in user yet.
GRANT SELECT, INSERT, UPDATE, DELETE ON claude_connections TO intake_role;
-- Users can see and remove their own connections, but never the hashes.
GRANT SELECT (id, profile_id, last_used_at, created_at), DELETE ON claude_connections TO app_user;

ALTER TABLE claude_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE claude_connections FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS claude_connections_select ON claude_connections;
CREATE POLICY claude_connections_select ON claude_connections FOR SELECT
  USING (profile_id = current_user_id());
DROP POLICY IF EXISTS claude_connections_delete ON claude_connections;
CREATE POLICY claude_connections_delete ON claude_connections FOR DELETE
  USING (profile_id = current_user_id());

COMMIT;
