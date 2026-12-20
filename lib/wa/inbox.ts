import { randomUUID } from 'node:crypto'
import type { Sql, TransactionSql } from 'postgres'
import { queueFiles } from './files.ts'
import { GREETING_LIKE, isGreeting, type ContactNames, type IncomingMessage } from './incoming.ts'
import { normalizeWhatsAppNumber } from './phone.ts'

// Saves WhatsApp messages for users with the inbox permission (claude.md §8d).
// Runs on the privileged connection: the webhook has no signed-in user.

export type SaveResult = 'saved' | 'duplicate' | 'ignored'

type ChatRow = {
  id: string; phone: string | null; lid: string | null
  lead_id: string | null; matched_by: string | null; archived: boolean
}

/** The newest open lead with this number that is assigned to the number's user. */
async function findLead(tx: TransactionSql, ownerId: string, phone: string): Promise<string | null> {
  // Leads hold numbers however they were typed, so compare the ends, then the whole.
  const rows = await tx<{ id: string; mobile: string }[]>`
    SELECT id, mobile FROM leads
    WHERE assigned_agent_id = ${ownerId}::uuid
      AND archived_at IS NULL
      AND right(regexp_replace(mobile, '[^0-9]', '', 'g'), 7) = ${phone.slice(-7)}
    ORDER BY (status = 'lost'), created_at DESC
  `
  return rows.find((row) => normalizeWhatsAppNumber(row.mobile) === phone)?.id ?? null
}

/** Every open lead of this user by phone number, with the same preference as findLead. */
async function leadsByPhone(tx: TransactionSql, ownerId: string): Promise<Map<string, string>> {
  const leads = await tx<{ id: string; mobile: string }[]>`
    SELECT id, mobile FROM leads
    WHERE assigned_agent_id = ${ownerId}::uuid AND archived_at IS NULL
    ORDER BY (status = 'lost'), created_at DESC
  `
  const byPhone = new Map<string, string>()
  for (const lead of leads) {
    const phone = normalizeWhatsAppNumber(lead.mobile)
    if (phone && !byPhone.has(phone)) byPhone.set(phone, lead.id)
  }
  return byPhone
}

/**
 * Links this user's unlinked chats to leads they have just been given, rather
 * than waiting for the next message. The assignment is already saved, so a
 * problem here is only logged.
 */
export async function linkChatsToAssignedLeads(sql: Sql, ownerId: string): Promise<number> {
  try {
    return await sql.begin(async (tx): Promise<number> => {
      // 'user' without a lead means they unlinked it, so it stays that way.
      const chats = await tx<{ id: string; phone: string }[]>`
        SELECT id, phone FROM wa_chats
        WHERE owner_profile_id = ${ownerId}::uuid AND lead_id IS NULL AND phone IS NOT NULL
          AND archived_at IS NULL AND matched_by IS DISTINCT FROM 'user'
      `
      if (chats.length === 0) return 0
      const leads = await leadsByPhone(tx, ownerId)
      const links = chats.filter((chat) => leads.has(chat.phone))
      if (links.length === 0) return 0
      const result = await tx`
        UPDATE wa_chats c SET lead_id = n.lead_id, matched_by = 'phone'
        FROM unnest(
          ${links.map((chat) => chat.id)}::uuid[], ${links.map((chat) => leads.get(chat.phone)!)}::uuid[]
        ) AS n(id, lead_id)
        WHERE c.id = n.id AND c.lead_id IS NULL AND c.matched_by IS DISTINCT FROM 'user'
      `
      return result.count
    }) as number
  } catch (err) {
    console.error('Could not link WhatsApp chats after assigning:', (err as { code?: string })?.code ?? 'unknown error')
    return 0
  }
}

