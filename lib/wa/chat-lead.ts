import type { Sql, TransactionSql } from 'postgres'
import { todayInMalaysia } from '../age.ts'
import { familyRemark, readInfo, type QuoteInfo, type QuoteLead } from '../auto-quote/chat-quote.ts'
import type { WaQuoteDetails } from '../../types/index.ts'
import { normalizeWhatsAppNumber } from './phone.ts'

// The lead behind a chat that asks for a quote, and its family remark
// (claude.md §8d). Runs on the privileged connection, as "System".

/** `other_agent`: the number belongs to a lead this user may not take. */
export type LeadResult = 'linked' | 'assigned' | 'created' | 'other_agent' | 'none'

type Found = { id: string; mobile: string; status: string; assigned_agent_id: string | null; team_id: string | null }

/** Finds or makes the lead, so a quote always has somewhere to go. */
export async function ensureLead(sql: Sql, chatId: string, typedPhone: string | null): Promise<LeadResult> {
  return sql.begin(async (tx): Promise<LeadResult> => {
    const [owner] = await tx<{ id: string; full_name: string; role: string; team_id: string | null }[]>`
      SELECT p.id, p.full_name, p.role::text, p.team_id
      FROM wa_chats c JOIN profiles p ON p.id = c.owner_profile_id WHERE c.id = ${chatId}::uuid
    `
    if (!owner) return 'none'
    // The same number may be asking in two chats at once, or of two users.
    await tx`SELECT pg_advisory_xact_lock(hashtext('wa_chat_lead'))`
    const [chat] = await tx<{ phone: string | null; contact_name: string | null; lead_id: string | null; matched_by: string | null }[]>`
      SELECT phone, contact_name, lead_id, matched_by FROM wa_chats
      WHERE id = ${chatId}::uuid AND archived_at IS NULL FOR UPDATE
    `
    if (!chat) return 'none'
    if (chat.lead_id) return 'linked'
    const phone = chat.phone ?? typedPhone
    // 'user' without a lead means they unlinked it, so it stays that way.
    if (!phone || chat.matched_by === 'user') return 'none'

    const staff = await tx<{ phone: string }[]>`
      SELECT phone FROM profiles WHERE phone IS NOT NULL
      UNION ALL SELECT phone_number FROM wa_instances WHERE phone_number IS NOT NULL
    `
    if (staff.some((row) => normalizeWhatsAppNumber(row.phone) === phone)) return 'none'

    const matches = (await tx<Found[]>`
      SELECT id, mobile, status::text, assigned_agent_id, team_id FROM leads
      WHERE archived_at IS NULL AND right(regexp_replace(mobile, '[^0-9]', '', 'g'), 7) = ${phone.slice(-7)}
      ORDER BY (status = 'lost'), created_at DESC FOR UPDATE
    `).filter((lead) => normalizeWhatsAppNumber(lead.mobile) === phone)

    const link = (leadId: string) =>
      tx`UPDATE wa_chats SET lead_id = ${leadId}::uuid, matched_by = 'phone' WHERE id = ${chatId}::uuid`
    const mine = matches.find((lead) => lead.assigned_agent_id === owner.id)
    if (mine) {
      await link(mine.id)
      return 'linked'
    }
    if (matches.some((lead) => lead.assigned_agent_id && lead.status !== 'lost')) return 'other_agent'
    const pool = matches.find((lead) => !lead.assigned_agent_id)
    if (pool) {
      // Agents and team leaders can't take leads from another team's pool.
      const allowed = ['admin', 'subadmin'].includes(owner.role) || (pool.team_id !== null && pool.team_id === owner.team_id)
      if (!allowed) return 'other_agent'
      await tx`
        UPDATE leads SET assigned_agent_id = ${owner.id}::uuid, assigned_by = NULL, assigned_at = now(),
          team_id = ${owner.team_id}::uuid,
          status = CASE WHEN status = 'unassigned' THEN 'lead'::lead_status ELSE status END
        WHERE id = ${pool.id}::uuid
      `
      await tx`
        INSERT INTO activities (lead_id, user_id, type, content)
        VALUES (${pool.id}::uuid, NULL, 'assignment',
                ${`Auto-assigned to ${owner.full_name} (asked for a quote on their WhatsApp)`})
      `
      await link(pool.id)
      return 'assigned'
    }
    if (matches.length > 0) return 'other_agent'

    const [lead] = await tx<{ id: string }[]>`
      INSERT INTO leads (full_name, mobile, source, team_id, status, assigned_agent_id, assigned_at)
      VALUES (${chat.contact_name?.trim() || phone}, ${phone}, 'whatsapp', ${owner.team_id}::uuid, 'lead',
              ${owner.id}::uuid, now())
      RETURNING id
    `
    await tx`
      INSERT INTO activities (lead_id, user_id, type, content)
      VALUES (${lead.id}::uuid, NULL, 'assignment',
              ${`Lead created from a WhatsApp chat that asked for a quote, assigned to ${owner.full_name}`})
    `
    await link(lead.id)
    return 'created'
  }) as Promise<LeadResult>
}

