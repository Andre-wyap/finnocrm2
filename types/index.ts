import type { SystemTemplateKey } from '@/lib/auto-quote/quote'

// ─── Enums ────────────────────────────────────────────────────────────────────

export type Role = 'agent' | 'team_leader' | 'subadmin' | 'admin'
export type LeadStatus = 'unassigned' | 'lead' | 'approach' | 'follow_up' | 'potential' | 'closed' | 'issued' | 'lost'
export type Gender = 'male' | 'female'
export type SmokingStatus = 'smoker' | 'non_smoker'
export type Product = 'medical' | 'critical_illness' | 'life' | 'personal_accident'
export type ActivityType =
  | 'remark'
  | 'call'
  | 'status_change'
  | 'field_change'
  | 'assignment'
  | 'archive'
  | 'restore'
  | 'wa_message'
export type WaInstanceStatus = 'disconnected' | 'connecting' | 'connected'
export type WaJobStatus = 'pending' | 'processing' | 'sent' | 'failed' | 'cancelled'
export type WaRunStatus = 'running' | 'completed' | 'cancelled' | 'failed'

// ─── Tables ───────────────────────────────────────────────────────────────────

export interface Team {
  id: string
  name: string
  subadmin_id: string
  created_at: string
}

export interface TeamSource {
  id: string
  team_id: string
  source: string
  created_at: string
}

/** An auto quote landing page and the user its leads go to; a user can have several (§8c). */
export interface AutoQuoteLink {
  source: string
  profile_id: string
  is_active: boolean
}

export type AutoQuoteStatus = 'pending' | 'queued' | 'sent' | 'skipped' | 'failed'

/** How a lead's auto quote is going, for the lead card. */
export interface LeadAutoQuote {
  status: AutoQuoteStatus
  note: string | null
  messages: {
    id: string
    description: string | null
    status: WaJobStatus
    run_at: string
    sent_at: string | null
    last_error: string | null
  }[]
}

/** What the admin sees at the top of the Auto Quote tab. */
export interface AutoQuoteOverview {
  links: {
    source: string
    is_active: boolean
    full_name: string
    wa_status: WaInstanceStatus | null
    status_checked_at: string | null
  }[]
  has_live_prices: boolean
  templates: { system_key: SystemTemplateKey; is_active: boolean; has_attachment: boolean }[]
  waiting: number
  failed_this_week: number
  disconnected: string[]
}

export interface PriceListSummary {
  effective_from: string
  count: number
  status: 'live' | 'upcoming' | 'old'
}

export interface Profile {
  id: string
  firebase_uid: string
  full_name: string
  email: string
  phone: string | null
  role: Role
  team_id: string | null
  is_active: boolean
  wa_enabled: boolean
  /** Both WhatsApp switches on, as /api/me reports it. */
  wa_inbox_enabled?: boolean
  created_at: string
}

export interface WaInstance {
  id: string
  profile_id: string
  instance_name: string
  status: WaInstanceStatus
  phone_number: string | null
  connected_at: string | null
  created_at: string
  updated_at: string
}

/** One client's conversation with one user's number (§8d). */
export interface WaChat {
  id: string
  owner_profile_id: string | null // null = the user was deleted
  owner_name: string
  phone: string | null // null = WhatsApp hides the number
  contact_name: string | null
  matched_by: 'phone' | 'claude' | 'user' | null
  last_in_at: string | null
  last_out_at: string | null
  archived_at: string | null
  needs_reply: boolean
  lead_id: string | null
  lead_name: string | null // null with a lead_id = a lead this user can't see
  lead_status: LeadStatus | null
  lead_agent_id: string | null
  last_body?: string | null
  last_media_type?: string | null
  last_direction?: 'in' | 'out' | null
}

export interface WaChatMessage {
  id: string
  direction: 'in' | 'out'
  source: 'live' | 'history' | 'crm'
  body: string | null
  media_type: string | null
  sent_at: string
  created_at: string
}

