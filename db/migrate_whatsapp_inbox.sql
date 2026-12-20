-- ============================================================================
-- WhatsApp inbox: separate inbox permission, saved chats, knowledge library,
-- suggested replies and AI usage. Plan: WHATSAPP_INBOX_PLAN.md
-- Run as crm_user on the VPS after migrate_auto_quote_engine.sql. Back up first:
--   docker exec crm-postgres pg_dump -U crm_user -d finno_crm > ~/finno_backup_$(date +%F_%H%M).sql
--
-- Adds tables and one profiles column; no existing rows change. Safe to re-run.
-- Nothing is saved or suggested until the matching app code is deployed and an
-- admin turns on the inbox for a user.
-- ============================================================================

BEGIN;

-- ─── Inbox permission ─────────────────────────────────────────────────────────
-- Separate from wa_enabled. A user needs both to use the inbox.
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS wa_inbox_enabled boolean NOT NULL DEFAULT false;

DROP POLICY IF EXISTS profiles_update ON profiles;
CREATE POLICY profiles_update ON profiles FOR UPDATE USING (
  id = current_user_id() OR current_user_role() = 'admin'
) WITH CHECK (
  current_user_role() = 'admin'
  OR (
    id = current_user_id()
    AND role = (SELECT role FROM profiles WHERE id = current_user_id())
    AND (team_id IS NOT DISTINCT FROM (SELECT team_id FROM profiles WHERE id = current_user_id()))
    AND wa_enabled = (SELECT wa_enabled FROM profiles WHERE id = current_user_id())
    AND wa_inbox_enabled = (SELECT wa_inbox_enabled FROM profiles WHERE id = current_user_id())
  )
);

CREATE OR REPLACE FUNCTION current_user_has_inbox()
  RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT COALESCE((
    SELECT wa_enabled AND wa_inbox_enabled AND is_active
    FROM profiles WHERE id = current_user_id()
  ), false);
$$;
REVOKE ALL ON FUNCTION current_user_has_inbox() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION current_user_has_inbox() TO app_user;

-- ─── Chats ────────────────────────────────────────────────────────────────────
-- One row per contact per user's number. Deliberately not linked to
-- wa_instances: disconnecting WhatsApp or removing a user must not delete chats.
CREATE TABLE IF NOT EXISTS wa_chats (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_profile_id  uuid REFERENCES profiles(id) ON DELETE SET NULL,
  owner_name        text NOT NULL,          -- kept after the user is removed
  phone             text CHECK (phone ~ '^[0-9]+$'),  -- 60123456789
  lid               text,                   -- WhatsApp's hidden ID, when it hides the number
  contact_name      text,                   -- the client's WhatsApp name
  lead_id           uuid REFERENCES leads(id) ON DELETE SET NULL,  -- NULL = not matched yet
  matched_by        text CHECK (matched_by IN ('phone', 'claude', 'user')),
  quote_state       text CHECK (quote_state IN ('awaiting_details', 'ready', 'sent')),
  last_in_at        timestamptz,
  last_out_at       timestamptz,
  claude_checked_at timestamptz,            -- Claude has read messages saved up to here
  archived_at       timestamptz,
  archive_reason    text CHECK (archive_reason IN ('user_removed', 'manual')),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CHECK (phone IS NOT NULL OR lid IS NOT NULL),
  CHECK ((archived_at IS NULL) = (archive_reason IS NULL)),
  UNIQUE (owner_profile_id, phone),
  UNIQUE (owner_profile_id, lid)
);
CREATE INDEX IF NOT EXISTS idx_wa_chats_lead ON wa_chats(lead_id);
CREATE INDEX IF NOT EXISTS idx_wa_chats_owner_recent ON wa_chats(owner_profile_id, last_in_at DESC)
  WHERE archived_at IS NULL;

DROP TRIGGER IF EXISTS wa_chats_updated_at ON wa_chats;
CREATE TRIGGER wa_chats_updated_at
  BEFORE UPDATE ON wa_chats
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE IF NOT EXISTS wa_messages (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  chat_id       uuid NOT NULL REFERENCES wa_chats(id) ON DELETE CASCADE,
  wa_message_id text NOT NULL,              -- WhatsApp's own ID, so repeats are ignored
  direction     text NOT NULL CHECK (direction IN ('in', 'out')),
  source        text NOT NULL CHECK (source IN ('live', 'history', 'crm')),
  body          text,                       -- message text or media caption
  media_type    text,                       -- 'image', 'audio'...; the file itself isn't saved
  sent_at       timestamptz NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (chat_id, wa_message_id)
);
CREATE INDEX IF NOT EXISTS idx_wa_messages_chat ON wa_messages(chat_id, sent_at DESC);

