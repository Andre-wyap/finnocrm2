import type { Sql, TransactionSql } from 'postgres'
import { downloadFile, EvolutionError } from '@/lib/wa/evolution'
import type { IncomingMessage } from './incoming.ts'

// Saves the photos, voice notes and files in chats (claude.md §8d). WhatsApp
// deletes them from its servers after a while, so they are fetched as they
// arrive. Videos are left out on purpose.

const MAX_BYTES = 20 * 1024 * 1024
const MAX_ATTEMPTS = 5
/** Older files are usually gone from WhatsApp. */
const HISTORY_DAYS = 30

/** Notes which files to fetch. Safe to repeat. */
export async function queueFiles(tx: TransactionSql, chatId: string, messages: IncomingMessage[]): Promise<void> {
  const oldest = Date.now() - HISTORY_DAYS * 86_400_000
  for (const { file, messageId, sentAt } of messages) {
    if (!file || sentAt.getTime() < oldest) continue
    const tooLarge = file.sizeBytes > MAX_BYTES
    await tx`
      INSERT INTO wa_message_files (message_id, status, mime_type, file_name, fetch_ref)
      SELECT id, ${tooLarge ? 'too_large' : 'pending'}, ${file.mimeType}, ${file.fileName},
             ${tooLarge ? null : tx.json(file.ref as never)}
      FROM wa_messages WHERE chat_id = ${chatId}::uuid AND wa_message_id = ${messageId}
      ON CONFLICT (message_id) DO NOTHING
    `
  }
}

type DueFile = { message_id: string; fetch_ref: unknown; attempts: number; instance_name: string }

/** Takes the next file, and holds it for five minutes so nothing else fetches it too. */
async function claim(sql: Sql): Promise<DueFile | undefined> {
  const [file] = await sql<DueFile[]>`
    UPDATE wa_message_files f SET next_try_at = now() + interval '5 minutes'
    FROM wa_messages m, wa_chats c, wa_instances wi
    WHERE f.message_id = (
        SELECT d.message_id FROM wa_message_files d
        JOIN wa_messages dm ON dm.id = d.message_id
        JOIN wa_chats dc ON dc.id = dm.chat_id AND dc.archived_at IS NULL
        JOIN wa_instances di ON di.profile_id = dc.owner_profile_id AND di.status = 'connected'
        WHERE d.status = 'pending' AND d.next_try_at <= now()
        ORDER BY dm.sent_at DESC LIMIT 1 FOR UPDATE OF d SKIP LOCKED
      )
      AND m.id = f.message_id AND c.id = m.chat_id AND wi.profile_id = c.owner_profile_id
    RETURNING f.message_id, f.fetch_ref, f.attempts, wi.instance_name
  `
  return file
}

let running = false

/** Fetches waiting files one at a time, to keep memory low. Never throws. */
export async function saveDueFiles(sql: Sql, budgetMs = 50_000): Promise<void> {
  if (running) return
  running = true
  const deadline = Date.now() + budgetMs
  try {
    while (Date.now() < deadline) {
      const file = await claim(sql)
      if (!file) return
      let data: Buffer | null = null
      try {
        data = await downloadFile(file.instance_name, file.fetch_ref)
      } catch (err) {
        // The WhatsApp server is down: not this file's fault, so it isn't counted.
        if (err instanceof EvolutionError && err.kind === 'unreachable') return
      }
      if (data && data.length > 0) {
        const tooLarge = data.length > MAX_BYTES
        await sql`
          UPDATE wa_message_files SET status = ${tooLarge ? 'too_large' : 'saved'},
            data = ${tooLarge ? null : data}, fetch_ref = NULL
          WHERE message_id = ${file.message_id}::uuid
        `
        continue
      }
      const attempts = file.attempts + 1
      const failed = attempts >= MAX_ATTEMPTS
      await sql`
        UPDATE wa_message_files SET attempts = ${attempts}, status = ${failed ? 'failed' : 'pending'},
          fetch_ref = CASE WHEN ${failed} THEN NULL ELSE fetch_ref END,
          next_try_at = now() + make_interval(mins => ${2 * attempts * attempts})
        WHERE message_id = ${file.message_id}::uuid
      `
    }
  } catch (err) {
    console.error('[wa/files] stopped:', (err as { code?: string })?.code ?? 'unknown error')
  } finally {
    running = false
  }
}
