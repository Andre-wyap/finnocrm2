-- Family quotes in a chat, and a lead for chats that ask for one (claude.md §8d). Safe to run again.
BEGIN;

ALTER TABLE wa_chats ADD COLUMN IF NOT EXISTS quote_info jsonb;
ALTER TABLE wa_chats ADD COLUMN IF NOT EXISTS quote_remark_id uuid REFERENCES activities(id) ON DELETE SET NULL;

-- Taking a lead from the pool, and naming a lead the CRM made.
GRANT UPDATE (full_name, assigned_agent_id, assigned_by, assigned_at, team_id, status) ON leads TO intake_role;
-- Keeping the family remark up to date.
GRANT UPDATE (content) ON activities TO intake_role;

COMMIT;
