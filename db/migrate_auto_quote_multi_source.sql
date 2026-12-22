-- Auto quote: a user can have one or more landing pages (claude.md §8c).
-- Was: one page per user. A page (source) still belongs to one user only.
-- Run as the table owner.
BEGIN;
DROP INDEX IF EXISTS idx_auto_quote_sources_profile;
CREATE INDEX idx_auto_quote_sources_profile ON auto_quote_sources (profile_id);
COMMIT;
