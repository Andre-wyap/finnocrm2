import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth/admin-guard'
import { withUser } from '@/lib/db/rls'
import intakeSql from '@/lib/db/intake'
import { isUuid } from '@/lib/validation'
import type { AutoQuoteStatus, LeadAutoQuote } from '@/types'

/** The lead's auto quote progress, or null if it isn't an auto quote lead. */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const { profile, error } = await requireAuth(req)
  if (error) return error
  const { id } = await params
  if (!isUuid(id)) return NextResponse.json({ error: 'Invalid lead id' }, { status: 400 })

  // RLS decides whether this user may see the lead at all. Only then is the
  // queue read, which app users have no direct access to.
  const [lead] = await withUser(profile.id, (tx) =>
    tx<{ auto_quote_status: AutoQuoteStatus | null; auto_quote_note: string | null }[]>`
      SELECT auto_quote_status, auto_quote_note FROM leads WHERE id = ${id}::uuid
    `
  )
  if (!lead) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!lead.auto_quote_status) return NextResponse.json(null)

  const messages = await intakeSql<LeadAutoQuote['messages']>`
    SELECT id, description, status::text, run_at, sent_at, last_error
    FROM wa_jobs
    WHERE lead_id = ${id}::uuid AND kind <> 'template'
    ORDER BY created_at, depends_on NULLS FIRST
  `
  const result: LeadAutoQuote = {
    status: lead.auto_quote_status,
    note: lead.auto_quote_note,
    messages: [...messages],
  }
  return NextResponse.json(result)
}
