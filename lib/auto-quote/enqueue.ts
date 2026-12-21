import type { Sql, TransactionSql } from 'postgres'
import { normalizeWhatsAppNumber } from '../wa/phone.ts'
import { composeQuote, loadQuoteSetup, type QuoteSetup } from './compose.ts'
import { setAutoQuoteStatus, systemRemark } from './lead-state.ts'

// Turns leads marked `pending` by intake into queued WhatsApp messages. Runs in
// the worker, never in intake, so nothing here can hold up or lose a lead.

type PendingLead = {
  id: string
  full_name: string
  mobile: string
  state: string | null
  date_of_birth: string | null
  gender: 'male' | 'female' | null
  smoking_status: 'smoker' | 'non_smoker' | null
  lead_status: string
  archived: boolean
  sender_id: string | null
  sender_name: string | null
  sender_ok: boolean | null
  page_on: boolean
}

const MAX_PER_RUN = 20

/** Is auto quote still on for the landing page this lead came from? */
export async function autoQuoteIsOn(sql: Sql | TransactionSql, leadId: string): Promise<boolean> {
  const rows = await sql`
    SELECT 1 FROM leads l
    JOIN auto_quote_sources q ON q.source = l.source AND q.is_active
    WHERE l.id = ${leadId}::uuid
  `
  return rows.length > 0
}

/**
 * Same person, same details, already messaged in the last 24 hours (a form sent
 * twice). A spouse on the same mobile has different details and still gets theirs.
 */
async function alreadyMessaged(tx: TransactionSql, lead: PendingLead): Promise<boolean> {
  const number = normalizeWhatsAppNumber(lead.mobile)
  const others = await tx<{ mobile: string }[]>`
    SELECT o.mobile
    FROM leads o
    WHERE o.id <> ${lead.id}::uuid
      AND o.created_at > now() - interval '24 hours'
      AND o.auto_quote_status IS NOT NULL
      AND o.date_of_birth IS NOT DISTINCT FROM ${lead.date_of_birth}::text::date
      AND o.gender::text IS NOT DISTINCT FROM ${lead.gender}::text
      AND o.smoking_status::text IS NOT DISTINCT FROM ${lead.smoking_status}::text
      AND EXISTS (
        SELECT 1 FROM wa_jobs j
        WHERE j.lead_id = o.id AND j.kind = 'text' AND j.status IN ('pending', 'processing', 'sent')
      )
  `
  return others.some((other) => normalizeWhatsAppNumber(other.mobile) === number)
}

async function queueOne(tx: TransactionSql, lead: PendingLead, setup: QuoteSetup): Promise<void> {
  const stop = async (status: 'skipped' | 'failed', note: string, remark = true) => {
    if (remark) await systemRemark(tx, lead.id, note)
    await setAutoQuoteStatus(tx, lead.id, status, note)
  }

  if (lead.archived) return stop('skipped', 'Lead is archived', false)
  if (lead.lead_status === 'lost') return stop('skipped', 'Lead is marked lost', false)
  if (!lead.page_on) return stop('skipped', 'Auto quote was switched off, send quote manually')
  if (!lead.sender_id || !lead.sender_ok) {
    return stop('skipped', 'The lead’s owner isn’t set up for WhatsApp, send quote manually')
  }
  if (!normalizeWhatsAppNumber(lead.mobile)) {
    return stop('failed', 'The mobile number isn’t valid, so no quote was sent')
  }
  if (await alreadyMessaged(tx, lead)) {
    return stop('skipped', 'Auto quote not sent again: the same person was messaged in the last 24 hours')
  }

  const quote = composeQuote(
    setup,
    lead,
    [{
      name: lead.full_name.trim(),
      relationship: null,
      dob: lead.date_of_birth,
      gender: lead.gender,
      smoker: lead.smoking_status === null ? null : lead.smoking_status === 'smoker',
    }],
    lead.sender_name ?? ''
  )
  for (const remark of quote.remarks) await systemRemark(tx, lead.id, remark)

  const insert = async (
    kind: 'text' | 'document',
    message: { template_id: string; body?: string; description: string },
    dependsOn: string | null
  ): Promise<string> => {
    const [job] = await tx<{ id: string }[]>`
      INSERT INTO wa_jobs (lead_id, template_id, sender_profile_id, kind, body_rendered, description, depends_on)
      VALUES (
        ${lead.id}::uuid, ${message.template_id}::uuid, ${lead.sender_id}::uuid,
        ${kind}, ${message.body ?? null}, ${message.description}, ${dependsOn}::uuid
      )
      RETURNING id
    `
    return job.id
  }

  if (quote.messages.length === 0) {
    if (quote.thankYou) await insert('text', quote.thankYou, null)
    await setAutoQuoteStatus(tx, lead.id, 'skipped', quote.remarks[0] ?? null)
    return
  }

  // Each message waits for the one before; the brochures wait for the last one.
  let previous: string | null = null
  for (const message of quote.messages) previous = await insert('text', message, previous)
  for (const brochure of quote.brochures) await insert('document', brochure, previous)
  await setAutoQuoteStatus(tx, lead.id, 'queued', null)
}

/** Queues messages for every pending lead. One bad lead never blocks the rest. */
export async function queuePendingAutoQuotes(sql: Sql): Promise<number> {
  const pending = await sql<{ id: string }[]>`
    SELECT id FROM leads WHERE auto_quote_status = 'pending' ORDER BY created_at LIMIT ${MAX_PER_RUN}
  `
  if (pending.length === 0) return 0
  const setup = await loadQuoteSetup(sql)

  let queued = 0
  for (const { id } of pending) {
    try {
      await sql.begin(async (tx) => {
        const [lead] = await tx<PendingLead[]>`
          SELECT l.id, l.full_name, l.mobile, l.state, l.date_of_birth::text,
                 l.gender::text, l.smoking_status::text, l.status::text AS lead_status,
                 l.archived_at IS NOT NULL AS archived,
                 p.id AS sender_id, p.full_name AS sender_name,
                 p.is_active AND p.wa_enabled AS sender_ok,
                 EXISTS (
                   SELECT 1 FROM auto_quote_sources q WHERE q.source = l.source AND q.is_active
                 ) AS page_on
          FROM leads l
          LEFT JOIN profiles p ON p.id = l.assigned_agent_id
          WHERE l.id = ${id}::uuid AND l.auto_quote_status = 'pending'
          FOR UPDATE OF l
        `
        if (lead) await queueOne(tx, lead, setup)
      })
      queued++
    } catch (err) {
      console.error('[auto-quote] could not queue lead', id, err)
      const note = 'The auto quote could not be prepared, send quote manually'
      await sql.begin(async (tx) => {
        await systemRemark(tx, id, note)
        await setAutoQuoteStatus(tx, id, 'failed', note)
      }).catch((e) => console.error('[auto-quote] could not mark lead as failed', id, e))
    }
  }
  return queued
}
