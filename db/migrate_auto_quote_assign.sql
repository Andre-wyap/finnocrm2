-- ============================================================================
-- Auto quote Slice 1: auto-assign one landing page's leads to one user
-- Run as crm_user on the VPS BEFORE deploying the app code. Back up first:
--   docker exec crm-postgres pg_dump -U crm_user -d finno_crm > ~/finno_backup_$(date +%F_%H%M).sql
--
-- Adds auto_quote_sources and lets activities.user_id be NULL, meaning the
-- action was done by the system. No existing rows change. Safe to re-run.
-- Nothing is auto-assigned until an admin turns it on in Manage Users.
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS auto_quote_sources (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source     text NOT NULL UNIQUE CHECK (length(trim(source)) > 0),
  profile_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  is_active  boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- One landing page, one user: the table holds at most one row.
CREATE UNIQUE INDEX IF NOT EXISTS idx_auto_quote_sources_single ON auto_quote_sources ((true));  -- replaced by migrate_auto_quote_per_user.sql

DROP TRIGGER IF EXISTS auto_quote_sources_updated_at ON auto_quote_sources;
CREATE TRIGGER auto_quote_sources_updated_at
  BEFORE UPDATE ON auto_quote_sources
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

GRANT SELECT, INSERT, UPDATE, DELETE ON auto_quote_sources TO app_user;
GRANT SELECT ON auto_quote_sources TO intake_role;

ALTER TABLE auto_quote_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE auto_quote_sources FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS auto_quote_sources_admin ON auto_quote_sources;
CREATE POLICY auto_quote_sources_admin ON auto_quote_sources FOR ALL
  USING (current_user_role() = 'admin')
  WITH CHECK (current_user_role() = 'admin');

-- NULL user_id = done by the system (shown as "System" in the lead history).
ALTER TABLE activities ALTER COLUMN user_id DROP NOT NULL;

COMMIT;
