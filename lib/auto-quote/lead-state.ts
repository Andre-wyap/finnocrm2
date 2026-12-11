import type { Sql, TransactionSql } from 'postgres'
import type { AutoQuoteStatus } from '@/types'

// How an auto quote shows on its lead: leads.auto_quote_status, a short note,
// and System remarks in the history. Worker only (intake_role).

/** Adds a System remark, unless the lead already has the same one. */
export async function systemRemark(sql: Sql | TransactionSql, leadId: string, text: string): Promise<void> {
  await sql`
    INSERT INTO activities (lead_id, user_id, type, content)
    SELECT ${leadId}::uuid, NULL, 'remark', ${text}
    WHERE NOT EXISTS (
      SELECT 1 FROM activities
      WHERE lead_id = ${leadId}::uuid AND user_id IS NULL AND type = 'remark' AND content = ${text}
    )
  `
}

export async function setAutoQuoteStatus(
  sql: Sql | TransactionSql,
  leadId: string,
  status: AutoQuoteStatus,
  note: string | null
): Promise<void> {
  await sql`
    UPDATE leads
    SET auto_quote_status = ${status}, auto_quote_note = ${note}
    WHERE id = ${leadId}::uuid AND auto_quote_status IS NOT NULL
  `
}

/** Once nothing is left to send: the quote counts as sent if its message went out. */
export async function settleAutoQuote(tx: TransactionSql, leadId: string): Promise<void> {
  const [jobs] = await tx<{ open: number; texts_sent: number; error: string | null }[]>`
    SELECT count(*) FILTER (WHERE status IN ('pending', 'processing'))::int AS open,
           count(*) FILTER (WHERE status = 'sent' AND kind = 'text')::int AS texts_sent,
           (array_agg(description || ' not sent: ' || last_error ORDER BY created_at DESC)
             FILTER (WHERE status = 'failed'))[1] AS error
    FROM wa_jobs
    WHERE lead_id = ${leadId}::uuid AND kind <> 'template'
  `
  if (jobs.open > 0) return
  const note = jobs.error ? jobs.error.charAt(0).toUpperCase() + jobs.error.slice(1) : null
  await tx`
    UPDATE leads
    SET auto_quote_status = ${jobs.texts_sent > 0 ? 'sent' : 'failed'}, auto_quote_note = ${note}
    WHERE id = ${leadId}::uuid AND auto_quote_status = 'queued'
  `
}

/** Cancels whatever auto quote messages haven't gone out yet. */
export async function cancelOpenQuoteJobs(tx: TransactionSql, leadId: string, reason: string): Promise<void> {
  await tx`
    UPDATE wa_jobs
    SET status = 'cancelled', last_error = ${reason}, processing_started_at = NULL
    WHERE lead_id = ${leadId}::uuid AND kind <> 'template' AND status IN ('pending', 'processing')
  `
}