/** Changes what's known about a chat's quotes, one change at a time, and its family remark. */
export async function updateQuoteInfo(
  sql: Sql, chatId: string, change: (info: QuoteInfo) => QuoteInfo
): Promise<{ info: QuoteInfo; lead: QuoteLead | null }> {
  return sql.begin(async (tx) => {
    const [chat] = await tx<{ quote_info: Partial<QuoteInfo> | null; quote_remark_id: string | null; lead_id: string | null }[]>`
      SELECT quote_info, quote_remark_id, lead_id FROM wa_chats WHERE id = ${chatId}::uuid FOR UPDATE
    `
    const info = change(readInfo(chat?.quote_info ?? null))
    const lead = chat?.lead_id ? await readLead(tx, chat.lead_id) : null
    if (chat) {
      const remarkId = chat.lead_id
        ? await saveRemark(tx, chat.lead_id, chat.quote_remark_id, familyRemark(info, lead, todayInMalaysia()))
        : chat.quote_remark_id
      await tx`
        UPDATE wa_chats SET quote_info = ${tx.json(info as never)}, quote_remark_id = ${remarkId}::uuid
        WHERE id = ${chatId}::uuid
      `
    }
    return { info, lead }
  }) as Promise<{ info: QuoteInfo; lead: QuoteLead | null }>
}

async function readLead(tx: TransactionSql, leadId: string): Promise<QuoteLead | null> {
  const [lead] = await tx<QuoteLead[]>`
    SELECT full_name, state, date_of_birth::text, gender::text, smoking_status::text
    FROM leads WHERE id = ${leadId}::uuid
  `
  return lead ?? null
}

/** One remark per lead, rewritten as things change rather than added again. */
async function saveRemark(
  tx: TransactionSql, leadId: string, remarkId: string | null, content: string | null
): Promise<string | null> {
  if (!content) return remarkId
  if (remarkId) {
    const [kept] = await tx`
      UPDATE activities SET content = ${content}
      WHERE id = ${remarkId}::uuid AND lead_id = ${leadId}::uuid RETURNING id
    `
    if (kept) return remarkId
  }
  const [added] = await tx<{ id: string }[]>`
    INSERT INTO activities (lead_id, user_id, type, content)
    VALUES (${leadId}::uuid, NULL, 'remark', ${content}) RETURNING id
  `
  return added.id
}

/** Remembers the name the client gave, also on a lead the CRM made for them. */
export async function nameLead(sql: Sql, chatId: string, name: string): Promise<void> {
  await sql`
    UPDATE leads l SET full_name = ${name} FROM wa_chats c
    WHERE c.id = ${chatId}::uuid AND l.id = c.lead_id AND (c.quote_info->>'lead_created')::boolean
      AND l.full_name IS DISTINCT FROM ${name}
  `
}

/** After a quote or question has gone out. */
export async function markQuoteSent(sql: Sql, chatId: string, sent: WaQuoteDetails): Promise<void> {
  const on = todayInMalaysia()
  await updateQuoteInfo(sql, chatId, (info) => ({
    ...info,
    name_asked: info.name_asked || sent.asks.name,
    phone_asked: info.phone_asked || sent.asks.phone,
    people: info.people.map((person) => {
      const quoted = sent.people.find((item) => item.key === person.key)
      // Their details may have changed since; then it still needs a new quote.
      const same = quoted && (!person.birthday || person.birthday === quoted.date_of_birth)
        && !person.unclear && (!person.gender || person.gender === quoted.gender)
        && (quoted.smoker === null || person.smoker === null || person.smoker === quoted.smoker)
      return same ? { ...person, quoted: { monthly: quoted.monthly, plan: quoted.plan, on } } : person
    }),
  }))
}
