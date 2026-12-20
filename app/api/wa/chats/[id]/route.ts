import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth/admin-guard'
import intakeSql from '@/lib/db/intake'
import { withUser } from '@/lib/db/rls'
import { isUuid } from '@/lib/validation'
import { updateQuoteInfo } from '@/lib/wa/chat-lead'
import { getChat, getMessages, getSuggestion, linkChat } from '@/lib/wa/chats'

type Params = { params: Promise<{ id: string }> }
const MAX_MESSAGES = 1000

export async function GET(req: NextRequest, { params }: Params): Promise<NextResponse> {
  const { profile, error } = await requireAuth(req)
  if (error) return error
  const { id } = await params
  if (!isUuid(id)) return NextResponse.json({ error: 'Invalid chat id' }, { status: 400 })

  const asked = Number.parseInt(req.nextUrl.searchParams.get('limit') ?? '50', 10) || 50
  const limit = Math.min(Math.max(asked, 1), MAX_MESSAGES)
  const result = await withUser(profile.id, async (tx) => {
    const chat = await getChat(tx, id)
    if (!chat) return null
    const messages = await getMessages(tx, id, limit + 1)
    const hasMore = messages.length > limit
    return {
      chat,
      messages: hasMore ? messages.slice(1) : messages,
      has_more: hasMore && limit < MAX_MESSAGES,
      suggestion: chat.owner_profile_id === profile.id ? await getSuggestion(tx, id) : null,
    }
  })
  if (!result) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  return NextResponse.json(result)
}

/** Links the chat to a lead, or unlinks it with null. */
export async function PATCH(req: NextRequest, { params }: Params): Promise<NextResponse> {
  const { profile, error } = await requireAuth(req)
  if (error) return error
  const { id } = await params
  if (!isUuid(id)) return NextResponse.json({ error: 'Invalid chat id' }, { status: 400 })

  const body = await req.json().catch(() => null) as { lead_id?: unknown } | null
  const leadId = body?.lead_id
  if (leadId !== null && !isUuid(leadId)) return NextResponse.json({ error: 'Invalid lead_id' }, { status: 422 })

  const linked = await withUser(profile.id, (tx) => linkChat(tx, id, leadId, 'user'))
  if (!linked) return NextResponse.json({ error: 'You can’t link this chat to that lead.' }, { status: 404 })
  if (leadId) {
    // Family details gathered before there was a lead now go on it.
    await updateQuoteInfo(intakeSql, id, (info) => ({ ...info, lead_created: false }))
      .catch((err: { code?: string }) => console.error('[wa/chats] family remark not added:', err?.code))
  }
  return NextResponse.json({ ok: true })
}
