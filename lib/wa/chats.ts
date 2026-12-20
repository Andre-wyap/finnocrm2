import type { Sql, TransactionSql } from 'postgres'
import type { WaChat, WaChatMessage, WaSuggestion } from '../../types/index.ts'
import { GREETING_LIKE } from './incoming.ts'

// Reading and linking chats (claude.md §8d). Every function runs inside
// withUser, so the database decides which chats the caller may see.

export const CHAT_FILTERS = ['all', 'needs_reply', 'unmatched'] as const
export type ChatFilter = (typeof CHAT_FILTERS)[number]

export type ChatQuery = {
  filter?: ChatFilter
  search?: string
  /** Only this user's number. Without it an admin gets everyone's. */
  ownerId?: string
  leadId?: string
  archived?: boolean
  /** Only chats with messages Claude hasn't checked. */
  unchecked?: boolean
  limit?: number
  offset?: number
}

const escapeLike = (text: string) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`

/** The client wrote last, within 30 days: imported chats go back much further. */
const needsReply = (tx: TransactionSql) =>
  tx`COALESCE(c.last_in_at > COALESCE(c.last_out_at, '-infinity') AND c.last_in_at > now() - interval '30 days', false)`

const chatColumns = (tx: TransactionSql) => tx`
  c.id, c.owner_profile_id, c.owner_name, c.phone, c.contact_name, c.matched_by,
  c.last_in_at, c.last_out_at, c.archived_at, c.lead_id,
  ${needsReply(tx)} AS needs_reply,
  l.full_name AS lead_name, l.status::text AS lead_status,
  l.assigned_agent_id AS lead_agent_id
