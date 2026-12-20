import type { Sql, TransactionSql } from 'postgres'
import type { IncomingMessage } from './incoming.ts'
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

export async function saveIncomingMessage(sql: Sql, message: IncomingMessage): Promise<SaveResult> {
  const { phone, lid } = message
  return sql.begin(async (tx): Promise<SaveResult> => {
    const [owner] = await tx<{ id: string; full_name: string }[]>`
      SELECT p.id, p.full_name
      FROM wa_instances wi
      JOIN profiles p ON p.id = wi.profile_id
      WHERE wi.instance_name = ${message.instanceName}
        AND p.is_active AND p.wa_enabled AND p.wa_inbox_enabled
    `
    if (!owner) return 'ignored'

    // One message at a time per number, so a new contact can't get two chats.
    await tx`SELECT pg_advisory_xact_lock(hashtext('wa_inbox'), hashtext(${owner.id}))`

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
        contact_name = COALESCE(${message.contactName}, contact_name),
        matched_by = CASE WHEN lead_id IS NULL AND ${leadId}::uuid IS NOT NULL THEN 'phone' ELSE matched_by END,
        lead_id = COALESCE(lead_id, ${leadId}::uuid),
        last_in_at = GREATEST(last_in_at, ${message.direction === 'in' ? at : null}::timestamptz),
        last_out_at = GREATEST(last_out_at, ${message.direction === 'out' ? at : null}::timestamptz)
      WHERE id = ${chat.id}::uuid
    `
    const linkedLead = chat.lead_id ?? leadId
    if (inserted.length > 0 && message.direction === 'in' && linkedLead) await stopFlows(tx, linkedLead, at)
    return inserted.length > 0 ? 'saved' : 'duplicate'
  }) as Promise<SaveResult>
}
