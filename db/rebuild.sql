-- FINNO CRM — DESTRUCTIVE rebuild
-- Drops the mismatched schema and recreates it correctly from the spec.
-- Roles (app_user, intake_role) are assumed to already exist and are left alone.
-- Re-inserts the bootstrap admin profile at the end.
--
-- Run as the container superuser:
--   docker exec -i crm-postgres psql -U crm_user -d finno_crm -f /tmp/rebuild.sql

BEGIN;

-- ─── 0. Teardown (drop wrong tables + enums) ──────────────────────────────────
DROP TABLE IF EXISTS wa_suggestions CASCADE;
DROP TABLE IF EXISTS wa_messages CASCADE;
DROP TABLE IF EXISTS wa_chats CASCADE;
DROP TABLE IF EXISTS wa_common_replies CASCADE;
DROP TABLE IF EXISTS wa_knowledge_files CASCADE;
DROP TABLE IF EXISTS wa_ai_usage CASCADE;
DROP TABLE IF EXISTS claude_connections CASCADE;
DROP TABLE IF EXISTS medical_prices CASCADE;
DROP TABLE IF EXISTS wa_worker_lock CASCADE;
DROP TABLE IF EXISTS wa_jobs      CASCADE;
DROP TABLE IF EXISTS wa_flow_runs CASCADE;
DROP TABLE IF EXISTS wa_flow_steps CASCADE;
DROP TABLE IF EXISTS wa_flows     CASCADE;
DROP TABLE IF EXISTS wa_templates CASCADE;
DROP TABLE IF EXISTS wa_media     CASCADE;
DROP TABLE IF EXISTS wa_instances CASCADE;
DROP TABLE IF EXISTS activities   CASCADE;
DROP TABLE IF EXISTS leads        CASCADE;
DROP TABLE IF EXISTS auto_quote_sources CASCADE;
DROP TABLE IF EXISTS team_sources CASCADE;
DROP TABLE IF EXISTS profiles     CASCADE;
DROP TABLE IF EXISTS teams        CASCADE;

DROP TYPE IF EXISTS wa_instance_status CASCADE;
DROP TYPE IF EXISTS wa_job_status CASCADE;
DROP TYPE IF EXISTS wa_run_status CASCADE;
DROP TYPE IF EXISTS activity_type  CASCADE;
DROP TYPE IF EXISTS product        CASCADE;
DROP TYPE IF EXISTS smoking_status CASCADE;
DROP TYPE IF EXISTS smoker         CASCADE;   -- wrong enum from old schema
DROP TYPE IF EXISTS lead_status    CASCADE;
DROP TYPE IF EXISTS gender         CASCADE;
DROP TYPE IF EXISTS role           CASCADE;

-- ─── 1. Enums ─────────────────────────────────────────────────────────────────
CREATE TYPE role           AS ENUM ('agent', 'team_leader', 'subadmin', 'admin');
CREATE TYPE lead_status    AS ENUM ('unassigned', 'lead', 'approach', 'follow_up', 'potential', 'closed', 'issued', 'lost');
CREATE TYPE gender         AS ENUM ('male', 'female');
CREATE TYPE smoking_status AS ENUM ('smoker', 'non_smoker');
CREATE TYPE product        AS ENUM ('medical', 'critical_illness', 'life', 'personal_accident');
CREATE TYPE activity_type  AS ENUM ('remark', 'call', 'status_change', 'field_change', 'assignment', 'archive', 'restore', 'wa_message');
CREATE TYPE wa_instance_status AS ENUM ('disconnected', 'connecting', 'connected');
CREATE TYPE wa_job_status AS ENUM ('pending', 'processing', 'sent', 'failed', 'cancelled');
CREATE TYPE wa_run_status AS ENUM ('running', 'completed', 'cancelled', 'failed');