-- ─── Archive chats when their user is removed ─────────────────────────────────
-- Covers both deleting and deactivating. Reactivating brings the chats back.
CREATE OR REPLACE FUNCTION archive_removed_user_chats()
  RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' OR NOT NEW.is_active THEN
    UPDATE wa_chats SET archived_at = now(), archive_reason = 'user_removed'
    WHERE owner_profile_id = OLD.id AND archived_at IS NULL;
  ELSE
    UPDATE wa_chats SET archived_at = NULL, archive_reason = NULL
    WHERE owner_profile_id = OLD.id AND archive_reason = 'user_removed';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;
REVOKE ALL ON FUNCTION archive_removed_user_chats() FROM PUBLIC;

DROP TRIGGER IF EXISTS profiles_archive_chats_on_delete ON profiles;
CREATE TRIGGER profiles_archive_chats_on_delete
  BEFORE DELETE ON profiles
  FOR EACH ROW EXECUTE FUNCTION archive_removed_user_chats();
DROP TRIGGER IF EXISTS profiles_archive_chats_on_deactivate ON profiles;
CREATE TRIGGER profiles_archive_chats_on_deactivate
  AFTER UPDATE OF is_active ON profiles
  FOR EACH ROW WHEN (NEW.is_active IS DISTINCT FROM OLD.is_active)
  EXECUTE FUNCTION archive_removed_user_chats();

-- ─── Knowledge library ────────────────────────────────────────────────────────
-- Files as uploaded by an admin.
CREATE TABLE IF NOT EXISTS wa_knowledge_files (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  file_name    text NOT NULL CHECK (length(trim(file_name)) > 0),
  mime_type    text NOT NULL,
  size_bytes   integer NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 10485760),
  data         bytea NOT NULL CHECK (octet_length(data) = size_bytes),
  content_text text,                        -- the text read out of the file
  uploaded_by  uuid REFERENCES profiles(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);

-- Answers GPT-4.1 mini may pick from. Only approved, active ones are offered.
CREATE TABLE IF NOT EXISTS wa_common_replies (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  topic          text NOT NULL UNIQUE CHECK (length(trim(topic)) > 0),
  summary        text NOT NULL CHECK (length(trim(summary)) > 0),  -- what the model sees
  body           text NOT NULL CHECK (length(trim(body)) > 0),     -- what the client gets
  keywords       text[] NOT NULL DEFAULT '{}',
  media_id       uuid REFERENCES wa_media(id) ON DELETE SET NULL,
  source_file_id uuid REFERENCES wa_knowledge_files(id) ON DELETE SET NULL,
  system_key     text UNIQUE CHECK (system_key IN ('quote_details_needed')),
  status         text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved')),
  auto_send      boolean NOT NULL DEFAULT false,  -- not used in version 1
  is_active      boolean NOT NULL DEFAULT true,
  created_by     uuid REFERENCES profiles(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
DROP TRIGGER IF EXISTS wa_common_replies_updated_at ON wa_common_replies;
CREATE TRIGGER wa_common_replies_updated_at
  BEFORE UPDATE ON wa_common_replies
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ─── Suggested replies ────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS wa_suggestions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  chat_id       uuid NOT NULL REFERENCES wa_chats(id) ON DELETE CASCADE,
  message_id    uuid REFERENCES wa_messages(id) ON DELETE CASCADE,  -- message being answered
  kind          text NOT NULL CHECK (kind IN ('common_reply', 'quote_details_needed', 'quote')),
  reply_id      uuid REFERENCES wa_common_replies(id) ON DELETE SET NULL,
  body_rendered text NOT NULL,
  quote_payload jsonb,
  status        text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'sent', 'dismissed')),
  resolved_by   uuid REFERENCES profiles(id) ON DELETE SET NULL,
  resolved_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_wa_suggestions_chat ON wa_suggestions(chat_id, created_at DESC);

-- One row per month (its first day, MYT). Smart replies pause at the cap.
CREATE TABLE IF NOT EXISTS wa_ai_usage (
  month         date PRIMARY KEY CHECK (extract(day FROM month) = 1),
  calls         integer NOT NULL DEFAULT 0,
  input_tokens  bigint NOT NULL DEFAULT 0,
  output_tokens bigint NOT NULL DEFAULT 0,
  cost_usd      numeric(10, 4) NOT NULL DEFAULT 0
);

-- ─── Grants ───────────────────────────────────────────────────────────────────
GRANT SELECT, DELETE ON wa_chats TO app_user;
GRANT UPDATE (lead_id, matched_by, quote_state, claude_checked_at, archived_at, archive_reason)
  ON wa_chats TO app_user;
GRANT SELECT ON wa_messages, wa_suggestions, wa_ai_usage TO app_user;
GRANT UPDATE (status, resolved_by, resolved_at) ON wa_suggestions TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON wa_knowledge_files, wa_common_replies TO app_user;

