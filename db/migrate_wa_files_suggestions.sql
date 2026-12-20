-- Attachments and suggested replies (claude.md §8d). Safe to run again.
BEGIN;

-- Photos, voice notes and files sent in a chat. Videos are never saved.
CREATE TABLE IF NOT EXISTS wa_message_files (
  message_id  uuid PRIMARY KEY REFERENCES wa_messages(id) ON DELETE CASCADE,
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'saved', 'failed', 'too_large')),
  mime_type   text,
  file_name   text,
  data        bytea,
  fetch_ref   jsonb,                        -- what Evolution needs to download it; cleared afterwards
  attempts    integer NOT NULL DEFAULT 0,
  next_try_at timestamptz NOT NULL DEFAULT now(),
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'saved') = (data IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_wa_message_files_due ON wa_message_files(next_try_at) WHERE status = 'pending';

-- The last client message looked at for a suggestion, so each is read once.
ALTER TABLE wa_chats ADD COLUMN IF NOT EXISTS suggested_message_id uuid;

-- So the admin can see whether suggestions are working.
ALTER TABLE wa_ai_usage ADD COLUMN IF NOT EXISTS last_ok_at timestamptz;
ALTER TABLE wa_ai_usage ADD COLUMN IF NOT EXISTS last_error text;
ALTER TABLE wa_ai_usage ADD COLUMN IF NOT EXISTS last_error_at timestamptz;

GRANT SELECT (message_id, status, mime_type, file_name, data, created_at) ON wa_message_files TO app_user;
GRANT SELECT, INSERT, UPDATE ON wa_message_files TO intake_role;
ALTER TABLE wa_message_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE wa_message_files FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS wa_message_files_select ON wa_message_files;
CREATE POLICY wa_message_files_select ON wa_message_files FOR SELECT USING (
  message_id IN (SELECT id FROM wa_messages)
);

-- WhatsApp's automatic greeting isn't a reply, so it no longer hides a chat from Needs Reply.
UPDATE wa_chats c SET last_out_at = m.last_out
FROM (
  SELECT chat_id, max(sent_at) FILTER (
    WHERE direction = 'out' AND COALESCE(body, '') NOT ILIKE 'thank you for contacting %! please let us know how we can help%'
  ) AS last_out
  FROM wa_messages GROUP BY chat_id
) m
WHERE c.id = m.chat_id AND c.last_out_at IS DISTINCT FROM m.last_out;

COMMIT;
