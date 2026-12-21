-- Auto quote for several users: one landing page each (claude.md §8c).
-- Was: one row at most. Now: one row per user, and a page still belongs to one user.
-- Run as the table owner.
BEGIN;
DROP INDEX IF EXISTS idx_auto_quote_sources_single;
CREATE UNIQUE INDEX IF NOT EXISTS idx_auto_quote_sources_profile ON auto_quote_sources (profile_id);
COMMIT;