/** WhatsApp hid the number at first, so the same client has two chats. Keep the first. */
async function mergeChats(tx: TransactionSql, keep: ChatRow, extra: ChatRow): Promise<void> {
  await tx`
    UPDATE wa_messages m SET chat_id = ${keep.id}::uuid
    WHERE chat_id = ${extra.id}::uuid AND NOT EXISTS (
      SELECT 1 FROM wa_messages k
      WHERE k.chat_id = ${keep.id}::uuid AND k.wa_message_id = m.wa_message_id
    )
  `
  await tx`UPDATE wa_suggestions SET chat_id = ${keep.id}::uuid WHERE chat_id = ${extra.id}::uuid`
  const [old] = await tx`DELETE FROM wa_chats WHERE id = ${extra.id}::uuid RETURNING *`
  await tx`
    UPDATE wa_chats SET
      lid = COALESCE(lid, ${old.lid}),
      contact_name = COALESCE(contact_name, ${old.contact_name}),
      matched_by = CASE WHEN lead_id IS NULL THEN ${old.matched_by} ELSE matched_by END,
      lead_id = COALESCE(lead_id, ${old.lead_id}::uuid),
      quote_state = COALESCE(quote_state, ${old.quote_state}),
      last_in_at = GREATEST(last_in_at, ${old.last_in_at}::timestamptz),
      last_out_at = GREATEST(last_out_at, ${old.last_out_at}::timestamptz),
      -- The moved messages may not have been read yet, so Claude looks again.
      claude_checked_at = LEAST(claude_checked_at, ${old.claude_checked_at}::timestamptz)
    WHERE id = ${keep.id}::uuid
  `
}

/** The client answered, so the automatic follow-ups stop. */
async function stopFlows(tx: TransactionSql, leadId: string, repliedAt: Date): Promise<void> {
  const runs = await tx<{ id: string; name: string }[]>`
    UPDATE wa_flow_runs r
    SET status = 'cancelled', last_error = 'The lead replied', finished_at = now()
    FROM wa_flows f
    WHERE f.id = r.flow_id AND r.lead_id = ${leadId}::uuid
      AND r.status = 'running' AND r.started_at < ${repliedAt}
    RETURNING r.id, f.name
  `
  for (const run of runs) {
    await tx`
      UPDATE wa_jobs
      SET status = 'cancelled', last_error = 'The lead replied', processing_started_at = NULL
      WHERE run_id = ${run.id}::uuid AND status IN ('pending', 'processing')
    `
    await tx`
      INSERT INTO activities (lead_id, user_id, type, content)
      VALUES (${leadId}::uuid, NULL, 'remark', ${`Flow “${run.name}” stopped because the lead replied on WhatsApp`})
    `
  }
}

type Owner = { id: string; full_name: string }

/** The number's user, if their inbox is on. Saves one at a time per number, so a new contact can't get two chats. */
async function lockOwner(tx: TransactionSql, instanceName: string): Promise<Owner | null> {
  const [owner] = await tx<Owner[]>`
    SELECT p.id, p.full_name
    FROM wa_instances wi
    JOIN profiles p ON p.id = wi.profile_id
    WHERE wi.instance_name = ${instanceName}
      AND p.is_active AND p.wa_enabled AND p.wa_inbox_enabled
  `
  if (!owner) return null
  await tx`SELECT pg_advisory_xact_lock(hashtext('wa_inbox'), hashtext(${owner.id}))`
  return owner
}

