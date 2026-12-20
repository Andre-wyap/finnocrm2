-- Knowledge (claude.md §8d): a note for the admin on what to check before
-- approving a draft answer. Safe to run again.
BEGIN;
ALTER TABLE wa_common_replies ADD COLUMN IF NOT EXISTS review_note text;
COMMIT;