-- Webhook and worker (existing privileged connection).
GRANT SELECT, INSERT, UPDATE ON wa_chats, wa_messages, wa_suggestions, wa_ai_usage TO intake_role;
GRANT SELECT ON wa_common_replies TO intake_role;
-- To merge two chats with the same client.
GRANT DELETE ON wa_chats TO intake_role;

-- ─── Row level security ───────────────────────────────────────────────────────
ALTER TABLE wa_chats           ENABLE ROW LEVEL SECURITY;
ALTER TABLE wa_messages        ENABLE ROW LEVEL SECURITY;
ALTER TABLE wa_knowledge_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE wa_common_replies  ENABLE ROW LEVEL SECURITY;
ALTER TABLE wa_suggestions     ENABLE ROW LEVEL SECURITY;
ALTER TABLE wa_ai_usage        ENABLE ROW LEVEL SECURITY;
ALTER TABLE wa_chats           FORCE ROW LEVEL SECURITY;
ALTER TABLE wa_messages        FORCE ROW LEVEL SECURITY;
ALTER TABLE wa_knowledge_files FORCE ROW LEVEL SECURITY;
ALTER TABLE wa_common_replies  FORCE ROW LEVEL SECURITY;
ALTER TABLE wa_suggestions     FORCE ROW LEVEL SECURITY;
ALTER TABLE wa_ai_usage        FORCE ROW LEVEL SECURITY;

-- Admin sees every chat, archive included. Everyone else, team leaders and
-- subadmins too, needs the inbox permission and sees only their own chats.
DROP POLICY IF EXISTS wa_chats_select ON wa_chats;
CREATE POLICY wa_chats_select ON wa_chats FOR SELECT USING (
  current_user_role() = 'admin'
  OR (
    archived_at IS NULL
    AND current_user_has_inbox()
    AND owner_profile_id = current_user_id()
  )
);
-- Only the owner or an admin can link a chat to a lead; only an admin archives.
DROP POLICY IF EXISTS wa_chats_update ON wa_chats;
CREATE POLICY wa_chats_update ON wa_chats FOR UPDATE
  USING (
    current_user_role() = 'admin'
    OR (archived_at IS NULL AND current_user_has_inbox() AND owner_profile_id = current_user_id())
  )
  WITH CHECK (
    current_user_role() = 'admin'
    OR (
      archived_at IS NULL AND current_user_has_inbox() AND owner_profile_id = current_user_id()
      AND (lead_id IS NULL OR lead_id IN (SELECT id FROM leads))
    )
  );
DROP POLICY IF EXISTS wa_chats_delete ON wa_chats;
CREATE POLICY wa_chats_delete ON wa_chats FOR DELETE USING (current_user_role() = 'admin');

DROP POLICY IF EXISTS wa_messages_select ON wa_messages;
CREATE POLICY wa_messages_select ON wa_messages FOR SELECT USING (
  chat_id IN (SELECT id FROM wa_chats)
);

DROP POLICY IF EXISTS wa_suggestions_select ON wa_suggestions;
CREATE POLICY wa_suggestions_select ON wa_suggestions FOR SELECT USING (
  chat_id IN (SELECT id FROM wa_chats)
);
-- Only the number's own user can send or dismiss a suggestion, admins included.
DROP POLICY IF EXISTS wa_suggestions_update ON wa_suggestions;
CREATE POLICY wa_suggestions_update ON wa_suggestions FOR UPDATE
  USING (
    current_user_has_inbox()
    AND chat_id IN (SELECT id FROM wa_chats WHERE owner_profile_id = current_user_id())
  )
  WITH CHECK (
    current_user_has_inbox()
    AND chat_id IN (SELECT id FROM wa_chats WHERE owner_profile_id = current_user_id())
  );

DROP POLICY IF EXISTS wa_knowledge_files_admin ON wa_knowledge_files;
CREATE POLICY wa_knowledge_files_admin ON wa_knowledge_files FOR ALL
  USING (current_user_role() = 'admin')
  WITH CHECK (current_user_role() = 'admin');

DROP POLICY IF EXISTS wa_common_replies_admin ON wa_common_replies;
CREATE POLICY wa_common_replies_admin ON wa_common_replies FOR ALL
  USING (current_user_role() = 'admin')
  WITH CHECK (current_user_role() = 'admin');
DROP POLICY IF EXISTS wa_common_replies_select ON wa_common_replies;
CREATE POLICY wa_common_replies_select ON wa_common_replies FOR SELECT USING (
  current_user_has_inbox() AND status = 'approved' AND is_active
);

DROP POLICY IF EXISTS wa_ai_usage_select ON wa_ai_usage;
CREATE POLICY wa_ai_usage_select ON wa_ai_usage FOR SELECT USING (current_user_role() = 'admin');

COMMIT;
