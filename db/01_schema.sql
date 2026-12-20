-- Phase 1 — Enums, tables, indexes
-- Run as the postgres superuser (or the table owner role, NOT app_user).

-- ─── Enable pgcrypto for gen_random_uuid() ────────────────────────────────────
-- (Only needed for Postgres < 13; Postgres 13+ has gen_random_uuid() built in)
-- CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ─── Enums ────────────────────────────────────────────────────────────────────

CREATE TYPE role AS ENUM ('agent', 'team_leader', 'subadmin', 'admin');
CREATE TYPE lead_status AS ENUM ('unassigned', 'lead', 'approach', 'follow_up', 'potential', 'closed', 'issued', 'lost');
CREATE TYPE gender AS ENUM ('male', 'female');
CREATE TYPE smoking_status AS ENUM ('smoker', 'non_smoker');
CREATE TYPE product AS ENUM ('medical', 'critical_illness', 'life', 'personal_accident');
CREATE TYPE activity_type AS ENUM ('remark', 'call', 'status_change', 'field_change', 'assignment', 'archive', 'restore', 'wa_message');
CREATE TYPE wa_instance_status AS ENUM ('disconnected', 'connecting', 'connected');
CREATE TYPE wa_job_status AS ENUM ('pending', 'processing', 'sent', 'failed', 'cancelled');
CREATE TYPE wa_run_status AS ENUM ('running', 'completed', 'cancelled', 'failed');

-- ─── Tables ───────────────────────────────────────────────────────────────────

CREATE TABLE teams (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  subadmin_id uuid,                         -- FK added after profiles
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE profiles (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firebase_uid text NOT NULL UNIQUE,        -- Firebase Auth UID (28-char string, not a uuid)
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

-- Back-fill the FK now that profiles exists
ALTER TABLE teams
  ADD CONSTRAINT fk_teams_subadmin
  FOREIGN KEY (subadmin_id) REFERENCES profiles(id) ON DELETE SET NULL;

-- Source → team routing map (one landing-page source belongs to one team)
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

-- leads → activities highlight pointer (added here since activities is defined
-- after leads). ON DELETE SET NULL: deleting the remark clears the highlight.
ALTER TABLE leads
  ADD CONSTRAINT leads_highlighted_activity_id_fkey
  FOREIGN KEY (highlighted_activity_id) REFERENCES activities(id) ON DELETE SET NULL;

-- One Evolution API instance per WhatsApp-enabled user (§WHATSAPP_AUTOMATION_PLAN)
CREATE TABLE wa_instances (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id    uuid NOT NULL UNIQUE REFERENCES profiles(id) ON DELETE CASCADE,
  instance_name text NOT NULL UNIQUE,       -- Evolution API instance name (finno_<profile uuid>)
  status        wa_instance_status NOT NULL DEFAULT 'disconnected',
  phone_number  text,                       -- connected WhatsApp number (from ownerJid)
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

-- ─── Indexes ──────────────────────────────────────────────────────────────────

CREATE INDEX idx_leads_assigned_agent   ON leads(assigned_agent_id);
CREATE INDEX idx_leads_status           ON leads(status);
CREATE INDEX idx_leads_mobile           ON leads(mobile);
CREATE INDEX idx_leads_active           ON leads(created_at) WHERE archived_at IS NULL;
CREATE INDEX idx_leads_team_id          ON leads(team_id) WHERE archived_at IS NULL;
CREATE INDEX idx_activities_lead_id     ON activities(lead_id);
CREATE INDEX idx_profiles_firebase_uid  ON profiles(firebase_uid);
CREATE INDEX idx_profiles_team_id       ON profiles(team_id);
CREATE INDEX idx_team_sources_team_id   ON team_sources(team_id);
CREATE INDEX idx_wa_jobs_due            ON wa_jobs(status, run_at) WHERE status = 'pending';
CREATE INDEX idx_wa_jobs_run_id         ON wa_jobs(run_id) WHERE run_id IS NOT NULL;
CREATE INDEX idx_wa_jobs_depends_on ON wa_jobs(depends_on) WHERE depends_on IS NOT NULL;
CREATE INDEX idx_wa_jobs_lead_id ON wa_jobs(lead_id);
CREATE INDEX idx_leads_auto_quote_pending ON leads(created_at) WHERE auto_quote_status = 'pending';
CREATE INDEX idx_wa_jobs_processing_started ON wa_jobs(processing_started_at) WHERE status = 'processing';
CREATE UNIQUE INDEX idx_wa_flow_runs_one_running_per_lead ON wa_flow_runs(lead_id) WHERE status = 'running';
CREATE INDEX idx_wa_flow_runs_lead      ON wa_flow_runs(lead_id, started_at DESC);

-- ─── Table grants ─────────────────────────────────────────────────────────────

-- app_user: needs SELECT/INSERT/UPDATE/DELETE — RLS restricts actual rows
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

-- intake_role: only needs to INSERT leads (and read for duplicate check + source→team lookup)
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

-- WhatsApp inbox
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