export async function saveIncomingMessage(sql: Sql, message: IncomingMessage): Promise<SaveResult> {
  const { phone, lid } = message
  return sql.begin(async (tx): Promise<SaveResult> => {
    const owner = await lockOwner(tx, message.instanceName)
    if (!owner) return 'ignored'

    const found = await tx<ChatRow[]>`
      SELECT id, phone, lid, lead_id, matched_by, archived_at IS NOT NULL AS archived
      FROM wa_chats
      WHERE owner_profile_id = ${owner.id}::uuid AND (phone = ${phone} OR lid = ${lid})
      ORDER BY (phone IS NOT DISTINCT FROM ${phone}) DESC
    `
    let chat = found[0]
    if (chat && found[1]) await mergeChats(tx, chat, found[1])
    if (!chat) {
      ;[chat] = await tx<ChatRow[]>`
        INSERT INTO wa_chats (owner_profile_id, owner_name, phone, lid)
        VALUES (${owner.id}::uuid, ${owner.full_name}, ${phone}, ${lid})
        RETURNING id, phone, lid, lead_id, matched_by, false AS archived
      `
    }
    if (chat.archived) return 'ignored'

    const inserted = await tx`
      INSERT INTO wa_messages (chat_id, wa_message_id, direction, source, body, media_type, sent_at)
      VALUES (
        ${chat.id}::uuid, ${message.messageId}, ${message.direction}, ${message.source},
        ${message.body}, ${message.mediaType}, ${message.sentAt}
      )
      ON CONFLICT (chat_id, wa_message_id) DO NOTHING
      RETURNING id
    `
    if (inserted.length > 0) await queueFiles(tx, chat.id, [message])
    // A CRM message can arrive twice, once as an ordinary one. Either order ends as 'crm'.
    if (inserted.length === 0 && message.source === 'crm') {
      await tx`
        UPDATE wa_messages SET source = 'crm'
        WHERE chat_id = ${chat.id}::uuid AND wa_message_id = ${message.messageId}
      `
    }

    const knownPhone = chat.phone ?? phone
    // 'user' without a lead means they unlinked it, so it stays that way.
    const leadId = knownPhone && chat.matched_by !== 'user' ? await findLead(tx, owner.id, knownPhone) : null
    const at = message.sentAt
    await tx`
      UPDATE wa_chats SET
        phone = COALESCE(phone, ${phone}),
        lid = COALESCE(lid, ${lid}),
        contact_name = COALESCE(contact_name, ${message.contactName}),
        matched_by = CASE WHEN lead_id IS NULL AND ${leadId}::uuid IS NOT NULL THEN 'phone' ELSE matched_by END,
        lead_id = COALESCE(lead_id, ${leadId}::uuid),
        last_in_at = GREATEST(last_in_at, ${message.direction === 'in' ? at : null}::timestamptz),
        last_out_at = GREATEST(last_out_at, ${message.direction === 'out' && !isGreeting(message.body) ? at : null}::timestamptz)
      WHERE id = ${chat.id}::uuid
    `
    const linkedLead = chat.lead_id ?? leadId
    if (inserted.length > 0 && message.direction === 'in' && linkedLead) await stopFlows(tx, linkedLead, at)
    return inserted.length > 0 ? 'saved' : 'duplicate'
  }) as Promise<SaveResult>
}

/**
 * Saves a batch of past messages, all from one number. The batch can hold
 * thousands, so it works in bulk: Evolution gives up after 30 seconds. Safe to
 * repeat. Unlike a live message, an old one never stops a flow.
 */