-- ─── 2. Tables ────────────────────────────────────────────────────────────────
CREATE TABLE teams (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  subadmin_id uuid,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE profiles (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firebase_uid text NOT NULL UNIQUE,
  full_name    text NOT NULL,
  email        text NOT NULL,
  phone        text,
  role         role NOT NULL,
  team_id      uuid REFERENCES teams(id) ON DELETE SET NULL,
  is_active    boolean NOT NULL DEFAULT true,
  wa_enabled   boolean NOT NULL DEFAULT false,   -- WhatsApp automation gate (admin-managed)
  wa_inbox_enabled boolean NOT NULL DEFAULT false,  -- WhatsApp inbox gate (admin-managed, separate)
  created_at   timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE teams
  ADD CONSTRAINT fk_teams_subadmin
  FOREIGN KEY (subadmin_id) REFERENCES profiles(id) ON DELETE SET NULL;

CREATE TABLE team_sources (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id    uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  source     text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- The auto quote landing page and the one user who receives its leads (§8c)
CREATE TABLE auto_quote_sources (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source     text NOT NULL UNIQUE CHECK (length(trim(source)) > 0),
  profile_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  is_active  boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX idx_auto_quote_sources_single ON auto_quote_sources ((true));  -- one row at most

CREATE TABLE leads (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name          text NOT NULL,
  date_of_birth      date,
  gender             gender,
  smoking_status     smoking_status,
  mobile             text NOT NULL,
  email              text,
  state              text,
  source             text NOT NULL,
  team_id            uuid REFERENCES teams(id) ON DELETE SET NULL,  -- owning team; stamped at intake, follows assignment
  product_interest   product[] NOT NULL DEFAULT '{medical}',
  status             lead_status NOT NULL DEFAULT 'unassigned',
  assigned_agent_id  uuid REFERENCES profiles(id) ON DELETE SET NULL,
  assigned_by        uuid REFERENCES profiles(id) ON DELETE SET NULL,
  assigned_at        timestamptz,
  case_size          numeric,
  possible_duplicate boolean NOT NULL DEFAULT false,
  archived_at        timestamptz,                    -- soft-archive (admin); NULL = active
  archived_by        uuid REFERENCES profiles(id) ON DELETE SET NULL,
  highlighted_activity_id uuid,               -- FK added after activities table (below)
  raw_payload        jsonb,
  auto_quote_status  text CHECK (auto_quote_status IN ('pending', 'queued', 'sent', 'skipped', 'failed')),  -- NULL = not an auto quote lead
  auto_quote_note    text,
  not_on_whatsapp    boolean NOT NULL DEFAULT false,  -- cleared when the mobile changes
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE activities (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id      uuid NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  user_id      uuid REFERENCES profiles(id) ON DELETE RESTRICT,  -- NULL = done by the system
  type         activity_type NOT NULL,
  content      text,
  field_name   text,
  old_value    text,
  new_value    text,
  created_at   timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE leads
  ADD CONSTRAINT leads_highlighted_activity_id_fkey
  FOREIGN KEY (highlighted_activity_id) REFERENCES activities(id) ON DELETE SET NULL;

CREATE TABLE wa_instances (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id    uuid NOT NULL UNIQUE REFERENCES profiles(id) ON DELETE CASCADE,
  instance_name text NOT NULL UNIQUE,
  status        wa_instance_status NOT NULL DEFAULT 'disconnected',
  phone_number  text,
  connected_at  timestamptz,
  status_checked_at timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE wa_media (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  file_name   text NOT NULL,
  mime_type   text NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
  size_bytes  integer NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 10485760),
  data        bytea NOT NULL CHECK (octet_length(data) = size_bytes),
  uploaded_by uuid NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE wa_templates (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL UNIQUE CHECK (length(trim(name)) > 0),
  body       text NOT NULL CHECK (length(trim(body)) > 0),
  media_id   uuid REFERENCES wa_media(id) ON DELETE SET NULL,
  is_active  boolean NOT NULL DEFAULT true,
  system_key text UNIQUE CHECK (system_key IN ('medical_health_assured', 'medical_health_insured', 'quote_thank_you')),  -- auto quote's own messages
  created_by uuid NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE wa_flows (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL UNIQUE CHECK (length(trim(name)) > 0),
  is_active  boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE wa_flow_steps (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  flow_id       uuid NOT NULL REFERENCES wa_flows(id) ON DELETE CASCADE,
  step_order    integer NOT NULL CHECK (step_order > 0),
  template_id   uuid NOT NULL REFERENCES wa_templates(id) ON DELETE RESTRICT,
  delay_minutes integer NOT NULL DEFAULT 0 CHECK (delay_minutes >= 0 AND delay_minutes <= 525600),
  UNIQUE (flow_id, step_order)
);

CREATE TABLE wa_flow_runs (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  flow_id           uuid NOT NULL REFERENCES wa_flows(id) ON DELETE RESTRICT,
  lead_id           uuid NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  sender_profile_id uuid NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
  status             wa_run_status NOT NULL DEFAULT 'running',
  current_step       integer NOT NULL DEFAULT 0 CHECK (current_step >= 0),
  last_error         text,
  started_by         uuid NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
  started_at         timestamptz NOT NULL DEFAULT now(),
  finished_at        timestamptz
);

CREATE TABLE wa_jobs (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id            uuid REFERENCES wa_flow_runs(id) ON DELETE CASCADE,
  flow_step_id      uuid REFERENCES wa_flow_steps(id) ON DELETE SET NULL,
  lead_id           uuid NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  template_id       uuid NOT NULL REFERENCES wa_templates(id) ON DELETE RESTRICT,
  sender_profile_id uuid NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
  run_at             timestamptz NOT NULL DEFAULT now(),
  status             wa_job_status NOT NULL DEFAULT 'pending',
  attempts           integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error         text,
  processing_started_at timestamptz,
  sent_at            timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  kind               text NOT NULL DEFAULT 'template' CHECK (kind IN ('template', 'text', 'document')),
  body_rendered      text,
  description        text,
  depends_on         uuid REFERENCES wa_jobs(id) ON DELETE CASCADE  -- sent only after this job is sent
);

-- One worker run at a time. Expires by itself if a run dies.
CREATE TABLE wa_worker_lock (
  id           boolean PRIMARY KEY DEFAULT true CHECK (id),
  token        uuid,
  locked_until timestamptz NOT NULL DEFAULT '-infinity'
);
INSERT INTO wa_worker_lock (id) VALUES (true);

-- One price list per effective_from date. The newest list that has started is live.
CREATE TABLE medical_prices (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  effective_from  date NOT NULL,
  plan_option     text NOT NULL CHECK (plan_option IN ('assured_5', 'assured_15', 'insured_5k', 'insured_10k')),
  age             integer NOT NULL CHECK (age BETWEEN 0 AND 70),
  gender          gender NOT NULL,
  smoker          boolean,                  -- NULL = same price for smokers (deductible options)
  premium_monthly numeric(10, 2) NOT NULL CHECK (premium_monthly > 0),
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT medical_prices_one_price
    UNIQUE NULLS NOT DISTINCT (effective_from, plan_option, age, gender, smoker)
);

-- ─── Chats ────────────────────────────────────────────────────────────────────
-- One row per contact per user's number. Deliberately not linked to
-- wa_instances: disconnecting WhatsApp or removing a user must not delete chats.
CREATE TABLE wa_chats (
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
  suggested_message_id uuid,                -- last client message looked at for a suggestion
  archived_at       timestamptz,
  archive_reason    text CHECK (archive_reason IN ('user_removed', 'manual')),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CHECK (phone IS NOT NULL OR lid IS NOT NULL),
  CHECK ((archived_at IS NULL) = (archive_reason IS NULL)),
  UNIQUE (owner_profile_id, phone),
  UNIQUE (owner_profile_id, lid)
);
CREATE INDEX idx_wa_chats_lead ON wa_chats(lead_id);
CREATE INDEX idx_wa_chats_owner_recent ON wa_chats(owner_profile_id, last_in_at DESC)
  WHERE archived_at IS NULL;

CREATE TABLE wa_messages (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  chat_id       uuid NOT NULL REFERENCES wa_chats(id) ON DELETE CASCADE,
  wa_message_id text NOT NULL,              -- WhatsApp's own ID, so repeats are ignored
  direction     text NOT NULL CHECK (direction IN ('in', 'out')),
  source        text NOT NULL CHECK (source IN ('live', 'history', 'crm')),
  body          text,                       -- message text or media caption
  media_type    text,                       -- 'image', 'audio'...; the file is in wa_message_files
  sent_at       timestamptz NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (chat_id, wa_message_id)
);
CREATE INDEX idx_wa_messages_chat ON wa_messages(chat_id, sent_at DESC);

-- Photos, voice notes and files sent in a chat. Videos are never saved.
CREATE TABLE wa_message_files (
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
CREATE INDEX idx_wa_message_files_due ON wa_message_files(next_try_at) WHERE status = 'pending';

-- ─── Knowledge library ────────────────────────────────────────────────────────
-- Files as uploaded by an admin.
CREATE TABLE wa_knowledge_files (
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
CREATE TABLE wa_common_replies (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  topic          text NOT NULL UNIQUE CHECK (length(trim(topic)) > 0),
  summary        text NOT NULL CHECK (length(trim(summary)) > 0),  -- what the model sees
  body           text NOT NULL CHECK (length(trim(body)) > 0),     -- what the client gets
  keywords       text[] NOT NULL DEFAULT '{}',
  media_id       uuid REFERENCES wa_media(id) ON DELETE SET NULL,
  source_file_id uuid REFERENCES wa_knowledge_files(id) ON DELETE SET NULL,
  system_key     text UNIQUE CHECK (system_key IN ('quote_details_needed')),
  status         text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved')),
  review_note    text,                       -- what to check before approving
  auto_send      boolean NOT NULL DEFAULT false,  -- not used in version 1
  is_active      boolean NOT NULL DEFAULT true,
  created_by     uuid REFERENCES profiles(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

-- ─── Suggested replies ────────────────────────────────────────────────────────
CREATE TABLE wa_suggestions (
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
CREATE INDEX idx_wa_suggestions_chat ON wa_suggestions(chat_id, created_at DESC);

-- One row per month (its first day, MYT). Smart replies pause at the cap.
CREATE TABLE wa_ai_usage (
  month         date PRIMARY KEY CHECK (extract(day FROM month) = 1),
  calls         integer NOT NULL DEFAULT 0,
  input_tokens  bigint NOT NULL DEFAULT 0,
  output_tokens bigint NOT NULL DEFAULT 0,
  cost_usd      numeric(10, 4) NOT NULL DEFAULT 0,
  last_ok_at    timestamptz,
  last_error    text,
  last_error_at timestamptz
);

-- ─── Claude connector ─────────────────────────────────────────────────────────
-- One row per connection. Codes and tokens are stored only as SHA-256 hashes.
CREATE TABLE claude_connections (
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
CREATE INDEX idx_claude_connections_profile ON claude_connections(profile_id);
CREATE INDEX idx_claude_connections_prev_refresh ON claude_connections(prev_refresh_hash);

-- ─── 3. Indexes ───────────────────────────────────────────────────────────────
CREATE INDEX idx_leads_assigned_agent  ON leads(assigned_agent_id);
CREATE INDEX idx_leads_status          ON leads(status);
CREATE INDEX idx_leads_mobile          ON leads(mobile);
CREATE INDEX idx_leads_active          ON leads(created_at) WHERE archived_at IS NULL;
CREATE INDEX idx_leads_team_id         ON leads(team_id) WHERE archived_at IS NULL;
CREATE INDEX idx_activities_lead_id    ON activities(lead_id);
CREATE INDEX idx_profiles_firebase_uid ON profiles(firebase_uid);
CREATE INDEX idx_profiles_team_id      ON profiles(team_id);
CREATE INDEX idx_team_sources_team_id  ON team_sources(team_id);
CREATE INDEX idx_wa_jobs_due           ON wa_jobs(status, run_at) WHERE status = 'pending';
CREATE INDEX idx_wa_jobs_run_id        ON wa_jobs(run_id) WHERE run_id IS NOT NULL;
CREATE INDEX idx_wa_jobs_depends_on ON wa_jobs(depends_on) WHERE depends_on IS NOT NULL;
CREATE INDEX idx_wa_jobs_lead_id ON wa_jobs(lead_id);
CREATE INDEX idx_leads_auto_quote_pending ON leads(created_at) WHERE auto_quote_status = 'pending';
CREATE INDEX idx_wa_jobs_processing_started ON wa_jobs(processing_started_at) WHERE status = 'processing';
CREATE UNIQUE INDEX idx_wa_flow_runs_one_running_per_lead ON wa_flow_runs(lead_id) WHERE status = 'running';
CREATE INDEX idx_wa_flow_runs_lead     ON wa_flow_runs(lead_id, started_at DESC);

-- ─── 4. Grants (roles already exist) ──────────────────────────────────────────
GRANT SELECT, INSERT, UPDATE, DELETE ON teams        TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON profiles     TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON leads        TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON activities   TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON team_sources TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON auto_quote_sources TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON medical_prices TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON wa_instances TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON wa_media, wa_templates TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON wa_flows, wa_flow_steps, wa_flow_runs TO app_user;
GRANT SELECT, INSERT ON leads TO intake_role;
GRANT SELECT ON team_sources, auto_quote_sources TO intake_role;
GRANT SELECT ON profiles, wa_instances, wa_templates, wa_media TO intake_role;
GRANT SELECT ON wa_flows, wa_flow_steps, wa_flow_runs TO intake_role;
GRANT INSERT, UPDATE ON wa_flow_runs TO intake_role;
GRANT SELECT, INSERT, UPDATE ON wa_jobs TO intake_role;
GRANT SELECT, INSERT ON activities TO intake_role;
GRANT SELECT ON medical_prices TO intake_role;
GRANT SELECT, UPDATE ON wa_worker_lock TO intake_role;
GRANT UPDATE (status, connected_at, status_checked_at) ON wa_instances TO intake_role;
GRANT UPDATE (auto_quote_status, auto_quote_note, not_on_whatsapp) ON leads TO intake_role;
GRANT SELECT, DELETE ON wa_chats TO app_user;
GRANT UPDATE (lead_id, matched_by, quote_state, claude_checked_at, archived_at, archive_reason)
  ON wa_chats TO app_user;
GRANT SELECT ON wa_messages, wa_suggestions, wa_ai_usage TO app_user;
GRANT SELECT (message_id, status, mime_type, file_name, data, created_at) ON wa_message_files TO app_user;
GRANT SELECT, INSERT, UPDATE ON wa_message_files TO intake_role;
GRANT UPDATE (status, resolved_by, resolved_at) ON wa_suggestions TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON wa_knowledge_files, wa_common_replies TO app_user;

-- Webhook and worker (existing privileged connection).
GRANT SELECT, INSERT, UPDATE ON wa_chats, wa_messages, wa_suggestions, wa_ai_usage TO intake_role;
GRANT SELECT ON wa_common_replies TO intake_role;
-- To merge two chats with the same client.
GRANT DELETE ON wa_chats TO intake_role;

-- Sign-in runs on the privileged connection: there is no signed-in user yet.
GRANT SELECT, INSERT, UPDATE, DELETE ON claude_connections TO intake_role;
-- Users can see and remove their own connections, but never the hashes.
GRANT SELECT (id, profile_id, last_used_at, created_at), DELETE ON claude_connections TO app_user;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM app_user;
REVOKE CREATE ON SCHEMA public FROM intake_role;
GRANT USAGE ON SCHEMA public TO app_user;
GRANT USAGE ON SCHEMA public TO intake_role;

-- ─── 5. Helper functions ──────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION current_user_id() RETURNS uuid
  LANGUAGE sql STABLE
  SET search_path = public, pg_temp
AS $$ SELECT current_setting('app.current_user_id', true)::uuid $$;

CREATE OR REPLACE FUNCTION current_user_role() RETURNS role
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$ SELECT role FROM profiles WHERE id = current_user_id() $$;

CREATE OR REPLACE FUNCTION current_user_team() RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$ SELECT team_id FROM profiles WHERE id = current_user_id() $$;

CREATE OR REPLACE FUNCTION role_of(p_id uuid) RETURNS role
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$ SELECT role FROM profiles WHERE id = p_id $$;

CREATE OR REPLACE FUNCTION get_profile_by_firebase_uid(p_uid text)
  RETURNS TABLE (id uuid, full_name text, email text, role role, team_id uuid, wa_enabled boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT id, full_name, email, role, team_id, wa_enabled
  FROM profiles
  WHERE firebase_uid = p_uid AND is_active = true
  LIMIT 1;
$$;
REVOKE ALL ON FUNCTION get_profile_by_firebase_uid(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_profile_by_firebase_uid(text) TO app_user;

-- ─── 6. Triggers ──────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION set_updated_at()
  RETURNS trigger LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$ BEGIN NEW.updated_at = now(); RETURN NEW; END; $$;

CREATE TRIGGER leads_updated_at
  BEFORE UPDATE ON leads
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- A new mobile number hasn't been checked yet.
CREATE OR REPLACE FUNCTION clear_not_on_whatsapp()
  RETURNS trigger LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$ BEGIN NEW.not_on_whatsapp = false; RETURN NEW; END; $$;
REVOKE ALL ON FUNCTION clear_not_on_whatsapp() FROM PUBLIC;

CREATE TRIGGER leads_clear_not_on_whatsapp
  BEFORE UPDATE ON leads
  FOR EACH ROW WHEN (NEW.mobile IS DISTINCT FROM OLD.mobile)
  EXECUTE FUNCTION clear_not_on_whatsapp();

CREATE TRIGGER auto_quote_sources_updated_at
  BEFORE UPDATE ON auto_quote_sources
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER wa_instances_updated_at
  BEFORE UPDATE ON wa_instances
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER wa_templates_updated_at
  BEFORE UPDATE ON wa_templates
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER wa_flows_updated_at
  BEFORE UPDATE ON wa_flows
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE OR REPLACE FUNCTION log_lead_changes()
  RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id uuid := current_user_id();
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    INSERT INTO activities(lead_id, user_id, type, content, old_value, new_value)
    VALUES (NEW.id, v_user_id, 'status_change', 'Status changed', OLD.status::text, NEW.status::text);
  END IF;
  IF NEW.full_name IS DISTINCT FROM OLD.full_name THEN
    INSERT INTO activities(lead_id, user_id, type, field_name, old_value, new_value)
    VALUES (NEW.id, v_user_id, 'field_change', 'full_name', OLD.full_name, NEW.full_name);
  END IF;
  IF NEW.date_of_birth IS DISTINCT FROM OLD.date_of_birth THEN
    INSERT INTO activities(lead_id, user_id, type, field_name, old_value, new_value)
    VALUES (NEW.id, v_user_id, 'field_change', 'date_of_birth', OLD.date_of_birth::text, NEW.date_of_birth::text);
  END IF;
  IF NEW.gender IS DISTINCT FROM OLD.gender THEN
    INSERT INTO activities(lead_id, user_id, type, field_name, old_value, new_value)
    VALUES (NEW.id, v_user_id, 'field_change', 'gender', OLD.gender::text, NEW.gender::text);
  END IF;
  IF NEW.smoking_status IS DISTINCT FROM OLD.smoking_status THEN
    INSERT INTO activities(lead_id, user_id, type, field_name, old_value, new_value)
    VALUES (NEW.id, v_user_id, 'field_change', 'smoking_status', OLD.smoking_status::text, NEW.smoking_status::text);
  END IF;
  IF NEW.mobile IS DISTINCT FROM OLD.mobile THEN
    INSERT INTO activities(lead_id, user_id, type, field_name, old_value, new_value)
    VALUES (NEW.id, v_user_id, 'field_change', 'mobile', OLD.mobile, NEW.mobile);
  END IF;
  IF NEW.email IS DISTINCT FROM OLD.email THEN
    INSERT INTO activities(lead_id, user_id, type, field_name, old_value, new_value)
    VALUES (NEW.id, v_user_id, 'field_change', 'email', OLD.email, NEW.email);
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state THEN
    INSERT INTO activities(lead_id, user_id, type, field_name, old_value, new_value)
    VALUES (NEW.id, v_user_id, 'field_change', 'state', OLD.state, NEW.state);
  END IF;
  IF NEW.product_interest IS DISTINCT FROM OLD.product_interest THEN
    INSERT INTO activities(lead_id, user_id, type, field_name, old_value, new_value)
    VALUES (NEW.id, v_user_id, 'field_change', 'product_interest',
            array_to_string(OLD.product_interest, ', '), array_to_string(NEW.product_interest, ', '));
  END IF;
  IF NEW.case_size IS DISTINCT FROM OLD.case_size THEN
    INSERT INTO activities(lead_id, user_id, type, field_name, old_value, new_value)
    VALUES (NEW.id, v_user_id, 'field_change', 'case_size', OLD.case_size::text, NEW.case_size::text);
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER leads_audit
  AFTER UPDATE ON leads
  FOR EACH ROW EXECUTE FUNCTION log_lead_changes();

REVOKE ALL ON FUNCTION current_user_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION current_user_role() FROM PUBLIC;
REVOKE ALL ON FUNCTION current_user_team() FROM PUBLIC;
REVOKE ALL ON FUNCTION set_updated_at() FROM PUBLIC;
REVOKE ALL ON FUNCTION log_lead_changes() FROM PUBLIC;

GRANT EXECUTE ON FUNCTION current_user_id() TO app_user;
GRANT EXECUTE ON FUNCTION current_user_role() TO app_user;
GRANT EXECUTE ON FUNCTION current_user_team() TO app_user;

-- ─── WhatsApp inbox ───────────────────────────────────────────────────────────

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

-- Archive chats when their user is removed.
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

CREATE TRIGGER profiles_archive_chats_on_delete
  BEFORE DELETE ON profiles
  FOR EACH ROW EXECUTE FUNCTION archive_removed_user_chats();
CREATE TRIGGER profiles_archive_chats_on_deactivate
  AFTER UPDATE OF is_active ON profiles
  FOR EACH ROW WHEN (NEW.is_active IS DISTINCT FROM OLD.is_active)
  EXECUTE FUNCTION archive_removed_user_chats();

CREATE TRIGGER wa_chats_updated_at
  BEFORE UPDATE ON wa_chats
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER wa_common_replies_updated_at
  BEFORE UPDATE ON wa_common_replies
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ─── 7. Row Level Security ────────────────────────────────────────────────────
ALTER TABLE leads        ENABLE ROW LEVEL SECURITY;
ALTER TABLE profiles     ENABLE ROW LEVEL SECURITY;
ALTER TABLE activities   ENABLE ROW LEVEL SECURITY;
ALTER TABLE teams        ENABLE ROW LEVEL SECURITY;
ALTER TABLE team_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE auto_quote_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE wa_instances ENABLE ROW LEVEL SECURITY;
ALTER TABLE wa_media     ENABLE ROW LEVEL SECURITY;
ALTER TABLE wa_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE wa_jobs      ENABLE ROW LEVEL SECURITY;
ALTER TABLE wa_flows     ENABLE ROW LEVEL SECURITY;
ALTER TABLE wa_flow_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE wa_flow_runs ENABLE ROW LEVEL SECURITY;

ALTER TABLE leads        FORCE ROW LEVEL SECURITY;
ALTER TABLE profiles     FORCE ROW LEVEL SECURITY;
ALTER TABLE activities   FORCE ROW LEVEL SECURITY;
ALTER TABLE teams        FORCE ROW LEVEL SECURITY;
ALTER TABLE team_sources FORCE ROW LEVEL SECURITY;
ALTER TABLE auto_quote_sources FORCE ROW LEVEL SECURITY;
ALTER TABLE wa_instances FORCE ROW LEVEL SECURITY;
ALTER TABLE wa_media     FORCE ROW LEVEL SECURITY;
ALTER TABLE wa_templates FORCE ROW LEVEL SECURITY;
ALTER TABLE wa_jobs      FORCE ROW LEVEL SECURITY;
ALTER TABLE wa_flows     FORCE ROW LEVEL SECURITY;
ALTER TABLE wa_flow_steps FORCE ROW LEVEL SECURITY;
ALTER TABLE wa_flow_runs FORCE ROW LEVEL SECURITY;

CREATE POLICY leads_select ON leads FOR SELECT USING (
  CASE current_user_role()
    WHEN 'admin'       THEN true
    WHEN 'subadmin'    THEN (
      assigned_agent_id IS NULL
      OR assigned_agent_id = current_user_id()
      OR role_of(assigned_agent_id) NOT IN ('subadmin','admin')
    )
    WHEN 'team_leader' THEN (
      assigned_agent_id = current_user_id()
      OR team_id = current_user_team()
    )
    WHEN 'agent'       THEN assigned_agent_id = current_user_id()
    ELSE false
  END
);
CREATE POLICY leads_update ON leads FOR UPDATE
USING (
  CASE current_user_role()
    WHEN 'admin'       THEN true
    WHEN 'subadmin'    THEN (
      assigned_agent_id IS NULL
      OR assigned_agent_id = current_user_id()
      OR role_of(assigned_agent_id) NOT IN ('subadmin','admin')
    )
    WHEN 'team_leader' THEN (
      assigned_agent_id = current_user_id()
      OR team_id = current_user_team()
    )
    WHEN 'agent'       THEN assigned_agent_id = current_user_id()
    ELSE false
  END
)
WITH CHECK (
  CASE current_user_role()
    WHEN 'admin'       THEN true
    WHEN 'subadmin'    THEN true
    WHEN 'team_leader' THEN (
      team_id = current_user_team()
      AND (
        assigned_agent_id IS NULL
        OR assigned_agent_id = current_user_id()
        OR assigned_agent_id IN (SELECT id FROM profiles WHERE team_id = current_user_team())
      )
    )
    WHEN 'agent'       THEN assigned_agent_id = current_user_id()
    ELSE false
  END
);
CREATE POLICY leads_insert ON leads FOR INSERT WITH CHECK (current_user_role() = 'admin');
CREATE POLICY leads_delete ON leads FOR DELETE USING (current_user_role() = 'admin');

CREATE POLICY profiles_select ON profiles FOR SELECT USING (
  CASE current_user_role()
    WHEN 'admin'       THEN true
    WHEN 'subadmin'    THEN true
    WHEN 'team_leader' THEN (id = current_user_id() OR team_id = current_user_team())
    WHEN 'agent'       THEN id = current_user_id()
    ELSE false
  END
);
CREATE POLICY profiles_update ON profiles FOR UPDATE
  USING (id = current_user_id() OR current_user_role() = 'admin')
  WITH CHECK (
    current_user_role() = 'admin'
    OR (
      id = current_user_id()
      AND role = (SELECT role FROM profiles WHERE id = current_user_id())
      AND (team_id IS NOT DISTINCT FROM (SELECT team_id FROM profiles WHERE id = current_user_id()))
      AND wa_enabled = (SELECT wa_enabled FROM profiles WHERE id = current_user_id())
      AND wa_inbox_enabled = (SELECT wa_inbox_enabled FROM profiles WHERE id = current_user_id())
    )
  );
CREATE POLICY profiles_insert ON profiles FOR INSERT WITH CHECK (current_user_role() = 'admin');
CREATE POLICY profiles_delete ON profiles FOR DELETE USING (current_user_role() = 'admin');

CREATE POLICY activities_select ON activities FOR SELECT USING (lead_id IN (SELECT id FROM leads));
CREATE POLICY activities_insert ON activities FOR INSERT WITH CHECK (lead_id IN (SELECT id FROM leads));

CREATE POLICY teams_select ON teams FOR SELECT USING (
  CASE current_user_role()
    WHEN 'admin'       THEN true
    WHEN 'subadmin'    THEN true
    WHEN 'team_leader' THEN id = current_user_team()
    WHEN 'agent'       THEN id = current_user_team()
    ELSE false
  END
);
CREATE POLICY teams_insert ON teams FOR INSERT WITH CHECK (current_user_role() = 'admin');
CREATE POLICY teams_update ON teams FOR UPDATE USING (current_user_role() = 'admin');
CREATE POLICY teams_delete ON teams FOR DELETE USING (current_user_role() = 'admin');

-- current_user_role() is cast to text so this compiles before the role enum
-- gains 'team_leader' in a later Phase 5 slice — that branch is unreachable
-- until then, with no follow-up edit needed once it exists.
CREATE POLICY team_sources_select ON team_sources FOR SELECT USING (
  CASE current_user_role()::text
    WHEN 'admin'       THEN true
    WHEN 'subadmin'    THEN true
    WHEN 'team_leader' THEN team_id = current_user_team()
    ELSE false
  END
);
CREATE POLICY team_sources_insert ON team_sources FOR INSERT WITH CHECK (current_user_role() = 'admin');
CREATE POLICY team_sources_update ON team_sources FOR UPDATE USING (current_user_role() = 'admin');
CREATE POLICY team_sources_delete ON team_sources FOR DELETE USING (current_user_role() = 'admin');

CREATE POLICY auto_quote_sources_admin ON auto_quote_sources FOR ALL
  USING (current_user_role() = 'admin')
  WITH CHECK (current_user_role() = 'admin');

ALTER TABLE medical_prices ENABLE ROW LEVEL SECURITY;
ALTER TABLE medical_prices FORCE ROW LEVEL SECURITY;
CREATE POLICY medical_prices_admin ON medical_prices FOR ALL
  USING (current_user_role() = 'admin')
  WITH CHECK (current_user_role() = 'admin');

-- Worker only: no app_user policies or grants.
ALTER TABLE wa_worker_lock ENABLE ROW LEVEL SECURITY;
ALTER TABLE wa_worker_lock FORCE ROW LEVEL SECURITY;

ALTER TABLE wa_chats           ENABLE ROW LEVEL SECURITY;
ALTER TABLE wa_messages        ENABLE ROW LEVEL SECURITY;
ALTER TABLE wa_message_files   ENABLE ROW LEVEL SECURITY;
ALTER TABLE wa_knowledge_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE wa_common_replies  ENABLE ROW LEVEL SECURITY;
ALTER TABLE wa_suggestions     ENABLE ROW LEVEL SECURITY;
ALTER TABLE wa_ai_usage        ENABLE ROW LEVEL SECURITY;
ALTER TABLE wa_chats           FORCE ROW LEVEL SECURITY;
ALTER TABLE wa_messages        FORCE ROW LEVEL SECURITY;
ALTER TABLE wa_message_files   FORCE ROW LEVEL SECURITY;
ALTER TABLE wa_knowledge_files FORCE ROW LEVEL SECURITY;
ALTER TABLE wa_common_replies  FORCE ROW LEVEL SECURITY;
ALTER TABLE wa_suggestions     FORCE ROW LEVEL SECURITY;
ALTER TABLE wa_ai_usage        FORCE ROW LEVEL SECURITY;

-- Admin sees every chat, archive included. Everyone else, team leaders and
-- subadmins too, needs the inbox permission and sees only their own chats.
CREATE POLICY wa_chats_select ON wa_chats FOR SELECT USING (
  current_user_role() = 'admin'
  OR (
    archived_at IS NULL
    AND current_user_has_inbox()
    AND owner_profile_id = current_user_id()
  )
);
-- Only the owner or an admin can link a chat to a lead; only an admin archives.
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
CREATE POLICY wa_chats_delete ON wa_chats FOR DELETE USING (current_user_role() = 'admin');

CREATE POLICY wa_messages_select ON wa_messages FOR SELECT USING (
  chat_id IN (SELECT id FROM wa_chats)
);
CREATE POLICY wa_message_files_select ON wa_message_files FOR SELECT USING (
  message_id IN (SELECT id FROM wa_messages)
);

CREATE POLICY wa_suggestions_select ON wa_suggestions FOR SELECT USING (
  chat_id IN (SELECT id FROM wa_chats)
);
-- Only the number's own user can send or dismiss a suggestion, admins included.
CREATE POLICY wa_suggestions_update ON wa_suggestions FOR UPDATE
  USING (
    current_user_has_inbox()
    AND chat_id IN (SELECT id FROM wa_chats WHERE owner_profile_id = current_user_id())
  )
  WITH CHECK (
    current_user_has_inbox()
    AND chat_id IN (SELECT id FROM wa_chats WHERE owner_profile_id = current_user_id())
  );

CREATE POLICY wa_knowledge_files_admin ON wa_knowledge_files FOR ALL
  USING (current_user_role() = 'admin')
  WITH CHECK (current_user_role() = 'admin');

CREATE POLICY wa_common_replies_admin ON wa_common_replies FOR ALL
  USING (current_user_role() = 'admin')
  WITH CHECK (current_user_role() = 'admin');
CREATE POLICY wa_common_replies_select ON wa_common_replies FOR SELECT USING (
  current_user_has_inbox() AND status = 'approved' AND is_active
);

CREATE POLICY wa_ai_usage_select ON wa_ai_usage FOR SELECT USING (current_user_role() = 'admin');

-- Claude connector: users see and remove only their own connections.
ALTER TABLE claude_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE claude_connections FORCE ROW LEVEL SECURITY;
CREATE POLICY claude_connections_select ON claude_connections FOR SELECT
  USING (profile_id = current_user_id());
CREATE POLICY claude_connections_delete ON claude_connections FOR DELETE
  USING (profile_id = current_user_id());

CREATE POLICY wa_instances_select ON wa_instances FOR SELECT USING (
  profile_id = current_user_id() OR current_user_role() = 'admin'
);
CREATE POLICY wa_instances_insert ON wa_instances FOR INSERT WITH CHECK (
  current_user_role() = 'admin'
  OR (
    profile_id = current_user_id()
    AND (SELECT wa_enabled FROM profiles WHERE id = current_user_id())
  )
);
CREATE POLICY wa_instances_update ON wa_instances FOR UPDATE
  USING (profile_id = current_user_id() OR current_user_role() = 'admin')
  WITH CHECK (profile_id = current_user_id() OR current_user_role() = 'admin');
CREATE POLICY wa_instances_delete ON wa_instances FOR DELETE USING (
  profile_id = current_user_id() OR current_user_role() = 'admin'
);

CREATE POLICY wa_media_select ON wa_media FOR SELECT USING (
  current_user_role() = 'admin'
  OR (SELECT wa_enabled FROM profiles WHERE id = current_user_id())
);
CREATE POLICY wa_media_insert ON wa_media FOR INSERT WITH CHECK (current_user_role() = 'admin');
CREATE POLICY wa_media_update ON wa_media FOR UPDATE
  USING (current_user_role() = 'admin')
  WITH CHECK (current_user_role() = 'admin');
CREATE POLICY wa_media_delete ON wa_media FOR DELETE USING (current_user_role() = 'admin');

CREATE POLICY wa_templates_select ON wa_templates FOR SELECT USING (
  current_user_role() = 'admin'
  OR (SELECT wa_enabled FROM profiles WHERE id = current_user_id())
);
CREATE POLICY wa_templates_insert ON wa_templates FOR INSERT WITH CHECK (current_user_role() = 'admin');
CREATE POLICY wa_templates_update ON wa_templates FOR UPDATE
  USING (current_user_role() = 'admin')
  WITH CHECK (current_user_role() = 'admin');
CREATE POLICY wa_templates_delete ON wa_templates FOR DELETE USING (current_user_role() = 'admin');

CREATE POLICY wa_flows_select ON wa_flows FOR SELECT USING (
  current_user_role() = 'admin'
  OR (SELECT wa_enabled FROM profiles WHERE id = current_user_id())
);
CREATE POLICY wa_flows_insert ON wa_flows FOR INSERT WITH CHECK (current_user_role() = 'admin');
CREATE POLICY wa_flows_update ON wa_flows FOR UPDATE
  USING (current_user_role() = 'admin')
  WITH CHECK (current_user_role() = 'admin');
CREATE POLICY wa_flows_delete ON wa_flows FOR DELETE USING (current_user_role() = 'admin');

CREATE POLICY wa_flow_steps_select ON wa_flow_steps FOR SELECT USING (
  flow_id IN (SELECT id FROM wa_flows)
);
CREATE POLICY wa_flow_steps_insert ON wa_flow_steps FOR INSERT WITH CHECK (current_user_role() = 'admin');
CREATE POLICY wa_flow_steps_update ON wa_flow_steps FOR UPDATE
  USING (current_user_role() = 'admin')
  WITH CHECK (current_user_role() = 'admin');
CREATE POLICY wa_flow_steps_delete ON wa_flow_steps FOR DELETE USING (current_user_role() = 'admin');

CREATE POLICY wa_flow_runs_select ON wa_flow_runs FOR SELECT USING (
  lead_id IN (SELECT id FROM leads)
);
CREATE POLICY wa_flow_runs_insert ON wa_flow_runs FOR INSERT WITH CHECK (
  lead_id IN (SELECT id FROM leads)
  AND (
    current_user_role() = 'admin'
    OR (SELECT wa_enabled FROM profiles WHERE id = current_user_id())
  )
);
CREATE POLICY wa_flow_runs_update ON wa_flow_runs FOR UPDATE
  USING (started_by = current_user_id() OR current_user_role() = 'admin')
  WITH CHECK (started_by = current_user_id() OR current_user_role() = 'admin');

-- ─── 8. Re-insert bootstrap admin ─────────────────────────────────────────────
INSERT INTO profiles (firebase_uid, full_name, email, role, is_active)
VALUES ('YNMxtjytPWfuBtHKsouhOCwvu642', 'Andrew Yap', 'andrewyapcf@gmail.com', 'admin', true);

-- ─── Message wording (same as andrew.my; edit in the app) ─────────────────────
INSERT INTO wa_templates (system_key, name, body, created_by)
SELECT t.system_key, t.name, t.body, a.id
FROM (VALUES
  ('medical_health_assured', 'Auto Quote: Health Assured (ages 0 to 50)',
'*Quote for {{person_name}}*
Born {{person_dob}} · Age {{age}}

Allianz Medical Card
📊 Annual limit: RM3 mil
♾️ Lifetime limit: Unlimited
🛏️ Room & Board: RM 200 / day
🎉 Welcome discount: 20%
🤝 Co-insurance: {{co_insurance}}% or RM {{co_insurance_cap}} cap per year
💳 Premium: RM {{price}} / month

✅ Complimentary life insurance RM 50k
✅ Cover all type of hospitalization
✅ Cover up to 100 years old
✅ Compliant with latest bank negara guideline on cost saving
✅ No need referral letter from clinic for admission'),
  ('medical_health_insured', 'Auto Quote: Health Insured (ages 51 to 70)',
'*Quote for {{person_name}}*
Born {{person_dob}} · Age {{age}}

Allianz Medical Card
📊 Annual limit: RM2 mil
♾️ Lifetime limit: Unlimited
🛏️ Room & Board: RM 200 / day
💰 Deductible: RM {{deductible}} per year
💳 Premium: RM {{price}} / month

✅ Cover all type of hospitalization
✅ Cover up to 100 years old
✅ No increment in the past 7 years in Allianz
✅ No need referral letter from clinic for admission'),
  ('quote_thank_you', 'Auto Quote: Thank You (no quote possible)',
'Hi {{first_name}}, this is {{sender_name}}. Thanks for your enquiry.

We''ve got your details and we''ll get back to you within 24 hours. If something''s easier to explain by message, just reply here.

{{sender_name}}')
) AS t(system_key, name, body)
CROSS JOIN (
  SELECT id FROM profiles WHERE role = 'admin' ORDER BY is_active DESC, created_at LIMIT 1
) a;

COMMIT;
