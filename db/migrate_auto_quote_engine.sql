-- ============================================================================
-- Auto quote Slices 2-4: prices, quote messages, worker upgrades, lead status
-- Run as crm_user on the VPS BEFORE deploying the app code. Back up first:
--   docker exec crm-postgres pg_dump -U crm_user -d finno_crm > ~/finno_backup_$(date +%F_%H%M).sql
--
-- Adds tables and columns only; no existing rows change. Safe to re-run: the
-- three message templates are only added where they don't exist yet, so edited
-- wording is never overwritten. Never adds a price: those only ever come from
-- the admin's upload. On a new install, run this again after the first admin
-- profile exists, so the templates get added.
-- ============================================================================

BEGIN;

-- ─── Prices ───────────────────────────────────────────────────────────────────
-- One price list per effective_from date. The newest list that has started is live.
CREATE TABLE IF NOT EXISTS medical_prices (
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

GRANT SELECT, INSERT, UPDATE, DELETE ON medical_prices TO app_user;
GRANT SELECT ON medical_prices TO intake_role;

ALTER TABLE medical_prices ENABLE ROW LEVEL SECURITY;
ALTER TABLE medical_prices FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS medical_prices_admin ON medical_prices;
CREATE POLICY medical_prices_admin ON medical_prices FOR ALL
  USING (current_user_role() = 'admin')
  WITH CHECK (current_user_role() = 'admin');

-- ─── Built-in templates ───────────────────────────────────────────────────────
-- system_key marks the auto quote's own messages. The two plan templates'
-- attachments are the brochures.
ALTER TABLE wa_templates ADD COLUMN IF NOT EXISTS system_key text UNIQUE
  CHECK (system_key IN ('medical_health_assured', 'medical_health_insured', 'quote_thank_you'));

-- ─── Queue ────────────────────────────────────────────────────────────────────
-- template = flow or one-off (as before), text = auto quote message,
-- document = the template's attachment on its own (brochure).
ALTER TABLE wa_jobs ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'template'
  CHECK (kind IN ('template', 'text', 'document'));
ALTER TABLE wa_jobs ADD COLUMN IF NOT EXISTS body_rendered text;
ALTER TABLE wa_jobs ADD COLUMN IF NOT EXISTS description text;
-- Sent only after this job is sent.
ALTER TABLE wa_jobs ADD COLUMN IF NOT EXISTS depends_on uuid REFERENCES wa_jobs(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_wa_jobs_depends_on ON wa_jobs(depends_on) WHERE depends_on IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_wa_jobs_lead_id ON wa_jobs(lead_id);

-- One worker run at a time. Expires by itself if a run dies.
CREATE TABLE IF NOT EXISTS wa_worker_lock (
  id           boolean PRIMARY KEY DEFAULT true CHECK (id),
  token        uuid,
  locked_until timestamptz NOT NULL DEFAULT '-infinity'
);
INSERT INTO wa_worker_lock (id) VALUES (true) ON CONFLICT DO NOTHING;
ALTER TABLE wa_worker_lock ENABLE ROW LEVEL SECURITY;
ALTER TABLE wa_worker_lock FORCE ROW LEVEL SECURITY;
GRANT SELECT, UPDATE ON wa_worker_lock TO intake_role;

ALTER TABLE wa_instances ADD COLUMN IF NOT EXISTS status_checked_at timestamptz;
GRANT UPDATE (status, connected_at, status_checked_at) ON wa_instances TO intake_role;

-- ─── Lead status ──────────────────────────────────────────────────────────────
-- NULL = not an auto quote lead.
ALTER TABLE leads ADD COLUMN IF NOT EXISTS auto_quote_status text
  CHECK (auto_quote_status IN ('pending', 'queued', 'sent', 'skipped', 'failed'));
ALTER TABLE leads ADD COLUMN IF NOT EXISTS auto_quote_note text;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS not_on_whatsapp boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS idx_leads_auto_quote_pending ON leads(created_at) WHERE auto_quote_status = 'pending';
GRANT UPDATE (auto_quote_status, auto_quote_note, not_on_whatsapp) ON leads TO intake_role;
-- Lets the worker avoid repeating a remark.
GRANT SELECT ON activities TO intake_role;

-- A new mobile number hasn't been checked yet.
CREATE OR REPLACE FUNCTION clear_not_on_whatsapp()
  RETURNS trigger LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$ BEGIN NEW.not_on_whatsapp = false; RETURN NEW; END; $$;
REVOKE ALL ON FUNCTION clear_not_on_whatsapp() FROM PUBLIC;

DROP TRIGGER IF EXISTS leads_clear_not_on_whatsapp ON leads;
CREATE TRIGGER leads_clear_not_on_whatsapp
  BEFORE UPDATE ON leads
  FOR EACH ROW WHEN (NEW.mobile IS DISTINCT FROM OLD.mobile)
  EXECUTE FUNCTION clear_not_on_whatsapp();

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
) a
ON CONFLICT DO NOTHING;

COMMIT;