export async function saveHistory(sql: Sql, messages: IncomingMessage[]): Promise<number> {
  if (messages.length === 0) return 0
  return sql.begin(async (tx): Promise<number> => {
    const owner = await lockOwner(tx, messages[0].instanceName)
    if (!owner) return 0

    const chats = await tx<(ChatRow & { contact_name: string | null })[]>`
      SELECT id, phone, lid, lead_id, matched_by, archived_at IS NOT NULL AS archived, contact_name
      FROM wa_chats WHERE owner_profile_id = ${owner.id}::uuid
    `
    type Contact = {
      phone: string | null; lid: string | null; name: string | null
      chat: (typeof chats)[number] | undefined; messages: IncomingMessage[]
    }
    const byPhone = new Map<string, Contact>()
    const byLid = new Map<string, Contact>()
    const contacts = new Set<Contact>()
    const index = (contact: Contact) => {
      if (contact.phone) byPhone.set(contact.phone, contact)
      if (contact.lid) byLid.set(contact.lid, contact)
      contacts.add(contact)
    }
    for (const chat of chats) index({ phone: chat.phone, lid: chat.lid, name: chat.contact_name, chat, messages: [] })

    for (const message of messages) {
      const a = message.phone ? byPhone.get(message.phone) : undefined
      const b = message.lid ? byLid.get(message.lid) : undefined
      const contact = a ?? b ?? { phone: null, lid: null, name: null, chat: undefined, messages: [] }
      if (a && b && a !== b) {
        // The same client under their number and their hidden ID.
        if (a.chat && b.chat) await mergeChats(tx, a.chat, b.chat)
        else a.chat ??= b.chat
        a.messages.push(...b.messages)
        a.name ??= b.name
        contacts.delete(b)
      }
      contact.phone ??= message.phone
      contact.lid ??= message.lid
      contact.name ??= message.contactName
      contact.messages.push(message)
      index(contact)
    }

    const touched = [...contacts].filter((contact) => contact.messages.length > 0 && !contact.chat?.archived)
    const added = touched.filter((contact) => !contact.chat)
    if (added.length > 0) {
      const leadByPhone = await leadsByPhone(tx, owner.id)
      const rows = added.map((contact) => {
        const leadId = (contact.phone && leadByPhone.get(contact.phone)) || null
        return {
          id: randomUUID(), owner_profile_id: owner.id, owner_name: owner.full_name,
          phone: contact.phone, lid: contact.lid, contact_name: contact.name,
          lead_id: leadId, matched_by: leadId ? 'phone' : null,
        }
      })
      for (let i = 0; i < rows.length; i += 1000) await tx`INSERT INTO wa_chats ${tx(rows.slice(i, i + 1000))}`
      added.forEach((contact, i) => { contact.chat = { ...rows[i], archived: false } })
    }

    // Existing chats only gain what they were missing.
    for (const { chat, phone, lid, name } of touched) {
      if (chat!.phone === phone && chat!.lid === lid && chat!.contact_name === name) continue
      await tx`
        UPDATE wa_chats SET
          phone = COALESCE(phone, ${phone}), lid = COALESCE(lid, ${lid}), contact_name = COALESCE(contact_name, ${name})
        WHERE id = ${chat!.id}::uuid
      `
    }

    const rows = touched.flatMap((contact) => contact.messages.map((message) => ({
      chat_id: contact.chat!.id, wa_message_id: message.messageId, direction: message.direction,
      source: message.source, body: message.body, media_type: message.mediaType, sent_at: message.sentAt,
    })))
    let saved = 0
    for (let i = 0; i < rows.length; i += 2000) {
      const result = await tx`
        INSERT INTO wa_messages ${tx(rows.slice(i, i + 2000))} ON CONFLICT (chat_id, wa_message_id) DO NOTHING
      `
      saved += result.count
    }
    for (const contact of touched) await queueFiles(tx, contact.chat!.id, contact.messages)
    await tx`
      UPDATE wa_chats c SET
        last_in_at = GREATEST(c.last_in_at, m.last_in), last_out_at = GREATEST(c.last_out_at, m.last_out)
      FROM (
        SELECT chat_id, max(sent_at) FILTER (WHERE direction = 'in') AS last_in,
               max(sent_at) FILTER (WHERE direction = 'out' AND COALESCE(body, '') NOT ILIKE ${GREETING_LIKE}) AS last_out
        FROM wa_messages WHERE chat_id = ANY(${touched.map((contact) => contact.chat!.id)}::uuid[])
        GROUP BY chat_id
      ) m
      WHERE c.id = m.chat_id
    `
    return saved
  }) as Promise<number>
}

/** Names chats that have none. A name from the user's own phonebook replaces any other. */
export async function saveContactNames(sql: Sql, { instanceName, contacts, fromPhonebook }: ContactNames): Promise<number> {
  if (contacts.length === 0) return 0
  return sql.begin(async (tx): Promise<number> => {
    const owner = await lockOwner(tx, instanceName)
    if (!owner) return 0
    const result = await tx`
      UPDATE wa_chats c SET contact_name = n.name
      FROM unnest(
        ${contacts.map((contact) => contact.phone)}::text[],
        ${contacts.map((contact) => contact.lid)}::text[],
        ${contacts.map((contact) => contact.name)}::text[]
      ) AS n(phone, lid, name)
      WHERE c.owner_profile_id = ${owner.id}::uuid AND (c.phone = n.phone OR c.lid = n.lid)
        AND (c.contact_name IS NULL OR ${fromPhonebook}::boolean)
    `
    return result.count
  }) as Promise<number>
}
