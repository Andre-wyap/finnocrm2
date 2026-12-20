import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth/admin-guard'
import { withUser } from '@/lib/db/rls'
import intakeSql from '@/lib/db/intake'
import { isUuid } from '@/lib/validation'
import { markQuoteSent } from '@/lib/wa/chat-lead'
import { recordQuote, settleSuggestion } from '@/lib/wa/chats'
import { sendBrochure, sendReply } from '@/lib/wa/reply'

const MAX_LENGTH = 4000

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const { profile, error } = await requireAuth(req)
  if (error) return error
  const { id } = await params
  if (!isUuid(id)) return NextResponse.json({ error: 'Invalid chat id' }, { status: 400 })

  const body = await req.json().catch(() => null) as { text?: unknown; suggestion_id?: unknown } | null
  const text = typeof body?.text === 'string' ? body.text.trim() : ''
  if (!text) return NextResponse.json({ error: 'Write a message first.' }, { status: 422 })
  if (text.length > MAX_LENGTH) {
    return NextResponse.json({ error: `Keep it under ${MAX_LENGTH} characters.` }, { status: 422 })
  }

  const result = await sendReply(profile.id, id, text)
  const suggestionId = body?.suggestion_id
  if (result.ok && isUuid(suggestionId)) {
    // The message has gone, so a problem here mustn't look like a failed send.
    // Only the send that settles it gets a quote, so a second tap can't send the brochure twice.
    const quote = await withUser(profile.id, (tx) => settleSuggestion(tx, suggestionId, id, 'sent', profile.id))
      .then((settled) => settled?.quote)
      .catch(() => console.error('[wa/messages] sent, but the suggestion is still open'))
    if (quote) {
      await withUser(profile.id, (tx) => recordQuote(tx, id, quote, profile))
        .catch((err: { code?: string }) => console.error('[wa/messages] quote sent, but not noted on the lead:', err?.code))
      await markQuoteSent(intakeSql, id, quote)
        .catch((err: { code?: string }) => console.error('[wa/messages] quote sent, but still open:', err?.code))
      let warning: string | null = null
      for (const brochure of quote.brochures) {
        warning = (await sendBrochure(profile.id, id, brochure.template_id)) ?? warning
      }
      if (warning) return NextResponse.json({ ok: true, warning }, { status: 201 })
    }
  }
  return result.ok
    ? NextResponse.json({ ok: true }, { status: 201 })
    : NextResponse.json({ error: result.error }, { status: result.status })
}