`

export async function listChats(tx: TransactionSql, query: ChatQuery): Promise<WaChat[]> {
  const search = query.search?.trim().slice(0, 100) ?? ''
  const digits = search.replace(/\D/g, '').replace(/^0/, '')
  return tx<WaChat[]>`
    SELECT ${chatColumns(tx)}, m.body AS last_body, m.media_type AS last_media_type,
           m.direction AS last_direction
    FROM wa_chats c
    LEFT JOIN leads l ON l.id = c.lead_id
    LEFT JOIN LATERAL (
      SELECT body, media_type, direction FROM wa_messages
      WHERE chat_id = c.id ORDER BY sent_at DESC, created_at DESC LIMIT 1
    ) m ON true
    WHERE c.archived_at IS ${query.archived ? tx`NOT NULL` : tx`NULL`}
      ${query.ownerId ? tx`AND c.owner_profile_id = ${query.ownerId}::uuid` : tx``}
      ${query.leadId ? tx`AND c.lead_id = ${query.leadId}::uuid` : tx``}
      ${query.filter === 'needs_reply' ? tx`AND ${needsReply(tx)}` : tx``}
      ${query.filter === 'unmatched' ? tx`AND c.lead_id IS NULL` : tx``}
      ${query.unchecked
        ? tx`AND EXISTS (
            SELECT 1 FROM wa_messages n
            WHERE n.chat_id = c.id AND n.created_at > COALESCE(c.claude_checked_at, '-infinity')
          )`
        : tx``}
      ${search
        ? tx`AND (
            c.contact_name ILIKE ${escapeLike(search)} OR l.full_name ILIKE ${escapeLike(search)}
            ${digits.length >= 3 ? tx`OR c.phone LIKE ${`%${digits}%`}` : tx``}
          )`
        : tx``}
    ORDER BY needs_reply DESC, GREATEST(c.last_in_at, c.last_out_at) DESC NULLS LAST, c.id
    LIMIT ${query.limit ?? 50} OFFSET ${query.offset ?? 0}
  `
}

export async function getChat(tx: TransactionSql, id: string): Promise<WaChat | null> {
  const [chat] = await tx<WaChat[]>`
    SELECT ${chatColumns(tx)}
    FROM wa_chats c LEFT JOIN leads l ON l.id = c.lead_id
    WHERE c.id = ${id}::uuid
  `
  return chat ?? null
}

/** The newest messages, oldest first. */
export async function getMessages(tx: TransactionSql, chatId: string, limit: number): Promise<WaChatMessage[]> {
  const rows = await tx<WaChatMessage[]>`
    SELECT m.id, m.direction, m.source, m.body, m.media_type, m.sent_at, m.created_at,
           f.status AS file_status, f.mime_type AS file_mime, f.file_name
    FROM wa_messages m LEFT JOIN wa_message_files f ON f.message_id = m.id
    WHERE m.chat_id = ${chatId}::uuid
    ORDER BY m.sent_at DESC, m.created_at DESC, m.id
    LIMIT ${limit}
  `
  return [...rows].reverse()
}

/** Only while it still answers the newest message, and its answer is still approved and unchanged. */
export async function getSuggestion(tx: TransactionSql, chatId: string): Promise<WaSuggestion | null> {
  const [row] = await tx<WaSuggestion[]>`
    SELECT s.id, r.topic, s.body_rendered AS body
    FROM wa_suggestions s JOIN wa_common_replies r ON r.id = s.reply_id
    WHERE s.chat_id = ${chatId}::uuid AND s.status = 'new'
      AND r.status = 'approved' AND r.is_active AND r.updated_at <= s.created_at
      AND s.message_id = (
        SELECT id FROM wa_messages
        WHERE chat_id = ${chatId}::uuid AND NOT (direction = 'out' AND COALESCE(body, '') ILIKE ${GREETING_LIKE})
        ORDER BY sent_at DESC, created_at DESC, id LIMIT 1
      )
    ORDER BY s.created_at DESC LIMIT 1
  `
  return row ?? null
}

/** RLS lets only the number's own user do this. */
export async function settleSuggestion(
  tx: TransactionSql, id: string, chatId: string, status: 'sent' | 'dismissed', userId: string
): Promise<boolean> {
  const rows = await tx`
    UPDATE wa_suggestions SET status = ${status}, resolved_by = ${userId}::uuid, resolved_at = now()
    WHERE id = ${id}::uuid AND chat_id = ${chatId}::uuid AND status = 'new' RETURNING id
  `
  return rows.length > 0
}

/** False when the caller can't see the lead or may not change the chat. */
export async function linkChat(
  tx: TransactionSql, chatId: string, leadId: string | null, by: 'user' | 'claude'
): Promise<boolean> {
  if (leadId) {
    const [lead] = await tx`SELECT 1 FROM leads WHERE id = ${leadId}::uuid`
    if (!lead) return false
  }
  // An unlinked chat keeps matched_by = 'user', so Claude doesn't link it again.
  const rows = await tx`
    UPDATE wa_chats SET lead_id = ${leadId}::uuid, matched_by = ${by}
    WHERE id = ${chatId}::uuid AND archived_at IS NULL
    RETURNING id
  `
  return rows.length > 0
}

/** Everything sent through the CRM from this number today, replies included. */
export async function crmMessagesToday(sql: Sql | TransactionSql, ownerId: string): Promise<number> {
  const [row] = await sql<{ n: number }[]>`
    WITH today AS (
      SELECT date_trunc('day', now() AT TIME ZONE 'Asia/Kuala_Lumpur') AT TIME ZONE 'Asia/Kuala_Lumpur' AS start
    )
    -- Inbox users' queue sends are in both tables, so take the larger, not the sum.
    SELECT GREATEST(
      (SELECT count(*) FROM wa_jobs, today
       WHERE sender_profile_id = ${ownerId}::uuid AND status = 'sent' AND sent_at >= start),
      (SELECT count(*) FROM wa_messages m JOIN wa_chats c ON c.id = m.chat_id, today
       WHERE c.owner_profile_id = ${ownerId}::uuid AND m.source = 'crm' AND m.sent_at >= start)
    )::int AS n
  `
  return row.n
}