/** An approved answer, or a quote, offered for the client's newest message. */
export interface WaSuggestion {
  id: string
  topic: string
  body: string
  quote: WaQuoteDetails | null
}

/** What a quote, or a question about one, was worked out from. */
export interface WaQuoteDetails {
  /** Everyone quoted in this message. Empty for a question. */
  people: {
    key: string
    label: string
    date_of_birth: string
    gender: 'male' | 'female'
    /** Null for a child, who is never priced as a smoker. */
    smoker: boolean | null
    age: number
    plan: string
    monthly: number
  }[]
  /** Each brochure once, sent after the message. */
  brochures: { template_id: string; file_name: string }[]
  /** The client's own details as they typed them, saved on their lead when this is sent. */
  from_chat: { date_of_birth?: string; gender?: 'male' | 'female'; smoking_status?: 'smoker' | 'non_smoker' }
  /** Whether it asks for their name or mobile number. */
  asks: { name: boolean; phone: boolean }
  /** The number is already another agent's lead. */
  other_agent: boolean
}

export interface WaMedia {
  id: string
  file_name: string
  mime_type: string
  size_bytes: number
  uploaded_by: string
  created_at: string
}

export interface WaTemplate {
  id: string
  name: string
  body: string
  media_id: string | null
  media_file_name: string | null
  media_mime_type: string | null
  media_size_bytes: number | null
  is_active: boolean
  /** Set on auto quote's own messages, which aren't offered for flows or one-off sends. */
  system_key: SystemTemplateKey | null
  created_by: string
  created_at: string
  updated_at: string
}

export interface WaFlowStep {
  id: string
  flow_id: string
  step_order: number
  template_id: string
  template_name: string
  delay_minutes: number
}

export interface WaFlow {
  id: string
  name: string
  is_active: boolean
  created_by: string
  created_at: string
  updated_at: string
  steps: WaFlowStep[]
}

export interface WaFlowRun {
  id: string
  flow_id: string
  flow_name: string
  lead_id: string
  sender_profile_id: string
  sender_name: string
  status: WaRunStatus
  current_step: number
  total_steps: number
  next_send_at: string | null
  last_error: string | null
  started_by: string
  started_at: string
  finished_at: string | null
}

export interface WaJob {
  id: string
  run_id: string | null
  flow_step_id: string | null
  lead_id: string
  template_id: string
  kind: 'template' | 'text' | 'document'
  depends_on: string | null
  sender_profile_id: string
  run_at: string
  status: WaJobStatus
  attempts: number
  last_error: string | null
  processing_started_at: string | null
  sent_at: string | null
  created_at: string
}

export interface Lead {
  id: string
  full_name: string
  date_of_birth: string | null
  gender: Gender | null
  smoking_status: SmokingStatus | null
  mobile: string
  email: string | null
  state: string | null
  source: string
  team_id: string | null
  product_interest: Product[]
  status: LeadStatus
  assigned_agent_id: string | null
  assigned_by: string | null
  assigned_at: string | null
  case_size: number | null
  possible_duplicate: boolean
  archived_at: string | null
  archived_by: string | null
  raw_payload: Record<string, unknown> | null
  auto_quote_status: AutoQuoteStatus | null // null = not an auto quote lead
  auto_quote_note: string | null
  not_on_whatsapp: boolean
  created_at: string
  updated_at: string
}

export interface Activity {
  id: string
  lead_id: string
  user_id: string | null // null = done by the system
  type: ActivityType
  content: string | null
  field_name: string | null
  old_value: string | null
  new_value: string | null
  created_at: string
}

/** An answer to a common client question. Only approved ones can be used in chats. */
export interface WaReply {
  id: string
  topic: string
  /** When to use it. */
  summary: string
  body: string
  keywords: string[]
  status: 'draft' | 'approved'
  /** What the admin should check before approving. */
  review_note: string | null
  updated_at: string
}
